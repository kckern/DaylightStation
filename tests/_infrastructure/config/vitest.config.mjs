import path from 'path';
import { version as viteVersion } from 'vite';
import { fileURLToPath } from 'url';
import { existsSync, realpathSync } from 'fs';

const __dirname = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
// In worktrees, frontend/node_modules may not exist — fall back to the main repo.
// Worktrees can live either INSIDE the main repo (.claude/worktrees/<name>, 3 levels
// deep) or as a SIBLING checkout. To cover both, resolve candidate locations and pick
// the first that exists. The root `node_modules` is symlinked to the main checkout, so
// its realpath gives us the main repo root regardless of worktree layout.
const frontendNodeModulesLocal = path.resolve(__dirname, 'frontend/node_modules');
const candidates = [
  frontendNodeModulesLocal,
  path.resolve(__dirname, '../../../frontend/node_modules'),
];
try {
  // node_modules -> <main-repo>/node_modules ; its parent is the main repo root.
  const mainRepoRoot = path.dirname(realpathSync(path.join(__dirname, 'node_modules')));
  candidates.push(path.join(mainRepoRoot, 'frontend/node_modules'));
} catch (_) { /* no node_modules symlink — rely on other candidates */ }
const frontendNodeModules = candidates.find((p) => existsSync(p)) || frontendNodeModulesLocal;

const RUNNING_IN_WORKTREE = /[\\/]\.(claude[\\/]|claire[\\/])?worktrees[\\/]/.test(__dirname);

export default {
  root: __dirname,
  // Numeric loopback avoids DNS during confined middleware-only test startup.
  server: { host: '127.0.0.1' },
  // Match the production automatic JSX runtime on either installed toolchain.
  // Vite 6/7 transform JSX with esbuild; Vite 8 uses OXC.
  ...(Number.parseInt(viteVersion, 10) < 8
    ? { esbuild: { jsx: 'automatic' } }
    : { oxc: { jsx: { runtime: 'automatic' } } }),
  plugins: [
    {
      // Modules under __app_modules/ and __capabilities/ import frontend
      // dependencies (three, vexflow, highcharts, ...) that live only in
      // frontend/node_modules, out of reach of Node's upward lookup. The
      // production vite config builds them with frontend as root; mirror that
      // by falling back to frontend/node_modules for any bare specifier the
      // normal lookup could not find.
      name: 'frontend-deps-fallback',
      enforce: 'post',
      async resolveId(id, importer, options) {
        if (!importer || /^[./\\\0]/.test(id) || path.isAbsolute(id) || id.startsWith('node:')) return null;
        return this.resolve(path.join(frontendNodeModules, id), importer, { ...options, skipSelf: true });
      },
    },
  ],
  resolve: {
    alias: {
      // `// @vitest-environment daylight-dom` in a Node spec that needs a DOM (see `projects`).
      'vitest-environment-daylight-dom': path.resolve(__dirname, 'tests/_infrastructure/frontend-env.mjs'),
      '#frontend': path.resolve(__dirname, 'frontend/src'),
      '@': path.resolve(__dirname, 'frontend/src'),
      '@gaming': path.resolve(__dirname, 'frontend/src/modules/Gaming'),
      '@gaming-ui': path.resolve(__dirname, 'frontend/src/modules/Gaming/platform/ui'),
      '@shared-contracts': path.resolve(__dirname, 'shared/contracts'),
      '@shared-music': path.resolve(__dirname, 'shared/music'),
      '@shared-gaming': path.resolve(__dirname, 'shared/gaming'),
      '@shared-interaction': path.resolve(__dirname, 'shared/interaction'),
      '@shared-presentation': path.resolve(__dirname, 'shared/presentation/scenes'),
      '@testing-library/react': path.join(frontendNodeModules, '@testing-library/react'),
      '@testing-library/jest-dom': path.join(frontendNodeModules, '@testing-library/jest-dom'),
      '@mantine/core': path.join(frontendNodeModules, '@mantine/core'),
      '@mantine/dropzone': path.join(frontendNodeModules, '@mantine/dropzone'),
      '@mantine/hooks': path.join(frontendNodeModules, '@mantine/hooks'),
      '@mantine/notifications': path.join(frontendNodeModules, '@mantine/notifications'),
      'react-router-dom': path.join(frontendNodeModules, 'react-router-dom'),
      '@mantine/charts': path.join(frontendNodeModules, '@mantine/charts'),
      'dash-video-element': path.join(frontendNodeModules, 'dash-video-element'),
      // Out-of-tree modules (__capabilities/music-notation) import abcjs, a frontend dependency.
      'abcjs': path.join(frontendNodeModules, 'abcjs'),
      'vexflow': path.join(frontendNodeModules, 'vexflow'),
      // The root copy is CJS and require()s a `react` that only frontend has.
      '@tabler/icons-react': path.join(frontendNodeModules, '@tabler/icons-react'),
      // Same CJS trap from a worktree: the root react-flip-move require()s `react`.
      'react-flip-move': path.join(frontendNodeModules, 'react-flip-move'),
      // Same for the charts (money/finance widgets, pulled in via the widget registry).
      'highcharts-react-official': path.join(frontendNodeModules, 'highcharts-react-official'),
      'highcharts': path.join(frontendNodeModules, 'highcharts'),
      // Bundled UI fonts (gaming/party-games `fonts.js`) are a frontend dependency.
      '@fontsource': path.join(frontendNodeModules, '@fontsource'),
      'react': path.join(frontendNodeModules, 'react'),
      'react-dom': path.join(frontendNodeModules, 'react-dom'),
      // The backend keeps its own canvas dependency for production Node
      // resolution, but Vitest runs backend and root tests in one macOS
      // process. Loading both native canvas builds registers GIO classes
      // twice and aborts the runner before it can emit a report. Test every
      // import against the root build instead; the public canvas API is the
      // same and production module resolution is deliberately untouched.
      'canvas': path.join(__dirname, 'node_modules/canvas'),
    },
  },
  test: {
    globals: true,
    // WALL-CLOCK CEILINGS ARE CALIBRATED FOR AN IDLE MACHINE, and this suite is
    // ~1,000 files run across every core at once. A worker starved for a slice
    // past the 5s default fails whichever timing-shaped test it was inside —
    // one roaming victim per sweep (QuizRunner, AdminPreviewPlayer,
    // WeeklyReview, RubiksCubeProgram…), each passing every solo run, none of
    // them sharing a cause beyond the clock. This raises only how long a
    // starved worker MAY take; it changes nothing about what has to become
    // true, and a genuinely hung test still fails, just later.
    //
    // It must also stay above `asyncUtilTimeout` (5s, frontend/src/test-setup.js)
    // — a waitFor allowed to outlive its own test only moves the failure.
    testTimeout: 20000,
    hookTimeout: 20000,
    // Worker pool: threads, deliberately. The default forks pool intermittently
    // dies at worker recycle with "EnvironmentTeardownError: Closing rpc while
    // onUserConsoleLog was pending" (exit 1 with zero test failures) — its
    // process-IPC console forwarding races the worker shutdown under full-sweep
    // load (~1 in 3 runs, 2026-07-30, vitest 4.1.10). The threads pool's
    // MessagePort transport doesn't exhibit the race: 6/6 clean sweeps, same
    // test counts and duration.
    pool: 'threads',
    // A passing test's console output is dropped; a failing test's is printed
    // beside its failure. A full run used to print ~1.3 MB of app log lines
    // (PlaybackLogger debug, error-handler lines from tests that provoke a
    // 500 on purpose), which buried the failures. The app loggers write through
    // console under vitest so this applies to them. `VITEST_LOGS=1` shows everything.
    silent: process.env.VITEST_LOGS ? false : 'passed-only',
    environment: path.resolve(__dirname, 'tests/_infrastructure/frontend-env.mjs'),
    // Loads @testing-library/jest-dom matchers so `expect(el).toBeInTheDocument()` works.
    setupFiles: [path.resolve(__dirname, 'frontend/src/test-setup.js')],
    // Generates the gitignored flags and Solar icons when this checkout lacks
    // them (a fresh worktree); see vitest.generatedAssets.mjs.
    globalSetup: [path.resolve(__dirname, 'tests/_infrastructure/config/vitest.generatedAssets.mjs')],
    // `.claude/worktrees/` and `.worktrees/` hold isolated feature worktrees with
    // their own copies of every test file. A glob run would otherwise collect (and
    // re-run, often stale) those duplicates alongside the canonical suite — exclude
    // them. The rest mirror vitest's built-in defaults, which a custom `exclude`
    // would otherwise drop.
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      '**/.{idea,git,cache,output,temp}/**',
      // Skipped when this config IS a worktree: the globs also match the
      // worktree's own path, which excluded every test in it.
      // Inside a worktree, the TRACKED `.claire/worktrees/` copies (and any other
      // worktree copy nested under this root) still match path filters
      // (`vitest run a/b.test.js` also runs `.claire/worktrees/x/a/b.test.js`),
      // which made the gate abort with a population/run MISMATCH in every
      // `.worktrees/` checkout. Anchored to this config's own root (absolute
      // paths, no leading `**/`), so they can never match the worktree itself.
      ...(RUNNING_IN_WORKTREE
        ? ['.claude/worktrees', '.claire/worktrees', '.worktrees'].map((dir) => `${path.join(__dirname, dir)}/**`)
        : ['**/.claude/worktrees/**', '**/.claire/worktrees/**', '**/.worktrees/**']),
      // Scratch that is on its way out (CLAUDE.md: "can't delete? move to
      // _deleteme/"). A probe test parked here still got collected, inflating
      // counts and tearing down noisily mid-sweep.
      '**/_deleteme/**',
      // The browser-platform Playwright config owns these runtime specs.
      'tests/isolated/e2e/browser-platform/**/*.runtime.test.mjs',
      // `__backend/shared` and `__backend/shared-contracts` are SYMLINKS up to
      // `shared/`. Every spec under them is the same file twice, and vitest
      // treats a path passed on the command line as a FILTER rather than a
      // literal file — so `shared/x.test.mjs` also matches the symlinked
      // `__backend/shared/x.test.mjs` and both copies run. That stayed invisible
      // while `shared/` was outside the gate's ROOTS; when it was added
      // (2026-09-16) the gate reported a population/run mismatch of exactly the
      // 36 duplicated files and refused to grade the sweep. Excluding the
      // symlink side keeps one copy — the real path, which is the one the
      // gate's own walk collects.
      '**/__backend/shared/**',
      '**/__backend/shared-contracts/**',
      // No per-file exclusions for other runners any more. The node:test files
      // that used to be listed here (rubiksCube, nfcTapIngress, pianoGames) were
      // converted to vitest on 2026-11-28, so they run with everything else. A
      // file owned by another runner now belongs in a self-contained package
      // (its own package.json and `npm test`), which the nightly gate runs.
    ],
    // Two environments, by file. Until 2026-11-29 every file got the happy-dom
    // environment, the ~4,800 plain Node specs included: building it was the
    // largest single cost of a sweep (a 237-file Node sample: 150 s with it,
    // 105 s without, environment setup 109 s -> 1 s). JSX specs keep the DOM; the
    // rest run in Node, and a Node spec that does need a DOM says so on its
    // first lines with `// @vitest-environment daylight-dom` (the alias above
    // resolves the name to frontend-env.mjs: vitest reads only a NAME there).
    projects: [
      { extends: true, test: { name: 'dom', include: ['**/*.{test,spec}.?(c|m)[jt]sx'], environment: path.resolve(__dirname, 'tests/_infrastructure/frontend-env.mjs') } },
      { extends: true, test: { name: 'node', include: ['**/*.{test,spec}.?(c|m)[jt]s'], environment: 'node' } },
    ],
  },
};
