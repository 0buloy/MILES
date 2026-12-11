import { describe, expect, it } from 'vitest';
import { canApprove, canApproveLessons, canRead, readableProjectIds } from '../src/roles.js';
import type { ResolvedCaller } from '../src/types.js';
import { loadSeed } from './helpers.js';

const seed = loadSeed();
const who = (userId: string): ResolvedCaller => ({
  user: seed.users.find((u) => u.id === userId)!,
  roles: seed.roles.filter((r) => r.userId === userId),
});

describe('roles', () => {
  it('lets the PM and deputy approve only their own projects', () => {
    expect(canApprove(who('U-MAYA'), 'PHX')).toBe(true);
    expect(canApprove(who('U-MAYA'), 'UNI')).toBe(true);
    expect(canApprove(who('U-LENA'), 'PHX')).toBe(true);
    expect(canApprove(who('U-LENA'), 'UNI')).toBe(false);
  });

  it('keeps team members read-only', () => {
    expect(canRead(who('U-ARJUN'), 'PHX')).toBe(true);
    expect(canApprove(who('U-ARJUN'), 'PHX')).toBe(false);
  });

  it('lets PMO read every project and approve lessons, but not changes', () => {
    expect(readableProjectIds(who('U-SAM'), ['PHX', 'UNI'])).toEqual(['PHX', 'UNI']);
    expect(canApprove(who('U-SAM'), 'PHX')).toBe(false);
    expect(canApproveLessons(who('U-SAM'))).toBe(true);
    expect(canApproveLessons(who('U-MAYA'))).toBe(false);
  });

  it('hides projects a person is not on', () => {
    expect(readableProjectIds(who('U-LENA'), ['PHX', 'UNI'])).toEqual(['PHX']);
    expect(canRead(who('U-LENA'), 'UNI')).toBe(false);
  });
});
