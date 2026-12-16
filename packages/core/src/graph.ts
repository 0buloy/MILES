import type { TokenCredential } from '@azure/identity';

export const GRAPH_BASE = 'https://graph.microsoft.com/v1.0';

export class GraphError extends Error {
  constructor(
    readonly method: string,
    readonly path: string,
    readonly status: number,
    readonly body: string,
  ) {
    super(`Microsoft Graph ${method} ${path} failed: ${status} ${body.slice(0, 500)}`);
  }
}

export interface GraphResponse<T = unknown> {
  status: number;
  headers: Headers;
  body: T;
}

export interface GraphRequestOptions {
  body?: unknown;
  headers?: Record<string, string>;
  /**
   * Status codes worth waiting for: a user, group or team made seconds ago can answer 400/403/404
   * until it reaches every Microsoft Graph service. 429 and 5xx are always retried.
   */
  retryOn?: number[];
  /** Total attempts, including the first. */
  attempts?: number;
}

/** Sends one Microsoft Graph request. Implemented by GraphClient; tests pass a fake. */
export interface Graph {
  request<T = unknown>(method: string, path: string, options?: GraphRequestOptions): Promise<GraphResponse<T>>;
}

type Sleep = (ms: number) => Promise<void>;
const realSleep: Sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Microsoft Graph with an app identity (client credentials). No user is signed in. */
export class GraphClient implements Graph {
  constructor(
    private readonly credential: TokenCredential,
    private readonly sleep: Sleep = realSleep,
  ) {}

  async request<T = unknown>(method: string, path: string, options: GraphRequestOptions = {}): Promise<GraphResponse<T>> {
    const attempts = options.attempts ?? 6;
    const retryOn = new Set([429, 500, 502, 503, 504, ...(options.retryOn ?? [])]);
    for (let attempt = 1; ; attempt++) {
      const token = await this.credential.getToken('https://graph.microsoft.com/.default');
      if (!token) throw new Error('Could not get a Microsoft Graph token.');
      const res = await fetch(path.startsWith('https://graph.microsoft.com/') ? path : `${GRAPH_BASE}${path}`, {
        method,
        headers: { Authorization: `Bearer ${token.token}`, 'Content-Type': 'application/json', ...options.headers },
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      });
      const text = await res.text();
      if (res.ok) {
        return { status: res.status, headers: res.headers, body: (text ? JSON.parse(text) : undefined) as T };
      }
      if (attempt >= attempts || !retryOn.has(res.status)) throw new GraphError(method, path, res.status, text);
      const retryAfter = Number(res.headers.get('Retry-After'));
      await this.sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : Math.min(30_000, 2_000 * 2 ** (attempt - 1)));
    }
  }
}

/** Accepts only GUIDs where a path segment is built from an ID. */
export function assertGuid(value: string, name: string): string {
  if (!/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(value)) throw new Error(`${name} must be a GUID.`);
  return value;
}
