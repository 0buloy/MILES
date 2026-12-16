import { randomBytes, randomInt } from 'node:crypto';
import { assertGuid, type Graph, GRAPH_BASE, GraphError } from './graph.js';
import { GraphPlannerClient } from './planner.js';
import type { ChannelMessage } from './channels.js';
import type { SeedData } from './seed.js';

/**
 * One-time demo tenant setup, run as the Miles app identity (client credentials) inside Azure Functions.
 * Creates the four synthetic users, licenses them for Microsoft Teams, creates one team and Planner plan
 * per project and records the IDs. Safe to run again: it reuses what exists and records each ID as soon
 * as it is known, so a run that stops halfway continues where it stopped.
 * Passwords are random, never returned or logged; each user must change theirs at first sign-in
 * (an admin resets them in the Microsoft 365 admin center before a demo).
 */

export interface ProjectSetupState {
  groupId?: string | null;
  plannerPlanId?: string | null;
}

/** Where setup reads and records IDs (Azure SQL in production). */
export interface SetupStore {
  loadProjects(): Promise<Record<string, ProjectSetupState>>;
  saveIdentity(alias: string, objectId: string): Promise<void>;
  saveProject(projectId: string, state: ProjectSetupState): Promise<void>;
}

export interface TenantSetupResult {
  domain: string;
  users: Record<string, { id: string; userPrincipalName: string; created: boolean; licensed: 'already' | 'assigned' }>;
  licenseSku?: string;
  projects: Record<string, { groupId: string; plannerPlanId?: string; teamCreated: boolean; planCreated: boolean }>;
  /** Steps that could not finish yet (usually a new team still reaching Planner); run setup again later. */
  pending: string[];
}

interface Organization {
  countryLetterCode?: string;
  verifiedDomains: Array<{ name: string; isInitial?: boolean }>;
}
interface Sku {
  skuId: string;
  skuPartNumber: string;
  capabilityStatus: string;
  consumedUnits: number;
  prepaidUnits: { enabled: number };
  servicePlans: Array<{ servicePlanName: string }>;
}
interface GraphUser {
  id: string;
  userPrincipalName: string;
  assignedLicenses?: Array<{ skuId: string }>;
}

const TEAMS_PLAN = /^TEAMS/i;

/** A password that meets Microsoft Entra complexity rules. It is sent once to Microsoft Graph and dropped. */
export function randomPassword(): string {
  const pick = (chars: string) => chars[randomInt(chars.length)]!;
  const core = randomBytes(18).toString('base64url');
  return `${pick('ABCDEFGHJKLMNPQRSTUVWXYZ')}${pick('abcdefghijkmnopqrstuvwxyz')}${pick('23456789')}${pick('!#$%&*+-=?@')}${core}`;
}

/** Picks a SKU that includes Microsoft Teams and has enough free seats; prefers the one with most free seats. */
export function chooseTeamsSku(skus: Sku[], needed: number): Sku | null {
  const candidates = skus
    .filter((s) => s.capabilityStatus === 'Enabled' && s.servicePlans.some((p) => TEAMS_PLAN.test(p.servicePlanName)))
    .map((s) => ({ s, free: s.prepaidUnits.enabled - s.consumedUnits }))
    .filter((c) => c.free >= needed)
    .sort((a, b) => b.free - a.free);
  return candidates[0]?.s ?? null;
}

/** Team owners and members from the seed roles: pm owns the team, deputy and member join it. PMO joins no team. */
export function teamMembership(seed: SeedData, projectId: string): { owners: string[]; members: string[] } {
  const alias = (userId: string) => seed.users.find((u) => u.id === userId)?.alias;
  const roles = seed.roles.filter((r) => r.projectId === projectId);
  const owners = roles.filter((r) => r.role === 'pm').map((r) => alias(r.userId)).filter((a): a is string => !!a);
  const members = roles.filter((r) => r.role === 'deputy' || r.role === 'member').map((r) => alias(r.userId)).filter((a): a is string => !!a);
  return { owners, members };
}

export async function setupTenant(graph: Graph, store: SetupStore, seed: SeedData): Promise<TenantSetupResult> {
  const pending: string[] = [];

  // 1. Tenant facts.
  const org = (await graph.request<{ value: Organization[] }>('GET', '/organization?$select=countryLetterCode,verifiedDomains')).body.value[0];
  if (!org) throw new Error('Could not read the organization.');
  const domain = (org.verifiedDomains.find((d) => d.isInitial) ?? org.verifiedDomains[0])?.name;
  if (!domain) throw new Error('The organization has no verified domain.');
  const usageLocation = org.countryLetterCode || 'US';

  // 2. Users: reuse or create.
  const users: TenantSetupResult['users'] = {};
  const found: Record<string, GraphUser> = {};
  for (const u of seed.users) {
    const upn = `${u.alias}@${domain}`;
    let user: GraphUser | null = null;
    try {
      user = (await graph.request<GraphUser>('GET', `/users/${encodeURIComponent(upn)}?$select=id,userPrincipalName,assignedLicenses`)).body;
    } catch (err) {
      if (!(err instanceof GraphError && err.status === 404)) throw err;
    }
    const created = !user;
    if (!user) {
      user = (
        await graph.request<GraphUser>('POST', '/users', {
          body: {
            accountEnabled: true,
            displayName: u.displayName,
            mailNickname: u.alias,
            userPrincipalName: upn,
            usageLocation,
            passwordProfile: { forceChangePasswordNextSignIn: true, password: randomPassword() },
          },
        })
      ).body;
      user.assignedLicenses = [];
    }
    found[u.alias] = user;
    await store.saveIdentity(u.alias, user.id);
    users[u.alias] = { id: user.id, userPrincipalName: user.userPrincipalName, created, licensed: 'already' };
  }

  // 3. Licences: everyone needs Microsoft Teams.
  const skus = (await graph.request<{ value: Sku[] }>('GET', '/subscribedSkus')).body.value;
  const teamsSkuIds = new Set(skus.filter((s) => s.servicePlans.some((p) => TEAMS_PLAN.test(p.servicePlanName))).map((s) => s.skuId));
  const unlicensed = Object.entries(found).filter(([, u]) => !(u.assignedLicenses ?? []).some((l) => teamsSkuIds.has(l.skuId)));
  let licenseSku: string | undefined;
  if (unlicensed.length > 0) {
    const sku = chooseTeamsSku(skus, unlicensed.length);
    if (!sku) {
      throw new Error(
        `No licence that includes Microsoft Teams has ${unlicensed.length} free seat(s). Free some seats or add licences in the Microsoft 365 admin center, then run setup again.`,
      );
    }
    licenseSku = sku.skuPartNumber;
    for (const [alias, u] of unlicensed) {
      // usageLocation is set at creation; a new user can take a moment to be found.
      await graph.request('PATCH', `/users/${u.id}`, { body: { usageLocation }, retryOn: [404] });
      await graph.request('POST', `/users/${u.id}/assignLicense`, {
        body: { addLicenses: [{ skuId: sku.skuId, disabledPlans: [] }], removeLicenses: [] },
        retryOn: [400, 404],
      });
      users[alias]!.licensed = 'assigned';
    }
  }

  // 4. Teams and Planner plans.
  const state = await store.loadProjects();
  const planner = new GraphPlannerClient(graph);
  const projects: TenantSetupResult['projects'] = {};
  for (const p of seed.projects) {
    const { owners, members } = teamMembership(seed, p.id);
    const owner = owners[0] ? found[owners[0]] : undefined;
    if (!owner) throw new Error(`Project ${p.id} has no project manager to own its team.`);

    let groupId = state[p.id]?.groupId ?? undefined;
    const teamCreated = !groupId;
    if (!groupId) {
      const res = await graph.request('POST', '/teams', {
        body: {
          'template@odata.bind': `${GRAPH_BASE}/teamsTemplates('standard')`,
          displayName: p.name,
          description: `${p.name} – synthetic demo project for Miles.`,
          members: [
            { '@odata.type': '#microsoft.graph.aadUserConversationMember', roles: ['owner'], 'user@odata.bind': `${GRAPH_BASE}/users('${owner.id}')` },
          ],
        },
        // A user created seconds ago may not be visible to Microsoft Teams yet.
        retryOn: [400, 404],
      });
      const location = res.headers.get('Content-Location') ?? res.headers.get('Location') ?? '';
      const match = /teams\('([0-9a-fA-F-]{36})'\)/.exec(location);
      if (!match) throw new Error(`Microsoft Teams did not return the new team's ID for ${p.id}.`);
      groupId = match[1]!;
      await store.saveProject(p.id, { groupId });
    }
    assertGuid(groupId, 'groupId');

    // Members (adding someone already in the team is harmless). The team can still be provisioning.
    for (const alias of [...owners.slice(1), ...members]) {
      const u = found[alias];
      if (!u) continue;
      const isOwner = owners.includes(alias);
      try {
        await graph.request('POST', `/teams/${groupId}/members`, {
          body: { '@odata.type': '#microsoft.graph.aadUserConversationMember', roles: isOwner ? ['owner'] : [], 'user@odata.bind': `${GRAPH_BASE}/users('${u.id}')` },
          retryOn: [400, 403, 404],
          attempts: 8,
        });
      } catch (err) {
        if (err instanceof GraphError && err.status === 409) continue;
        if (err instanceof GraphError && [400, 403, 404].includes(err.status)) {
          pending.push(`Add ${alias} to ${p.name}: the team is still being set up.`);
          continue;
        }
        throw err;
      }
    }

    let plannerPlanId = state[p.id]?.plannerPlanId ?? undefined;
    let planCreated = false;
    if (!plannerPlanId) {
      try {
        plannerPlanId = (await planner.findPlanForGroup(groupId)) ?? undefined;
        if (!plannerPlanId) {
          plannerPlanId = await planner.createPlanForGroup(groupId, `${p.name} tasks`);
          planCreated = true;
        }
        await store.saveProject(p.id, { groupId, plannerPlanId });
      } catch (err) {
        if (err instanceof GraphError && [403, 404].includes(err.status)) {
          pending.push(`Planner plan for ${p.name}: the new team has not reached Planner yet.`);
        } else {
          throw err;
        }
      }
    }
    projects[p.id] = { groupId, plannerPlanId, teamCreated, planCreated };
  }

  return { domain, users, licenseSku, projects, pending };
}

/** Resource-specific permissions the Miles app asks each team for (see appPackage/manifest.template.json). */
export const MILES_RSC_PERMISSIONS = [{ permissionValue: 'ChannelMessage.Read.Group', permissionType: 'application' }];

/**
 * Installs the uploaded Miles Teams app in each project's team, or upgrades it to the catalog's latest
 * version, granting the team-scoped permission to read channel messages (decision capture).
 * Needs TeamsAppInstallation.ReadWriteForTeam.All and AppCatalog.Read.All (application).
 */
export async function installMilesApp(
  graph: Graph,
  botAppId: string,
  groupIds: Record<string, string>,
): Promise<{ teamsAppId: string; version: string | null; installed: Record<string, 'installed' | 'already' | 'upgraded'> }> {
  assertGuid(botAppId, 'botAppId');
  for (const groupId of Object.values(groupIds)) assertGuid(groupId, 'groupId');
  const apps = (
    await graph.request<{ value: Array<{ id: string; distributionMethod: string; appDefinitions?: Array<{ version: string }> }> }>(
      'GET',
      `/appCatalogs/teamsApps?$filter=${encodeURIComponent(`externalId eq '${botAppId}'`)}&$expand=appDefinitions`,
    )
  ).body.value;
  const teamsApp = apps.find((a) => a.distributionMethod === 'organization') ?? apps[0];
  if (!teamsApp) throw new Error('Miles is not in the app catalog yet. Upload miles-teams-app.zip in the Teams admin center first.');
  const version = teamsApp.appDefinitions?.at(-1)?.version ?? null;
  const consentedPermissionSet = { resourceSpecificPermissions: MILES_RSC_PERMISSIONS };

  const installed: Record<string, 'installed' | 'already' | 'upgraded'> = {};
  for (const [projectId, groupId] of Object.entries(groupIds)) {
    const current = (
      await graph.request<{ value: Array<{ id: string; teamsAppDefinition?: { version?: string } }> }>(
        'GET',
        `/teams/${groupId}/installedApps?$expand=teamsAppDefinition&$filter=${encodeURIComponent(`teamsApp/id eq '${teamsApp.id}'`)}`,
      )
    ).body.value[0];
    if (!current) {
      await graph.request('POST', `/teams/${groupId}/installedApps`, {
        body: { 'teamsApp@odata.bind': `${GRAPH_BASE}/appCatalogs/teamsApps/${teamsApp.id}`, consentedPermissionSet },
      });
      installed[projectId] = 'installed';
    } else if (version && current.teamsAppDefinition?.version !== version) {
      await graph.request('POST', `/teams/${groupId}/installedApps/${encodeURIComponent(current.id)}/upgrade`, { body: { consentedPermissionSet } });
      installed[projectId] = 'upgraded';
    } else {
      installed[projectId] = 'already';
    }
  }
  return { teamsAppId: teamsApp.id, version, installed };
}

/** Escapes text for a Teams message body in HTML. */
const html = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Creates a new channel in a team and imports a synthetic discussion into it, posted as the demo users
 * with their original dates (Teams import, "migration mode"). This is how the demo channel gets messages
 * from Maya, Arjun and Lena without anyone signing in as them. Needs Teamwork.Migrate.All (application).
 * Pass channelId to finish an import into a channel created by an earlier, failed run.
 */
export async function importChannelDiscussion(
  graph: Graph,
  opts: { teamGroupId: string; channelName: string; channelId?: string; messages: ChannelMessage[]; userIds: Record<string, string> },
): Promise<{ channelId: string; imported: number }> {
  assertGuid(opts.teamGroupId, 'teamGroupId');
  const missing = [...new Set(opts.messages.map((m) => m.from))].filter((n) => !opts.userIds[n]);
  if (missing.length) throw new Error(`No Microsoft Entra ID for ${missing.join(', ')}. Run setup/tenant first.`);
  for (const id of Object.values(opts.userIds)) assertGuid(id, 'user ID');
  if (opts.channelId !== undefined && !/^19:[\w.@-]+$/.test(opts.channelId)) throw new Error('channelId is not a Teams channel ID.');
  const sorted = [...opts.messages].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const first = new Date(Date.parse(sorted[0]?.createdAt ?? new Date().toISOString()) - 3_600_000).toISOString();

  // Teams creates migration-mode channels only in teams that are themselves being imported; an existing
  // team gets an ordinary channel that is then switched into import mode.
  const channel = opts.channelId
    ? { id: opts.channelId }
    : (
        await graph.request<{ id: string }>('POST', `/teams/${opts.teamGroupId}/channels`, {
          body: { displayName: opts.channelName, description: 'Synthetic demo discussion for Miles decision capture.', membershipType: 'standard' },
        })
      ).body;
  const channelPath = `/teams/${opts.teamGroupId}/channels/${encodeURIComponent(channel.id)}`;
  try {
    await graph.request('POST', `${channelPath}/startMigration`, { body: { conversationCreationDateTime: first }, retryOn: [404], attempts: 8 });
  } catch (e) {
    // A rerun with channelId finds the channel already in import mode.
    if (!(opts.channelId && /already|migration/i.test(String(e)))) throw e;
  }
  const base = `${channelPath}/messages`;
  const newIds = new Map<string, string>();
  let imported = 0;
  for (const m of sorted) {
    const body = {
      createdDateTime: m.createdAt,
      from: { user: { id: opts.userIds[m.from], displayName: m.from, userIdentityType: 'aadUser' } },
      body: { contentType: 'html', content: `<p>${html(m.text)}</p>` },
    };
    const parent = m.replyTo ? newIds.get(m.replyTo) : undefined;
    if (m.replyTo && !parent) throw new Error(`Reply ${m.id} comes before its thread ${m.replyTo}.`);
    const created = (await graph.request<{ id: string }>('POST', parent ? `${base}/${parent}/replies` : base, { body, retryOn: [404], attempts: 8 })).body;
    newIds.set(m.id, created.id);
    imported++;
  }
  await graph.request('POST', `${channelPath}/completeMigration`, { retryOn: [404] });
  return { channelId: channel.id, imported };
}
