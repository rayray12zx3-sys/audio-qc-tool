import { test, expect } from '@playwright/test';

test('desktop smoke: v0.7.1 core layout, 3-mode Step 3 QC, calibration log, and zero removed controls', async ({ page }) => {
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

    await expect(page.locator('#versionBadge')).toContainText('v0.7.1');
    await expect(page.locator('#mDisp')).toContainText('-3.0 dBTP');
    await expect(page.locator('#drop-voice')).toBeVisible();
    await expect(page.locator('#qcSection')).toBeVisible();
    await expect(page.locator('#qcModeSel')).toHaveValue('mix');
    await expect(page.locator('#calSection')).toBeVisible();
    await expect(page.locator('#calSaveBtn')).toBeDisabled();
    await expect(page.locator('#calCopyMdBtn')).toBeDisabled();
    await expect(page.locator('#calExportJsonBtn')).toBeDisabled();
    await expect(page.locator('#calClearBtn')).toBeDisabled();
    await expect(page.locator('a[href*="issues/new"]')).toHaveCount(0);

    await page.locator('#tab-bgm').click();
    await expect(page.locator('#bgmStepGuard')).toBeVisible();
    await expect(page.locator('#drop-bgm')).toBeVisible();

    await page.locator('#tab-voice').click();
    await expect(page.locator('#drop-voice')).toBeVisible();

    await expect(page.locator('#platformSel')).toBeVisible();
    await expect(page.locator('#copyBtn')).toBeVisible();
    await expect(page.locator('#customDetails')).not.toHaveAttribute('open', '');
    await expect(page.locator('#essentialSoundDetails')).not.toHaveAttribute('open', '');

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
  await expect(page.locator('#fx-voice-limiter table.p')).toContainText('-3.2 dB');
  await expect(page.locator('#wf-markers-voice .wf-chip').first()).toBeVisible();
  await page.locator('#tab-bgm').click();
  await expect(page.locator('#res-bgm')).toHaveClass(/show/);
  await expect(page.locator('#bgmStepGuard')).toContainText('已鎖定步驟 1 人聲基準');
  await expect(page.locator('#chain-voice .chain-arr')).toHaveCount(5);
  await expect(page.locator('#chain-bgm .chain-arr')).toHaveCount(2);
  for (const removed of ['.fx-range', '.ab-btn', '#export-voice', '#export-bgm', '#bgmLevelModeSel', '#bitDepthSel']) {
    await expect(page.locator(removed)).toHaveCount(0);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBeTruthy();

  await page.goto('/?preview=qc');
  await expect(page.locator('#res-qc')).toHaveClass(/show/);
  await expect(page.locator('#qcLights .qc-light-card')).toHaveCount(3);
  await expect(page.locator('#qcRemediation')).toContainText('已達交片標準，無需額外補救');
  await expect(page.locator('#qcCompare tbody tr')).toHaveCount(3);
  await expect(page.locator('#calSaveBtn')).toBeEnabled();

  await page.locator('#qcModeSel').selectOption('voice');
  await expect(page.locator('#qcCompare tbody tr')).toHaveCount(6);

  await page.locator('#qcModeSel').selectOption('bgm');
  await expect(page.locator('#qcVerdict')).toContainText('-31.0 LUFS');
  await expect(page.locator('#qcCompare tbody tr')).toHaveCount(5);
  await expect(page.locator('#qcRemediation .qc-remedy-card')).toHaveCount(1);
  await expect(page.locator('#qcRemediation')).toContainText('Track Fader');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBeTruthy();

  expect(errors).toEqual([]);
});
