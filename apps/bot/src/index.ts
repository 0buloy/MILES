import { startServer } from '@microsoft/agents-hosting-express';
import { HttpToolExecutor, InProcessToolExecutor, modelConfigured, modelFromEnv, toolDepsFromEnv, type ModelClient, type ToolExecutor } from '@miles/core';
import { createMilesApp } from './app.js';

/**
 * Settings (App Service application settings in Azure):
 *   clientId, clientSecret, tenantId  – the bot's Microsoft Entra app (read by the Agents SDK)
 *   TOOLS_URL, TOOLS_KEY              – the Miles tools in Azure Functions; omit to run tools in process
 *   MODEL_PROVIDER, MODEL_ENDPOINT, MODEL_NAME, MODEL_API_KEY (OpenAI only) – see packages/core/src/config.ts
 */
async function main(): Promise<void> {
  const executor: ToolExecutor =
    process.env.TOOLS_URL && process.env.TOOLS_KEY
      ? new HttpToolExecutor(process.env.TOOLS_URL, process.env.TOOLS_KEY)
      : new InProcessToolExecutor(await toolDepsFromEnv());

  let model: ModelClient | null = null;
  if (modelConfigured()) model = modelFromEnv();
  else console.warn('No model settings (MODEL_ENDPOINT or MODEL_API_KEY): Miles will answer that its model is not configured.');

  startServer(createMilesApp({ model, executor }));
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
