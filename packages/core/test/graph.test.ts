import { afterEach, describe, expect, it, vi } from 'vitest';
import { GraphClient, GraphError } from '../src/graph.js';

const credential = { getToken: async () => ({ token: 't', expiresOnTimestamp: Date.now() + 60_000 }) };

function stubFetch(statuses: number[]) {
  const fetchMock = vi.fn(async () => {
    const status = statuses.shift() ?? 200;
    return new Response(status === 200 ? JSON.stringify({ id: 'x' }) : 'err', { status, headers: status === 429 ? { 'Retry-After': '1' } : {} });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

describe('GraphClient', () => {
  it('retries throttling and server errors, honouring Retry-After', async () => {
    const fetchMock = stubFetch([429, 503, 200]);
    const waits: number[] = [];
    const graph = new GraphClient(credential, async (ms) => void waits.push(ms));
    const res = await graph.request<{ id: string }>('GET', '/me');
    expect(res.body.id).toBe('x');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(waits).toEqual([1000, 4000]);
  });

  it('does not retry 404 unless asked', async () => {
    stubFetch([404]);
    const graph = new GraphClient(credential, async () => {});
    await expect(graph.request('GET', '/users/x')).rejects.toBeInstanceOf(GraphError);

    const fetchMock = stubFetch([404, 404, 200]);
    await graph.request('GET', '/users/x', { retryOn: [404] });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('gives up after the set number of attempts', async () => {
    stubFetch([503, 503, 503]);
    const graph = new GraphClient(credential, async () => {});
    await expect(graph.request('GET', '/x', { attempts: 2 })).rejects.toMatchObject({ status: 503 });
  });
});
