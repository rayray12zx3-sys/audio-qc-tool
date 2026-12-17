import { test, expect } from '@playwright/test';

function makeToneWav(seconds = 1, freqHz = 440, amplitude = 0.2, sampleRate = 48000) {
  const numFrames = Math.round(seconds * sampleRate);
  const dataSize = numFrames * 2;
  const out = Buffer.alloc(44 + dataSize);
  out.write('RIFF', 0);
  out.writeUInt32LE(36 + dataSize, 4);
  out.write('WAVEfmt ', 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(sampleRate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36);
  out.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < numFrames; i++) {
    const sample = Math.round(amplitude * Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * 32767);
    out.writeInt16LE(sample, 44 + i * 2);
  }
  return out;
}

const voiceWav = makeToneWav(1, 320, 0.12);
const bgmWav = makeToneWav(1, 660, 0.18);

async function chooseTrackWithKeyboard(page, trackId, file) {
  const chooserPromise = page.waitForEvent('filechooser');
  await page.locator(`#drop-${trackId}`).press('Enter');
  const chooser = await chooserPromise;
  await chooser.setFiles(file);
}

test('desktop empty, loading, preview states, copy report, and keyboard navigation have zero console errors', async ({ page }) => {
  const errors = [];
  page.on('console', message => { if (['error', 'warning'].includes(message.type())) errors.push(message.text()); });
  page.on('pageerror', error => errors.push(error.message));

  for (const viewport of [{ width: 1440, height: 900 }, { width: 1024, height: 768 }]) {
    await page.setViewportSize(viewport);
    await page.goto('/');
    await expect(page.locator('#versionBadge')).toContainText('v0.4.0');
    await expect(page.locator('#copyBtn')).toBeDisabled();
    await page.locator('#drop-voice').focus();
    await expect(page.locator('#drop-voice')).toBeFocused();
    await page.locator('#tab-voice').press('ArrowRight');
    await expect(page.locator('#tab-bgm')).toHaveAttribute('aria-selected', 'true');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBeTruthy();
  }

  await page.goto('/?preview=loading');
  await expect(page.locator('#loadingOverlay')).toHaveClass(/show/);

  await page.goto('/?preview=both');
  await expect(page.locator('#res-voice')).toHaveClass(/show/);
  await expect(page.locator('#chain-voice .chain-arr')).toHaveCount(5);
  await expect(page.locator('#chain-bgm .chain-arr')).toHaveCount(4);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBeTruthy();
  await page.locator('#copyBtn').click();
  await expect(page.locator('#copyBtn')).toContainText(/已複製報告|複製失敗/);
  expect(errors).toEqual([]);
});

test('Worker WAV analysis, A/B mode toggle, effect tweaking, and direct WAV export work end-to-end', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

  await page.goto('/');
  await chooseTrackWithKeyboard(page, 'voice', { name: 'sample-voice.wav', mimeType: 'audio/wav', buffer: voiceWav });
  await expect(page.locator('#res-voice')).toHaveClass(/show/, { timeout: 10_000 });
  await expect(page.locator('#export-voice')).toBeEnabled();
  await expect(page.locator('#play-voice')).toBeEnabled();

  // Switch A/B mode cleanly
  await page.locator('#res-voice .ab-btn[data-mode="original"]').click();
  await expect(page.locator('#res-voice .ab-btn[data-mode="original"]')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#res-voice .ab-btn[data-mode="tuned"]').click();
  await expect(page.locator('#res-voice .ab-btn[data-mode="tuned"]')).toHaveAttribute('aria-pressed', 'true');

  // Direct Voice WAV Export triggers browser download and displays post-export verification panel
  const downloadPromise = page.waitForEvent('download');
  await page.locator('#export-voice').click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/sample-voice_tuned_.*LUFS\.wav$/);
  await expect(page.locator('#verify-voice')).toBeVisible();
  await expect(page.locator('#verify-voice')).toContainText('已獨立輸出並完成實測驗證');

  // Upload BGM -> unlocks cross-track masking, timeline Ducking reference, and independent BGM WAV export
  await page.locator('#tab-bgm').click();
  await chooseTrackWithKeyboard(page, 'bgm', { name: 'sample-bgm.wav', mimeType: 'audio/wav', buffer: bgmWav });
  await expect(page.locator('#res-bgm')).toHaveClass(/show/, { timeout: 10_000 });
  await expect(page.locator('#mixSec')).toBeVisible();
  await expect(page.locator('#export-mix')).toHaveCount(0);

  // Switch BGM export level mode to 'reference' -> verifies timeline reference sync & independent BGM WAV download
  await page.locator('#bgmLevelModeSel').selectOption('reference');
  await expect(page.locator('#mixNote')).toContainText('對齊無對白基準');
  const bgmDownloadPromise = page.waitForEvent('download');
  await page.locator('#export-bgm').click();
  const bgmDownload = await bgmDownloadPromise;
  expect(bgmDownload.suggestedFilename()).toMatch(/sample-bgm_bgm_ref_-14LUFS\.wav$/);
  await expect(page.locator('#verify-bgm')).toBeVisible();
  await expect(page.locator('#verify-bgm')).toContainText('對齊無對白基準');

  // Switch BGM export level mode to 'bed' -> prevents double attenuation in PR/AU guidance
  await page.locator('#bgmLevelModeSel').selectOption('bed');
  await expect(page.locator('#mixNote')).toContainText('免再開 Ducking');
  expect(errors).toEqual([]);
});

test('accessible labels, custom validation, invalid file rejection, and filename escaping remain safe', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByLabel('常用響度起始目標')).toBeVisible();
  await expect(page.getByLabel('預期輸出格式')).toBeVisible();
  await expect(page.getByLabel('內容類型')).toBeVisible();
  await expect(page.locator('#res-voice')).toHaveAttribute('aria-label', '人聲分析結果');

  await page.locator('#platformSel').selectOption('custom');
  await page.locator('#cLufs').fill('0');
  await page.locator('#cTp').fill('0');
  await expect(page.locator('#rDisp')).toContainText('0 LUFS');
  await page.locator('#cLufs').fill('');
  await expect(page.locator('#customError')).toBeVisible();
  await expect(page.locator('#cLufs')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#cTp')).toHaveAttribute('aria-invalid', 'false');

  await page.locator('#fi-voice').setInputFiles({ name: 'invalid.bin', mimeType: 'application/octet-stream', buffer: Buffer.from('not audio') });
  await expect(page.locator('#st-voice')).toContainText('未分析');
  await expect(page.locator('#res-voice')).not.toHaveClass(/show/);

  const maliciousLongName = `<img src=x onerror=alert(1)>-${'very-long-name-'.repeat(12)}.wav`;
  await chooseTrackWithKeyboard(page, 'voice', { name: maliciousLongName, mimeType: 'audio/wav', buffer: voiceWav });
  await expect(page.locator('#fn-voice')).toHaveText(maliciousLongName);
  await expect(page.locator('#sum-voice img')).toHaveCount(0);
  await expect(page.locator('#copyBtn')).toBeDisabled();

  await page.locator('#cLufs').fill('-16');
  await expect(page.locator('#customError')).toBeHidden();
  await expect(page.locator('#copyBtn')).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBeTruthy();
});
