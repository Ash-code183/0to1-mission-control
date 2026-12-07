import { describe, it, expect } from 'vitest';
import { Store } from '../src/store.js'; import { can, visibleProjects } from '../src/authz.js';
const st = new Store(':memory:'); const OWNER = 1;
st.setRole(2, 'repo:/a', 'operator'); st.setRole(3, 'repo:/a', 'viewer'); st.setRole(4, '*', 'owner');
describe('can', () => {
  it('owner can do everything', () => { expect(can(st, OWNER, 1, 'manage', 'repo:/x')).toBe(true); expect(can(st, OWNER, 4, 'approve', 'agent:z')).toBe(true); });
  it('operator limited to project', () => { expect(can(st, OWNER, 2, 'approve', 'repo:/a')).toBe(true); expect(can(st, OWNER, 2, 'write', 'repo:/b')).toBe(false); expect(can(st, OWNER, 2, 'manage', 'repo:/a')).toBe(false); });
  it('viewer is read-only', () => { expect(can(st, OWNER, 3, 'read', 'repo:/a')).toBe(true); expect(can(st, OWNER, 3, 'approve', 'repo:/a')).toBe(false); expect(can(st, OWNER, 3, 'write', 'repo:/a')).toBe(false); });
  it('unknown user gets nothing', () => { expect(can(st, OWNER, 99, 'read', 'repo:/a')).toBe(false); });
});
describe('visibleProjects', () => {
  it('owner sees all; operator/viewer see their projects; unknown sees none', () => {
    expect(visibleProjects(st, OWNER, 1)).toBe('*');
    expect(visibleProjects(st, OWNER, 2)).toEqual(['repo:/a']);
    expect(visibleProjects(st, OWNER, 3)).toEqual(['repo:/a']);
    expect(visibleProjects(st, OWNER, 99)).toEqual([]);
  });
});
