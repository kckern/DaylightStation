import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import yaml from 'js-yaml';
import { auditPaths, auditContent, isProbablyBinary, CONTENT_RULES } from '../../../tools/scripts/audit-public-tree.mjs';

describe('auditPaths', () => {
  it('flags internal docs folders, build junk and scratch files', () => {
    const v = auditPaths([
      '__docs/_wip/plans/x.md',
      '__docs/superpowers/specs/y.md',
      '__docs/_archive/z.md',
      '__docs/plans/p.md',
      '__docs/notes/n.txt',
      '_extensions/playback-hub/__pycache__/web.cpython-313.pyc',
      '_extensions/portal-keys/app/shell-api/bin/main/A.class',
      '_extensions/portal-keys/app/build/reports/problems/problems-report.html',
      'tools/cli/_tmp_plex_poll.mjs',
      '__app_modules/learning/piano/cli/_proto-graph.mjs',
      'tools/docker/nginx/logs.example.test.conf',
    ]);
    expect(v.map((x) => x.path).sort()).toHaveLength(11);
  });

  it('flags agent and session scratch directories at the repo root', () => {
    const v = auditPaths([
      '.superpowers/sdd/plan/report.md',
      '.claire/worktrees/x/a.mjs',
      '.playwright-mcp/shot.png',
      '_deleteme/old.mjs',
    ]);
    expect(v.map((x) => x.rule)).toEqual(['agent-scratch', 'agent-scratch', 'agent-scratch', 'agent-scratch']);
    expect(auditPaths(['__app_modules/x/superpowers/a.mjs', 'docs/_deleteme.md'])).toEqual([]);
  });

  it('does not flag public files that merely contain the same words', () => {
    expect(auditPaths([
      '__docs/reference/school/README.md',
      '__app_modules/money/finance/server/plans/BudgetPlan.mjs',
      'tools/scripts/audit-public-tree.mjs',
      '__docs/runbooks/dev-server.md',
    ])).toEqual([]);
  });
});

describe('auditContent', () => {
  it('flags private infrastructure markers inside its scope, with the line number', () => {
    const v = auditContent('tools/scripts/x.sh', 'echo ok\nssh 172.31.255.254 uptime\n');
    expect(v).toEqual([{ rule: 'lan-address', path: 'tools/scripts/x.sh', line: 2 }]);
  });

  it('flags host paths, personal domains and LAN addresses', () => {
    const text = '/media/kckern/Media\nhttps://logs.kckern.net\n10.0.0.92:2323\n192.168.1.4';
    const rules = auditContent('tools/docker/a.conf', text).map((x) => x.rule);
    expect(rules).toEqual(['host-path', 'personal-domain', 'lan-address', 'lan-address']);
  });

  it('applies lan-address to the whole tree, including 172.16/12, but not to tests', () => {
    expect(auditContent('__app_modules/x/cli/a.mjs', 'curl http://10.1.2.3:80\nhost: 172.30.40.53').map((x) => x.rule))
      .toEqual(['lan-address', 'lan-address']);
    expect(auditContent('__app_modules/x/a.test.mjs', 'curl http://10.1.2.3/')).toEqual([]);
    expect(auditContent('tests/unit/a.mjs', 'curl http://10.1.2.3/')).toEqual([]);
    expect(auditContent('x/src/test/java/FooTest.java', '"10.1.2.3"')).toEqual([]);
    expect(auditContent('x/a.mjs', "['172.16.0.0', 12]")).toEqual([]);
  });

  it('applies host-path to the whole tree', () => {
    expect(CONTENT_RULES.find((r) => r.id === 'host-path').scope).toEqual(['']);
  });

  it('applies private-host to the whole tree', () => {
    expect(CONTENT_RULES.find((r) => r.id === 'private-host').scope).toEqual(['']);
  });

  it('allows documentation-reserved example ranges', () => {
    expect(auditContent('tools/scripts/x.sh', 'curl http://192.0.2.10/\ncurl http://10.0.0.0/8')).toEqual([]);
  });

  it('exempts the audit script itself from content rules (it documents markers)', () => {
    expect(auditContent('tools/scripts/audit-public-tree.mjs', 'ssh 172.31.255.254')).toEqual([]);
  });
});

describe('isProbablyBinary', () => {
  it('knows ogg, flac, m4a, mov, bmp, ttc and sqlite by extension', () => {
    for (const ext of ['ogg', 'flac', 'm4a', 'mov', 'bmp', 'ttc', 'sqlite']) {
      expect(isProbablyBinary(`a.${ext}`, Buffer.from('plain text'))).toBe(true);
    }
  });
  it('skips by extension and by NUL byte', () => {
    expect(isProbablyBinary('a.png', Buffer.from('x'))).toBe(true);
    expect(isProbablyBinary('a.txt', Buffer.from([0x61, 0x00, 0x62]))).toBe(true);
    expect(isProbablyBinary('a.md', Buffer.from('hello'))).toBe(false);
  });
});

describe('audit CLI cwd', () => {
  it('audits the whole repo even when invoked from a subdirectory', async () => {
    const { spawnSync } = await import('node:child_process');
    const script = new URL('../../../tools/scripts/audit-public-tree.mjs', import.meta.url).pathname;
    const root = new URL('../../../', import.meta.url).pathname;
    const scanned = (cwd) => {
      const result = spawnSync('node', [script], { cwd, encoding: 'utf8' });
      expect(result.error).toBeUndefined();
      expect(result.status).toBeLessThanOrEqual(1);
      return result.stdout;
    };
    const fromRoot = scanned(root);
    expect(Number(/scanned (\d+) tracked files/.exec(fromRoot)?.[1])).toBeGreaterThan(1000);
    expect(scanned(root + 'tools/scripts')).toBe(fromRoot);
  });
});

import { auditAssets, matchesAllowlist, parseAllowlist, readTracked, LARGE_TEXT_BYTES } from '../../../tools/scripts/audit-public-tree.mjs';

describe('auditAssets (binary + large-text gate)', () => {
  const allow = parseAllowlist({
    keep: ['frontend/public/icon-192.png', 'frontend/public/fonts/surround/*.woff2'],
    largeText: ['package-lock.json'],
    pending: [{ path: 'frontend/public/webaudiofont/*.js', task: 'C3' }],
  });
  const bin = (path) => ({ path, binary: true, bytes: 10 });
  const txt = (path, bytes) => ({ path, binary: false, bytes });

  it('flags a binary that is on no list', () => {
    expect(auditAssets([bin('docs/new.png')], allow)).toEqual([{ rule: 'binary-not-allowlisted', path: 'docs/new.png' }]);
  });

  it('flags a text file of 100 KB or more that is on no list', () => {
    expect(LARGE_TEXT_BYTES).toBe(100 * 1024);
    expect(auditAssets([txt('a/big.json', LARGE_TEXT_BYTES)], allow))
      .toEqual([{ rule: 'large-text-not-allowlisted', path: 'a/big.json' }]);
    expect(auditAssets([txt('a/ok.json', LARGE_TEXT_BYTES - 1)], allow)).toEqual([]);
  });

  it('accepts exact paths and globs from keep, largeText and pending', () => {
    expect(auditAssets([
      bin('frontend/public/icon-192.png'),
      bin('frontend/public/fonts/surround/a.woff2'),
      txt('package-lock.json', 999999),
      txt('frontend/public/webaudiofont/0000_x.js', 999999),
    ], allow)).toEqual([]);
  });

  it('matches by path, never by extension: a new png elsewhere still fails', () => {
    expect(auditAssets([bin('frontend/public/other.png'), bin('frontend/public/fonts/surround/deep/a.woff2')], allow)).toHaveLength(2);
  });

  it('keeps a binary allowlisted only under largeText flagged (lists are kind-specific)', () => {
    expect(auditAssets([bin('package-lock.json')], allow)).toHaveLength(1);
  });

  it('supports ** across directories', () => {
    expect(matchesAllowlist('a/b/c/d.png', ['a/**'])).toBe(true);
    expect(matchesAllowlist('a/b.png', ['a/*.png'])).toBe(true);
    expect(matchesAllowlist('a/b/c.png', ['a/*.png'])).toBe(false);
  });

  it('rejects a malformed allowlist (pending without a task id)', () => {
    expect(() => parseAllowlist({ keep: [], largeText: [], pending: [{ path: 'x' }] })).toThrow(/task/);
  });
});

describe('gate closure', () => {
  it('the committed allowlist has an empty pending section', () => {
    const raw = yaml.load(readFileSync(new URL('../../../tools/scripts/public-tree-allowlist.yml', import.meta.url), 'utf8'));
    expect(parseAllowlist(raw).pendingEntries).toEqual([]);
  });

  it('reports an unreadable tracked file as a finding instead of skipping it', () => {
    const boom = () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); };
    expect(readTracked('missing', { lstat: boom })).toEqual({ finding: { rule: 'unreadable-tracked-file', path: 'missing' } });
    const link = { isSymbolicLink: () => true };
    expect(readTracked('dangling', { lstat: () => link, stat: boom })).toEqual({ finding: { rule: 'unreadable-tracked-file', path: 'dangling' } });
    expect(readTracked('dir-link', { lstat: () => link, stat: () => ({}) })).toEqual({ symlink: true });
    const file = { isSymbolicLink: () => false };
    expect(readTracked('ok', { lstat: () => file, read: () => Buffer.from('x') }).buf.toString()).toBe('x');
  });
});
