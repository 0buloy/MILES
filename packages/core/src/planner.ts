import type { TokenCredential } from '@azure/identity';
import { assertGuid, type Graph, GRAPH_BASE, GraphClient } from './graph.js';

export interface NewPlannerTask {
  planId: string;
  title: string;
  notes: string;
}

/** Writes to Microsoft Planner. Called only after a recorded approval. */
export interface PlannerClient {
  createTask(task: NewPlannerTask): Promise<{ id: string }>;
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
    const created = (await this.graph.request<{ id: string }>('POST', '/planner/tasks', { body: { planId: task.planId, title: task.title } })).body;
    // Notes live on the task details object, which needs its ETag to update.
    const details = await this.graph.request<{ '@odata.etag': string }>('GET', `/planner/tasks/${created.id}/details`, { retryOn: [404] });
    const etag = details.headers.get('ETag') ?? details.body['@odata.etag'];
    await this.graph.request('PATCH', `/planner/tasks/${created.id}/details`, { body: { description: task.notes }, headers: { 'If-Match': etag } });
    return { id: created.id };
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
}
