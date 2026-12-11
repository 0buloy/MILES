import type { TokenCredential } from '@azure/identity';

export interface NewPlannerTask {
  planId: string;
  title: string;
  notes: string;
}

/** Writes to Microsoft Planner. Called only after a recorded approval. */
export interface PlannerClient {
  createTask(task: NewPlannerTask): Promise<{ id: string }>;
}

const GRAPH = 'https://graph.microsoft.com/v1.0';

/** Microsoft Graph with the Miles app identity (application permission Tasks.ReadWrite.All). */
export class GraphPlannerClient implements PlannerClient {
  constructor(private readonly credential: TokenCredential) {}

  private async request(method: string, path: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
    const token = await this.credential.getToken('https://graph.microsoft.com/.default');
    if (!token) throw new Error('Could not get a Microsoft Graph token.');
    const res = await fetch(`${GRAPH}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token.token}`, 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`Microsoft Graph ${method} ${path} failed: ${res.status} ${await res.text()}`);
    return res;
  }

  async createTask(task: NewPlannerTask): Promise<{ id: string }> {
    const created = (await (await this.request('POST', '/planner/tasks', { planId: task.planId, title: task.title })).json()) as { id: string };
    // Notes live on the task details object, which needs its ETag to update.
    const details = await this.request('GET', `/planner/tasks/${created.id}/details`, undefined);
    const etag = details.headers.get('ETag') ?? ((await details.json()) as { '@odata.etag': string })['@odata.etag'];
    await this.request('PATCH', `/planner/tasks/${created.id}/details`, { description: task.notes }, { 'If-Match': etag });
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
