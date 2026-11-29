// Generates the gitignored flag and icon assets a checkout lacks, once per
// vitest run, before any suite imports them.
//
// A fresh worktree (or any checkout that never ran the frontend prebuild) has
// no flags or Solar icons, so the suites that draw them fail on a missing <svg>.
// This used to only WARN, and every worktree run then carried ~80 red icon and
// flag tests that had nothing to do with the change under test. Generating
// them takes a few seconds and writes only gitignored files (the same step as
// `npm run prepare:assets` in frontend/), so the setup now does it. If
// generation itself fails (a missing package), the old warning names the cause.
import {
  missingSourceAssets, prepareFlags, prepareIcons, PATHS,
} from '../../../frontend/scripts/prepare-public-assets.mjs';

function warning(missing, error) {
  return [
    '',
    '[generated-assets] warn: this checkout is missing generated assets and they could not be generated:',
    ...missing.map((dir) => `  - ${dir}`),
    `  ${error?.message ?? error}`,
    '  Icon and flag assertions will fail until `npm run prepare:assets` succeeds in frontend/.',
    '',
  ].join('\n');
}

export default function setup() {
  const missing = missingSourceAssets();
  if (!missing.length) return undefined;
  try {
    if (missing.includes(PATHS.flagsDir)) prepareFlags();
    if (missing.some((dir) => dir !== PATHS.flagsDir)) prepareIcons();
    const still = missingSourceAssets();
    if (!still.length) {
      // CLI sink: the structured browser logger does not exist in the test runner process.
      process.stderr.write(`[generated-assets] generated: ${missing.join(', ')}\n`);
      return undefined;
    }
    throw new Error(`still missing after generation: ${still.join(', ')}`);
  } catch (error) {
    const left = missingSourceAssets();
    process.stderr.write(`${warning(left, error)}\n`);
    // Repeated at teardown so it lands beside the summary that shows the failures.
    return () => { process.stderr.write(`${warning(left, error)}\n`); };
  }
}
