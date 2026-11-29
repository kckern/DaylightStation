// @vitest-environment node
import { describe, it } from 'vitest';
import assert from 'node:assert';
import { YamlSatelliteRegistry } from "../../../../../__app_modules/household/concierge/server/adapters/persistence/YamlSatelliteRegistry.mjs";

function makeFakeConfigService(yaml, secrets = {}) {
  return {
    reloadHouseholdAppConfig: () => yaml,
    getSecret: (key) => secrets[key] ?? null,
  };
}

describe('YamlSatelliteRegistry', () => {
  it('returns a Satellite for a valid token', async () => {
    const cfg = makeFakeConfigService(
      {
        satellites: [{
          id: 'kitchen',
          media_player_entity: 'media_player.kitchen',
          area: 'kitchen',
          allowed_skills: ['memory'],
          default_volume: 25,
          default_media_class: 'music',
          token_ref: 'ENV:DAYLIGHT_BRAIN_TOKEN_KITCHEN',
        }],
      },
      { DAYLIGHT_BRAIN_TOKEN_KITCHEN: 'kitchentok123' },
    );
    const registry = new YamlSatelliteRegistry({ configService: cfg, logger: console });
    await registry.load();
    const s = await registry.findByToken('kitchentok123');
    assert.strictEqual(s.id, 'kitchen');
    assert.strictEqual(s.mediaPlayerEntity, 'media_player.kitchen');
  });

  it('returns null for unknown token', async () => {
    const cfg = makeFakeConfigService({ satellites: [] });
    const registry = new YamlSatelliteRegistry({ configService: cfg, logger: console });
    await registry.load();
    const s = await registry.findByToken('unknown');
    assert.strictEqual(s, null);
  });

  it('skips satellite when token secret is missing', async () => {
    const cfg = makeFakeConfigService(
      {
        satellites: [{
          id: 'kitchen',
          media_player_entity: 'media_player.kitchen',
          area: 'kitchen',
          allowed_skills: ['memory'],
          token_ref: 'ENV:MISSING_TOKEN',
        }],
      },
      {},
    );
    const registry = new YamlSatelliteRegistry({ configService: cfg, logger: { warn: () => {}, info: () => {} } });
    await registry.load();
    const list = await registry.list();
    assert.strictEqual(list.length, 0);
  });

  it('resolves token from process.env when ENV: ref present', async () => {
    process.env.__BRAIN_TEST_ENV_TOKEN = 'envtok';
    try {
      const cfg = makeFakeConfigService(
        {
          satellites: [{
            id: 'a',
            media_player_entity: 'media_player.a',
            allowed_skills: ['memory'],
            token_ref: 'ENV:__BRAIN_TEST_ENV_TOKEN',
          }],
        },
        {}, // no secrets — env var should win
      );
      const registry = new YamlSatelliteRegistry({ configService: cfg, logger: console });
      await registry.load();
      const s = await registry.findByToken('envtok');
      assert.strictEqual(s?.id, 'a');
    } finally {
      delete process.env.__BRAIN_TEST_ENV_TOKEN;
    }
  });

  it('list returns a copy (defensive)', async () => {
    const cfg = makeFakeConfigService(
      {
        satellites: [{
          id: 'a',
          media_player_entity: 'media_player.a',
          allowed_skills: ['memory'],
          token_ref: 'ENV:T',
        }],
      },
      { T: 'tok' },
    );
    const registry = new YamlSatelliteRegistry({ configService: cfg, logger: console });
    await registry.load();
    const list = await registry.list();
    list.push('garbage');
    const list2 = await registry.list();
    assert.strictEqual(list2.length, 1);
  });
});

describe('YamlSatelliteRegistry — scope fields', () => {
  it('passes scopes_allowed and scopes_denied from YAML through to Satellite', async () => {
    const cfg = makeFakeConfigService(
      {
        satellites: [{
          id: 'office',
          media_player_entity: 'media_player.office',
          allowed_skills: ['memory'],
          scopes_allowed: ['memory:**', 'data:fitness:*'],
          scopes_denied: ['data:auth:*'],
          token_ref: 'ENV:T',
        }],
      },
      { T: 'tok' },
    );
    const registry = new YamlSatelliteRegistry({ configService: cfg, logger: console });
    await registry.load();
    const s = await registry.findByToken('tok');
    assert.deepStrictEqual([...s.scopes_allowed], ['memory:**', 'data:fitness:*']);
    assert.deepStrictEqual([...s.scopes_denied], ['data:auth:*']);
  });

  it('defaults scope fields to empty when YAML omits them', async () => {
    const cfg = makeFakeConfigService(
      {
        satellites: [{
          id: 'office', media_player_entity: 'media_player.office',
          allowed_skills: ['memory'], token_ref: 'ENV:T',
        }],
      },
      { T: 'tok' },
    );
    const registry = new YamlSatelliteRegistry({ configService: cfg, logger: console });
    await registry.load();
    const s = await registry.findByToken('tok');
    assert.strictEqual(s.scopes_allowed.length, 0);
    assert.strictEqual(s.scopes_denied.length, 0);
  });
});

describe('YamlSatelliteRegistry — media_policy', () => {
  it('passes media_policy from YAML through to Satellite', async () => {
    const cfg = makeFakeConfigService(
      {
        satellites: [{
          id: 'kids', media_player_entity: 'media_player.kids',
          allowed_skills: ['memory'], token_ref: 'ENV:T',
          media_policy: {
            auto_approved_libraries: [10, 11],
            label_gated: { libraries: [5], required_labels: ['family'] },
          },
        }],
      },
      { T: 'tok' },
    );
    const registry = new YamlSatelliteRegistry({ configService: cfg, logger: console });
    await registry.load();
    const s = await registry.findByToken('tok');
    assert.deepStrictEqual([...s.media_policy.auto_approved_libraries], [10, 11]);
    assert.deepStrictEqual([...s.media_policy.label_gated.required_labels], ['family']);
  });

  it('defaults media_policy to null when YAML omits it', async () => {
    const cfg = makeFakeConfigService(
      {
        satellites: [{
          id: 's', media_player_entity: 'media_player.s',
          allowed_skills: ['memory'], token_ref: 'ENV:T',
        }],
      },
      { T: 'tok' },
    );
    const registry = new YamlSatelliteRegistry({ configService: cfg, logger: console });
    await registry.load();
    const s = await registry.findByToken('tok');
    assert.strictEqual(s.media_policy, null);
  });
});
