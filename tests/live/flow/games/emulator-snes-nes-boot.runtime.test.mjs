// SNES and NES in the browser arcade's engine: every library game of the two systems boots
// on the stock core the arcade loads for it (snes9x, fceumm), runs frames, and — for a game
// with a battery — exposes the cartridge RAM the save path reads.
//
// Nothing is written to the household's saves: the check stops at the emulator's own save
// file. Run against any stack: TEST_FRONTEND_URL=<site> npx playwright test <this file>.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { FRONTEND_URL } from '#fixtures/runtime/urls.mjs';

const origin = 'https://emulator-snes-nes.example.test';
const CORE = { snes: 'snes', nes: 'nes' };
// Games whose cartridge has battery RAM (so a save exists to persist).
const BATTERY = new Set(['zelda-a-link-to-the-past', 'super-mario-kart', 'donkey-kong-country', 'super-mario-all-stars']);
const shots = process.env.EMULATOR_SHOT_DIR;

// One test per game, so a slow boot is that game's own timeout and a failure names it.
// The server admits ROM reads for a declared screen (EmulatorAccessPolicy); the test asks as
// the garage screen, like the other live emulator suites.
const SCREEN = { 'X-Daylight-Device': `fleet:${process.env.EMULATOR_TEST_SCREEN || 'garage-tv'}` };
const library = await (await fetch(`${FRONTEND_URL}/api/v1/emulator/library`, { headers: SCREEN })).json();
const games = library.games.filter(g => g.system === 'snes' || g.system === 'nes');

test.describe('SNES and NES boot in the arcade engine', () => {
  test.setTimeout(90000);

  test('the library has snes and nes games', () => {
    expect(games.length).toBeGreaterThan(0);
  });

  for (const game of games) {
    test(`${game.system}/${game.id} boots, runs${BATTERY.has(game.id) ? ', exposes battery RAM' : ''}`, async ({ page, request }) => {
      await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        if (url.pathname === '/') {
          return route.fulfill({ contentType: 'text/html', body: `<div id="game" style="width:768px;height:672px"></div><script>
            window.EJS_player='#game';window.EJS_core=${JSON.stringify(CORE[game.system])};window.EJS_gameUrl=${JSON.stringify(game.romUrl)};
            window.EJS_pathtodata='/api/v1/emulator/engine/';window.EJS_startOnLoaded=true;window.EJS_threads=false;window.EJS_volume=0;
            window.EJS_disableDatabases=true;window.EJS_onGameStart=()=>{window.started=true};
            const s=document.createElement('script');s.src='/api/v1/emulator/engine/loader.js';document.head.appendChild(s);
          </script>` });
        }
        if (!url.pathname.startsWith('/api/v1/emulator/')) return route.abort();
        const upstream = await request.fetch(`${FRONTEND_URL}${url.pathname}${url.search}`, { method: route.request().method(), headers: SCREEN });
        return route.fulfill({ response: upstream });
      });
      await page.goto(origin);
      await page.waitForFunction(() => window.started && window.EJS_emulator?.started, null, { timeout: 75000 });
      const f0 = await page.evaluate(() => EJS_emulator.gameManager.getFrameNum());
      await page.waitForTimeout(4000);
      const frames = (await page.evaluate(() => EJS_emulator.gameManager.getFrameNum())) - f0;
      const sram = await page.evaluate(() => { const f = EJS_emulator.gameManager.getSaveFile(); return f ? f.length : 0; });
      if (shots) {
        fs.mkdirSync(shots, { recursive: true });
        await page.locator('#game').screenshot({ path: path.join(shots, `${game.system}-${game.id}.png`) });
      }
      // ~60 fps for 4 s; headless without a GPU runs slower, so a floor rather than a rate.
      expect(frames, 'runs frames').toBeGreaterThan(30);
      if (BATTERY.has(game.id)) expect(sram, 'battery RAM').toBeGreaterThan(0);
    });
  }
});
