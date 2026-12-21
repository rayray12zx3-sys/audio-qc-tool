import { test, expect } from '@playwright/test';

function makeToneWav(seconds = 1, freqHz = 440, amplitude = 0.2, sampleRate = 48000, hotWindow = null) {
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
    const t = i / sampleRate;
    const amp = hotWindow && t >= hotWindow[0] && t < hotWindow[1] ? hotWindow[2] : amplitude;
    const sample = Math.round(amp * Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * 32767);
    out.writeInt16LE(sample, 44 + i * 2);
  }
  return out;
}

const voiceWav = makeToneWav(2, 320, 0.14, 48000, [0.5, 0.8, 0.85]); // -1.4 dBFS burst > -3.0 dBTP
const bgmWav = makeToneWav(2, 660, 0.22, 48000);

async function chooseTrackWithKeyboard(page, trackId, file) {
  const chooserPromise = page.waitForEvent('filechooser');
  await page.locator(`#drop-${trackId}`).press('Enter');
  const chooser = await chooserPromise;
  await chooser.setFiles(file);
}

test('v0.7.2 empty, loading, preview states, subtraction, copy, and keyboard navigation', async ({ page }) => {
  const errors = [];
  page.on('console', message => { if (['error', 'warning'].includes(message.type())) errors.push(message.text()); });
  page.on('pageerror', error => errors.push(error.message));

  for (const viewport of [{ width: 1440, height: 900 }, { width: 1024, height: 768 }]) {
    await page.setViewportSize(viewport);
    await page.goto('/');
    await expect(page.locator('#versionBadge')).toContainText('v0.7.2');
    await expect(page.locator('#platformSel')).toHaveValue('company_loud');
    await expect(page.locator('#rDisp')).toContainText('-14 LUFS');
    await expect(page.locator('#mDisp')).toContainText('-3.0 dBTP');
    await expect(page.locator('#copyBtn')).toBeDisabled();

    // Advanced custom & Essential Sound collapsed by default; old tuning/export elements removed
    await expect(page.locator('#customDetails')).not.toHaveAttribute('open', '');
    await expect(page.locator('#essentialSoundDetails')).not.toHaveAttribute('open', '');
    for (const removed of ['.fx-range', '.fx-enable-cb', '.ab-btn', '#export-voice', '#export-bgm', '#bitDepthSel', '#bgmLevelModeSel', '#verify-voice']) {
      await expect(page.locator(removed)).toHaveCount(0);
    }

    await page.locator('#drop-voice').focus();
    await expect(page.locator('#drop-voice')).toBeFocused();
    await page.locator('#tab-voice').press('ArrowRight');
    await expect(page.locator('#tab-bgm')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#bgmStepGuard')).toContainText('請先完成步驟 1 人聲分析');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBeTruthy();
  }

  await page.goto('/?preview=loading');
  await expect(page.locator('#loadingOverlay')).toHaveClass(/show/);

  await page.goto('/?preview=both');
  await expect(page.locator('#res-voice')).toHaveClass(/show/);
  await expect(page.locator('#chain-voice .chain-arr')).toHaveCount(5);
  await expect(page.locator('#chain-bgm .chain-arr')).toHaveCount(2);
  await expect(page.locator('#res-voice .fxcard-skipped')).toHaveCount(1);
  await expect(page.locator('#res-voice .btn-copy-fx').first()).toBeVisible();
  await expect(page.locator('#fx-voice-deesser table.p')).toContainText('Multiband');
  await expect(page.locator('#fx-voice-eq table.p')).toContainText('Gain（左側總增益）');
  await expect(page.locator('#fx-voice-limiter table.p')).toContainText('-3.3 dB');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBeTruthy();

  await page.locator('#copyBtn').click();
  await expect(page.locator('#copyBtn')).toContainText(/已複製清單|複製失敗/);
  expect(errors).toEqual([]);
});

test('two-step upload, real-time target recalculation, Step 3 3-mode QC, calibration log, and raw player work end-to-end', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

  await page.goto('/');

  // Step 2 guard safely handles BGM uploaded before Step 1 Voice
  await page.locator('#tab-bgm').click();
  await expect(page.locator('#bgmStepGuard')).toContainText('請先完成步驟 1 人聲分析');
  await chooseTrackWithKeyboard(page, 'bgm', { name: 'sample-bgm.wav', mimeType: 'audio/wav', buffer: bgmWav });
  await expect(page.locator('#res-bgm')).toHaveClass(/show/, { timeout: 10_000 });
  await expect(page.locator('#st-bgm')).toContainText('BGM 單軌估算完成');

  // Return to Step 1 and upload Voice WAV
  await page.locator('#goStep1Btn').click();
  await expect(page.locator('#tab-voice')).toHaveAttribute('aria-selected', 'true');
  await chooseTrackWithKeyboard(page, 'voice', { name: 'sample-voice.wav', mimeType: 'audio/wav', buffer: voiceWav });
  await expect(page.locator('#res-voice')).toHaveClass(/show/, { timeout: 10_000 });

  // Waveform problem markers (<= 5) and raw 3s inspection player + Space shortcut + Loop toggle
  const chipCount = await page.locator('#wf-markers-voice .wf-chip').count();
  expect(chipCount).toBeGreaterThanOrEqual(1);
  expect(chipCount).toBeLessThanOrEqual(5);
  await expect(page.locator('#wf-markers-voice')).toContainText('爆音風險');

  await expect(page.locator('#play-voice')).toBeEnabled();
  await page.locator('#loop-voice').click();
  await expect(page.locator('#loop-voice')).toHaveAttribute('aria-pressed', 'true');
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('Space');
  await expect(page.locator('#play-voice')).toHaveText('暫停');
  await page.keyboard.press('Space');
  await expect(page.locator('#play-voice')).toHaveText('播放 3 秒原音');

  // Single-effect copy feedback
  const firstCopyFx = page.locator('#res-voice .btn-copy-fx').first();
  await firstCopyFx.click();
  await expect(firstCopyFx).toHaveText(/已複製|複製失敗/);

  // Verify Step 2 now shows locked Step 1 baseline & Fader value updates in real time on target switch
  await page.locator('#tab-bgm').click();
  await expect(page.locator('#bgmStepGuard')).toContainText('已鎖定步驟 1 人聲基準');
  const faderLoud = await page.locator('#fx-bgm-fader table.p').innerText();

  await page.locator('#platformSel').selectOption('company_natural');
  await expect(page.locator('#rDisp')).toContainText('-16 LUFS');
  const faderNatural = await page.locator('#fx-bgm-fader table.p').innerText();
  expect(faderNatural).not.toEqual(faderLoud);

  await page.locator('#platformSel').selectOption('youtube');
  await expect(page.locator('#mDisp')).toContainText('-1.0 dBTP');
  await page.locator('#tab-voice').click();
  await expect(page.locator('#fx-voice-limiter table.p')).toContainText('-1.3 dB');

  // Step 3 Delivery QC upload, 3-mode switching (mix/voice/bgm), PR remediation & live recalculation
  await page.locator('#qcSection').scrollIntoViewIfNeeded();
  await chooseTrackWithKeyboard(page, 'qc', { name: 'pr-export-qc.wav', mimeType: 'audio/wav', buffer: bgmWav });
  await expect(page.locator('#res-qc')).toHaveClass(/show/, { timeout: 10_000 });
  await expect(page.locator('#qcLights .qc-light-card')).toHaveCount(3);
  await expect(page.locator('#qcCompare tbody tr')).toHaveCount(3); // mix mode hides single-track noise row

  await page.locator('#qcModeSel').selectOption('voice');
  await expect(page.locator('#qcCompare tbody tr')).toHaveCount(6);

  await page.locator('#qcModeSel').selectOption('bgm');
  await expect(page.locator('#qcVerdict')).toContainText('-31.0 LUFS');
  await expect(page.locator('#qcCompare tbody tr')).toHaveCount(5);
  await expect(page.locator('#qcRemediation .qc-remedy-card')).toHaveCount(1);
  await expect(page.locator('#qcRemediation')).toContainText('Track Fader');

  await page.locator('#qcModeSel').selectOption('mix');
  const qcVerdictYoutube = await page.locator('#qcVerdict').innerText();
  await page.locator('#platformSel').selectOption('company_natural');
  await expect(page.locator('#qcVerdict')).not.toHaveText(qcVerdictYoutube);
  await page.locator('#platformSel').selectOption('youtube');

  // Local anonymized calibration log (localStorage write, numeric sourceLufs, no filenames stored, copy Markdown, clear)
  await page.locator('#calSection').scrollIntoViewIfNeeded();
  await page.locator('#calNoteInput').fill('已於 PR 補測複檢');
  await page.locator('#calSaveBtn').click();
  await expect(page.locator('#calList tbody tr')).toHaveCount(1);
  await expect(page.locator('#calList')).toContainText('LUFS');
  await expect(page.locator('#calCopyMdBtn')).toBeEnabled();
  await expect(page.locator('#calExportJsonBtn')).toBeEnabled();

  const storedLogRaw = await page.evaluate(() => localStorage.getItem('audio_qc_calibration_log_v1'));
  expect(storedLogRaw).toBeTruthy();
  const parsedLog = JSON.parse(storedLogRaw);
  expect(typeof parsedLog[0]?.sourceLufs).toBe('number');
  for (const leakedName of ['sample-voice.wav', 'sample-bgm.wav', 'pr-export-qc.wav']) {
    expect(storedLogRaw).not.toContain(leakedName);
  }

  await page.locator('#calCopyMdBtn').click();
  await expect(page.locator('#calStatus')).toContainText(/已複製 Markdown|複製 Markdown 失敗/);

  await page.locator('#calClearBtn').click();
  await expect(page.locator('#calList tbody tr')).toHaveCount(0);
  await expect(page.locator('#calClearBtn')).toBeDisabled();

  // Open Essential Sound Ducking optional foldout & verify warning
  await page.locator('#essentialSoundDetails summary').click();
  await expect(page.locator('#mixSec')).toBeVisible();
  await expect(page.locator('#essentialSoundDetails')).toContainText('二選一，切勿重複套用');
  expect(errors).toEqual([]);
});

test('accessible labels, custom validation, invalid file rejection, and filename escaping remain safe', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByLabel('目標響度規範')).toBeVisible();
  await expect(page.getByLabel('預期成片輸出格式')).toBeVisible();
  await expect(page.getByLabel('影片節奏類型（BGM 落差參考）')).toBeVisible();
  await expect(page.locator('#res-voice')).toHaveAttribute('aria-label', '人聲分析結果');

  await page.locator('#platformSel').selectOption('custom');
  await expect(page.locator('#customDetails')).toHaveAttribute('open', '');
  await page.locator('#cLufs').fill('0');
  await page.locator('#cTp').fill('0');
  await expect(page.locator('#rDisp')).toContainText('0 LUFS');
  await page.locator('#outFmtSel').selectOption('lossy');
  await expect(page.locator('#mDisp')).toContainText('-1.0 dBTP');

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
