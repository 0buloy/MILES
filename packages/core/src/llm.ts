import { DefaultAzureCredential, getBearerTokenProvider, type TokenCredential } from '@azure/identity';
import OpenAI from 'openai';
import type { Embedder } from './knowledge.js';

/** A function the model may ask to call. Execution always happens in trusted code. */
export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export type ModelInput =
  | { role: 'user'; content: string }
  | { type: 'function_call_output'; callId: string; output: string };

export interface ModelCall {
  callId: string;
  name: string;
  /** Raw JSON string from the model; parsed and validated before use. */
  arguments: string;
}

export interface ModelTurn {
  responseId: string;
  text: string;
  calls: ModelCall[];
}

export interface ModelRequest {
  instructions: string;
  input: ModelInput[];
  tools: ToolSpec[];
  /** Continues a stored conversation (OpenAI Responses API `previous_response_id`). */
  previousResponseId?: string;
}

/** The only surface the rest of Miles uses to talk to a model. */
export interface ModelClient {
  respond(request: ModelRequest): Promise<ModelTurn>;
}

export interface ModelConfig {
  /** `openai`: api.openai.com. `azure`: a Microsoft Foundry deployment's OpenAI-compatible v1 endpoint. */
  provider: 'openai' | 'azure';
  /** Required for `openai`. For `azure`, omit it to sign in with Microsoft Entra ID (managed identity in Azure). */
  apiKey?: string;
  model: string;
  embeddingModel: string;
  /** For `azure`: e.g. https://<resource>.openai.azure.com — `/openai/v1/` is appended. */
  endpoint?: string;
}

export const AZURE_AI_SCOPE = 'https://cognitiveservices.azure.com/.default';

/** Returns a fresh Microsoft Entra ID access token each time it is called (the token provider caches and renews). */
export type TokenSource = () => Promise<string>;

export function entraTokenSource(credential: TokenCredential = new DefaultAzureCredential()): TokenSource {
  return getBearerTokenProvider(credential, AZURE_AI_SCOPE);
}

export function createOpenAIClient(config: ModelConfig, tokenSource?: TokenSource): OpenAI {
  if (config.provider === 'azure') {
    if (!config.endpoint) throw new Error('MODEL_ENDPOINT is required when MODEL_PROVIDER=azure');
    const baseURL = `${config.endpoint.replace(/\/$/, '')}/openai/v1/`;
    // No key: the Azure OpenAI v1 endpoint accepts a Microsoft Entra ID bearer token in its place.
    return new OpenAI({ apiKey: config.apiKey ?? tokenSource ?? entraTokenSource(), baseURL });
  }
  if (!config.apiKey) throw new Error('MODEL_API_KEY is required when MODEL_PROVIDER=openai');
  return new OpenAI({ apiKey: config.apiKey });
}

/** Responses API with function tools. Used for both OpenAI and Foundry deployments. */
export class OpenAIModelClient implements ModelClient {
  constructor(private readonly client: OpenAI, private readonly model: string) {}

  async respond(request: ModelRequest): Promise<ModelTurn> {
    const response = await this.client.responses.create({
      model: this.model,
      instructions: request.instructions,
      previous_response_id: request.previousResponseId ?? null,
      input: request.input.map((item) =>
        'role' in item
          ? { role: item.role, content: item.content }
          : { type: 'function_call_output' as const, call_id: item.callId, output: item.output },
      ),
      tools: request.tools.map((t) => ({
        type: 'function' as const,
        name: t.name,
        description: t.description,
        parameters: t.parameters,
        strict: false,
      })),
    });
    const calls: ModelCall[] = [];
    for (const item of response.output) {
      if (item.type === 'function_call') calls.push({ callId: item.call_id, name: item.name, arguments: item.arguments });
    }
    return { responseId: response.id, text: response.output_text, calls };
  }
}

export class OpenAIEmbedder implements Embedder {
  constructor(private readonly client: OpenAI, private readonly model: string) {}

  async embed(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    const res = await this.client.embeddings.create({ model: this.model, input: texts });
    return res.data.sort((a, b) => a.index - b.index).map((d) => d.embedding);
  }
}
