import type { Store } from './store.js';

export type Action = 'read' | 'write' | 'approve' | 'manage';

const ALLOWED: Record<string, Action[]> = {
  owner: ['read', 'write', 'approve', 'manage'],
  operator: ['read', 'write', 'approve'],
  viewer: ['read'],
};

export function can(store: Store, ownerId: number, userId: number, action: Action, project: string): boolean {
  if (userId === ownerId) return true;
  const roles = store.rolesOf(userId);
  if (roles.some(r => r.project === '*' && r.role === 'owner')) return true;
  if (action === 'manage') return false;
  const r = roles.find(x => x.project === project);
  return !!r && (ALLOWED[r.role] ?? []).includes(action);
}

export function visibleProjects(store: Store, ownerId: number, userId: number): '*' | string[] {
  if (userId === ownerId || store.rolesOf(userId).some(r => r.project === '*' && r.role === 'owner')) return '*';
  return store.rolesOf(userId).map(r => r.project);
}
