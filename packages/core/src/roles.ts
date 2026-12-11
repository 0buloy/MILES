import type { ProjectRole, ResolvedCaller, Role } from './types.js';

export class AccessDeniedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AccessDeniedError';
  }
}

const APPROVER_ROLES: readonly Role[] = ['pm', 'deputy'];

function rolesFor(caller: ResolvedCaller, projectId: string): ProjectRole[] {
  return caller.roles.filter((r) => r.projectId === projectId || r.projectId === '*');
}

/** Project IDs the caller may read. PMO ('*') reads every project. */
export function readableProjectIds(caller: ResolvedCaller, allProjectIds: string[]): string[] {
  if (caller.roles.some((r) => r.projectId === '*')) return [...allProjectIds];
  return [...new Set(caller.roles.map((r) => r.projectId))].filter((id) => allProjectIds.includes(id));
}

export function canRead(caller: ResolvedCaller, projectId: string): boolean {
  return rolesFor(caller, projectId).length > 0;
}

/** Only the project manager and deputy approve changes for their own project. PMO does not. */
export function canApprove(caller: ResolvedCaller, projectId: string): boolean {
  return caller.roles.some((r) => r.projectId === projectId && APPROVER_ROLES.includes(r.role));
}

export function canApproveLessons(caller: ResolvedCaller): boolean {
  return caller.roles.some((r) => r.role === 'pmo');
}

export function assertRead(caller: ResolvedCaller, projectId: string): void {
  if (!canRead(caller, projectId)) {
    throw new AccessDeniedError(`You are not a member of project ${projectId}.`);
  }
}

export function assertApprove(caller: ResolvedCaller, projectId: string): void {
  if (!canApprove(caller, projectId)) {
    throw new AccessDeniedError(`Only the project manager or deputy of ${projectId} can do this.`);
  }
}
