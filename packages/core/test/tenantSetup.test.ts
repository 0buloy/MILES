import { describe, expect, it } from 'vitest';
import { type Graph, GraphError, type GraphRequestOptions, type GraphResponse } from '../src/graph.js';
import { chooseTeamsSku, installMilesApp, randomPassword, type SetupStore, setupTenant, teamMembership } from '../src/tenantSetup.js';
import { loadSeed } from './helpers.js';

const TEAMS_SKU = '11111111-1111-1111-1111-111111111111';
const OTHER_SKU = '22222222-2222-2222-2222-222222222222';
const guid = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;

interface Call {
  method: string;
  path: string;
  options: GraphRequestOptions;
}

/** A small in-memory demo tenant that answers the Microsoft Graph calls tenant setup makes. */
class FakeTenant implements Graph {
  readonly calls: Call[] = [];
  users = new Map<string, { id: string; userPrincipalName: string; assignedLicenses: Array<{ skuId: string }> }>();
  teams = new Map<string, { members: string[] }>();
  plans = new Map<string, string>();
  apps: Array<{ id: string; distributionMethod: string; appDefinitions?: Array<{ version: string }> }> = [];
  /** Team group ID → installed version of the Miles app. */
  installed = new Map<string, string>();
  seats = 25;
  /** Member adds that answer 404 before succeeding, as a team still provisioning does. */
  memberAddFailures = 0;
  private n = 100;

  async request<T>(method: string, path: string, options: GraphRequestOptions = {}): Promise<GraphResponse<T>> {
    this.calls.push({ method, path, options });
    const ok = (body: unknown, headers: Record<string, string> = {}, status = 200) =>
      ({ status, headers: new Headers(headers), body }) as GraphResponse<T>;
    const body = options.body as Record<string, any>;

    if (method === 'GET' && path.startsWith('/organization')) {
      return ok({ value: [{ countryLetterCode: 'SG', verifiedDomains: [{ name: 'custom.example' }, { name: 'demo.onmicrosoft.com', isInitial: true }] }] });
    }
    let m = /^\/users\/([^/?]+)\?/.exec(path);
    if (method === 'GET' && m) {
      const u = this.users.get(decodeURIComponent(m[1]!));
      if (!u) throw new GraphError(method, path, 404, 'not found');
      return ok(structuredClone(u));
    }
    if (method === 'POST' && path === '/users') {
      const u = { id: guid(this.n++), userPrincipalName: body.userPrincipalName, assignedLicenses: [] };
      this.users.set(u.userPrincipalName, u);
      return ok({ id: u.id, userPrincipalName: u.userPrincipalName }, {}, 201);
    }
    if (method === 'GET' && path === '/subscribedSkus') {
      const consumed = [...this.users.values()].filter((u) => u.assignedLicenses.some((l) => l.skuId === TEAMS_SKU)).length;
      return ok({
        value: [
          { skuId: OTHER_SKU, skuPartNumber: 'POWER_BI_STANDARD', capabilityStatus: 'Enabled', consumedUnits: 0, prepaidUnits: { enabled: 100 }, servicePlans: [{ servicePlanName: 'BI_AZURE_P0' }] },
          { skuId: TEAMS_SKU, skuPartNumber: 'O365_BUSINESS_PREMIUM', capabilityStatus: 'Enabled', consumedUnits: consumed + 1, prepaidUnits: { enabled: this.seats }, servicePlans: [{ servicePlanName: 'EXCHANGE_S_STANDARD' }, { servicePlanName: 'TEAMS1' }] },
        ],
      });
    }
    m = /^\/users\/([^/]+)$/.exec(path);
    if (method === 'PATCH' && m) return ok(undefined, {}, 204);
    m = /^\/users\/([^/]+)\/assignLicense$/.exec(path);
    if (method === 'POST' && m) {
      const u = [...this.users.values()].find((x) => x.id === m![1]);
      u!.assignedLicenses.push({ skuId: body.addLicenses[0].skuId });
      return ok({});
    }
    if (method === 'POST' && path === '/teams') {
      const id = guid(this.n++);
      this.teams.set(id, { members: [body.members[0]['user@odata.bind']] });
      return ok(undefined, { Location: `/teams('${id}')/operations('${guid(9)}')`, 'Content-Location': `/teams('${id}')` }, 202);
    }
    m = /^\/teams\/([^/]+)\/members$/.exec(path);
    if (method === 'POST' && m) {
      if (this.memberAddFailures > 0) {
        this.memberAddFailures--;
        // GraphClient retries 404 when asked; the fake mimics that by counting attempts.
        if (options.retryOn?.includes(404)) return this.request(method, path, options);
        throw new GraphError(method, path, 404, 'team not ready');
      }
      this.teams.get(m[1]!)!.members.push(body['user@odata.bind']);
      return ok({}, {}, 201);
    }
    m = /^\/groups\/([^/]+)\/planner\/plans$/.exec(path);
    if (method === 'GET' && m) {
      const plan = this.plans.get(m[1]!);
      return ok({ value: plan ? [{ id: plan }] : [] });
    }
    if (method === 'POST' && path === '/planner/plans') {
      const groupId = /groups\/(.+)$/.exec(body.container.url)![1]!;
      const id = `plan-${this.n++}`;
      this.plans.set(groupId, id);
      return ok({ id }, {}, 201);
    }
    if (method === 'GET' && path.startsWith('/appCatalogs/teamsApps')) return ok({ value: this.apps });
    const latest = () => this.apps[0]?.appDefinitions?.at(-1)?.version ?? '0.1.1';
    m = /^\/teams\/([^/]+)\/installedApps\?/.exec(path);
    if (method === 'GET' && m) {
      const v = this.installed.get(m[1]!);
      return ok({ value: v ? [{ id: `inst-${m[1]}`, teamsAppDefinition: { version: v } }] : [] });
    }
    m = /^\/teams\/([^/]+)\/installedApps$/.exec(path);
    if (method === 'POST' && m) {
      if (this.installed.has(m[1]!)) throw new GraphError(method, path, 409, 'conflict');
      this.installed.set(m[1]!, latest());
      return ok(undefined);
    }
    m = /^\/teams\/([^/]+)\/installedApps\/[^/]+\/upgrade$/.exec(path);
    if (method === 'POST' && m) {
      this.installed.set(m[1]!, latest());
      return ok(undefined);
    }
    throw new Error(`Unexpected ${method} ${path}`);
  }
}

class MemoryStore implements SetupStore {
  identities: Record<string, string> = {};
  projects: Record<string, { groupId?: string | null; plannerPlanId?: string | null }> = {};
  async loadProjects() {
    return structuredClone(this.projects);
  }
  async saveIdentity(alias: string, objectId: string) {
    this.identities[alias] = objectId;
  }
  async saveProject(projectId: string, state: { groupId?: string | null; plannerPlanId?: string | null }) {
    this.projects[projectId] = { ...this.projects[projectId], ...state };
  }
}

describe('tenant setup', () => {
  it('creates four licensed users, two teams with the right members, and two plans', async () => {
    const tenant = new FakeTenant();
    const store = new MemoryStore();
    const result = await setupTenant(tenant, store, loadSeed());

    expect(result.domain).toBe('demo.onmicrosoft.com');
    expect(Object.keys(result.users).sort()).toEqual(['arjun', 'lena', 'maya', 'sam']);
    expect(Object.values(result.users).every((u) => u.created && u.licensed === 'assigned')).toBe(true);
    expect(result.licenseSku).toBe('O365_BUSINESS_PREMIUM');
    expect(store.identities.maya).toBe(result.users.maya!.id);

    const phx = result.projects.PHX!;
    const uni = result.projects.UNI!;
    expect(phx.teamCreated && phx.planCreated && uni.teamCreated && uni.planCreated).toBe(true);
    expect(store.projects.PHX).toEqual({ groupId: phx.groupId, plannerPlanId: phx.plannerPlanId });
    const ids = (aliases: string[]) => aliases.map((a) => `https://graph.microsoft.com/v1.0/users('${result.users[a]!.id}')`).sort();
    expect(tenant.teams.get(phx.groupId)!.members.sort()).toEqual(ids(['maya', 'lena', 'arjun']));
    expect(tenant.teams.get(uni.groupId)!.members.sort()).toEqual(ids(['maya', 'arjun']));
    expect(result.pending).toEqual([]);

    const createUser = tenant.calls.find((c) => c.method === 'POST' && c.path === '/users')!;
    expect((createUser.options.body as any).usageLocation).toBe('SG');
    expect((createUser.options.body as any).passwordProfile.forceChangePasswordNextSignIn).toBe(true);
  });

  it('never returns a password', async () => {
    const tenant = new FakeTenant();
    const result = await setupTenant(tenant, new MemoryStore(), loadSeed());
    const passwords = tenant.calls.filter((c) => c.path === '/users').map((c) => (c.options.body as any).passwordProfile.password as string);
    expect(passwords).toHaveLength(4);
    const out = JSON.stringify(result);
    for (const p of passwords) expect(out).not.toContain(p);
    expect(out).not.toMatch(/password/i);
  });

  it('creates nothing on a second run', async () => {
    const tenant = new FakeTenant();
    const store = new MemoryStore();
    const first = await setupTenant(tenant, store, loadSeed());
    tenant.calls.length = 0;
    const second = await setupTenant(tenant, store, loadSeed());

    expect(Object.values(second.users).some((u) => u.created || u.licensed === 'assigned')).toBe(false);
    expect(Object.values(second.projects).some((p) => p.teamCreated || p.planCreated)).toBe(false);
    expect(second.projects.PHX!.groupId).toBe(first.projects.PHX!.groupId);
    const creates = tenant.calls.filter((c) => c.method === 'POST' && ['/users', '/teams', '/planner/plans'].includes(c.path));
    expect(creates).toEqual([]);
    expect(tenant.teams.size).toBe(2);
  });

  it('continues after a run that stopped after creating a team', async () => {
    const tenant = new FakeTenant();
    const store = new MemoryStore();
    // Simulate the earlier run: team made and recorded, plan not yet.
    tenant.teams.set(guid(1), { members: [] });
    store.projects.PHX = { groupId: guid(1) };
    const result = await setupTenant(tenant, store, loadSeed());
    expect(result.projects.PHX).toMatchObject({ groupId: guid(1), teamCreated: false, planCreated: true });
    expect(tenant.teams.size).toBe(2);
  });

  it('stops with a clear message when no Teams licence has enough seats', async () => {
    const tenant = new FakeTenant();
    tenant.seats = 3;
    await expect(setupTenant(tenant, new MemoryStore(), loadSeed())).rejects.toThrow(/No licence that includes Microsoft Teams has 4 free seat/);
  });

  it('asks Microsoft Graph to retry member adds while a new team is provisioning', async () => {
    const tenant = new FakeTenant();
    tenant.memberAddFailures = 2;
    const result = await setupTenant(tenant, new MemoryStore(), loadSeed());
    expect(result.pending).toEqual([]);
    const memberCalls = tenant.calls.filter((c) => c.path.endsWith('/members'));
    expect(memberCalls.every((c) => c.options.retryOn?.includes(404))).toBe(true);
  });

  it('maps seed roles to team owners and members; PMO joins no team', () => {
    const seed = loadSeed();
    expect(teamMembership(seed, 'PHX')).toEqual({ owners: ['maya'], members: ['lena', 'arjun'] });
    expect(teamMembership(seed, 'UNI')).toEqual({ owners: ['maya'], members: ['arjun'] });
  });

  it('chooses a Teams SKU with enough free seats', () => {
    const sku = (id: string, plan: string, free: number) => ({
      skuId: id,
      skuPartNumber: id,
      capabilityStatus: 'Enabled',
      consumedUnits: 0,
      prepaidUnits: { enabled: free },
      servicePlans: [{ servicePlanName: plan }],
    });
    expect(chooseTeamsSku([sku('a', 'TEAMS1', 2), sku('b', 'TEAMS1', 10), sku('c', 'EXCHANGE', 50)], 4)?.skuId).toBe('b');
    expect(chooseTeamsSku([sku('a', 'TEAMS1', 2)], 4)).toBeNull();
  });

  it('makes passwords that meet complexity rules and differ every time', () => {
    const a = randomPassword();
    expect(a.length).toBeGreaterThanOrEqual(16);
    expect(a).toMatch(/[A-Z]/);
    expect(a).toMatch(/[a-z]/);
    expect(a).toMatch(/[0-9]/);
    expect(a).toMatch(/[^A-Za-z0-9]/);
    expect(randomPassword()).not.toBe(a);
  });
});

describe('installing the Teams app', () => {
  const BOT = '33333333-3333-3333-3333-333333333333';

  it('installs into each team and treats an existing install as done', async () => {
    const tenant = new FakeTenant();
    tenant.apps = [{ id: 'catalog-app-1', distributionMethod: 'organization', appDefinitions: [{ version: '0.2.0' }] }];
    tenant.installed.set(guid(2), '0.2.0');
    tenant.installed.set(guid(3), '0.1.1');
    const result = await installMilesApp(tenant, BOT, { PHX: guid(1), UNI: guid(2), OLD: guid(3) });
    expect(result).toEqual({ teamsAppId: 'catalog-app-1', version: '0.2.0', installed: { PHX: 'installed', UNI: 'already', OLD: 'upgraded' } });
    // Installs and upgrades grant the team-scoped permission to read channel messages.
    const writes = tenant.calls.filter((c) => c.method === 'POST');
    expect(writes).toHaveLength(2);
    for (const w of writes) {
      expect(w.options.body).toMatchObject({ consentedPermissionSet: { resourceSpecificPermissions: [{ permissionValue: 'ChannelMessage.Read.Group', permissionType: 'application' }] } });
    }
    expect(tenant.calls[0]!.path).toContain(encodeURIComponent(`externalId eq '${BOT}'`));
  });

  it('says to upload the app first when it is not in the catalog', async () => {
    await expect(installMilesApp(new FakeTenant(), BOT, { PHX: guid(1) })).rejects.toThrow(/Upload miles-teams-app.zip/);
  });

  it('refuses IDs that are not GUIDs', async () => {
    await expect(installMilesApp(new FakeTenant(), BOT, { PHX: "x') or 1 eq 1" })).rejects.toThrow(/GUID/);
  });
});

describe('importChannelDiscussion', () => {
  it('creates a channel, switches it to import mode, imports roots and replies as the demo users, then completes it', async () => {
    const { importChannelDiscussion } = await import('../src/tenantSetup.js');
    const calls: Array<{ method: string; path: string; body: any }> = [];
    let n = 0;
    const graph: Graph = {
      async request<T>(method: string, path: string, options: GraphRequestOptions = {}) {
        calls.push({ method, path, body: options.body });
        const body = path.endsWith('/channels') ? { id: '19:demo@thread.tacv2' } : { id: `m${++n}` };
        return { status: 201, headers: new Headers(), body: body as T };
      },
    };
    const result = await importChannelDiscussion(graph, {
      teamGroupId: guid(2),
      channelName: 'Decision demo',
      messages: [
        { id: '1', from: 'Arjun Rao', createdAt: '2026-12-14T09:12:00Z', text: 'Swap Pune & Lyon?' },
        { id: '2', replyTo: '1', from: 'Maya Chen', createdAt: '2026-12-14T09:40:00Z', text: 'Yes. Decision: Lyon first.' },
      ],
      userIds: { 'Arjun Rao': guid(10), 'Maya Chen': guid(11) },
    });
    expect(result).toEqual({ channelId: '19:demo@thread.tacv2', imported: 2 });
    expect(calls[0]!.body).toMatchObject({ displayName: 'Decision demo', membershipType: 'standard' });
    expect(calls[1]!.path).toMatch(/startMigration$/);
    expect(calls[1]!.body).toEqual({ conversationCreationDateTime: '2026-12-14T08:12:00.000Z' });
    expect(calls[2]!.body).toMatchObject({ createdDateTime: '2026-12-14T09:12:00Z', from: { user: { id: guid(10), displayName: 'Arjun Rao' } }, body: { content: '<p>Swap Pune &amp; Lyon?</p>' } });
    expect(calls[3]!.path).toMatch(/messages\/m2\/replies$/);
    expect(calls[4]!.path).toMatch(/completeMigration$/);
  });
});
