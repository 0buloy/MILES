/**
 * The bot code resolves @miles/core to packages/core/dist, so a live run tests the last build, not the
 * source. Refuse to run when any source file is newer than the build. Imported first by harness.mts.
 */
import { readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../packages/core/', import.meta.url));
const newest = (dir: string): number =>
  Math.max(0, ...readdirSync(dir, { withFileTypes: true }).map((e) => (e.isDirectory() ? newest(`${dir}/${e.name}`) : statSync(`${dir}/${e.name}`).mtimeMs)));
let built = 0;
try {
  built = statSync(`${root}dist/index.js`).mtimeMs;
} catch {}
if (newest(`${root}src`) > built) throw new Error('packages/core/dist is older than its source. Run "npm run build" first, so the live run tests the current code.');
