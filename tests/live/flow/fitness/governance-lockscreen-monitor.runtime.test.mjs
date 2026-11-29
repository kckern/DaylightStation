/**
 * Governance Lock Screen Monitor Test
 *
 * Tracks every state change in the governance lock screen with precise timestamps.
 * Reports timing from lock screen appearance through user state changes to unlock.
 */

import { test, expect } from '@playwright/test';
import { FRONTEND_URL, BACKEND_URL } from '#fixtures/runtime/urls.mjs';
import { FitnessSimHelper } from '#testlib/FitnessSimHelper.mjs';

const BASE_URL = FRONTEND_URL;
const API_URL = BACKEND_URL;

// Mario Kart Fitness - governed content from testdata.yml
const GOVERNED_CONTENT_ID = '606052';

test.describe('Governance Lock Screen Monitor', () => {
  test('tracks all state changes with precise timing from lock to unlock', async ({ browser }) => {
    // ═══════════════════════════════════════════════════════════════
    // TIMING INFRASTRUCTURE
    // ═══════════════════════════════════════════════════════════════
    const testStartTime = Date.now();
    const getElapsed = () => Date.now() - testStartTime;
    const formatMs = (ms) => `T+${ms}ms`;

    // Timeline of events with full state snapshots
    const timeline = [];
    const userHistory = {}; // Track each user's state changes

    const recordEvent = (event, data = {}) => {
      const elapsed = getElapsed();
      const entry = {
        t: elapsed,
        tFormatted: formatMs(elapsed),
        event,
        ...data
      };
      timeline.push(entry);
      return entry;
    };

    const recordUserState = (userName, state) => {
      if (!userHistory[userName]) {
        userHistory[userName] = [];
      }
      userHistory[userName].push({
        t: getElapsed(),
        ...state
      });
    };

    // ═══════════════════════════════════════════════════════════════
    // SETUP
    // ═══════════════════════════════════════════════════════════════
    console.log('\n' + '═'.repeat(80));
    console.log('GOVERNANCE LOCK SCREEN TIMING ANALYSIS');
    console.log('═'.repeat(80));

    // Health check
    const response = await fetch(`${API_URL}/api/v1/fitness`, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`FAIL FAST: Fitness API returned ${response.status}`);
    recordEvent('API_HEALTHY');

    const context = await browser.newContext();
    const page = await context.newPage();
    const sim = new FitnessSimHelper(page);

    // ═══════════════════════════════════════════════════════════════
    // HELPER: Extract detailed lock screen state
    // ═══════════════════════════════════════════════════════════════
    const extractState = async () => {
      return page.evaluate(() => {
        const overlay = document.querySelector('.governance-overlay');
        if (!overlay) return { visible: false, rows: [] };

        const panel = overlay.querySelector('.governance-lock');
        const title = panel?.querySelector('.governance-lock__title')?.textContent?.trim() || null;
        const message = panel?.querySelector('.governance-lock__message')?.textContent?.trim() || null;
        const statusClass = [...overlay.classList].find(c => c.startsWith('governance-overlay--'));
        const status = statusClass?.replace('governance-overlay--', '') || 'unknown';

        const emptyRow = panel?.querySelector('.governance-lock__row--empty');
        const isEmpty = emptyRow !== null;

        const rows = [];
        const rowElements = panel?.querySelectorAll('.governance-lock__row:not(.governance-lock__row--header):not(.governance-lock__row--empty)') || [];

        rowElements.forEach(row => {
          const name = row.querySelector('.governance-lock__chip-name')?.textContent?.trim() || 'Unknown';
          const meta = row.querySelector('.governance-lock__chip-meta')?.textContent?.trim() || '';

          // Parse HR from meta (format: "currentHR / targetHR")
          const hrMatch = meta.match(/^(\d+)\s*\/\s*(\d+)$/);
          const currentHR = hrMatch ? parseInt(hrMatch[1], 10) : null;
          const targetHR = hrMatch ? parseInt(hrMatch[2], 10) : null;

          const currentPill = row.querySelector('.governance-lock__pill:not(.governance-lock__pill--target)');
          const targetPill = row.querySelector('.governance-lock__pill--target');

          const currentZone = currentPill?.textContent?.trim() || 'No signal';
          const targetZone = targetPill?.textContent?.trim() || 'Target';
          const currentZoneClass = [...(currentPill?.classList || [])].find(c => c.startsWith('zone-'))?.replace('zone-', '') || 'none';
          const targetZoneClass = [...(targetPill?.classList || [])].find(c => c.startsWith('zone-'))?.replace('zone-', '') || 'none';

          // The bar carries no % label; its fill is scaleX(progress).
          const progressFill = row.querySelector('.governance-lock__progress-fill');
          const scaleMatch = progressFill?.style?.transform?.match(/scaleX\(([\d.]+)\)/);
          const progressPercent = scaleMatch ? Math.round(parseFloat(scaleMatch[1]) * 100) : null;

          rows.push({
            name,
            currentHR,
            targetHR,
            currentZone,
            currentZoneClass,
            targetZone,
            targetZoneClass,
            progressPercent,
            metTarget: currentHR !== null && targetHR !== null && currentHR >= targetHR
          });
        });

        return { visible: true, status, title, message, isEmpty, rows };
      });
    };

    // ═══════════════════════════════════════════════════════════════
    // TRACKING STATE
    // ═══════════════════════════════════════════════════════════════
    let lastState = { visible: false, rows: [], isEmpty: true };
    let lockScreenAppearedAt = null;
    let rowsAppearedAt = null;
    let unlockedAt = null;
    const seenUsers = new Set();

    const checkState = async () => {
      const state = await extractState();
      const now = getElapsed();

      // Lock screen visibility change
      if (!lastState.visible && state.visible) {
        lockScreenAppearedAt = now;
        recordEvent('LOCK_SCREEN_APPEARED', {
          status: state.status,
          title: state.title,
          message: state.message,
          isEmpty: state.isEmpty
        });

        // If lock screen appears with rows already, record them
        if (!state.isEmpty && state.rows.length > 0) {
          rowsAppearedAt = now;
          recordEvent('USER_ROWS_APPEARED', {
            count: state.rows.length,
            users: state.rows.map(r => r.name)
          });

          for (const row of state.rows) {
            if (!seenUsers.has(row.name)) {
              seenUsers.add(row.name);
              recordEvent('USER_INITIAL_STATE', {
                user: row.name,
                currentHR: row.currentHR,
                targetHR: row.targetHR,
                currentZone: row.currentZone,
                targetZone: row.targetZone,
                deficit: row.targetHR !== null && row.currentHR !== null ? row.targetHR - row.currentHR : null
              });
              recordUserState(row.name, {
                event: 'INITIAL',
                currentHR: row.currentHR,
                targetHR: row.targetHR,
                currentZone: row.currentZoneClass,
                targetZone: row.targetZoneClass,
                progress: row.progressPercent,
                metTarget: row.metTarget
              });
            }
          }
        }
      } else if (lastState.visible && !state.visible) {
        unlockedAt = now;
        recordEvent('LOCK_SCREEN_DISAPPEARED');
      }

      // Empty → rows transition (when lock screen was already visible)
      if (lastState.visible && lastState.isEmpty && !state.isEmpty && state.rows.length > 0) {
        rowsAppearedAt = now;
        recordEvent('USER_ROWS_APPEARED', {
          count: state.rows.length,
          users: state.rows.map(r => r.name)
        });

        for (const row of state.rows) {
          if (!seenUsers.has(row.name)) {
            seenUsers.add(row.name);
            recordEvent('USER_INITIAL_STATE', {
              user: row.name,
              currentHR: row.currentHR,
              targetHR: row.targetHR,
              currentZone: row.currentZone,
              targetZone: row.targetZone,
              deficit: row.targetHR !== null && row.currentHR !== null ? row.targetHR - row.currentHR : null
            });
            recordUserState(row.name, {
              event: 'INITIAL',
              currentHR: row.currentHR,
              targetHR: row.targetHR,
              currentZone: row.currentZoneClass,
              targetZone: row.targetZoneClass,
              progress: row.progressPercent,
              metTarget: row.metTarget
            });
          }
        }
      }

      // Check for new users appearing mid-flow
      if (state.visible && state.rows.length > 0) {
        for (const row of state.rows) {
          if (!seenUsers.has(row.name)) {
            seenUsers.add(row.name);
            recordEvent('USER_INITIAL_STATE', {
              user: row.name,
              currentHR: row.currentHR,
              targetHR: row.targetHR,
              currentZone: row.currentZone,
              targetZone: row.targetZone,
              deficit: row.targetHR !== null && row.currentHR !== null ? row.targetHR - row.currentHR : null
            });
            recordUserState(row.name, {
              event: 'INITIAL',
              currentHR: row.currentHR,
              targetHR: row.targetHR,
              currentZone: row.currentZoneClass,
              targetZone: row.targetZoneClass,
              progress: row.progressPercent,
              metTarget: row.metTarget
            });
          }
        }
      }

      // Check for changes in existing rows
      if (state.visible && state.rows.length > 0) {
        for (const row of state.rows) {
          const lastRow = lastState.rows?.find(r => r.name === row.name);

          if (lastRow) {
            // HR change
            if (lastRow.currentHR !== row.currentHR) {
              recordEvent('USER_HR_CHANGED', {
                user: row.name,
                from: lastRow.currentHR,
                to: row.currentHR,
                targetHR: row.targetHR,
                delta: row.currentHR - lastRow.currentHR,
                metTarget: row.metTarget
              });
              recordUserState(row.name, {
                event: 'HR_CHANGE',
                currentHR: row.currentHR,
                targetHR: row.targetHR,
                metTarget: row.metTarget
              });
            }

            // Zone change
            if (lastRow.currentZoneClass !== row.currentZoneClass) {
              recordEvent('USER_ZONE_CHANGED', {
                user: row.name,
                from: lastRow.currentZoneClass,
                to: row.currentZoneClass,
                currentHR: row.currentHR
              });
              recordUserState(row.name, {
                event: 'ZONE_CHANGE',
                from: lastRow.currentZoneClass,
                to: row.currentZoneClass,
                currentHR: row.currentHR
              });
            }

            // Progress change
            if (lastRow.progressPercent !== row.progressPercent) {
              recordEvent('USER_PROGRESS_CHANGED', {
                user: row.name,
                from: lastRow.progressPercent,
                to: row.progressPercent
              });
              recordUserState(row.name, {
                event: 'PROGRESS_CHANGE',
                progress: row.progressPercent
              });
            }

            // Target HR change
            if (lastRow.targetHR !== row.targetHR) {
              recordEvent('USER_TARGET_CHANGED', {
                user: row.name,
                from: lastRow.targetHR,
                to: row.targetHR
              });
            }
          }
        }

        // Check for removed users
        for (const lastRow of (lastState.rows || [])) {
          if (!state.rows.find(r => r.name === lastRow.name)) {
            recordEvent('USER_REMOVED', {
              user: lastRow.name,
              lastHR: lastRow.currentHR,
              targetHR: lastRow.targetHR,
              hadMetTarget: lastRow.metTarget
            });
            recordUserState(lastRow.name, {
              event: 'REMOVED',
              reason: lastRow.metTarget ? 'met_target' : 'unknown'
            });
          }
        }
      }

      lastState = state;
      return state;
    };

    try {
      // ═══════════════════════════════════════════════════════════════
      // NAVIGATION
      // ═══════════════════════════════════════════════════════════════
      recordEvent('NAVIGATION_START');
      await page.goto(`${BASE_URL}/fitness/play/${GOVERNED_CONTENT_ID}`);
      recordEvent('NAVIGATION_COMPLETE', { url: `/fitness/play/${GOVERNED_CONTENT_ID}` });

      await page.waitForSelector('.fitness-player, .fitness-app', { timeout: 15000 });
      recordEvent('PAGE_LOADED');

      await sim.waitForController();
      recordEvent('CONTROLLER_READY');

      // Get devices first
      const devices = await sim.getDevices();
      expect(devices.length, 'the fitness simulator lists no HR devices: configure HR devices for the household').toBeGreaterThan(0);
      recordEvent('DEVICES_ENUMERATED', { count: devices.length });

      // ═══════════════════════════════════════════════════════════════
      // RAPID POLLING: Capture lock screen hydration sequence
      // Start sending HR data immediately, poll every 30ms to catch all states
      // ═══════════════════════════════════════════════════════════════
      console.log('\n[DEEP DIVE] Starting HR data stream and rapid polling for hydration sequence...');

      // Send HR data for first device immediately to trigger hydration
      console.log(`  Sending initial HR data for device ${devices[0]?.deviceId}...`);
      await sim.setZone(devices[0].deviceId, 'cool');

      let lastRawState = null;
      const hydrationEvents = [];

      for (let i = 0; i < 150; i++) { // 150 x 30ms = 4.5 seconds
        const rawState = await page.evaluate(() => {
          const overlay = document.querySelector('.governance-overlay');
          if (!overlay) return { phase: 'NO_OVERLAY' };

          const panel = overlay.querySelector('.governance-lock');
          if (!panel) return { phase: 'OVERLAY_NO_PANEL' };

          const title = panel.querySelector('.governance-lock__title')?.textContent?.trim();
          const message = panel.querySelector('.governance-lock__message')?.textContent?.trim();
          const emptyRow = panel.querySelector('.governance-lock__row--empty');
          const rows = panel.querySelectorAll('.governance-lock__row:not(.governance-lock__row--header):not(.governance-lock__row--empty)');

          // Detailed row inspection
          const rowDetails = [];
          rows.forEach(row => {
            const name = row.querySelector('.governance-lock__chip-name')?.textContent?.trim();
            const meta = row.querySelector('.governance-lock__chip-meta')?.textContent?.trim();
            const currentPill = row.querySelector('.governance-lock__pill:not(.governance-lock__pill--target)');
            const targetPill = row.querySelector('.governance-lock__pill--target');
            const currentZone = currentPill?.textContent?.trim();
            const targetZone = targetPill?.textContent?.trim();

            // Check if data looks hydrated vs placeholder
            const hrMatch = meta?.match(/^(\d+)\s*\/\s*(\d+)$/);
            const hasValidHR = hrMatch !== null;
            const hasCurrentZone = currentZone && currentZone !== 'No signal' && currentZone !== '';
            const hasTargetZone = targetZone && targetZone !== 'Target' && targetZone !== 'Target zone' && targetZone !== '';

            rowDetails.push({
              name: name || '(no name)',
              meta: meta || '(no meta)',
              currentZone: currentZone || '(none)',
              targetZone: targetZone || '(none)',
              hasValidHR,
              hasCurrentZone,
              hasTargetZone,
              fullyHydrated: hasValidHR && hasCurrentZone && hasTargetZone
            });
          });

          // Determine phase
          let phase;
          if (emptyRow) {
            phase = 'EMPTY_WAITING';
          } else if (rows.length === 0) {
            phase = 'PANEL_NO_ROWS';
          } else {
            const allHydrated = rowDetails.every(r => r.fullyHydrated);
            const someHydrated = rowDetails.some(r => r.fullyHydrated);
            const anyHasHR = rowDetails.some(r => r.hasValidHR);

            if (allHydrated) {
              phase = 'FULLY_HYDRATED';
            } else if (someHydrated) {
              phase = 'PARTIALLY_HYDRATED';
            } else if (anyHasHR) {
              phase = 'HR_PRESENT_ZONES_PENDING';
            } else {
              phase = 'ROWS_PRESENT_DATA_PENDING';
            }
          }

          return {
            phase,
            title,
            message,
            hasEmptyRow: !!emptyRow,
            rowCount: rows.length,
            rows: rowDetails
          };
        });

        // Record state change
        const stateKey = JSON.stringify({ phase: rawState.phase, rowCount: rawState.rowCount, rows: rawState.rows?.map(r => ({ name: r.name, hasValidHR: r.hasValidHR, hasCurrentZone: r.hasCurrentZone, hasTargetZone: r.hasTargetZone })) });
        const lastKey = lastRawState ? JSON.stringify({ phase: lastRawState.phase, rowCount: lastRawState.rowCount, rows: lastRawState.rows?.map(r => ({ name: r.name, hasValidHR: r.hasValidHR, hasCurrentZone: r.hasCurrentZone, hasTargetZone: r.hasTargetZone })) }) : null;

        if (stateKey !== lastKey) {
          const elapsed = getElapsed();
          hydrationEvents.push({
            t: elapsed,
            phase: rawState.phase,
            message: rawState.message,
            rowCount: rawState.rowCount,
            rows: rawState.rows
          });

          recordEvent('HYDRATION_STATE', {
            phase: rawState.phase,
            message: rawState.message?.slice(0, 50),
            rowCount: rawState.rowCount,
            rowSummary: rawState.rows?.map(r => `${r.name}:HR=${r.hasValidHR},CZ=${r.hasCurrentZone},TZ=${r.hasTargetZone}`).join('; ')
          });

          console.log(`  [${formatMs(elapsed)}] Phase: ${rawState.phase}, Rows: ${rawState.rowCount}, Message: "${rawState.message?.slice(0, 40)}..."`);
          if (rawState.rows?.length > 0) {
            rawState.rows.forEach(r => {
              console.log(`    - ${r.name}: meta="${r.meta}", currentZone="${r.currentZone}", targetZone="${r.targetZone}" [HR:${r.hasValidHR}, CZ:${r.hasCurrentZone}, TZ:${r.hasTargetZone}]`);
            });
          }
        }

        lastRawState = rawState;

        // Stop early if fully hydrated with all expected rows (4 users)
        if (rawState.phase === 'FULLY_HYDRATED' && rawState.rowCount >= 4) {
          console.log(`  [${formatMs(getElapsed())}] Stopping rapid poll - fully hydrated with ${rawState.rowCount} rows`);
          break;
        }

        // Send HR data for next device every 300ms to accelerate hydration
        const deviceIndex = Math.floor(i / 10) + 1; // +1 because device 0 already sent
        if (i > 0 && i % 10 === 0 && deviceIndex < devices.length) {
          const nextDevice = devices[deviceIndex];
          if (nextDevice) {
            await sim.setZone(nextDevice.deviceId, 'cool');
            console.log(`  [${formatMs(getElapsed())}] Sent HR for device[${deviceIndex}]: ${nextDevice.deviceId}`);
          }
        }

        await page.waitForTimeout(30); // deliberate: 30 ms sampling interval, the hydration sequence is the measurement
      }

      // Report hydration sequence
      console.log('\n[HYDRATION SEQUENCE SUMMARY]');
      console.log('┌────────────┬────────────────────────────────┬──────┬─────────────────────────────────┐');
      console.log('│ Timestamp  │ Phase                          │ Rows │ Details                         │');
      console.log('├────────────┼────────────────────────────────┼──────┼─────────────────────────────────┤');
      for (const evt of hydrationEvents) {
        const rowInfo = evt.rows?.map(r => r.name.slice(0,3)).join(',') || '-';
        console.log(`│ ${formatMs(evt.t).padEnd(10)} │ ${evt.phase.padEnd(30)} │ ${String(evt.rowCount).padEnd(4)} │ ${rowInfo.padEnd(31)} │`);
      }
      console.log('└────────────┴────────────────────────────────┴──────┴─────────────────────────────────┘');

      // Calculate deltas
      if (hydrationEvents.length > 1) {
        console.log('\n[HYDRATION TIMING DELTAS]');
        for (let i = 1; i < hydrationEvents.length; i++) {
          const prev = hydrationEvents[i - 1];
          const curr = hydrationEvents[i];
          const delta = curr.t - prev.t;
          console.log(`  ${prev.phase} → ${curr.phase}: ${delta}ms`);
        }
      }

      // Now do standard state check
      await checkState();

      // ═══════════════════════════════════════════════════════════════
      // SET REMAINING DEVICES TO COOL ZONE
      // ═══════════════════════════════════════════════════════════════
      recordEvent('SETTING_COOL_ZONE_START');
      for (let i = 1; i < devices.length; i++) { // Start from 1, device 0 already set
        await sim.setZone(devices[i].deviceId, 'cool');
        await page.waitForTimeout(200); // deliberate: paces the simulated HR devices joining one after another
      }
      recordEvent('SETTING_COOL_ZONE_COMPLETE');

      await page.waitForTimeout(500); // deliberate: the cool readings land before the snapshot that records them
      await checkState();

      // ═══════════════════════════════════════════════════════════════
      // MOVE USERS TO WARM ZONE ONE BY ONE
      // ═══════════════════════════════════════════════════════════════
      for (let i = 0; i < devices.length; i++) {
        const device = devices[i];

        recordEvent('SETTING_WARM_ZONE', { deviceIndex: i, deviceId: device.deviceId });
        await sim.setZone(device.deviceId, 'warm');

        // Poll for state changes
        for (let j = 0; j < 6; j++) {
          await page.waitForTimeout(400); // deliberate: sampling interval, each state change on the way to unlock is recorded
          const state = await checkState();
          if (!state.visible) break;
        }

        if (!lastState.visible) break;
      }

      // Final poll to ensure unlock is captured
      for (let i = 0; i < 10 && lastState.visible; i++) {
        await page.waitForTimeout(300); // deliberate: sampling interval while the unlock is captured
        await checkState();
      }

      // ═══════════════════════════════════════════════════════════════
      // TIMING REPORT
      // ═══════════════════════════════════════════════════════════════
      console.log('\n' + '═'.repeat(80));
      console.log('TIMING REPORT');
      console.log('═'.repeat(80));

      // Key milestones
      console.log('\n┌─────────────────────────────────────────────────────────────────────────────┐');
      console.log('│ KEY MILESTONES                                                              │');
      console.log('├─────────────────────────────────────────────────────────────────────────────┤');

      const navStart = timeline.find(e => e.event === 'NAVIGATION_START')?.t || 0;
      const navComplete = timeline.find(e => e.event === 'NAVIGATION_COMPLETE')?.t || 0;
      const pageLoaded = timeline.find(e => e.event === 'PAGE_LOADED')?.t || 0;
      const controllerReady = timeline.find(e => e.event === 'CONTROLLER_READY')?.t || 0;

      console.log(`│ Navigation start:       ${formatMs(navStart).padEnd(12)} │`);
      console.log(`│ Navigation complete:    ${formatMs(navComplete).padEnd(12)} (+${navComplete - navStart}ms) │`);
      console.log(`│ Page loaded:            ${formatMs(pageLoaded).padEnd(12)} (+${pageLoaded - navComplete}ms) │`);
      console.log(`│ Controller ready:       ${formatMs(controllerReady).padEnd(12)} (+${controllerReady - pageLoaded}ms) │`);

      if (lockScreenAppearedAt) {
        console.log(`│ Lock screen appeared:   ${formatMs(lockScreenAppearedAt).padEnd(12)} (+${lockScreenAppearedAt - controllerReady}ms) │`);
      }
      if (rowsAppearedAt) {
        console.log(`│ User rows appeared:     ${formatMs(rowsAppearedAt).padEnd(12)} (+${rowsAppearedAt - (lockScreenAppearedAt || controllerReady)}ms) │`);
      }
      if (unlockedAt) {
        console.log(`│ Video unlocked:         ${formatMs(unlockedAt).padEnd(12)} (+${unlockedAt - (rowsAppearedAt || lockScreenAppearedAt || controllerReady)}ms) │`);
        console.log(`│ Total lock duration:    ${unlockedAt - (lockScreenAppearedAt || 0)}ms │`);
      }
      console.log('└─────────────────────────────────────────────────────────────────────────────┘');

      // User state progression
      console.log('\n┌─────────────────────────────────────────────────────────────────────────────┐');
      console.log('│ USER STATE PROGRESSION                                                      │');
      console.log('├─────────────────────────────────────────────────────────────────────────────┤');

      const userInitials = timeline.filter(e => e.event === 'USER_INITIAL_STATE');
      for (const init of userInitials) {
        const userName = init.user;
        const history = userHistory[userName] || [];
        const removed = timeline.find(e => e.event === 'USER_REMOVED' && e.user === userName);

        console.log(`│                                                                             │`);
        console.log(`│ ${userName.padEnd(12)} Initial: HR ${String(init.currentHR).padStart(3)}/${String(init.targetHR).padStart(3)} (deficit: ${String(init.deficit).padStart(3)}) │`);
        console.log(`│              Target zone: ${init.targetZone.padEnd(20)}                      │`);

        // Show HR changes
        const hrChanges = timeline.filter(e => e.event === 'USER_HR_CHANGED' && e.user === userName);
        for (const hrc of hrChanges) {
          const status = hrc.metTarget ? '✓ MET' : `deficit: ${hrc.targetHR - hrc.to}`;
          console.log(`│              ${formatMs(hrc.t).padEnd(10)} HR: ${String(hrc.from).padStart(3)} → ${String(hrc.to).padStart(3)} (${status}) │`);
        }

        // Show zone changes
        const zoneChanges = timeline.filter(e => e.event === 'USER_ZONE_CHANGED' && e.user === userName);
        for (const zc of zoneChanges) {
          console.log(`│              ${formatMs(zc.t).padEnd(10)} Zone: ${zc.from} → ${zc.to} │`);
        }

        if (removed) {
          const status = removed.hadMetTarget ? 'REQUIREMENT MET' : 'removed';
          console.log(`│              ${formatMs(removed.t).padEnd(10)} REMOVED (${status}) │`);
        }
      }
      console.log('└─────────────────────────────────────────────────────────────────────────────┘');

      // Full timeline
      console.log('\n┌─────────────────────────────────────────────────────────────────────────────┐');
      console.log('│ FULL EVENT TIMELINE                                                         │');
      console.log('├─────────────────────────────────────────────────────────────────────────────┤');

      let lastT = 0;
      for (const event of timeline) {
        const delta = event.t - lastT;
        const deltaStr = delta > 0 ? `+${delta}ms` : '';

        let details = '';
        switch (event.event) {
          case 'USER_INITIAL_STATE':
            details = `${event.user}: HR ${event.currentHR}/${event.targetHR}, target=${event.targetZone}`;
            break;
          case 'USER_HR_CHANGED':
            details = `${event.user}: ${event.from}→${event.to} BPM ${event.metTarget ? '✓' : ''}`;
            break;
          case 'USER_ZONE_CHANGED':
            details = `${event.user}: ${event.from}→${event.to}`;
            break;
          case 'USER_REMOVED':
            details = `${event.user} ${event.hadMetTarget ? '(met target)' : ''}`;
            break;
          case 'USER_PROGRESS_CHANGED':
            details = `${event.user}: ${event.from || 0}%→${event.to}%`;
            break;
          case 'LOCK_SCREEN_APPEARED':
            details = event.isEmpty ? 'empty (waiting for data)' : `${event.status}`;
            break;
          case 'USER_ROWS_APPEARED':
            details = `${event.count} users: ${event.users.join(', ')}`;
            break;
          default:
            details = '';
        }

        const line = `│ ${event.tFormatted.padEnd(10)} ${deltaStr.padEnd(8)} ${event.event.padEnd(25)} ${details.slice(0, 30).padEnd(30)} │`;
        console.log(line);
        lastT = event.t;
      }
      console.log('└─────────────────────────────────────────────────────────────────────────────┘');

      // Summary stats
      console.log('\n┌─────────────────────────────────────────────────────────────────────────────┐');
      console.log('│ SUMMARY                                                                     │');
      console.log('├─────────────────────────────────────────────────────────────────────────────┤');
      console.log(`│ Total events:           ${String(timeline.length).padEnd(10)}                                    │`);
      console.log(`│ Users tracked:          ${String(Object.keys(userHistory).length).padEnd(10)}                                    │`);
      console.log(`│ Users removed (met):    ${String(timeline.filter(e => e.event === 'USER_REMOVED' && e.hadMetTarget).length).padEnd(10)}                                    │`);
      console.log(`│ Lock duration:          ${String((unlockedAt || getElapsed()) - (lockScreenAppearedAt || 0)) + 'ms'}                              │`);
      console.log(`│ Video unlocked:         ${unlockedAt ? 'YES' : 'NO'}                                          │`);
      console.log('└─────────────────────────────────────────────────────────────────────────────┘');

      // Assertions
      expect(timeline.length).toBeGreaterThan(10);
      expect(unlockedAt).toBeTruthy();
      console.log('\n✓ Test passed: Video unlocked successfully');

    } finally {
      await sim.stopAll().catch(() => {});
      await context.close();
    }
  });
});
