/**
 * dscli memory — read concierge memory state.
 *
 * Actions:
 *   dscli memory get <key>   — Get value for one memory key.
 *   dscli memory list        — Dump all memory keys + values.
 *
 * Reads from the YAML-backed concierge memory store the agent uses.
 * Internal agentId/userId are 'concierge' / 'household' (set inside the
 * ConciergeMemoryService — not configurable here).
 */

import { printJson, printError, EXIT_OK, EXIT_FAIL, EXIT_USAGE, EXIT_CONFIG } from "../../../../tools/cli/_output.mjs";

const HELP = `
dscli memory — concierge memory state

Usage:
  dscli memory <action> [args]

Actions:
  get <key>    Read value for one memory key.
               Returns: { key, value }
  list         Dump all memory keys + values.
               Returns: { keys, count, values }
  write <key> <value> --allow-write
               Set a memory key. Value is JSON-parsed if possible, else stored as string.
               Returns: { ok, key, value }. Audited.
  delete <key> --allow-write
               Remove a memory key. Returns { ok, key, deleted } on success;
               exit 1 not_found if absent. Audited.
`.trimStart();

async function actionGet(args, deps) {
  const key = args.positional[1];
  if (!key) {
    deps.stderr.write('dscli memory get: missing required <key>\n');
    deps.stderr.write(HELP);
    return { exitCode: EXIT_USAGE };
  }

  let memory;
  try {
    memory = await deps.getMemory();
  } catch (err) {
    printError(deps.stderr, { error: 'config_error', message: err.message });
    return { exitCode: EXIT_CONFIG };
  }

  let value;
  try {
    value = await memory.get(key);
  } catch (err) {
    printError(deps.stderr, { error: 'memory_error', message: err.message });
    return { exitCode: EXIT_FAIL };
  }
  if (value === null || value === undefined) {
    printError(deps.stderr, { error: 'not_found', key });
    return { exitCode: EXIT_FAIL };
  }

  printJson(deps.stdout, { key, value });
  return { exitCode: EXIT_OK };
}

async function actionList(args, deps) {
  let memory;
  try {
    memory = await deps.getMemory();
  } catch (err) {
    printError(deps.stderr, { error: 'config_error', message: err.message });
    return { exitCode: EXIT_CONFIG };
  }

  const wm = memory.__workingMemory;
  let values = {};
  if (wm && typeof wm.load === 'function') {
    try {
      const state = await wm.load('concierge', 'household');
      if (state && typeof state.getAll === 'function') {
        const all = state.getAll();
        if (all && typeof all === 'object' && !Array.isArray(all)) {
          values = all;
        }
      }
    } catch (err) {
      printError(deps.stderr, { error: 'memory_error', message: err.message });
      return { exitCode: EXIT_FAIL };
    }
  }
  const keys = Object.keys(values);

  printJson(deps.stdout, { keys, count: keys.length, values });
  return { exitCode: EXIT_OK };
}

async function actionWrite(args, deps) {
  const key = args.positional[1];
  const rawValue = args.positional.slice(2).join(' ');
  if (!key || !rawValue) {
    deps.stderr.write('dscli memory write: usage: dscli memory write <key> <value> --allow-write\n');
    return { exitCode: EXIT_USAGE };
  }
  if (!deps.allowWrite) {
    printError(deps.stderr, { error: 'allow_write_required', command: 'memory write', message: 'Write commands require --allow-write.' });
    return { exitCode: EXIT_USAGE };
  }

  // Try JSON-parse first; fall back to string
  let value;
  try { value = JSON.parse(rawValue); }
  catch { value = rawValue; }

  let memory;
  try { memory = await deps.getMemory(); }
  catch (err) { printError(deps.stderr, { error: 'config_error', message: err.message }); return { exitCode: EXIT_CONFIG }; }

  try { await memory.set(key, value); }
  catch (err) { printError(deps.stderr, { error: 'memory_error', message: err.message }); return { exitCode: EXIT_FAIL }; }

  try {
    const audit = await deps.getWriteAuditor();
    await audit.log({ command: 'memory', action: 'write', args: { key, value }, result: { ok: true } });
  } catch {}

  printJson(deps.stdout, { ok: true, key, value });
  return { exitCode: EXIT_OK };
}

async function actionDelete(args, deps) {
  const key = args.positional[1];
  if (!key) {
    deps.stderr.write('dscli memory delete: usage: dscli memory delete <key> --allow-write\n');
    return { exitCode: EXIT_USAGE };
  }
  if (!deps.allowWrite) {
    printError(deps.stderr, { error: 'allow_write_required', command: 'memory delete', message: 'Write commands require --allow-write.' });
    return { exitCode: EXIT_USAGE };
  }

  let memory;
  try { memory = await deps.getMemory(); }
  catch (err) { printError(deps.stderr, { error: 'config_error', message: err.message }); return { exitCode: EXIT_CONFIG }; }

  let removed;
  try { removed = await memory.delete(key); }
  catch (err) { printError(deps.stderr, { error: 'memory_error', message: err.message }); return { exitCode: EXIT_FAIL }; }

  if (!removed) {
    printError(deps.stderr, { error: 'not_found', key });
    return { exitCode: EXIT_FAIL };
  }

  try {
    const audit = await deps.getWriteAuditor();
    await audit.log({ command: 'memory', action: 'delete', args: { key }, result: { ok: true } });
  } catch {}

  printJson(deps.stdout, { ok: true, key, deleted: true });
  return { exitCode: EXIT_OK };
}

const ACTIONS = {
  get: actionGet,
  list: actionList,
  write: actionWrite,
  delete: actionDelete,
};

export default {
  name: 'memory',
  description: 'Read concierge memory state',
  requiresBackend: false,
  async run(args, deps) {
    if (args.help) {
      deps.stdout.write(HELP);
      return { exitCode: EXIT_OK };
    }

    const action = args.positional[0];
    if (!action || !ACTIONS[action]) {
      deps.stderr.write(`dscli memory: unknown action: ${action ?? '(none)'}\n`);
      deps.stderr.write(HELP);
      return { exitCode: EXIT_USAGE };
    }

    return ACTIONS[action](args, deps);
  },
};
