/**
 * Roster/Watcher Sync Runtime Tests
 *
 * Validates audit fixes from audit-roster-sync-issues.md:
 *  1. Pending overlay should NOT show "Waiting for heart-rate participants" when roster has participants
 *  2. Warning chips should render progress bars using governance-target progress
 *
 * Usage:
 *   npx playwright test tests/runtime/governance/roster-sync.runtime.test.mjs --workers=1
 */

import { test, expect } from '@playwright/test';
import {
  FitnessTestSimulator,
  TEST_DEVICES
} from '#fixtures/fitness/FitnessTestSimulator.mjs';
import { FRONTEND_URL, WS_URL } from '#fixtures/runtime/urls.mjs';

// The pending overlay's "no participants" copy. "Waiting for heart-rate participants" is the
// copy this suite was written against; GovernanceStateOverlay now renders "Waiting for first
// participant" (.governance-lock__init) and "Waiting for participant data...".
const WAITING_TEXT = /Waiting for (heart-rate participants|first participant|participant data)/;
const WAITING_SOURCE = WAITING_TEXT.source;

test.describe.serial('Roster Sync Audit Fixes', () => {
  /** @type {FitnessTestSimulator} */
  let simulator;
  /** @type {import('@playwright/test').Page} */
  let page;
  /** @type {import('@playwright/test').BrowserContext} */
  let context;

  test.beforeAll(async ({ browser }) => {
    context = await browser.newContext();
    page = await context.newPage();
    simulator = new FitnessTestSimulator({ wsUrl: WS_URL, verbose: true, updateInterval: 2000 });
    await simulator.connect();
  });

  test.afterAll(async () => {
    simulator?.stopSimulation?.();
    simulator?.disconnect?.();
    await context?.close();
  });

  test('HURDLE 1: "Waiting for users" suppressed when roster has participants', async () => {
    console.log('\n🏃 HURDLE 1: Testing roster fallback suppresses waiting message...');

    // 1. Start HR simulation at COOL zone (below governance threshold)
    console.log('   Starting cool-zone HR simulation (80 bpm)...');
    simulator.runScenario({
      duration: 120,
      users: { alice: { hr: 80, variance: 3 } }
    });

    // 2. Wait for HR data to propagate
    await page.waitForTimeout(4000); // deliberate: two simulator ticks (updateInterval 2000) so the roster has alice before the page loads

    // 3. Navigate to fitness app
    console.log('   Loading fitness app...');
    await page.goto(`${FRONTEND_URL}/fitness`);
    await page.waitForLoadState('networkidle');

    // 4. Verify navbar rendered (app loaded)
    const navbar = page.locator('.fitness-navbar');
    await expect(navbar, 'FitnessApp navbar not visible').toBeVisible({ timeout: 10000 });

    // 5. Navigate to Kids collection (governed content)
    console.log('   Navigating to Kids collection...');
    const kidsNav = page.locator('.fitness-navbar button.nav-item', { hasText: 'Kids' });
    await expect(kidsNav).toBeVisible({ timeout: 5000 });
    await kidsNav.click();

    // 6. Click first show
    console.log('   Clicking first show...');
    const showTile = page.locator('.show-card[data-testid="show-card"]').first();
    await expect(showTile, 'No show tiles').toBeVisible({ timeout: 10000 });
    await showTile.click();

    // 7. Click episode to start playback
    console.log('   Starting episode playback...');
    const episodeThumb = page.locator('.episode-card .episode-thumbnail').first();
    await expect(episodeThumb, 'No episode thumbnails').toBeVisible({ timeout: 10000 });
    await episodeThumb.dispatchEvent('pointerdown');
    await page.waitForTimeout(800); // deliberate: spacing between the two taps on the episode card
    await episodeThumb.dispatchEvent('pointerdown');

    // 8. Wait for player or governance overlay to appear
    console.log('   Waiting for player/governance state...');
    await expect(
      page.locator('.governance-overlay, video').first(),
      'neither the governance overlay nor a video appeared after starting the episode'
    ).toBeVisible({ timeout: 15000 });

    // 9. Check page state for debugging
    const pageState = await page.evaluate((waitingSource) => {
      return {
        hasVideo: !!document.querySelector('video'),
        hasPlayer: !!document.querySelector('.fitness-player-container, [class*="Player"]'),
        hasGovernanceOverlay: !!document.querySelector('.governance-overlay'),
        hasWarningOverlay: !!document.querySelector('.governance-progress-overlay'),
        overlayText: document.querySelector('.governance-overlay')?.textContent?.substring(0, 200) || '',
        waitingTextPresent: new RegExp(waitingSource).test(document.body.textContent || '')
      };
    }, WAITING_SOURCE);
    console.log('   Page state:', JSON.stringify(pageState, null, 2));

    // 10. Either governance overlay shows OR content is ungoverned - both valid
    // The key assertion: "Waiting for heart-rate participants" should NOT appear
    // (retries up to 5s, so only a waiting message that persists after the overlay settles fails)
    await expect(
      page.getByText(WAITING_TEXT),
      'BUG: "Waiting for participants" displayed when roster is populated'
    ).toHaveCount(0, { timeout: 5000 });

    console.log('✅ HURDLE 1 PASSED: No false "Waiting for users" message\n');
  });

  test('HURDLE 2: Warning chips render progress bars with governance progress', async () => {
    console.log('\n🏃 HURDLE 2: Testing warning chip progress bars...');

    // Start fresh with high HR to unlock content
    simulator.stopSimulation();
    simulator.runScenario({
      duration: 180,
      users: { alice: { hr: 125, variance: 5 } }
    });

    // Navigate to content and start playback
    console.log('   Loading fitness app...');
    await page.goto(`${FRONTEND_URL}/fitness`);
    await page.waitForLoadState('networkidle');

    const kidsNav = page.locator('.fitness-navbar button.nav-item', { hasText: 'Kids' });
    await expect(kidsNav).toBeVisible({ timeout: 5000 });
    await kidsNav.click();

    const showTile = page.locator('.show-card[data-testid="show-card"]').first();
    await expect(showTile).toBeVisible({ timeout: 10000 });
    await showTile.click();

    console.log('   Starting episode playback...');
    const episodeThumb = page.locator('.episode-card .episode-thumbnail').first();
    await expect(episodeThumb).toBeVisible({ timeout: 10000 });
    await episodeThumb.dispatchEvent('pointerdown');
    await page.waitForTimeout(800); // deliberate: spacing between the two taps on the episode card
    await episodeThumb.dispatchEvent('pointerdown');

    // Wait for video to start playing (governance should unlock with high HR)
    console.log('   Waiting for governance to unlock...');
    const lockOverlay = page.locator('.governance-overlay');
    await expect(lockOverlay).toBeHidden({ timeout: 30000 });
    console.log('   ✓ Video unlocked');

    // Drop HR back to cool zone to trigger warning countdown
    console.log('   Dropping HR to cool zone (80 bpm) to trigger warning...');
    simulator.stopSimulation();
    simulator.runScenario({
      duration: 90,
      users: { alice: { hr: 80, variance: 3 } }
    });

    // Wait for warning overlay to appear (grace period may be 30s+)
    console.log('   Waiting for warning overlay...');
    const warningOverlay = page.locator('.governance-progress-overlay');
    await expect(
      warningOverlay,
      'warning overlay never appeared after HR dropped to 80 bpm (governance grace-period warning)'
    ).toBeVisible({ timeout: 45000 });
    console.log('   ✓ Warning overlay visible');

    await expect(
      warningOverlay.locator('.governance-progress-overlay__chip').first(),
      'no warning chips rendered - highlightUsers / warningOffenders is empty'
    ).toBeVisible({ timeout: 5000 });

    // 5. Check for progress bar on warning chip
    const chipState = await page.evaluate(() => {
      const overlay = document.querySelector('.governance-progress-overlay');
      const chips = document.querySelectorAll('.governance-progress-overlay__chip');
      const offendersContainer = document.querySelector('.governance-progress-overlay__offenders');
      return {
        overlayExists: !!overlay,
        overlayHTML: overlay?.innerHTML?.substring(0, 1000) || '',
        offendersExists: !!offendersContainer,
        chipCount: chips.length,
        chipHTML: chips[0]?.innerHTML?.substring(0, 500) || '',
        progressElements: document.querySelectorAll('.governance-progress-overlay__chip-progress').length,
        fillElements: document.querySelectorAll('.governance-progress-overlay__chip-progress-fill').length
      };
    });
    console.log('   Chip state:', JSON.stringify(chipState, null, 2));

    const progressFill = warningOverlay.locator('.governance-progress-overlay__chip-progress-fill').first();
    await expect(progressFill, 'BUG: Warning chip exists but has no progress bar rendered').toBeVisible({ timeout: 5000 });

    // 6. Verify progress bar has non-zero width (scaleX > 0)
    const transform = await progressFill.evaluate((el) => window.getComputedStyle(el).transform);
    console.log(`   Progress fill transform: ${transform}`);

    // Extract scaleX from matrix
    let scaleX = 0;
    if (transform && transform !== 'none') {
      const match = transform.match(/matrix\(([^,]+)/);
      if (match) scaleX = parseFloat(match[1]);
    }

    console.log(`   Progress scaleX: ${scaleX}`);
    expect(scaleX, 'Progress bar should have width > 0').toBeGreaterThan(0);

    console.log('✅ HURDLE 2 PASSED: Warning chips render progress bars\n');
  });

  test('HURDLE 3: lockRows display actual zone targets (not placeholders)', async () => {
    console.log('\n🏃 HURDLE 3: Testing lockRows display actual zone targets...');

    // Reload to get fresh lock state
    simulator.stopSimulation();
    simulator.runScenario({
      duration: 120,
      users: { alice: { hr: 80, variance: 3 } }
    });

    await page.waitForTimeout(3000); // deliberate: let the simulator tick (updateInterval 2000) at 80 bpm before the page loads
    await page.goto(`${FRONTEND_URL}/fitness`);
    await page.waitForLoadState('networkidle');

    // Navigate to Kids → first show → first episode
    const kidsNav = page.locator('.fitness-navbar button.nav-item', { hasText: 'Kids' });
    await expect(kidsNav).toBeVisible({ timeout: 5000 });
    await kidsNav.click();

    const showTile = page.locator('.show-card[data-testid="show-card"]').first();
    await expect(showTile).toBeVisible({ timeout: 10000 });
    await showTile.click();

    const episodeThumb = page.locator('.episode-card .episode-thumbnail').first();
    await expect(episodeThumb).toBeVisible({ timeout: 10000 });
    await episodeThumb.dispatchEvent('pointerdown');
    await page.waitForTimeout(800); // deliberate: spacing between the two taps on the episode card
    await episodeThumb.dispatchEvent('pointerdown');

    // At 80 bpm the governed Kids episode must be locked, with one lock row per participant.
    // (Lock rows are .governance-lock__row in GovernanceStateOverlay; the target zone is
    // .governance-lock__pill--target, whose fallback text is the 'Target' placeholder.)
    const govOverlay = page.locator('.governance-overlay');
    await expect(govOverlay, 'no governance overlay at 80 bpm - Kids content should be governed').toBeVisible({ timeout: 15000 });
    await expect(
      govOverlay.locator('.governance-lock__row:not(.governance-lock__row--empty)').first(),
      'governance overlay rendered no lock rows'
    ).toBeVisible({ timeout: 10000 });

    // Check governance overlay has actual zone names
    const lockRowsState = await page.evaluate(() => {
      const overlay = document.querySelector('.governance-overlay');
      if (!overlay) return { hasOverlay: false };

      const lockRows = overlay.querySelectorAll('.governance-lock__row:not(.governance-lock__row--empty)');
      const targets = overlay.querySelectorAll('.governance-lock__pill--target');
      const targetTexts = Array.from(targets).map(t => t.textContent?.trim() || '');

      return {
        hasOverlay: true,
        lockRowCount: lockRows.length,
        targetTexts,
        hasPlaceholder: targetTexts.some(t => t === 'Target zone' || t === 'Target' || t === ''),
        hasActualZoneNames: targetTexts.some(t =>
          t.includes('Active') || t.includes('Cardio') || t.includes('Peak') ||
          t.includes('Burn') || t.includes('Warm') || t.includes('Hot') || t.includes('Fire')
        )
      };
    });
    console.log('   Lock rows state:', JSON.stringify(lockRowsState, null, 2));

    expect(lockRowsState.hasOverlay, 'governance overlay disappeared before its lock rows could be read').toBe(true);
    expect(lockRowsState.lockRowCount, 'governance overlay rendered no lock rows').toBeGreaterThan(0);

    // Verify actual zone names are displayed, not placeholders
    expect(lockRowsState.hasPlaceholder, 'Lock rows should NOT show "Target zone" placeholder').toBe(false);
    expect(lockRowsState.hasActualZoneNames, 'Lock rows should show actual zone names').toBe(true);

    console.log('✅ HURDLE 3 PASSED: lockRows display actual zone targets\n');
  });

  test('HURDLE 4: Grace period countdown shows participant names correctly', async () => {
    console.log('\n🏃 HURDLE 4: Testing grace period shows participant names...');

    // Start fresh with high HR to unlock content
    simulator.stopSimulation();
    simulator.runScenario({
      duration: 180,
      users: { alice: { hr: 125, variance: 5 } }
    });

    // Navigate to content and start playback
    console.log('   Loading fitness app...');
    await page.goto(`${FRONTEND_URL}/fitness`);
    await page.waitForLoadState('networkidle');

    const kidsNav = page.locator('.fitness-navbar button.nav-item', { hasText: 'Kids' });
    await expect(kidsNav).toBeVisible({ timeout: 5000 });
    await kidsNav.click();

    const showTile = page.locator('.show-card[data-testid="show-card"]').first();
    await expect(showTile).toBeVisible({ timeout: 10000 });
    await showTile.click();

    console.log('   Starting episode playback...');
    const episodeThumb = page.locator('.episode-card .episode-thumbnail').first();
    await expect(episodeThumb).toBeVisible({ timeout: 10000 });
    await episodeThumb.dispatchEvent('pointerdown');
    await page.waitForTimeout(800); // deliberate: spacing between the two taps on the episode card
    await episodeThumb.dispatchEvent('pointerdown');

    // Wait for video to start playing (governance should unlock with high HR)
    console.log('   Waiting for governance to unlock...');
    const lockOverlay = page.locator('.governance-overlay');
    await expect(lockOverlay).toBeHidden({ timeout: 30000 });
    console.log('   ✓ Video unlocked');

    // Now drop HR to trigger warning/grace period
    console.log('   Dropping HR to trigger grace period...');
    simulator.stopSimulation();
    simulator.runScenario({
      duration: 60,
      users: { alice: { hr: 75, variance: 3 } }
    });

    // Wait for warning overlay with countdown (grace period may be 30s+)
    const warningOverlay = page.locator('.governance-progress-overlay');
    await expect(
      warningOverlay,
      'warning overlay never appeared after HR dropped to 75 bpm (governance grace-period countdown)'
    ).toBeVisible({ timeout: 45000 });
    console.log('   ✓ Warning overlay visible');

    await expect(
      warningOverlay.locator('.governance-progress-overlay__chip-name').first(),
      'no named chips rendered during the grace period'
    ).toBeVisible({ timeout: 5000 });

    // Check that participant names are shown in chips
    const nameState = await page.evaluate(() => {
      const chips = document.querySelectorAll('.governance-progress-overlay__chip');
      const chipNames = Array.from(chips).map(chip => {
        const nameEl = chip.querySelector('.governance-progress-overlay__chip-name');
        return nameEl?.textContent?.trim() || '';
      }).filter(Boolean);

      return {
        chipCount: chips.length,
        chipNames,
        hasRealNames: chipNames.some(name =>
          name.length > 2 &&
          !name.includes('User') &&
          !name.includes('Participant') &&
          !name.match(/^\d+$/)
        )
      };
    });
    console.log('   Name state:', JSON.stringify(nameState, null, 2));

    expect(nameState.chipCount, 'no chips rendered during grace period').toBeGreaterThan(0);

    // Verify we have actual participant names, not placeholders
    expect(nameState.hasRealNames, 'Grace period should show actual participant names').toBe(true);

    console.log('✅ HURDLE 4 PASSED: Grace period shows participant names correctly\n');
  });

  test('HURDLE 5: No 200ms flash of waiting state when participants already connected', async () => {
    console.log('\n🏃 HURDLE 5: Testing no flash of waiting state...');

    // Start fresh simulation with active HR
    simulator.stopSimulation();
    simulator.runScenario({
      duration: 120,
      users: { alice: { hr: 85, variance: 3 } }
    });

    // Wait for HR data to propagate fully
    await page.waitForTimeout(5000); // deliberate: simulator ticks (updateInterval 2000) so participants are connected before the page loads

    // Navigate to fitness app (fresh load)
    console.log('   Loading fitness app fresh...');
    await page.goto(`${FRONTEND_URL}/fitness`);
    await page.waitForLoadState('networkidle');

    // Navigate to governed content
    const kidsNav = page.locator('.fitness-navbar button.nav-item', { hasText: 'Kids' });
    await expect(kidsNav).toBeVisible({ timeout: 5000 });
    await kidsNav.click();

    const showTile = page.locator('.show-card[data-testid="show-card"]').first();
    await expect(showTile).toBeVisible({ timeout: 10000 });
    await showTile.click();

    // Start monitoring for "waiting" text BEFORE clicking episode
    let waitingFlashDetected = false;
    const checkForWaitingText = async () => {
      const hasWaiting = await page.evaluate((waitingSource) =>
        new RegExp(waitingSource).test(document.body.textContent || ''),
        WAITING_SOURCE
      ).catch(() => false); // benign: an interval tick can land mid-navigation
      if (hasWaiting) waitingFlashDetected = true;
    };

    // Start a fast interval to detect any flash
    const flashDetector = setInterval(checkForWaitingText, 50);

    // Click episode to trigger governance
    const episodeThumb = page.locator('.episode-card .episode-thumbnail').first();
    await expect(episodeThumb).toBeVisible({ timeout: 10000 });
    await episodeThumb.dispatchEvent('pointerdown');
    await page.waitForTimeout(800); // deliberate: spacing between the two taps on the episode card
    await episodeThumb.dispatchEvent('pointerdown');

    // Wait for overlay to settle
    await page.waitForTimeout(3000); // deliberate: fixed observation window for the 50ms flash detector

    // Stop monitoring
    clearInterval(flashDetector);

    // Do one final check
    await checkForWaitingText();

    // If roster has participants, waiting text should never appear
    const hasParticipants = await page.evaluate(() => {
      // Check if there's evidence of participants in the UI
      return !!(
        document.querySelector('.governance-lock-row') ||
        document.querySelector('.governance-overlay')?.textContent?.match(/\d+\s*\/\s*\d+/) ||
        document.querySelector('[class*="participant"]')
      );
    });

    console.log(`   Has participants: ${hasParticipants}`);
    console.log(`   Waiting flash detected: ${waitingFlashDetected}`);

    expect(hasParticipants, 'no participants shown in the UI although the simulator is sending 85 bpm for alice').toBe(true);
    expect(waitingFlashDetected, 'BUG: "Waiting for participants" flashed briefly despite participants being connected').toBe(false);

    console.log('✅ HURDLE 5 PASSED: No flash of waiting state when participants connected\n');
  });
});
