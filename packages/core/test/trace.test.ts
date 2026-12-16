import { describe, expect, it } from 'vitest';
import { seedRecords } from '../src/seed.js';
import { summarizeTrace, walkLinks } from '../src/repo.js';
import { loadSeed, makeDeps, withUnicornRecords } from './helpers.js';

describe('impact trace', () => {
  it('finds the 3 tasks, 1 risk and 1 decision behind the single sign-on change (demo story)', async () => {
    const { repo } = makeDeps();
    const rows = await repo.traceImpact('PHX', 'REQ-PHX-04');
    const s = summarizeTrace(rows);
    expect(s.task.sort()).toEqual(['TSK-PHX-04', 'TSK-PHX-05', 'TSK-PHX-06']);
    expect(s.risk).toEqual(['RSK-PHX-01']);
    expect(s.decision).toEqual(['DEC-PHX-01']);
  });

  it('explains how each item was reached', async () => {
    const { repo } = makeDeps();
    const uat = (await repo.traceImpact('PHX', 'REQ-PHX-04')).find((r) => r.record.id === 'TSK-PHX-06');
    expect(uat).toMatchObject({ depth: 2, parentId: 'TSK-PHX-04', viaLink: 'blocks' });
  });

  it('respects the depth limit', async () => {
    const { repo } = makeDeps();
    const rows = await repo.traceImpact('PHX', 'REQ-PHX-04', 1);
    expect(rows.every((r) => r.depth === 1)).toBe(true);
    expect(rows.map((r) => r.record.id)).not.toContain('TSK-PHX-06');
  });

  it('never leaves the project, even when a link points elsewhere', () => {
    const seed = loadSeed();
    withUnicornRecords(seed);
    seed.links.push({ from: 'TSK-PHX-04', to: 'TSK-UNI-01', type: 'blocks' });
    const records = new Map(seedRecords(seed).map((r) => [r.id, r]));
    const ids = walkLinks('REQ-PHX-04', 'PHX', seed.links, records).map((r) => r.record.id);
    expect(ids).not.toContain('TSK-UNI-01');
  });

  it('terminates on cycles and lists each record once', () => {
    const seed = loadSeed();
    seed.links.push({ from: 'TSK-PHX-06', to: 'TSK-PHX-04', type: 'blocks' });
    const records = new Map(seedRecords(seed).map((r) => [r.id, r]));
    const ids = walkLinks('REQ-PHX-04', 'PHX', seed.links, records).map((r) => r.record.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
