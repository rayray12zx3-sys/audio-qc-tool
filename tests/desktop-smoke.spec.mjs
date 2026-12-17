import { test, expect } from '@playwright/test';

test('desktop smoke: core layout, controls, preview states, and modular assets', async ({ page }) => {
  const errors = [];
  page.on('console', message => {
    if (['error', 'warning'].includes(message.type())) {
      errors.push(message.text());
    }
  });
  page.on('pageerror', error => errors.push(error.message));

  for (const viewport of [{ width: 1440, height: 900 }, { width: 1024, height: 768 }]) {
    await page.setViewportSize(viewport);
    await page.goto('/');

    await expect(page.locator('#versionBadge')).toContainText('v0.4.0');
    await expect(page.locator('#drop-voice')).toBeVisible();

    await page.locator('#tab-bgm').click();
    await expect(page.locator('#drop-bgm')).toBeVisible();

    await page.locator('#tab-voice').click();
    await expect(page.locator('#drop-voice')).toBeVisible();

    await expect(page.locator('#platformSel')).toBeVisible();
    await expect(page.locator('#copyBtn')).toBeVisible();

    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBeTruthy();
  }

  await page.goto('/?preview=loading');
  await expect(page.locator('#loadingOverlay')).toHaveClass(/show/);

  await page.goto('/?preview=error-voice');
  await expect(page.locator('#st-voice')).toHaveClass(/show/);
  await expect(page.locator('#st-voice')).toContainText('解碼失敗：Preview 狀態，模擬瀏覽器不支援此格式');

  await page.goto('/?preview=error-bgm');
  await expect(page.locator('#st-bgm')).toHaveClass(/show/);
  await expect(page.locator('#st-bgm')).toContainText('解碼失敗：Preview 狀態，模擬瀏覽器不支援此格式');

  await page.goto('/?preview=both');
  await expect(page.locator('#res-voice')).toHaveClass(/show/);
  await page.locator('#tab-bgm').click();
  await expect(page.locator('#res-bgm')).toHaveClass(/show/);
  await expect(page.locator('#bgmLevelModeSel')).toBeVisible();
  await expect(page.locator('#export-mix')).toHaveCount(0);
  await expect(page.locator('#chain-voice .chain-arr')).toHaveCount(5);
  await expect(page.locator('#chain-bgm .chain-arr')).toHaveCount(4);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBeTruthy();

  expect(errors).toEqual([]);
});
