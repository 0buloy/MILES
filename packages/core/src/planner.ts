import type { TokenCredential } from '@azure/identity';
import { assertGuid, type Graph, GRAPH_BASE, GraphClient, GraphError } from './graph.js';

export interface NewPlannerTask {
  planId: string;
  title: string;
  notes: string;
  /** YYYY-MM-DD; shown as the task's due date. */
  dueDate?: string;
}

/** Writes to Microsoft Planner. Called only after a recorded approval. */
export interface PlannerClient {
  createTask(task: NewPlannerTask): Promise<{ id: string }>;
  /** Deletes a task Miles created. Used only by the admin demo reset. */
  deleteTask(id: string): Promise<void>;
  /** Adds a paragraph to the end of a task's notes, e.g. a decision that now explains it. */
  appendNotes(id: string, text: string): Promise<void>;
}

/** Microsoft Graph with the Miles app identity (application permission Tasks.ReadWrite.All). */
export class GraphPlannerClient implements PlannerClient {
  private readonly graph: Graph;

  constructor(credentialOrGraph: TokenCredential | Graph) {
    this.graph = 'request' in credentialOrGraph ? credentialOrGraph : new GraphClient(credentialOrGraph);
  }

  /** The first Planner plan owned by a Microsoft 365 group, or null. Used during setup. */
  async findPlanForGroup(groupId: string): Promise<string | null> {
    assertGuid(groupId, 'groupId');
    const res = await this.graph.request<{ value: Array<{ id: string }> }>('GET', `/groups/${groupId}/planner/plans`, { retryOn: [403, 404] });
    return res.body.value[0]?.id ?? null;
  }

  /** Creates a plan owned by a group. A new group can take minutes to reach Planner, so 403/404 are retried. */
  async createPlanForGroup(groupId: string, title: string): Promise<string> {
    assertGuid(groupId, 'groupId');
    const res = await this.graph.request<{ id: string }>('POST', '/planner/plans', {
      body: { container: { url: `${GRAPH_BASE}/groups/${groupId}` }, title },
      retryOn: [403, 404],
      attempts: 8,
    });
    return res.body.id;
  }

  async createTask(task: NewPlannerTask): Promise<{ id: string }> {
    const body = { planId: task.planId, title: task.title.slice(0, 255), ...(task.dueDate ? { dueDateTime: `${task.dueDate}T17:00:00Z` } : {}) };
    const created = (await this.graph.request<{ id: string }>('POST', '/planner/tasks', { body })).body;
    // Notes live on the task details object, which needs its ETag to update.
    const details = await this.graph.request<{ '@odata.etag': string }>('GET', `/planner/tasks/${created.id}/details`, { retryOn: [404] });
    const etag = details.headers.get('ETag') ?? details.body['@odata.etag'];
    await this.graph.request('PATCH', `/planner/tasks/${created.id}/details`, { body: { description: task.notes }, headers: { 'If-Match': etag } });
    return { id: created.id };
  }

  async appendNotes(id: string, text: string): Promise<void> {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error('Invalid Planner task ID.');
    const details = await this.graph.request<{ '@odata.etag': string; description?: string | null }>('GET', `/planner/tasks/${id}/details`);
    const etag = details.headers.get('ETag') ?? details.body['@odata.etag'];
    const current = details.body.description ?? '';
    await this.graph.request('PATCH', `/planner/tasks/${id}/details`, {
      body: { description: current ? `${current}\n\n${text}` : text },
      headers: { 'If-Match': etag },
    });
  }

  async deleteTask(id: string): Promise<void> {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error('Invalid Planner task ID.');
    try {
      const current = await this.graph.request<{ '@odata.etag': string }>('GET', `/planner/tasks/${id}`);
      const etag = current.headers.get('ETag') ?? current.body['@odata.etag'];
      await this.graph.request('DELETE', `/planner/tasks/${id}`, { headers: { 'If-Match': etag } });
    } catch (err) {
      // A task that is already gone counts as deleted.
      if (!(err instanceof GraphError && err.status === 404)) throw err;
    }
  }
}

/** Records tasks instead of calling Microsoft Graph. For tests and local development. */
export class FakePlannerClient implements PlannerClient {
  readonly created: Array<NewPlannerTask & { id: string }> = [];

  async createTask(task: NewPlannerTask): Promise<{ id: string }> {
    const id = `fake-planner-task-${this.created.length + 1}`;
    this.created.push({ ...task, id });
    return { id };
  }

  readonly deleted: string[] = [];
  readonly appended: Array<{ id: string; text: string }> = [];

  async appendNotes(id: string, text: string): Promise<void> {
    this.appended.push({ id, text });
  }

  async deleteTask(id: string): Promise<void> {
    this.deleted.push(id);
  }
}
