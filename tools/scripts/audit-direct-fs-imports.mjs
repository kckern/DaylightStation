#!/usr/bin/env node

import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync, lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from '@babel/parser';
import traverseModule from '@babel/traverse';
import { DESTINATION_ROOTS, isDestinationServerFile } from './audit-server-layout.mjs';

const traverse = typeof traverseModule === 'function' ? traverseModule : traverseModule.default;
const FS_MODULES = new Set(['fs', 'fs/promises', 'node:fs', 'node:fs/promises']);
const SOURCE_ROOTS = ['__backend/src/', '__backend/config/', ...DESTINATION_ROOTS];
const RUNTIME_ENTRYPOINTS = new Set(['__backend/index.js']);

// The only modules that may import node:fs. FileIO.mjs is the gateway; the rest
// hold a file handle or stream that a request/response helper cannot express.
// Adding to this list needs the same review as adding a new gateway method.
const ALLOWED_FS_MODULES = new Map([
  ['__backend/src/0_system/utils/FileIO.mjs', 'the filesystem gateway'],
  ['__backend/src/0_system/utils/exclusiveFileLock.mjs', 'O_NONBLOCK lock-file handle'],
  ['__backend/src/0_system/http/streamFile.mjs', 'ranged read streams for HTTP responses'],
  ['__backend/src/0_system/logging/transports/file.mjs', 'log transport: append stream + rotation'],
  ['__backend/src/0_system/logging/transports/sessionFile.mjs', 'log transport: per-session descriptors'],
  ['__backend/src/0_system/logging/transports/sessionEventsFile.mjs', 'log transport: per-session descriptors'],
]);

// CLIs that operate on the live data tree are held to the same rule as the
// server. The ones that predate the gate are frozen in a baseline: a file listed
// there may keep its import, nothing new may join it, and a listed file that no
// longer imports fs must be removed from the list (the ratchet only tightens).
const CLI_BASELINE_FILE = 'tools/scripts/audit-direct-fs-cli-baseline.json';
const CLI_FILE = /^(__app_modules|__capabilities)\/(?:[^/]+\/)?[^/]+\/cli\//;
export function loadCliBaseline() {
  try { return new Set(JSON.parse(readFileSync(CLI_BASELINE_FILE, 'utf8')).files); }
  catch (error) { if (error?.code === 'ENOENT') return new Set(); throw error; }
}
const cliBaseline = loadCliBaseline();
export function isCliFile(file) { return CLI_FILE.test(file); }

function isTestFile(file) {
  return /(^|\/)(__tests__|test|tests|fixtures)(\/|$)/.test(file) ||
    /\.(test|spec)\.(mjs|js|cjs)$/.test(file);
}

function isScannedRuntimeFile(file) {
  const isRuntimeSource = ['__backend/src/', '__backend/config/'].some((root) => file.startsWith(root)) ||
    isDestinationServerFile(file) ||
    isCliFile(file) ||
    RUNTIME_ENTRYPOINTS.has(file);
  return isRuntimeSource && /\.(mjs|js|cjs)$/.test(file) &&
    !isTestFile(file) && !ALLOWED_FS_MODULES.has(file);
}

export function scanDirectFsImports(file, source, { baseline = cliBaseline } = {}) {
  if (!isScannedRuntimeFile(file)) return [];
  if (isCliFile(file) && baseline.has(file)) return [];
  // Preserve the AST-based verdict for candidate files, while avoiding a
  // costly parse of every unrelated staged module in a large remediation.
  // Every forbidden static specifier contains this literal fragment.
  if (!/(?:node:)?fs(?:\/promises)?/.test(source)) return [];

  const findings = [];
  const ast = parse(source, {
    sourceType: 'unambiguous',
    plugins: ['dynamicImport', 'importAttributes', 'topLevelAwait'],
  });
  const add = (node, specifier) => {
    if (!FS_MODULES.has(specifier)) return;
    findings.push({ file, line: node.loc?.start?.line ?? 1, specifier });
  };
  const staticSpecifier = (node) => {
    if (node?.type === 'StringLiteral') return node.value;
    if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) {
      return node.quasis[0]?.value?.cooked;
    }
    return null;
  };

  traverse(ast, {
    ImportDeclaration(path) { add(path.node, path.node.source.value); },
    ExportNamedDeclaration(path) { if (path.node.source) add(path.node, path.node.source.value); },
    ExportAllDeclaration(path) { add(path.node, path.node.source.value); },
    ImportExpression(path) {
      add(path.node, staticSpecifier(path.node.source));
    },
    CallExpression(path) {
      const { callee, arguments: args } = path.node;
      const isImport = callee.type === 'Import';
      const isRequire = callee.type === 'Identifier' && callee.name === 'require';
      const isModuleRequire = callee.type === 'MemberExpression'
        && !callee.computed
        && callee.property?.type === 'Identifier'
        && callee.property.name === 'require';
      if (isImport || isRequire || isModuleRequire) {
        add(path.node, staticSpecifier(args[0]));
      }
    },
  });

  return findings;
}

// A gate that crashes on a race is a gate people learn to re-run rather than
// trust. Listing a tree and then stat/reading it is inherently racy: a file can
// vanish between the two, which happens for real when a commit runs while
// something else is writing (a test harness cleaning up its own temp probes did
// exactly this). ENOENT is the one error that is safe to swallow here, because
// a file that no longer exists cannot contain a forbidden import. Every other
// error — EACCES above all — still throws, since "I could not read it" is not
// "it is clean".
function ignoreMissing(fn, fallback) {
  try {
    return fn();
  } catch (err) {
    if (err?.code === 'ENOENT') return fallback;
    throw err;
  }
}

function walk(dir, files = []) {
  for (const entry of ignoreMissing(() => readdirSync(dir), [])) {
    if (entry === 'node_modules') continue;
    const file = join(dir, entry);
    const stat = ignoreMissing(() => lstatSync(file), null);
    if (stat === null || stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) walk(file, files);
    else if (isScannedRuntimeFile(file)) files.push(file);
  }
  return files;
}

function stagedFiles() {
  const output = execFileSync('git', [
    'diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z', '--',
    ...SOURCE_ROOTS, ...RUNTIME_ENTRYPOINTS,
  ], { encoding: 'utf8' });
  return output.split('\0').filter(isScannedRuntimeFile);
}

function stagedSources(files) {
  if (files.length === 0) return [];
  const result = spawnSync('git', ['cat-file', '--batch'], {
    input: `${files.map((file) => `:${file}`).join('\n')}\n`,
    encoding: null,
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.status !== 0 || result.error) {
    throw result.error || new Error(result.stderr?.toString('utf8') || 'Unable to read staged files');
  }
  const output = result.stdout;
  let offset = 0;
  return files.map((file) => {
    const headerEnd = output.indexOf(0x0A, offset);
    if (headerEnd < 0) throw new Error(`Invalid Git object header for ${file}`);
    const header = output.subarray(offset, headerEnd).toString('utf8');
    const size = Number(header.split(' ')[2]);
    if (!Number.isInteger(size) || size < 0) throw new Error(`Unable to read staged ${file}: ${header}`);
    const start = headerEnd + 1;
    const end = start + size;
    const source = output.subarray(start, end).toString('utf8');
    offset = end + 1; // cat-file writes one newline after every object body.
    return source;
  });
}

const stagedFilesArgument = process.argv.find((argument) => argument.startsWith('--staged-files='));

function run({ staged = false, files: suppliedFiles = null, quiet = false } = {}) {
  const files = suppliedFiles ?? (staged
    ? stagedFiles()
    : [
        ...SOURCE_ROOTS.flatMap((root) => walk(root)),
        ...[...RUNTIME_ENTRYPOINTS].filter((file) => ignoreMissing(() => statSync(file).isFile(), false)),
      ]);

  const sources = staged ? stagedSources(files) : null;
  const findings = [];
  for (let index = 0; index < files.length; index += 1) {
    const file = files[index];
    const source = staged ? sources[index] : ignoreMissing(() => readFileSync(file, 'utf8'), null);
    if (source === null) continue;  // vanished after the walk listed it
    findings.push(...scanDirectFsImports(file, source));
  }

  // Ratchet: a baseline entry that no longer imports fs (or no longer exists)
  // must be deleted so the freed slot cannot be reused. Full runs only.
  const stale = [];
  if (!staged && !suppliedFiles) {
    for (const file of cliBaseline) {
      const source = ignoreMissing(() => readFileSync(file, 'utf8'), null);
      if (source === null || scanDirectFsImports(file, source, { baseline: new Set() }).length === 0) stale.push(file);
    }
    for (const file of stale) console.error(`${file}: listed in ${CLI_BASELINE_FILE} but no longer imports fs; remove it from the baseline`);
  }

  for (const finding of findings) {
    console.error(`${finding.file}:${finding.line} direct ${finding.specifier} import`);
  }
  if (stale.length > 0) process.exitCode = 1;

  if (findings.length > 0) {
    console.error(`\nDirect filesystem imports are forbidden outside FileIO and the allowlisted 0_system handle modules (${findings.length} found).`);
    console.error('Use an application-owned port implemented by an adapter; the adapter must delegate raw filesystem work to 0_system. Composition must wire those abstractions, not node:fs.');
    process.exitCode = 1;
  } else if (!quiet) {
    console.log(`Direct filesystem import gate passed (${files.length} ${staged ? 'staged ' : ''}runtime files checked).`);
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run({
    staged: process.argv.includes('--staged') || Boolean(stagedFilesArgument),
    files: stagedFilesArgument ? JSON.parse(stagedFilesArgument.slice('--staged-files='.length)) : null,
    quiet: process.argv.includes('--quiet'),
  });
}
