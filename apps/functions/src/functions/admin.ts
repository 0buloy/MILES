import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { app, type HttpRequest, type HttpResponseInit } from '@azure/functions';
import { ClientSecretCredential } from '@azure/identity';
import { applySetup, createOpenAIClient, GraphPlannerClient, indexKnowledge, loadKnowledgeDir, migrateDatabase, modelConfigFromEnv, OpenAIEmbedder, sqlConfig } from '@miles/core';
import { z } from 'zod';

/**
 * Admin endpoints, callable only with the Functions app's master key ("admin" level).
 * They exist because Azure SQL is reached over TCP 1433, which the build sandbox cannot use:
 * the Functions app's managed identity (the database's Microsoft Entra admin) runs them instead.
 */
const cfg = () => {
  const { SQL_SERVER, SQL_DATABASE } = process.env;
  if (!SQL_SERVER || !SQL_DATABASE) throw new Error('SQL_SERVER and SQL_DATABASE must be set.');
  return sqlConfig(SQL_SERVER, SQL_DATABASE);
};

const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const setupBody = z.object({
  identities: z.record(id, z.uuid()).optional(),
  projects: z.record(id, z.object({ groupId: id.optional(), plannerPlanId: id.optional() })).optional(),
});

async function guard(fn: () => Promise<unknown>): Promise<HttpResponseInit> {
  try {
    return { status: 200, jsonBody: { ok: true, result: await fn() } };
  } catch (err) {
    return { status: 500, jsonBody: { ok: false, error: (err as Error).message } };
  }
}

app.http('adminMigrate', {
  methods: ['POST'],
  authLevel: 'admin',
  route: 'setup/migrate',
  handler: () =>
    guard(() => migrateDatabase(cfg(), readFileSync(resolve('db/schema.sql'), 'utf8'), readFileSync(resolve('db/seed.sql'), 'utf8'))),
});

app.http('adminSetup', {
  methods: ['POST'],
  authLevel: 'admin',
  route: 'setup/apply',
  handler: async (req: HttpRequest) => {
    const parsed = setupBody.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return { status: 400, jsonBody: { ok: false, error: z.prettifyError(parsed.error) } };
    return guard(async () => {
      // Fill in missing Planner plan IDs from each project's Microsoft 365 group.
      const projects = parsed.data.projects ?? {};
      const missing = Object.values(projects).some((p) => p.groupId && !p.plannerPlanId);
      if (missing) {
        const { GRAPH_TENANT_ID, GRAPH_CLIENT_ID, GRAPH_CLIENT_SECRET } = process.env;
        if (!GRAPH_TENANT_ID || !GRAPH_CLIENT_ID || !GRAPH_CLIENT_SECRET) throw new Error('Microsoft Graph settings are missing.');
        const graph = new GraphPlannerClient(new ClientSecretCredential(GRAPH_TENANT_ID, GRAPH_CLIENT_ID, GRAPH_CLIENT_SECRET));
        for (const p of Object.values(projects)) {
          if (p.groupId && !p.plannerPlanId) {
            const plan = await graph.findPlanForGroup(p.groupId);
            if (!plan) throw new Error(`No Planner plan found for group ${p.groupId}. Add a Planner tab to the team first.`);
            p.plannerPlanId = plan;
          }
        }
      }
      return { ...(await applySetup(cfg(), { ...parsed.data, projects })), plans: Object.fromEntries(Object.entries(projects).map(([k, v]) => [k, v.plannerPlanId])) };
    });
  },
});

app.http('adminIndex', {
  methods: ['POST'],
  authLevel: 'admin',
  route: 'setup/index',
  handler: () =>
    guard(async () => {
      const { SEARCH_ENDPOINT, SEARCH_API_KEY, SEARCH_INDEX } = process.env;
      if (!SEARCH_ENDPOINT || !SEARCH_API_KEY) throw new Error('SEARCH_ENDPOINT and SEARCH_API_KEY must be set.');
      const model = modelConfigFromEnv();
      return indexKnowledge({
        endpoint: SEARCH_ENDPOINT,
        indexName: SEARCH_INDEX ?? 'miles-knowledge',
        apiKey: SEARCH_API_KEY,
        embedder: new OpenAIEmbedder(createOpenAIClient(model), model.embeddingModel),
        chunks: loadKnowledgeDir(resolve('knowledge')),
      });
    }),
});
