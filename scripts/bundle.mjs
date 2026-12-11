// Bundles the bot and the Azure Functions app into self-contained folders under out/,
// ready to zip-deploy (no workspace links, no npm install on the server).
import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';

const common = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: true,
  // Some CommonJS dependencies call require(); give ESM bundles a require function.
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'warning',
  // Always bundle @miles/core from source, never a stale dist/ build.
  alias: { '@miles/core': './packages/core/src/index.ts' },
  // Optional peer dependencies of the Agents SDK, loaded only when OpenTelemetry is set up.
  external: ['@opentelemetry/api', '@opentelemetry/api-logs'],
};

rmSync('out/bot', { recursive: true, force: true });
rmSync('out/functions', { recursive: true, force: true });

// Bot → App Service (Linux, Node 22). Startup command: node index.mjs
await build({ ...common, entryPoints: ['apps/bot/src/index.ts'], outfile: 'out/bot/index.mjs' });
mkdirSync('out/bot/db/seed', { recursive: true });
cpSync('db/seed', 'out/bot/db/seed', { recursive: true });
cpSync('knowledge', 'out/bot/knowledge', { recursive: true });
writeFileSync('out/bot/package.json', JSON.stringify({ name: 'miles-bot', private: true, type: 'module', main: 'index.mjs', scripts: { start: 'node index.mjs' } }, null, 2));

// Tools → Azure Functions (Flex Consumption, Node 22).
await build({ ...common, entryPoints: ['apps/functions/src/index.ts'], outfile: 'out/functions/dist/index.mjs', external: [...common.external, '@azure/functions-core'] });
cpSync('apps/functions/host.json', 'out/functions/host.json');
cpSync('db', 'out/functions/db', { recursive: true });
cpSync('knowledge', 'out/functions/knowledge', { recursive: true });
writeFileSync('out/functions/package.json', JSON.stringify({ name: 'miles-tools', private: true, type: 'module', main: 'dist/index.mjs' }, null, 2));

console.log('Bundled out/bot and out/functions');
