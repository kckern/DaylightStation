// tests/live/flow/school/card-ladder-stage.runtime.test.mjs
//
// Stage screenshots for the card ladder's `/test` door (spec §8 Test mode):
// drives a real learner through three seeded scenarios in a real browser at
// the Portal's 1280x800 and checks that no `.wl-fit` region overflows its
// box. This is the render check the unit tests cannot make — see
// __docs/reference/school/card-ladder.md for what each scenario seeds.
//
// No real learner id may be committed, so the learner comes from the
// environment. Without it the test FAILS with a message saying what to set:
// a missing parameter is not a pass. Run with a real enrolled learner:
//
//   CARD_LADDER_TEST_LEARNER=<enrolled id> npx playwright test \
//     tests/live/flow/school/card-ladder-stage.runtime.test.mjs --reporter=line
//
// Then open every screenshot in test-results/ and look at it — a passing
// assertion over a visibly broken screen is a failure.
import { test, expect } from '@playwright/test';
import { getAppPort } from '../../../_lib/configHelper.mjs';

const BASE = `http://localhost:${getAppPort()}`;
// WORD_LADDER_TEST_LEARNER is the pre-rename (2026-09-23) spelling, still honoured.
const LEARNER = process.env.CARD_LADDER_TEST_LEARNER ?? process.env.WORD_LADDER_TEST_LEARNER;

for (const scenario of ['fresh', 'due', 'round-end']) {
  test(`card ladder stage fits at 1280x800 — ${scenario}`, async ({ page }) => {
    expect(LEARNER, 'CARD_LADDER_TEST_LEARNER is not set: set it to an enrolled learner id').toBeTruthy();
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${BASE}/school/go/${LEARNER}/card-ladder/test?scenario=${scenario}`);
    await expect(page.getByText('TEST — nothing is saved')).toBeVisible();
    // The sitting opens on a Start tap (spec §6), which is also the audio unlock.
    await page.getByRole('button', { name: 'Start' }).click();
    for (let i = 0; i < 25; i += 1) {
      // deliberate: a fixed 400ms frame cadence for the screenshot strip
      await page.waitForTimeout(400);
      await page.screenshot({ path: `test-results/card-ladder-${scenario}-${String(i).padStart(2, '0')}.png` });
      const overflow = await page.evaluate(() => [...document.querySelectorAll('.wl-fit')]
        .filter((el) => el.scrollWidth > el.parentElement.getBoundingClientRect().width + 1).map((el) => el.textContent));
      expect(overflow, 'text overflowing its region').toEqual([]);
      // Choice text FILLS its button (2026-09-26). FitText fits to its parent,
      // the button's label, which used to hug its own text — so the fit box
      // was the text's size and every choice sat at the 22 px floor. Assert
      // the fit box itself (content-independent: a long gloss may rightly
      // fit small), that nothing spills out of it (a picture face, a clamped
      // two-line gloss), and that one group's buttons share one height.
      const choices = await page.evaluate(() => [...document.querySelectorAll('.wl-choices, .wl-match__column')].map((group) => {
        const buttons = [...group.querySelectorAll('.ds-touch--choice')];
        const shrunk = [];
        const spilled = [];
        for (const b of buttons) {
          const label = b.querySelector('.ds-touch__label');
          if (!label) continue;
          const lr = label.getBoundingClientRect();
          const br = b.getBoundingClientRect();
          // 24px vertical padding + 4px border leave the label the rest.
          if (lr.height < br.height - 32 || lr.width < br.width * 0.6) shrunk.push(`${b.textContent.trim()} ${Math.round(lr.width)}x${Math.round(lr.height)} in ${Math.round(br.width)}x${Math.round(br.height)}`);
          for (const child of label.children) {
            const cr = child.getBoundingClientRect();
            if (cr.top < lr.top - 1 || cr.bottom > lr.bottom + 1) spilled.push(b.textContent.trim() || child.tagName);
          }
        }
        return { heights: [...new Set(buttons.map((b) => Math.round(b.getBoundingClientRect().height)))], shrunk, spilled };
      }));
      for (const group of choices) {
        expect(group.shrunk, 'choice label does not fill its button').toEqual([]);
        expect(group.spilled, 'content spilling out of a choice label').toEqual([]);
        expect(group.heights.length, `choice buttons of one group share a height (${group.heights})`).toBeLessThanOrEqual(1);
      }
      if (await page.getByRole('heading', { name: 'All done for today' }).isVisible()) break;
      const answer = page.getByLabel('Your answer');
      if (await answer.isVisible()) { await answer.fill('가'); await answer.press('Enter'); await page.keyboard.press(' '); continue; }
      await page.keyboard.press(' ');
      await page.keyboard.press('3');
      await page.keyboard.press('1');
    }
  });
}
