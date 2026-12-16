import sql from 'mssql';
import { allocateIds, MAX_TRACE_DEPTH, type MilesRepository } from './repo.js';
import type {
  ChangeRequest,
  KickoffDraft,
  KickoffResult,
  Lesson,
  Link,
  LinkType,
  MemoryRecord,
  NewRecord,
  Project,
  ProjectRole,
  RecordKind,
  TraceRow,
  User,
} from './types.js';

/**
 * The impact trace: walk outgoing links from a requirement, staying inside the project,
 * never revisiting a record on the same path, and keep each record at its shortest depth.
 */
export const TRACE_SQL = `
WITH walk AS (
  SELECT l.ToId AS Id, l.FromId AS ParentId, l.LinkType, 1 AS Depth,
         CAST(N'|' + l.FromId + N'|' + l.ToId + N'|' AS nvarchar(max)) AS PathIds
  FROM Link l JOIN Record r ON r.Id = l.ToId
  WHERE l.FromId = @start AND r.ProjectId = @projectId
  UNION ALL
  SELECT l.ToId, l.FromId, l.LinkType, w.Depth + 1, w.PathIds + l.ToId + N'|'
  FROM walk w
  JOIN Link l ON l.FromId = w.Id
  JOIN Record r ON r.Id = l.ToId
  WHERE w.Depth < @maxDepth AND r.ProjectId = @projectId
    AND CHARINDEX(N'|' + l.ToId + N'|', w.PathIds) = 0
),
ranked AS (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY Id ORDER BY Depth, ParentId) AS rn FROM walk
)
SELECT k.Id, k.ParentId, k.LinkType, k.Depth,
       r.Kind, r.ProjectId, r.Title, r.Detail, r.Source, r.Status, r.Severity, r.DecidedOn
FROM ranked k JOIN Record r ON r.Id = k.Id
WHERE k.rn = 1 AND k.Id <> @start
ORDER BY k.Depth, k.Id;`;

interface RecordRow {
  Id: string;
  Kind: RecordKind;
  ProjectId: string;
  Title: string;
  Detail: string | null;
  Source: string;
  Status: string | null;
  Severity: string | null;
  DecidedOn: Date | null;
  DueDate?: Date | null;
  PlannerTaskId?: string | null;
}

const toRecord = (r: RecordRow): MemoryRecord => ({
  id: r.Id,
  kind: r.Kind,
  projectId: r.ProjectId,
  title: r.Title,
  source: r.Source,
  ...(r.Detail ? { detail: r.Detail } : {}),
  ...(r.Status ? { status: r.Status } : {}),
  ...(r.Severity ? { severity: r.Severity } : {}),
  ...(r.DecidedOn ? { decidedOn: r.DecidedOn.toISOString().slice(0, 10) } : {}),
  ...(r.DueDate ? { dueDate: r.DueDate.toISOString().slice(0, 10) } : {}),
  ...(r.PlannerTaskId ? { plannerTaskId: r.PlannerTaskId } : {}),
});

interface KickoffRow {
  Id: string;
  Purpose?: KickoffDraft['purpose'] | null;
  ProjectId: string;
  Status: KickoffDraft['status'];
  ItemsJson: string;
  ProposedBy: string;
  DecidedBy: string | null;
  DecidedAt: Date | null;
  ResultJson: string | null;
  CreatedAt: Date;
}

const toKickoff = (r: KickoffRow): KickoffDraft => ({
  id: r.Id,
  purpose: r.Purpose ?? 'kickoff',
  projectId: r.ProjectId,
  status: r.Status,
  items: JSON.parse(r.ItemsJson) as KickoffDraft['items'],
  proposedBy: r.ProposedBy,
  decidedBy: r.DecidedBy,
  decidedAt: r.DecidedAt ? r.DecidedAt.toISOString() : null,
  result: r.ResultJson ? (JSON.parse(r.ResultJson) as KickoffResult) : null,
  createdAt: r.CreatedAt.toISOString(),
});

interface ChangeRow {
  Id: string;
  ProjectId: string;
  Title: string;
  SourceText: string;
  CandidateRequirementIds: string;
  RequirementId: string | null;
  Status: ChangeRequest['status'];
  ImpactJson: string | null;
  Explanation: string | null;
  ProposedBy: string;
  ConfirmedBy: string | null;
  DecidedBy: string | null;
  DecidedAt: Date | null;
  PlannerTaskId: string | null;
  CreatedAt: Date;
}

const toChange = (r: ChangeRow): ChangeRequest => ({
  id: r.Id,
  projectId: r.ProjectId,
  title: r.Title,
  sourceText: r.SourceText,
  candidateRequirementIds: JSON.parse(r.CandidateRequirementIds) as string[],
  requirementId: r.RequirementId,
  status: r.Status,
  impact: r.ImpactJson ? (JSON.parse(r.ImpactJson) as TraceRow[]) : null,
  explanation: r.Explanation,
  proposedBy: r.ProposedBy,
  confirmedBy: r.ConfirmedBy,
  decidedBy: r.DecidedBy,
  decidedAt: r.DecidedAt ? r.DecidedAt.toISOString() : null,
  plannerTaskId: r.PlannerTaskId,
  createdAt: r.CreatedAt.toISOString(),
});

/**
 * Azure SQL connection using Microsoft Entra authentication (the app's managed identity
 * in Azure, your `az login` locally). No SQL passwords.
 */
export function sqlConfig(server: string, database: string): sql.config {
  return {
    server,
    database,
    options: { encrypt: true },
    authentication: { type: 'azure-active-directory-default', options: {} },
  };
}

export class SqlRepository implements MilesRepository {
  private constructor(private readonly pool: sql.ConnectionPool) {}

  static async connect(config: sql.config): Promise<SqlRepository> {
    return new SqlRepository(await new sql.ConnectionPool(config).connect());
  }

  close(): Promise<void> {
    return this.pool.close();
  }

  private req(): sql.Request {
    return this.pool.request();
  }

  async findUserByAadObjectId(aadObjectId: string): Promise<User | null> {
    const r = await this.req().input('oid', sql.NVarChar(64), aadObjectId)
      .query<{ Id: string; DisplayName: string; Alias: string; AadObjectId: string }>('SELECT Id, DisplayName, Alias, AadObjectId FROM AppUser WHERE AadObjectId = @oid');
    const u = r.recordset[0];
    return u ? { id: u.Id, displayName: u.DisplayName, alias: u.Alias, aadObjectId: u.AadObjectId } : null;
  }

  async getRoles(userId: string): Promise<ProjectRole[]> {
    const r = await this.req().input('uid', sql.NVarChar(32), userId)
      .query<{ ProjectId: string; UserId: string; Role: ProjectRole['role'] }>('SELECT ProjectId, UserId, Role FROM ProjectRole WHERE UserId = @uid');
    return r.recordset.map((x) => ({ projectId: x.ProjectId, userId: x.UserId, role: x.Role }));
  }

  async listProjects(): Promise<Project[]> {
    const r = await this.req().query<{ Id: string; Name: string; Customer: string; Mailbox: string; GoLive: Date; GroupId: string | null; PlannerPlanId: string | null }>(
      'SELECT Id, Name, Customer, Mailbox, GoLive, GroupId, PlannerPlanId FROM Project ORDER BY Id',
    );
    return r.recordset.map((p) => ({
      id: p.Id, name: p.Name, customer: p.Customer, mailbox: p.Mailbox,
      goLive: p.GoLive.toISOString().slice(0, 10), groupId: p.GroupId, plannerPlanId: p.PlannerPlanId,
    }));
  }

  async getProject(projectId: string): Promise<Project | null> {
    return (await this.listProjects()).find((p) => p.id === projectId) ?? null;
  }

  async getRequirements(projectId: string): Promise<MemoryRecord[]> {
    return this.getRecords(projectId, 'requirement');
  }

  async getRecords(projectId: string, kind: Exclude<RecordKind, 'lesson'>): Promise<MemoryRecord[]> {
    const r = await this.req().input('pid', sql.NVarChar(32), projectId).input('kind', sql.NVarChar(16), kind)
      .query<RecordRow>('SELECT * FROM Record WHERE ProjectId = @pid AND Kind = @kind ORDER BY Id');
    return r.recordset.map(toRecord);
  }

  async getRecord(id: string): Promise<MemoryRecord | null> {
    const r = await this.req().input('id', sql.NVarChar(64), id).query<RecordRow>('SELECT * FROM Record WHERE Id = @id');
    return r.recordset[0] ? toRecord(r.recordset[0]) : null;
  }

  async getLinks(id: string): Promise<Link[]> {
    const r = await this.req().input('id', sql.NVarChar(64), id)
      .query<{ FromId: string; ToId: string; LinkType: Link['type'] }>('SELECT FromId, ToId, LinkType FROM Link WHERE FromId = @id OR ToId = @id ORDER BY LinkType, FromId, ToId');
    return r.recordset.map((l) => ({ from: l.FromId, to: l.ToId, type: l.LinkType }));
  }

  async traceImpact(projectId: string, requirementId: string, maxDepth = MAX_TRACE_DEPTH): Promise<TraceRow[]> {
    const r = await this.req()
      .input('start', sql.NVarChar(64), requirementId)
      .input('projectId', sql.NVarChar(32), projectId)
      .input('maxDepth', sql.Int, maxDepth)
      .query<RecordRow & { ParentId: string; LinkType: TraceRow['viaLink']; Depth: number }>(TRACE_SQL);
    return r.recordset.map((x) => ({ record: toRecord(x), depth: x.Depth, parentId: x.ParentId, viaLink: x.LinkType }));
  }

  async createChangeRequest(c: Omit<ChangeRequest, 'id' | 'createdAt'>): Promise<ChangeRequest> {
    const r = await this.req()
      .input('pid', sql.NVarChar(32), c.projectId)
      .input('title', sql.NVarChar(200), c.title)
      .input('src', sql.NVarChar(4000), c.sourceText)
      .input('cands', sql.NVarChar(400), JSON.stringify(c.candidateRequirementIds))
      .input('status', sql.NVarChar(16), c.status)
      .input('by', sql.NVarChar(32), c.proposedBy)
      .query<ChangeRow>(`
        DECLARE @id nvarchar(16) = N'CR-' + RIGHT(N'000' + CAST(NEXT VALUE FOR ChangeRequestSeq AS nvarchar(10)), 3);
        INSERT INTO ChangeRequest (Id, ProjectId, Title, SourceText, CandidateRequirementIds, Status, ProposedBy)
        OUTPUT inserted.*
        VALUES (@id, @pid, @title, @src, @cands, @status, @by);`);
    return toChange(r.recordset[0]!);
  }

  async getChangeRequest(id: string): Promise<ChangeRequest | null> {
    const r = await this.req().input('id', sql.NVarChar(16), id).query<ChangeRow>('SELECT * FROM ChangeRequest WHERE Id = @id');
    return r.recordset[0] ? toChange(r.recordset[0]) : null;
  }

  async updateChangeRequest(id: string, patch: Partial<ChangeRequest>): Promise<ChangeRequest> {
    const columns: Array<[keyof ChangeRequest, string, sql.ISqlType | (() => sql.ISqlType), unknown]> = [
      ['title', 'Title', sql.NVarChar(200), patch.title],
      ['requirementId', 'RequirementId', sql.NVarChar(64), patch.requirementId],
      ['status', 'Status', sql.NVarChar(16), patch.status],
      ['impact', 'ImpactJson', sql.NVarChar(sql.MAX), patch.impact === undefined ? undefined : JSON.stringify(patch.impact)],
      ['explanation', 'Explanation', sql.NVarChar(sql.MAX), patch.explanation],
      ['confirmedBy', 'ConfirmedBy', sql.NVarChar(32), patch.confirmedBy],
      ['decidedBy', 'DecidedBy', sql.NVarChar(32), patch.decidedBy],
      ['decidedAt', 'DecidedAt', sql.DateTime2, patch.decidedAt ? new Date(patch.decidedAt) : patch.decidedAt],
      ['plannerTaskId', 'PlannerTaskId', sql.NVarChar(64), patch.plannerTaskId],
    ];
    const request = this.req().input('id', sql.NVarChar(16), id);
    const sets: string[] = [];
    for (const [key, column, type, value] of columns) {
      if (!(key in patch)) continue;
      request.input(column, type, value ?? null);
      sets.push(`${column} = @${column}`);
    }
    if (sets.length === 0) {
      const current = await this.getChangeRequest(id);
      if (!current) throw new Error(`Change request ${id} not found.`);
      return current;
    }
    const r = await request.query<ChangeRow>(`UPDATE ChangeRequest SET ${sets.join(', ')} OUTPUT inserted.* WHERE Id = @id`);
    if (!r.recordset[0]) throw new Error(`Change request ${id} not found.`);
    return toChange(r.recordset[0]);
  }

  async getLessons(): Promise<Lesson[]> {
    const r = await this.req().query<{ Id: string; ProjectId: string; Title: string; Detail: string | null; Product: string | null; Phase: string | null; IssueType: string | null; Source: string }>(
      "SELECT Id, ProjectId, Title, Detail, Product, Phase, IssueType, Source FROM Record WHERE Kind = 'lesson' AND Status = 'approved' ORDER BY Id",
    );
    return r.recordset.map((l) => ({
      id: l.Id, projectId: l.ProjectId, title: l.Title, detail: l.Detail ?? '', product: l.Product ?? '', phase: l.Phase ?? '', issueType: l.IssueType ?? '', source: l.Source,
    }));
  }

  async createKickoffDraft(d: Omit<KickoffDraft, 'id' | 'createdAt'>): Promise<KickoffDraft> {
    const r = await this.req()
      .input('pid', sql.NVarChar(32), d.projectId)
      .input('status', sql.NVarChar(16), d.status)
      .input('items', sql.NVarChar(sql.MAX), JSON.stringify(d.items))
      .input('by', sql.NVarChar(32), d.proposedBy)
      .input('purpose', sql.NVarChar(16), d.purpose)
      .input('prefix', sql.NVarChar(4), d.purpose === 'decisions' ? 'DC-' : 'KO-')
      .query<KickoffRow>(`
        DECLARE @id nvarchar(16) = @prefix + RIGHT(N'000' + CAST(NEXT VALUE FOR KickoffDraftSeq AS nvarchar(10)), 3);
        INSERT INTO KickoffDraft (Id, Purpose, ProjectId, Status, ItemsJson, ProposedBy)
        OUTPUT inserted.*
        VALUES (@id, @purpose, @pid, @status, @items, @by);`);
    return toKickoff(r.recordset[0]!);
  }

  async getKickoffDraft(id: string): Promise<KickoffDraft | null> {
    const r = await this.req().input('id', sql.NVarChar(16), id).query<KickoffRow>('SELECT * FROM KickoffDraft WHERE Id = @id');
    return r.recordset[0] ? toKickoff(r.recordset[0]) : null;
  }

  async updateKickoffDraft(id: string, patch: Partial<Pick<KickoffDraft, 'status' | 'decidedBy' | 'decidedAt' | 'result'>>): Promise<KickoffDraft> {
    const columns: Array<[keyof typeof patch, string, sql.ISqlType | (() => sql.ISqlType), unknown]> = [
      ['status', 'Status', sql.NVarChar(16), patch.status],
      ['decidedBy', 'DecidedBy', sql.NVarChar(32), patch.decidedBy],
      ['decidedAt', 'DecidedAt', sql.DateTime2, patch.decidedAt ? new Date(patch.decidedAt) : patch.decidedAt],
      ['result', 'ResultJson', sql.NVarChar(sql.MAX), patch.result === undefined || patch.result === null ? patch.result : JSON.stringify(patch.result)],
    ];
    const request = this.req().input('id', sql.NVarChar(16), id);
    const sets: string[] = [];
    for (const [key, column, type, value] of columns) {
      if (!(key in patch)) continue;
      request.input(column, type, value ?? null);
      sets.push(`${column} = @${column}`);
    }
    if (sets.length === 0) {
      const current = await this.getKickoffDraft(id);
      if (!current) throw new Error(`Kickoff ${id} not found.`);
      return current;
    }
    const r = await request.query<KickoffRow>(`UPDATE KickoffDraft SET ${sets.join(', ')} OUTPUT inserted.* WHERE Id = @id`);
    if (!r.recordset[0]) throw new Error(`Kickoff ${id} not found.`);
    return toKickoff(r.recordset[0]);
  }

  async createRecords(projectId: string, records: NewRecord[], links: Array<{ from: string; to: string; type: LinkType }>): Promise<Record<string, string>> {
    const tx = new sql.Transaction(this.pool);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      // Lock the project's records so two approvals cannot take the same IDs.
      const existing = await new sql.Request(tx).input('pid', sql.NVarChar(32), projectId)
        .query<{ Id: string }>('SELECT Id FROM Record WITH (UPDLOCK, HOLDLOCK) WHERE ProjectId = @pid');
      const ids = allocateIds(projectId, records, existing.recordset.map((x) => x.Id));
      for (const r of records) {
        await new sql.Request(tx)
          .input('id', sql.NVarChar(64), ids[r.ref])
          .input('kind', sql.NVarChar(16), r.kind)
          .input('pid', sql.NVarChar(32), projectId)
          .input('title', sql.NVarChar(400), r.title)
          .input('detail', sql.NVarChar(sql.MAX), r.detail ?? null)
          .input('source', sql.NVarChar(400), r.source)
          .input('status', sql.NVarChar(32), r.status ?? null)
          .input('severity', sql.NVarChar(16), r.severity ?? null)
          .input('due', sql.Date, r.dueDate ? new Date(`${r.dueDate}T00:00:00Z`) : null)
          .input('decided', sql.Date, r.decidedOn ? new Date(`${r.decidedOn}T00:00:00Z`) : null)
          .query(
            'INSERT INTO Record (Id, Kind, ProjectId, Title, Detail, Source, Status, Severity, DueDate, DecidedOn) VALUES (@id, @kind, @pid, @title, @detail, @source, @status, @severity, @due, @decided)',
          );
      }
      for (const l of links) {
        await new sql.Request(tx)
          .input('f', sql.NVarChar(64), ids[l.from] ?? l.from)
          .input('t', sql.NVarChar(64), ids[l.to] ?? l.to)
          .input('type', sql.NVarChar(32), l.type)
          .query('INSERT INTO Link (FromId, ToId, LinkType) VALUES (@f, @t, @type)');
      }
      await tx.commit();
      return ids;
    } catch (err) {
      await tx.rollback();
      throw err;
    }
  }

  async setPlannerTaskId(recordId: string, plannerTaskId: string): Promise<void> {
    await this.req().input('id', sql.NVarChar(64), recordId).input('t', sql.NVarChar(64), plannerTaskId)
      .query('UPDATE Record SET PlannerTaskId = @t WHERE Id = @id');
  }

  async resetProject(projectId: string): Promise<{ records: number; plannerTaskIds: string[] }> {
    const tx = new sql.Transaction(this.pool);
    await tx.begin();
    try {
      const q = () => new sql.Request(tx).input('pid', sql.NVarChar(32), projectId);
      const planner = await q().query<{ PlannerTaskId: string }>(
        "SELECT PlannerTaskId FROM Record WHERE ProjectId = @pid AND Kind <> 'lesson' AND PlannerTaskId IS NOT NULL",
      );
      const scope = "SELECT Id FROM Record WHERE ProjectId = @pid AND Kind <> 'lesson'";
      await q().query(`DELETE FROM Link WHERE FromId IN (${scope}) OR ToId IN (${scope})`);
      await q().query('DELETE FROM ChangeRequest WHERE ProjectId = @pid');
      await q().query('DELETE FROM KickoffDraft WHERE ProjectId = @pid');
      const deleted = await q().query("DELETE FROM Record WHERE ProjectId = @pid AND Kind <> 'lesson'");
      await tx.commit();
      return { records: deleted.rowsAffected[0] ?? 0, plannerTaskIds: planner.recordset.map((x) => x.PlannerTaskId) };
    } catch (err) {
      await tx.rollback();
      throw err;
    }
  }
}

/** Splits a T-SQL script on `GO` lines, as sqlcmd does. */
export function splitBatches(script: string): string[] {
  return script.split(/^\s*GO\s*$/im).map((b) => b.trim()).filter(Boolean);
}

/** A run-once schema change from db/migrations/, applied in file-name order. */
export interface Migration {
  id: string;
  sql: string;
}

/**
 * Creates the schema if it is missing, loads the seed if the database is empty, then applies
 * every migration not yet recorded in SchemaMigration (each in its own transaction).
 * Safe to run more than once. Returns what it did.
 */
export async function migrateDatabase(
  config: sql.config,
  schemaSql: string,
  seedSql: string,
  migrations: Migration[] = [],
): Promise<{ schema: boolean; seed: boolean; migrations: string[] }> {
  const pool = await new sql.ConnectionPool(config).connect();
  const inTransaction = async (batches: string[], after?: (tx: sql.Transaction) => Promise<unknown>) => {
    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      for (const batch of batches) await new sql.Request(tx).batch(batch);
      if (after) await after(tx);
      await tx.commit();
    } catch (err) {
      await tx.rollback();
      throw err;
    }
  };
  try {
    const exists = (await pool.request().query<{ id: number | null }>("SELECT OBJECT_ID(N'dbo.Project') AS id")).recordset[0]?.id;
    if (!exists) for (const batch of splitBatches(schemaSql)) await pool.request().batch(batch);
    const count = (await pool.request().query<{ n: number }>('SELECT COUNT(*) AS n FROM Project')).recordset[0]?.n ?? 0;
    if (count === 0) await inTransaction(splitBatches(seedSql));

    await pool.request().batch(
      "IF OBJECT_ID(N'dbo.SchemaMigration') IS NULL CREATE TABLE SchemaMigration (Id nvarchar(100) NOT NULL PRIMARY KEY, AppliedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME());",
    );
    const done = new Set((await pool.request().query<{ Id: string }>('SELECT Id FROM SchemaMigration')).recordset.map((r) => r.Id));
    const applied: string[] = [];
    for (const m of [...migrations].sort((a, b) => a.id.localeCompare(b.id))) {
      if (done.has(m.id)) continue;
      await inTransaction(splitBatches(m.sql), (tx) =>
        new sql.Request(tx).input('id', sql.NVarChar(100), m.id).query('INSERT INTO SchemaMigration (Id) VALUES (@id)'),
      );
      applied.push(m.id);
    }
    return { schema: !exists, seed: count === 0, migrations: applied };
  } finally {
    await pool.close();
  }
}

/** Links demo users to their Microsoft Entra object IDs and projects to their Microsoft 365 group and Planner plan. */
export async function applySetup(
  config: sql.config,
  setup: { identities?: Record<string, string>; projects?: Record<string, { groupId?: string; plannerPlanId?: string }> },
): Promise<{ users: number; projects: number }> {
  const pool = await new sql.ConnectionPool(config).connect();
  try {
    let users = 0;
    let projects = 0;
    for (const [alias, oid] of Object.entries(setup.identities ?? {})) {
      const r = await pool.request().input('alias', sql.NVarChar(64), alias).input('oid', sql.NVarChar(64), oid)
        .query('UPDATE AppUser SET AadObjectId = @oid WHERE Alias = @alias');
      users += r.rowsAffected[0] ?? 0;
    }
    for (const [id, p] of Object.entries(setup.projects ?? {})) {
      const r = await pool.request().input('id', sql.NVarChar(32), id)
        .input('g', sql.NVarChar(64), p.groupId ?? null).input('pl', sql.NVarChar(64), p.plannerPlanId ?? null)
        .query('UPDATE Project SET GroupId = COALESCE(@g, GroupId), PlannerPlanId = COALESCE(@pl, PlannerPlanId) WHERE Id = @id');
      projects += r.rowsAffected[0] ?? 0;
    }
    return { users, projects };
  } finally {
    await pool.close();
  }
}

/** Records demo tenant IDs in Azure SQL as soon as tenant setup learns them. */
export class SqlSetupStore {
  constructor(private readonly config: sql.config) {}

  /** Demo users' display names → Microsoft Entra object IDs, for users already linked. */
  async loadIdentities(): Promise<Record<string, string>> {
    const pool = await new sql.ConnectionPool(this.config).connect();
    try {
      const r = await pool.request().query<{ DisplayName: string; AadObjectId: string }>('SELECT DisplayName, AadObjectId FROM AppUser WHERE AadObjectId IS NOT NULL');
      return Object.fromEntries(r.recordset.map((u) => [u.DisplayName, u.AadObjectId]));
    } finally {
      await pool.close();
    }
  }

  async loadProjects(): Promise<Record<string, { groupId: string | null; plannerPlanId: string | null }>> {
    const pool = await new sql.ConnectionPool(this.config).connect();
    try {
      const r = await pool.request().query<{ Id: string; GroupId: string | null; PlannerPlanId: string | null }>(
        'SELECT Id, GroupId, PlannerPlanId FROM Project',
      );
      return Object.fromEntries(r.recordset.map((p) => [p.Id, { groupId: p.GroupId, plannerPlanId: p.PlannerPlanId }]));
    } finally {
      await pool.close();
    }
  }

  async saveIdentity(alias: string, objectId: string): Promise<void> {
    await applySetup(this.config, { identities: { [alias]: objectId } });
  }

  async saveProject(projectId: string, state: { groupId?: string | null; plannerPlanId?: string | null }): Promise<void> {
    await applySetup(this.config, {
      projects: { [projectId]: { groupId: state.groupId ?? undefined, plannerPlanId: state.plannerPlanId ?? undefined } },
    });
  }
}
