import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { app, type HttpRequest, type HttpResponseInit } from '@azure/functions';
import { ClientSecretCredential } from '@azure/identity';
import {
  applySetup,
  createOpenAIClient,
  GraphChannelReader,
  GraphClient,
  GraphError,
  GraphPlannerClient,
  type ChannelMessage,
  importChannelDiscussion,
  indexKnowledge,
  installMilesApp,
  loadKnowledgeDir,
  migrateDatabase,
  type Migration,
  modelConfigFromEnv,
  OpenAIEmbedder,
  type SeedData,
  setupTenant,
  SqlRepository,
  SqlSetupStore,
  sqlConfig,
} from '@miles/core';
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

/** Microsoft Graph as the Miles app (client secret from Key Vault, via an app setting reference). */
function graphClient(): GraphClient {
  const { GRAPH_TENANT_ID, GRAPH_CLIENT_ID, GRAPH_CLIENT_SECRET } = process.env;
  if (!GRAPH_TENANT_ID || !GRAPH_CLIENT_ID || !GRAPH_CLIENT_SECRET) throw new Error('Microsoft Graph settings are missing (is bot-client-secret in Key Vault?).');
  return new GraphClient(new ClientSecretCredential(GRAPH_TENANT_ID, GRAPH_CLIENT_ID, GRAPH_CLIENT_SECRET));
}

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

/** db/migrations/*.sql, applied once each in file-name order. */
function loadMigrations(): Migration[] {
  const dir = resolve('db/migrations');
  return readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => ({ id: f.replace(/\.sql$/, ''), sql: readFileSync(join(dir, f), 'utf8') }));
}

app.http('adminMigrate', {
  methods: ['POST'],
  authLevel: 'admin',
  route: 'setup/migrate',
  handler: () =>
    guard(() =>
      migrateDatabase(cfg(), readFileSync(resolve('db/schema.sql'), 'utf8'), readFileSync(resolve('db/seed.sql'), 'utf8'), loadMigrations()),
    ),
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
        const graph = new GraphPlannerClient(graphClient());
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

/** Demo tenant: users, licences, teams and Planner plans (see packages/core/src/tenantSetup.ts). Safe to run again. */
app.http('adminTenant', {
  methods: ['POST'],
  authLevel: 'admin',
  route: 'setup/tenant',
  handler: () =>
    guard(() => {
      const seed = JSON.parse(readFileSync(resolve('db/seed/phoenix-unicorn.json'), 'utf8')) as SeedData;
      return setupTenant(graphClient(), new SqlSetupStore(cfg()), seed);
    }),
});

/** Installs the uploaded Miles Teams app into each project's team. */
app.http('adminInstallApp', {
  methods: ['POST'],
  authLevel: 'admin',
  route: 'setup/install-app',
  handler: () =>
    guard(async () => {
      const botAppId = process.env.GRAPH_CLIENT_ID;
      if (!botAppId) throw new Error('GRAPH_CLIENT_ID must be set.');
      const projects = await new SqlSetupStore(cfg()).loadProjects();
      const groupIds = Object.fromEntries(Object.entries(projects).flatMap(([k, v]) => (v.groupId ? [[k, v.groupId]] : [])));
      if (Object.keys(groupIds).length === 0) throw new Error('No teams recorded yet. Run setup/tenant first.');
      return installMilesApp(graphClient(), botAppId, groupIds);
    }),
});

/**
 * Demo reset: removes what kickoffs created in a project (records, links, drafts, change requests)
 * and the Microsoft Planner tasks Miles made for them, so the kickoff can be shown again.
 * Refused for projects that have records in the seed, so Phoenix can never be wiped.
 */
app.http('adminResetKickoff', {
  methods: ['POST'],
  authLevel: 'admin',
  route: 'setup/reset-kickoff',
  handler: async (req: HttpRequest) => {
    const parsed = z.object({ projectId: id }).safeParse(await req.json().catch(() => null));
    if (!parsed.success) return { status: 400, jsonBody: { ok: false, error: z.prettifyError(parsed.error) } };
    return guard(async () => {
      const { projectId } = parsed.data;
      const seed = JSON.parse(readFileSync(resolve('db/seed/phoenix-unicorn.json'), 'utf8')) as SeedData;
      if (!seed.projects.some((p) => p.id === projectId)) throw new Error(`Unknown project ${projectId}.`);
      const seeded = [...seed.requirements, ...seed.decisions, ...seed.tasks, ...seed.risks].some((r) => r.projectId === projectId);
      if (seeded) throw new Error(`${projectId} has seeded records; only a project that starts empty (the kickoff demo) can be reset.`);
      const repo = await SqlRepository.connect(cfg());
      const { records, plannerTaskIds } = await repo.resetProject(projectId).finally(() => repo.close());
      const planner = new GraphPlannerClient(graphClient());
      let plannerDeleted = 0;
      for (const taskId of plannerTaskIds) {
        await planner.deleteTask(taskId);
        plannerDeleted++;
      }
      return { projectId, records, plannerDeleted };
    });
  },
});

/**
 * Checks that Miles may read each project team's General channel (decision capture).
 * Returns the channel ID and how many recent messages it can read; never the messages themselves.
 */
app.http('adminCheckChannels', {
  methods: ['POST'],
  authLevel: 'admin',
  route: 'setup/check-channels',
  handler: async (req: HttpRequest) => {
    // Channel IDs come from "Get link to channel" in Teams; without one, the General channel is looked up
    // (that lookup needs a channel-read Graph permission Miles does not normally have).
    const body = z.object({ channels: z.record(id, z.string().regex(/^19:[A-Za-z0-9_.@-]{1,200}$/)).optional() }).safeParse(await req.json().catch(() => ({})));
    if (!body.success) return { status: 400, jsonBody: { ok: false, error: z.prettifyError(body.error) } };
    return guard(async () => {
      const graph = graphClient();
      const reader = new GraphChannelReader(graph);
      const projects = await new SqlSetupStore(cfg()).loadProjects();
      const out: Record<string, unknown> = {};
      for (const [projectId, p] of Object.entries(projects)) {
        if (!p.groupId) continue;
        try {
          const given = body.data.channels?.[projectId];
          const channelId = given ?? (await graph.request<{ id: string }>('GET', `/teams/${p.groupId}/primaryChannel?$select=id`)).body.id;
          const messages = await reader.read({ teamGroupId: p.groupId, channelId }, { days: 30 });
          out[projectId] = { teamGroupId: p.groupId, channelId, readable: true, recentMessages: messages.length };
        } catch (err) {
          out[projectId] = { readable: false, error: err instanceof GraphError ? `${err.status} ${err.body.slice(0, 300)}` : (err as Error).message };
        }
      }
      return out;
    });
  },
});

/**
 * Demo: creates a "Decision demo" channel in a project team, filled with the synthetic discussion in
 * db/seed/unicorn-channel.json as posted by the demo users. Needs Teamwork.Migrate.All (temporary).
 */
app.http('adminDemoChannel', {
  methods: ['POST'],
  authLevel: 'admin',
  route: 'setup/demo-channel',
  handler: async (req: HttpRequest) => {
    const parsed = z.object({ projectId: id, channelName: z.string().min(1).max(50).default('Decision demo'), channelId: z.string().max(200).optional() }).safeParse(await req.json().catch(() => null));
    if (!parsed.success) return { status: 400, jsonBody: { ok: false, error: z.prettifyError(parsed.error) } };
    return guard(async () => {
      const store = new SqlSetupStore(cfg());
      const groupId = (await store.loadProjects())[parsed.data.projectId]?.groupId;
      if (!groupId) throw new Error(`No team recorded for ${parsed.data.projectId}.`);
      const { messages } = JSON.parse(readFileSync(resolve('db/seed/unicorn-channel.json'), 'utf8')) as { messages: ChannelMessage[] };
      const result = await importChannelDiscussion(graphClient(), { teamGroupId: groupId, channelName: parsed.data.channelName, channelId: parsed.data.channelId, messages, userIds: await store.loadIdentities() });
      return { projectId: parsed.data.projectId, teamGroupId: groupId, ...result };
    });
  },
});
