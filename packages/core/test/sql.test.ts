import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { splitBatches } from '../src/sqlRepo.js';

describe('SQL scripts', () => {
  it('splits on GO lines only', () => {
    expect(splitBatches('CREATE TABLE A (x int);\nGO\nCREATE VIEW V AS SELECT 1 AS GOAL;\n  go  \n')).toEqual([
      'CREATE TABLE A (x int);',
      'CREATE VIEW V AS SELECT 1 AS GOAL;',
    ]);
  });

  it('keeps db/seed.sql in step with the JSON seed (run `npm run seed:sql` after editing it)', () => {
    const generated = execFileSync('npx', ['tsx', 'scripts/seed-to-sql.ts'], { encoding: 'utf8' });
    expect(readFileSync('db/seed.sql', 'utf8')).toBe(generated);
  });

  it('has five view batches plus the tables in the schema', () => {
    expect(splitBatches(readFileSync('db/schema.sql', 'utf8'))).toHaveLength(6);
  });
});
