// The start page lays each section out as ONE line of whole tiles; a tile past
// the line's fit is in the DOM but hidden until its section is opened whole
// with "See all (k)" (media-app.md, "The start page and the household's memory").
import { expect } from '@playwright/test';

/** Make a start-page tile visible, opening its section whole when the line left it out. */
export async function revealTile(page, section, testId) {
  const tile = page.getByTestId(testId);
  await expect(tile).toHaveCount(1, { timeout: 30000 });
  if (await tile.isVisible()) return tile;
  await page.getByTestId(`home-see-all-${section}`).click();
  await expect(page.getByTestId(`home-grid-${section}`)).toBeVisible({ timeout: 30000 });
  await expect(tile).toBeVisible();
  return tile;
}
