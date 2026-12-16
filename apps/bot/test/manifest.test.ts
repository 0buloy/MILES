import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { Ajv } from 'ajv';
import addFormats from 'ajv-formats';
import { describe, expect, it } from 'vitest';

const root = (p: string) => fileURLToPath(new URL(`../../../${p}`, import.meta.url));
const require = createRequire(import.meta.url);

/** Builds the manifest the way scripts/make-app-package.sh does, with dummy IDs. */
function buildManifest(): Record<string, unknown> {
  const template = readFileSync(root('appPackage/manifest.template.json'), 'utf8');
  return JSON.parse(
    template.replaceAll('${BOT_APP_ID}', '00000000-0000-0000-0000-000000000001').replaceAll('${BOT_HOST}', 'miles-bot-test.azurewebsites.net'),
  );
}

describe('Teams app manifest', () => {
  const manifest = buildManifest();

  it('is valid against the Microsoft Teams schema it declares', () => {
    const version = String(manifest.manifestVersion);
    const schemaPath = require.resolve(`@microsoft/app-manifest/build/json-schemas/teams/v${version}/MicrosoftTeams.schema.json`);
    const schema = JSON.parse(readFileSync(schemaPath, 'utf8'));
    delete schema.$schema; // draft-07 meta-schema is Ajv's default
    const ajv = new Ajv({ strict: false, allErrors: true });
    addFormats.default(ajv);
    const validate = ajv.compile(schema);
    const ok = validate(manifest);
    expect(validate.errors ?? []).toEqual([]);
    expect(ok).toBe(true);
  });

  it('declares support for all channel types, as the Teams admin center requires', () => {
    expect(manifest.supportsChannelFeatures).toBe('tier1');
  });

  it('uses the bot ID as the app ID and the bot host as its only domain', () => {
    expect(manifest.id).toBe('00000000-0000-0000-0000-000000000001');
    expect((manifest.bots as Array<{ botId: string }>)[0]!.botId).toBe(manifest.id);
    expect(manifest.validDomains).toEqual(['miles-bot-test.azurewebsites.net']);
  });
});
