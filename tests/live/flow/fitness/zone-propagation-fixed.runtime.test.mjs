/**
 * Zone Propagation Test - Fixed for Per-User Zones
 *
 * Previous tests failed because they used HR=130 which maps to different zones
 * for different users (age-adjusted thresholds).
 *
 * This test uses HR values that put ALL users in the same zone regardless
 * of their individual thresholds.
 */
import { test, expect } from '@playwright/test';
import { FRONTEND_URL } from '#fixtures/runtime/urls.mjs';
import { FitnessSimHelper } from '#testlib/FitnessSimHelper.mjs';

async function extractZoneState(page) {
  return page.evaluate(() => {
    const session = window.__fitnessSession;
    const result = {};

    session?.userManager?.users?.forEach((user, id) => {
      if (!user.hrDeviceId) return;
      const profile = session.zoneProfileStore?.getProfile(id);
      result[id] = {
        name: user.name,
        hrDeviceId: String(user.hrDeviceId),
        hr: profile?.heartRate || 0,
        zone: profile?.currentZoneId || 'unknown',
        warmMin: user.zoneConfig?.find(z => z.id === 'warm')?.min
      };
    });

    return result;
  });
}

async function waitForSimDevices(page) {
  await expect.poll(
    () => page.evaluate(() => window.__fitnessSimController?.getDevices?.()?.length || 0),
    { timeout: 15000, message: 'simulation controller lists no HR devices (users config needs hr: device ids)' }
  ).toBeGreaterThan(0);
}

const HIGH_ZONES = ['hot', 'fire'];

/** Poll until `check(user)` holds for every user with an HR device; returns the final state. */
async function waitForEveryUser(page, describe, check, timeout = 10000) {
  await expect.poll(async () => {
    const state = Object.values(await extractZoneState(page));
    if (state.length === 0) return 'no users with an HR device';
    const off = state.filter(u => !check(u)).map(u => `${u.name}: HR=${u.hr} zone=${u.zone}`);
    return off.length === 0 ? 'ok' : off.join('; ');
  }, { timeout, message: `every HR user should be ${describe}` }).toBe('ok');
  return extractZoneState(page);
}

test.describe('Zone Propagation (Fixed)', () => {

  test('HR=180 puts all users in hot/fire zone', async ({ page }) => {
    await page.goto(`${FRONTEND_URL}/fitness`);
    await page.waitForLoadState('networkidle');

    const sim = new FitnessSimHelper(page);
    await sim.waitForController();
    await waitForSimDevices(page);

    // Get device list
    const devices = await page.evaluate(() =>
      window.__fitnessSimController?.getDevices?.().map(d => d.deviceId) || []
    );

    console.log('Devices:', devices);
    expect(devices.length).toBeGreaterThan(0);

    // Send HR=180 to all devices (should be hot/fire for ALL users)
    console.log('\nSending HR=180 to all devices...');
    for (const deviceId of devices) {
      await sim.setHR(deviceId, 180);
      await page.waitForTimeout(100); // deliberate: spaced sends; this test is about zones, not burst handling
    }

    // Wait for sync: every user must reach hot/fire
    const state = await waitForEveryUser(page, 'in hot/fire at HR=180', u => HIGH_ZONES.includes(u.zone));
    console.log('\nZone state after HR=180:');
    for (const [id, data] of Object.entries(state)) {
      console.log(`  ${data.name}: HR=${data.hr}, zone=${data.zone} (warmMin=${data.warmMin})`);
    }

    // All users should be in hot or fire zone
    const allInHighZone = Object.values(state).every(u => HIGH_ZONES.includes(u.zone));
    console.log('\nAll users in hot/fire zone:', allInHighZone);

    expect(allInHighZone).toBe(true);
  });

  test('rapid vs delayed updates with universal HR', async ({ page }) => {
    await page.goto(`${FRONTEND_URL}/fitness`);
    await page.waitForLoadState('networkidle');

    const sim = new FitnessSimHelper(page);
    await sim.waitForController();
    await waitForSimDevices(page);

    const devices = await page.evaluate(() =>
      window.__fitnessSimController?.getDevices?.().map(d => d.deviceId) || []
    );

    // Reset to cool
    console.log('Resetting to HR=50 (cool)...');
    for (const deviceId of devices) {
      await sim.setHR(deviceId, 50);
      await page.waitForTimeout(200); // deliberate: spaced sends, so the reset itself is not a rapid burst
    }
    await waitForEveryUser(page, 'reset to HR=50', u => u.hr === 50);

    // Test RAPID updates with HR=180
    console.log('\n=== RAPID updates (HR=180) ===');
    for (const deviceId of devices) {
      await sim.setHR(deviceId, 180);
      // NO delay
    }
    const rapidState = await waitForEveryUser(page, 'in hot/fire after RAPID HR=180', u => HIGH_ZONES.includes(u.zone));
    const rapidCorrect = Object.values(rapidState).filter(u => HIGH_ZONES.includes(u.zone)).length;
    console.log('Rapid: ' + rapidCorrect + '/' + Object.keys(rapidState).length + ' in hot/fire');

    // Reset
    for (const deviceId of devices) {
      await sim.setHR(deviceId, 50);
      await page.waitForTimeout(200); // deliberate: spaced sends, so the reset itself is not a rapid burst
    }
    await waitForEveryUser(page, 'reset to HR=50', u => u.hr === 50);

    // Test DELAYED updates with HR=180
    console.log('\n=== DELAYED updates (HR=180) ===');
    for (const deviceId of devices) {
      await sim.setHR(deviceId, 180);
      await page.waitForTimeout(200); // deliberate: the 200ms spacing is the DELAYED arm of this comparison
    }
    const delayedState = await waitForEveryUser(page, 'in hot/fire after DELAYED HR=180', u => HIGH_ZONES.includes(u.zone));
    const delayedCorrect = Object.values(delayedState).filter(u => HIGH_ZONES.includes(u.zone)).length;
    console.log('Delayed: ' + delayedCorrect + '/' + Object.keys(delayedState).length + ' in hot/fire');

    console.log('\n=== COMPARISON ===');
    console.log('Rapid correct:   ' + rapidCorrect);
    console.log('Delayed correct: ' + delayedCorrect);

    // Both should work equally
    expect(rapidCorrect).toBe(delayedCorrect);
    expect(delayedCorrect).toBeGreaterThanOrEqual(devices.length);
  });
});
