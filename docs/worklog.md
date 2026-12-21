# Worklog

Compact record of project iterations. Keep entries factual and short.

## 2026-12-21

### Calibrate boosted-noise DeNoise/SNR, Dynamics threshold, 0.3 dB limiter margin, and relative QC remediation (v0.7.2)
- Bumped `APP_VERSION` (`2026-12-21`) and `package.json` to `0.7.2` on branch `feat/v0.7.2-denoise-snr-and-dynamics-calibration` (branched from `origin/main` `d50b68a` / PR #24).
- Added `THRESHOLDS.projectedNoiseWarnDbfs = -50`, `THRESHOLDS.voiceSnrWarnDb = 34`, and raised `THRESHOLDS.limiterInterSampleMarginDb` from `0.2` to `0.3` in `src/config.js`.
- Updated `voiceFlags`, `diagVoice`, and `buildVoiceChain` in `src/rules/engine.js` to evaluate `estTotalBoostDb`, `projectedNoiseFloor`, `snrDb`, and `effectiveNoiseFloor`; triggers Slot 1 `DeNoise` (capped at `<= 40%`, conservative warning when effective noise `> -42 dBFS`, zero black-box AI recommendations) for boosted-noise or low-SNR recordings with explicit raw-to-projected plain-language explanation.
- Raised Voice `Dynamics Threshold` baseline from `postGain - 3` to `postGain + 1.0 dB`, recalibrated `dynGrCompDb = round1(clamp((1 - 1 / ratio) * 5.0, 0, 3.5))`, and routed any `MakeUp > 24.0 dB` overflow conservatively (`<= 4.0 dB`) into Slot 5 `Hard Limiter Input Boost` (`0.0 dB` otherwise).
- Converted Step 3 over-squashed LRA remediation to relative back-off (`Ratio -0.5:1` min `1.5:1`, `Threshold +3.0 dB`) with listening stop condition, and added relative step-down guidance (`max(0.3, overshoot + 0.2) dB`) for minor True Peak overshoots (`<= 0.5 dB`); rendered `item.tip` via `.qc-remedy-tip` in `src/ui/renderers.js` / `styles.css` and exported it in `formatReportText`.
- Updated `scripts/report-self-test.mjs` (`18` check groups including Check 18), `tests/app.spec.mjs`, and `tests/desktop-smoke.spec.mjs`; verified `! rg -n '0\.7\.1' tests/ scripts/ src/ index.html package.json`, `npm run build`, `npm run lint`, `npm run test:dsp` (`16` fixtures), `npm run test:report` (`18` checks), and Python Playwright 3-browser smoke (`chromium`/`firefox`/`webkit`) + Chromium E2E (`verify_v050.py`).

## 2026-12-18

### Calibrate Hard Limiter inter-sample margin, MakeUp/Track Fader loss compensation, and calibration sourceLufs (v0.7.1)
- Bumped `APP_VERSION` (`2026-12-18`) and `package.json` to `0.7.1` on branch `feat/v0.7.1-gain-and-tp-calibration` (branched from `origin/main` `2824860` / PR #23).
- Added `THRESHOLDS.limiterInterSampleMarginDb = 0.2` in `src/config.js` and updated both Voice Slot 5 `Hard Limiter` (`buildVoiceChain`) and Step 3 `Master` `Hard Limiter` remediation (`evaluateDeliveryQc`) in `src/rules/engine.js` to target `clamp(targetTp - 0.2, ...)` (e.g., `-3.2 dB` for `-3.0 dBTP`, `-1.2 dB` for `-1.0 dBTP`).
- Reordered `buildVoiceChain` so Slot 4 `Parametric Equalizer` parameters are computed before Slot 3 `Dynamics MakeUp`, adding compression attenuation compensation (`dynGrCompDb = round1(clamp((1 - 1 / ratio) * 4.0, 0, 2.8))`) and EQ cut compensation (`eqCutCompDb = round1(clamp(voiceEqNegativeCutSum * 0.25 + (voiceHpEnabled ? 0.4 : 0), 0, 1.5))`) when `flags.dynamics` is enabled while preserving `baseMakeUpDb >= 0` and strict `PR_V26_LIMITS.dynamics` (`0–24 dB`).
- Reordered `buildBgmChain` so Slot 1 `Parametric Equalizer` and Slot 2 `Dynamics` are computed before `Track Fader`, adding `bgmEqCompDb` (`clamp((activeBand2Cut + activeBand3Cut) * 0.42 + (bgmHpEnabled ? 0.5 : 0), 0, 5.0)`) and `bgmDynCompDb` (`clamp((1 - 1 / bgmRatio) * 3.5, 0, 2.5)`) to both `rawDialogueFader` and `rawNoSpeechFader` while preserving `Track Fader <= +15.0 dB` + right-click `Audio Gain` overflow split.
- Added anonymized numeric `sourceLufs` (`voice`/`mix` -> Step 1 Voice LUFS, `bgm` -> Step 2 BGM LUFS, or `null`) to `buildCalibrationEntry` and rendered the new `原始輸入 LUFS` / `原始輸入` columns in `formatCalibrationMarkdown`, `renderCalibrationLog`, and `index.html` with zero filenames or audio binaries.
- Updated `scripts/report-self-test.mjs` (`17` check groups including Check 17), `tests/app.spec.mjs`, and `tests/desktop-smoke.spec.mjs`; verified `! rg -n '0\.7\.0' tests/ scripts/ src/ index.html package.json`, `npm run build`, `npm run lint`, `npm run test:dsp` (`16` fixtures), `npm run test:report` (`17` checks), and Python Playwright 3-browser smoke (`chromium`/`firefox`/`webkit`) + Chromium E2E (`verify_v050.py`).

## 2026-12-17

### Add Step 3 three-mode QC split, PR v26 remediation tips, and anonymized calibration log (v0.7.0)
- Bumped `APP_VERSION` and `package.json` to `0.7.0` on branch `feat/v0.7.0-qc-modes-and-calibration-log` (branched from `origin/main` `6f5b836`).
- Added Step 3 output-type switching (`#qcModeSel` with `mix` default / `voice` / `bgm` in `index.html`, `QC_MODES` & `DEFAULT_QC_MODE` in `src/config.js`, and mode-aware `evaluateDeliveryQc` in `src/rules/engine.js`): `mix` enforces final loudness/peak redlines and automatically hides single-track noise/spectrum rows (`3`-row comparison); `voice` performs full `6`-row Step 1 reconciliation; `bgm` checks ducked dialogue-bed targets (e.g. `-14 - 17 = -31.0 LUFS`, `±2.0 / ±4.0 LU`) and `5`-row BGM/vocal-overlap comparison against Step 2.
- Added PR v26 real-time remediation suggestions (`remediation` in `evaluateDeliveryQc`, rendered via `renderDeliveryQc` and exported in `formatReportText`), strictly clamped to `PR_V26_LIMITS`: Master track `Hard Limiter` for peak failures, Track 1 `Audio Gain` / `MakeUp` for `voice`, Track 2 `Track Fader` (`<= +15.0 dB` with `Audio Gain` overflow split) for `bgm`, Clip Gain split / Track 2 Slot 2 `Dynamics` / relaxed `Dynamics Ratio` for LRA warnings, and explicit pass confirmation when green.
- Created `src/rules/calibration-log.js` and `#calSection` backed by `localStorage` (`audio_qc_calibration_log_v1`, max `50` entries): stores strictly anonymized numeric metrics, target settings, suggested summary, deltas, light statuses, and optional notes with zero audio binaries, zero original filenames, per-mode stats, delete/clear controls, Markdown report copy, and `audio-qc-calibration-log.json` download (and zero GitHub Issue links).
- Updated `package.json` `build`/`lint`, `scripts/report-self-test.mjs` (`16` check groups), `scripts/preview-smoke-urls.mjs`, `tests/app.spec.mjs`, and `tests/desktop-smoke.spec.mjs`; verified `npm run build`, `npm run lint`, `npm run test:dsp` (`16` fixtures), `npm run test:report` (`16` checks), `git diff --check`, and Python Playwright 3-browser smoke (`chromium`/`firefox`/`webkit`) + Chromium E2E (`verify_v050.py`).

### Add Step 3 delivery QC traffic lights, Safe Mode guardrails, and speech segment spread warning (v0.6.0)
- Bumped `APP_VERSION` and `package.json` to `0.6.0` on branch `feat/v0.6.0-qc-guardrails` (branched from `29af29c`).
- Added Step 3 delivery QC verification (`#qcSection` in `index.html`, `evaluateDeliveryQc` in `src/rules/engine.js`, `renderDeliveryQc` in `src/ui/renderers.js`, waveform `'qc'` amber styling in `src/ui/waveform.js`, and Worker/UI/live-target integration in `src/main.js`): displays 3 live PASS/WARN/FAIL traffic lights (True Peak, Integrated LUFS, Dynamics/LRA), a 6-row Before vs. After comparison table when Step 1 Voice is analyzed, 100% live recalculation on target preset/custom/format changes, and 3-second raw inspection playback + `?preview=qc` smoke state.
- Exported `SAFE_MODE_CAPS` in `src/config.js` and enforced conservative guardrails in `src/rules/engine.js` within `PR_V26_LIMITS`: Voice `DeNoise Amount <= 40%` (emitting a yellow `warning` banner when `noiseFloor > -42 dBFS` & `noiseReliable`, with zero black-box AI suggestions), `Dynamics Ratio <= 4.0:1`, and Voice `Parametric EQ` bounds (`lowMid >= -4.0 dB`, `presence <= +3.0 dB`, `air <= +1.2 dB` WAV / `+1.0 dB` lossy).
- Extracted `computeShortTerm3sBlocks` and added `analyzeSegmentSpread` in `src/dsp/analysis-core.js` to filter active 3.0s K-weighted speech blocks (`> Math.max(-55, loudAbs - 20)` LUFS, `>= 20` valid blocks), compute `segmentSpreadLu` (`P90 - P10`), flag `speechSegmentWarning` when `>= 8.0 LU` in Voice diagnostics & exported report checklists, and emit `'quiet'` / `'loud'` quick-jump markers on Voice waveforms via `resolveProblemMarkers`.
- Updated `tests/dsp-self-test.mjs` (`16` fixtures including `speech-segment-spread-detection`), `scripts/report-self-test.mjs` (`14` check groups), `tests/app.spec.mjs`, and `tests/desktop-smoke.spec.mjs`; verified `npm run build`, `npm run lint`, `node --check` on all scripts/tests, `npm run test:dsp`, `npm run test:report`, `git diff --check`, and Python Playwright 3-browser smoke (`chromium`/`firefox`/`webkit`) + Chromium E2E (`verify_v050.py`).

### Add EBU Tech 3341 / 3342 conformance tests and calibrate True Peak / LRA (v0.5.2)
- Bumped `APP_VERSION` / `package.json` to `0.5.2` on branch `feat/v0.5.2-ebu-conformance`.
- Added synthetic EBU Tech 3341 / 3342 conformance tests (`ebu-3341-1khz-reference-loudness`, `ebu-3341-dual-gating`, `ebu-3341-inter-sample-true-peak`, `ebu-3342-loudness-range`) in `tests/dsp-self-test.mjs` (`15` fixtures total).
- Verified existing `integratedLoudness` / `kwCoeffs` passed all 1 kHz reference and dual-gating checks without modification: 48 kHz stereo `-23 dBFS` `-23.0353 LUFS` (`err -0.0353 LU`), 44.1 kHz `-23.0363 LUFS` (`err -0.0363 LU`), mono RMS `-23.0353 LUFS` (`err -0.0353 LU`), mono peak `-26.0456 LUFS` (`err -0.0353 LU`), 50% silence gating `-23.1009 LUFS` (`err -0.0656 LU`), `-15 dB` background gating `-18.0988 LUFS` (`err -0.0635 LU`).
- Upgraded `truePeak` and `computeWindowPeakDb` in `src/dsp/analysis-core.js` from 4x Catmull-Rom (baseline `fs/4 45deg` error `-1.0721 dBTP`) to a 4x 12-tap Kaiser-windowed sinc polyphase FIR (`halfLen=6, beta=7.0, cutoff=0.85`), improving measured `fs/4 45deg` True Peak to `+0.0150 dBTP` (`err +0.0150 dBTP`, bit-for-bit pruned parity) and extracting `TRUE_PEAK_FIR_TAPS`.
- Implemented and exported EBU Tech 3342 `loudnessRange(channels, sr)` (3.0s K-weighted sliding blocks at 10 Hz, `-70 LUFS / -20 LU` dual gating, `P95 - P10` spread) reusing a single 100ms K-weighted sub-block pass in `analyzeAudio`, replacing the ungated 50ms mono RMS `lra` (which failed with `216.9897 dB` on signals with 5s silence) and achieving `10.0000 LU` (10 dB w/ and w/o silence), `15.0000 LU`, `0.0000 LU` (constant), and `11.5304 LU` (relative-gated). Updated UI card label in `src/ui/renderers.js` to `Loudness Range (LRA)`.
- Verified `npm run build`, `npm run lint`, `node --check` on all test/script files, `npm run test:dsp` (`15` fixtures), `npm run test:report` (`11` checks), `git diff --check`, and Python Playwright Chromium/Firefox/WebKit smoke + Chromium E2E (`verify_v050.py`).

### Align Premiere Pro v26 parameter names and hard limits (v0.5.1)
- Bumped `APP_VERSION` / `package.json` to `0.5.1` on branch `feat/v0.5.1-pr-v26-limits`.
- Exported authoritative `PR_V26_LIMITS` and `DENOISE_FOCUS_BUTTONS` in `src/config.js`, and aligned `src/rules/engine.js` with Premiere Pro v26 field names and hard numeric bounds (`Dynamics` Attack `3–10 ms` / non-negative `MakeUp`, `DeEsser: Multiband`, `Parametric Equalizer: Gain（左側總增益）` & `HP` slope `[6..48]`, `H` without Q/Width, `Hard Limiter` `Look-Ahead Time: 7 ms` `[5–20]` & `Release Time: 100 ms` `[40–200]`, `DeNoise` focus icon buttons 1–5, and `Track Fader <= +15.0 dB` / `Audio Gain` overflow split).
- Added PR v26 extreme boundary stress test suite in `scripts/report-self-test.mjs` (`11` check groups passed) and verified `npm run build`, `npm run lint`, `npm run test:dsp`, `npm run test:report`, plus Python Playwright Chromium/Firefox/WebKit smoke and Chromium E2E (`verify_v050.py`).

### Upgrade to v0.5.0 PR Audio Track Mixer pure diagnostic & parameter advisor

- Type: `refactor`, `audio logic`, `UI-only`, `test`, `documentation`
- Files: `package.json`, `index.html`, `styles.css`, `src/config.js`, `src/dsp/analysis-core.js`, `src/dsp/mastering-core.js` (deleted), `src/workers/audio-worker.js`, `src/workers/worker-client.js`, `src/rules/engine.js`, `src/audio/live-engine.js`, `src/ui/waveform.js`, `src/ui/renderers.js`, `src/main.js`, `tests/dsp-self-test.mjs`, `scripts/report-self-test.mjs`, `tests/app.spec.mjs`, `tests/desktop-smoke.spec.mjs`, `TASK_STATE.md`, `PROJECT_PROGRESS.md`, `README.md`, `docs/worklog.md`
- Completed: Removed browser manual sliders (`.fx-range`), override state, simulated A/B tuning (`buildVoiceWebAudioGraph` / `buildBgmWebAudioGraph` / `renderTrackOffline`), and WAV mastering/export (`src/dsp/mastering-core.js`, Worker `finalize-export`, export buttons, `bitDepthSel`, `bgmLevelModeSel`). Converted workflow into 2-step Voice -> BGM with prerequisite guard, `company_loud` (`-14 LUFS / -3.0 dBTP`) default, 100% real-time target recalculation, 1:1 Premiere Pro Audio Track Mixer slot alignment (Track 1 `Audio Gain` + Slots 1–5; Track 2 `Track Fader` + Slots 1–2; bottom collapsed optional Essential Sound Ducking with mutual-exclusion warning), mandatory effect/param/skip plain-language reasons, single-effect & full checklist copy, waveform peak/sibilance/noise markers (top 5 quick-jump chips), and Sticky zero-DSP 3-second raw audio inspection player with `Space` shortcut.
- Verification: `npm run build`, `npm run lint`, `node --check` on all test/script files, `npm run test:dsp` (11 fixtures), `npm run test:report` (10 checks), `npm run smoke:manual`, and `git diff --check` all passed. Node `@playwright/test` (`npm run test:e2e` / `test:smoke:browsers`) could not run directly in the offline container without `node_modules`, so equivalent verification ran via Python Playwright (`playwright 1.65.2` + `/opt/ms-playwright`) against `node scripts/dev-server.mjs`: static routes (`200` / `/.gitignore` `403`), Chromium/Firefox/WebKit desktop smoke (`1440x900` & `1024x768`), and full Chromium E2E all passed with zero local console/page errors or horizontal overflow.
- Risk: Local changes are not pushed to `origin/main`; GitHub Actions CI `Verify` (`npm ci` + Playwright specs) and real-world Premiere Pro listening validation remain pending.

## 2026-11-30

### Pin CI runner to ubuntu-24.04 and confirm Verify CI pass

- Type: `CI`, `documentation`
- Files: `.github/workflows/verify.yml`, `TASK_STATE.md`, `PROJECT_PROGRESS.md`, `docs/worklog.md`
- Completed: Pushed `f59134b` and `0310067` to `origin/main`. Observed `Verify #37` (`46284090389`) pass `npm ci`, `test:report`, and `test:dsp` but fail at `npx playwright install` because `ubuntu-latest` moved to `ubuntu26.04-x64`, which Playwright `1.55.0` does not support. Pinned `.github/workflows/verify.yml` to `ubuntu-24.04` (`ea3d720`) without changing dependency versions, pushed to `origin/main`, and synced handoff/progress docs.
- Verification: GitHub Actions `Verify #38` (`46284266057`, commit `ea3d720`) passed in 1m53s across `npm ci`, `test:report`, `test:dsp`, `npx playwright install --with-deps chromium firefox webkit`, `test:e2e`, and `test:smoke:browsers`. `git diff --check` passed.
- Risk: CI runner is pinned to `ubuntu-24.04`; evaluate upgrading Playwright in a separate task before switching back to `ubuntu-latest`. Human listening and real non-Chromium codec decoding remain unverified.

### Remove Express server and sync smoke/progress state

- Type: `build`, `documentation`
- Files: `package.json`, `server.js` (deleted), `bun.lock` (deleted), `TASK_STATE.md`, `PROJECT_PROGRESS.md`, `docs/worklog.md`
- Completed: Removed `server.js` (`0.0.0.0` Express server), `bun.lock`, `express` dependency, and `dev`/`start` scripts introduced in `4e71ec7`; restored `build` and `lint` scripts in `package.json` to `node --check audio-analysis.js && node --check app.js` without modifying `package-lock.json` (`f59134b`). Synced `TASK_STATE.md` and `PROJECT_PROGRESS.md` for `dd16e59`/`31dcfe6` (`error-voice`/`error-bgm` desktop smoke coverage) and current verification state.
- Verification: `npm.cmd ci`, `npm.cmd run lint`, `npm.cmd run test:report`, `npm.cmd run test:dsp`, and `git diff --check` passed. In local Playwright runs: `file://` asset loading passed on Chromium, Firefox, and WebKit (1/4 in `test:e2e`; 2/4 latest in `test:smoke:browsers`, with `webkit-smoke` also passing 2/2 in an earlier 3/4 run); localhost `http://127.0.0.1:8123/` checks failed locally due to host AdGuard loopback interception (`local.adguard.org` injection / `ERR_CONNECTION_RESET` / `NS_ERROR_NET_RESET` on Chromium and Firefox) and a 30s localhost `goto` timeout in the latest WebKit run.
- Risk: Local commits are not yet pushed to `origin/main`; full localhost Chromium E2E and Firefox smoke require GitHub Actions CI re-verification after push. Real non-Chromium codec decoding and human listening remain unverified.

## 2026-09-24

### Firefox and WebKit lightweight desktop smoke coverage pilot

- Type: `test`, `CI`, `documentation`
- Files: `tests/desktop-smoke.spec.mjs`, `playwright.config.mjs`, `package.json`, `.github/workflows/verify.yml`, `README.md`, `TASK_STATE.md`, `docs/worklog.md`
- Completed: Added lightweight cross-browser desktop smoke automated tests for Firefox and WebKit (`tests/desktop-smoke.spec.mjs`) covering core non-codec static and preview behaviors (homepage loading, version badge presence, control visibility, `?preview=loading`, `?preview=both` 2-track preview, viewport overflow checks at `1024x768` and `1440x900`, direct `file://` static asset loading, and zero console/page errors). Configured Playwright projects in `playwright.config.mjs`, updated `package.json` with `"test:e2e"` (Chromium full E2E) and `"test:smoke:browsers"` (Firefox/WebKit smoke), and updated GitHub Actions workflow to install dependencies and run both test suites.
- Verification: `npm run test:report`, `npm run test:dsp`, `npm run test:e2e` (4 passed), `npm run test:smoke:browsers` (4 passed across firefox-smoke and webkit-smoke), and `git diff --check` passed.
- Risk: Non-Chromium coverage is currently limited to lightweight desktop smoke testing; full synthetic WAV upload/decode regression remains Chromium-only. Real audio codec behavior and human listening remain unverified on non-Chromium browsers.

## 2026-09-09

### Git history privacy cleanup and GitHub Pages restoration

- Type: `security`, `release`, `deployment`, `documentation`
- Files: `TASK_STATE.md`, `docs/worklog.md`; no application source changes
- Completed: Audited all reachable refs, created a verified local bundle backup, and rewrote the reachable repository history in an isolated mirror so all author／committer metadata uses the project GitHub `noreply` identity with the neutral name `audio-qc-tool maintainers`. Preserved file trees and commit messages. Force-pushed the rewritten origin branches with explicit leases, changed the repository to public, and enabled GitHub Pages from `main`／`(root)`.
- Verification: 36 commits and 17 refs were checked; the rewritten history has zero non-`noreply` author／committer emails, zero credential-pattern matches, zero email-like content lines, and zero audio-like paths. All ref trees remained identical. Nine origin branches were force-pushed and their remote SHAs matched the candidate. The public Pages URL loaded `v0.3.2`; `index.html`, `styles.css`, `audio-analysis.js`, and `app.js` returned HTTP 200, with no captured console error or warning.
- Risk: The local backup bundle／mirror and reflogs still contain the pre-rewrite history and must not be shared. GitHub may retain unreachable objects or caches for an undetermined period. Human listening and non-Chromium codec coverage remain incomplete.

### v0.3.2 release finalization

- Type: `release`, `validation`, `documentation`
- Files: `audio-analysis.js`, `app.js`, `index.html`, `styles.css`, tests, version and handoff docs
- Completed: Re-reviewed and released the existing objective-correctness, anti-phase protection, recommendation wording, accessibility and desktop UI candidate as commit `a1be238`; pushed it to `origin/main` with GitHub noreply author metadata. Updated the visible release date to 2026-09-09. Upgraded `actions/checkout` and `actions/setup-node` from `v4` to `v7` in commit `b8f84a4` to use the current Node.js 24 action runtime without changing the workflow's Node.js 22 test target.
- Verification: Both classic scripts passed `node --check`; report and DSP self-tests passed; four Playwright Chromium E2E cases passed at the required desktop sizes and relevant preview/upload/error/security states; `git diff --check` passed. GitHub Actions `Verify #10` completed successfully for `a1be238`; `Verify #12` completed successfully for `b8f84a4` in 44 seconds with no annotations, confirming the Node.js 20 deprecation warning was removed.
- Risk: The repository is currently private, and GitHub Pages settings require either a plan upgrade or making the repository public; the former public Pages URL returns 404. Old Git history still contains private/company identity metadata. Human listening and non-Chromium codec coverage remain incomplete.

## 2026-08-19

### v0.3.2 objective correctness and desktop UI hardening candidate

- Type: `audio logic`, `UI-only`, `accessibility`, `test`
- Files: `audio-analysis.js`, `app.js`, `index.html`, `styles.css`, `scripts/report-self-test.mjs`, `tests/`, version and handoff docs
- Completed: Corrected short-block loudness continuity, True Peak endpoint coverage, final complete STFT-frame inclusion, Hann coherent-gain normalization, finite zero-length results, and stereo-width mapping for anti-phase material. Suppressed mono-downmix-derived recommendations when stereo correlation is negative; clarified PLR-like, noise-proxy, True Peak, limiter and BGM-masking language; separated LUFS targets from dB gain; and removed the duplicated BGM duck attenuation. Added safe filename rendering, valid custom zero handling, explicit validation, labelled controls and regions, real effect-chain buttons, stronger contrast, and long-filename containment. No listening-dependent recommendation threshold was tuned.
- Verification: Both classic scripts passed `node --check`; report and DSP self-tests passed the new deterministic and integration regressions; four Chromium E2E cases passed desktop previews, upload/replacement/rejection, accessibility/security validation, and direct `file://` loading; `git diff --check` passed. In-app browser smoke covered eight states at `1440x900` and `1024x768`, custom validation, result cards, and the Ducking section without horizontal overflow or console error/warn.
- Risk: Estimated True Peak remains a 4x Catmull-Rom approximation; analysis is synchronous once decoding begins and cannot be cancelled. Human listening, non-Chromium codec coverage, CI, and the published Pages site were not verified. This candidate is not committed or published.

## 2026-08-13

### v0.3.1 static asset split

- Type: `refactor`, `test`
- Files: `index.html`, `styles.css`, `audio-analysis.js`, `app.js`, `scripts/report-self-test.mjs`, `tests/`, version and handoff docs
- Completed: Moved the existing inline CSS unchanged to `styles.css`; moved pure DSP behind the classic `window.AudioAnalysis` namespace; moved remaining report, state and UI behavior to `app.js`. Kept relative classic assets so `file://` and GitHub Pages need no bundler or backend.
- Verification: Both scripts passed `node --check`; report and DSP self-tests passed, including the True Peak to Clip Gain integration assertion; three Chromium E2E cases passed desktop states, synthetic upload flow and direct `file://` loading; in-app browser smoke passed external assets and all preview states at `1440x900` and `1024x768` with no overflow or console error/warn. GitHub Actions passed on PR #7 before squash merge; the published Pages site shows `v0.3.1`, loads all three external assets, and has no console messages.
- Risk: This batch intentionally does not change formulas, thresholds, wording, DOM order or interactions. External relative assets must remain beside `index.html` when copied or deployed.

### v0.3.0 large-file excerpt preflight and desktop UX

- Type: `audio import`, `UI-only`, `accessibility`
- Files: `index.html`, `package.json`, `tests/app.spec.mjs`, `README.md`, `AGENTS.md`, `scripts/preview-smoke-urls.*`, `docs/preview-smoke-check.md`, `TASK_STATE.md`
- Completed: Added an object-URL metadata preflight before `arrayBuffer()`/decode (128 MiB, 300 seconds, 5-second timeout) and safe rejection that asks for a PR/AU representative excerpt. Added a large-file preview state, same-file reselect support, desktop keyboard/tab semantics, live loading/status feedback, profile-label presets, and desktop smoke coverage.
- Verification: Report and DSP self-tests passed; the report test proves oversized input does not call `arrayBuffer()` and object URLs are revoked. Two Chromium E2E cases passed synthetic WAV upload/reselect/invalid replacement/large-file rejection plus desktop state, copy, keyboard and console checks. In-app browser smoke passed `1440x900` and `1024x768` without overflow or console error/warn. GitHub Actions passed on PR #6 before squash merge.
- Risk: Metadata availability remains browser/codec dependent; unavailable or slow metadata intentionally rejects rather than attempting a memory-heavy decode.

### v0.2.1 multichannel meter safety

- Type: `audio logic`, `test`, `CI`
- Files: `index.html`, `package.json`, `package-lock.json`, `tests/`, `playwright.config.mjs`, `.github/workflows/verify.yml`, `README.md`, `TASK_STATE.md`
- Completed: Changed peak, near-peak, true-peak and DC-offset paths to preserve the worst individual channel; changed estimated integrated loudness to independently K-weight and equally sum channel block energy. Added a >2-channel caveat and reduced-confidence messaging for frequency/noise indicators derived from negative-correlation mono downmix.
- Verification: Report self-test passed; DSP self-test passed 8 deterministic fixtures; Chromium E2E passed empty/loading/both/copy/console at `1440x900` and `1024x768`; localhost browser smoke showed no horizontal overflow or console error/warn. GitHub Actions passed on PR #5 before squash merge.
- Risk: This is still browser-side estimated analysis. Downmix-derived spectrum/noise indicators can be misleading for phase-cancelled material; no large-file behavior was changed.

## 2026-08-12

### Visible v0.2.0 and desktop-first support

- Type: `UI-only`, `refactor`
- Files: `index.html`, `package.json`, `scripts/report-self-test.mjs`, `README.md`, `AGENTS.md`, `.codex/skills/ui-smoke-check/`, `docs/preview-smoke-check.md`, `docs/iteration-checklist.md`, `TASK_STATE.md`
- Completed: Added the visible `v0.2.0 · 更新 2026-08-12` badge and the same metadata to copied reports; aligned package version, release guidance, project rules, and UI verification guidance around PC/desktop browser support.
- Verification: Report self-test passed with `interaction: "passed"`; static version consistency and `git diff --check` passed; localhost browser checks covered empty, voice, BGM, both, error, loading, report-copy feedback, and no horizontal overflow or console error at `1440x900` and approximately `1024x768`. PR #4 was marked Ready, squash merged, and the published Pages site was confirmed at `v0.2.0`.
- Risk: Mobile is no longer a required acceptance target. The skill validator could not run because the host Python lacks `PyYAML`; frontmatter and `agents/openai.yaml` were reviewed directly.

## 2026-08-05

### Interaction race regression coverage and copy feedback hardening

- Type: `UI-only`, `audio logic`
- Files: `index.html`, `scripts/report-self-test.mjs`, `docs/worklog.md`, `TASK_STATE.md`
- Completed: Preserved a fixed idle template for the report-copy button so rapid feedback cannot lose its SVG or label; expanded the VM interaction self-test to drive stale successful and failed `handleFile()` runs instead of checking run-token helpers alone.
- Verification: `git diff --check` and the report self-test passed with `interaction: "passed"`. Localhost browser checks covered desktop and `390x844` empty, voice, BGM, both, error, and loading states; rapid copy feedback; one private local WAV success; invalid replacement cleanup; and no browser console errors or page-level horizontal overflow.
- Risk: Browser file-chooser latency prevented a fresh two-file overlap in this run, so parallel loading relies on the direct automated test plus the 2026-08-04 browser record. Replaced decode work is still not cancelled, and human listening remains pending.

## 2026-08-04

### Concurrent analysis state hardening

- Type: `UI-only`, `audio logic`
- Files: `index.html`, `scripts/report-self-test.mjs`, `docs/worklog.md`
- Completed: Added per-track analysis run tokens so only the newest selection may render its result or error, and a shared active-analysis count so the loading overlay stays until all active tracks finish.
- Verification: Report self-test covers stale same-track tokens and parallel loading; localhost browser checks covered a successful real WAV upload, copy feedback, failed replacement cleanup, two overlapping local WAV analyses, desktop previews, and `390x844` mobile loading/error/both previews with no horizontal overflow.
- Risk: Replaced analyses are ignored at render time but are not cancelled, so stale browser decode work can still consume CPU and memory. Human listening and any threshold change remain pending.

## 2026-08-03

### Upload-state and peak-warning hardening

- Type: `audio logic`, `UI-only`
- Files: `index.html`, `scripts/report-self-test.mjs`, `docs/worklog.md`
- Completed: Clear stale track, mix, badge, and report-copy state before replacement analysis; reframe near-full-scale samples as a clipping-risk indicator; add visible clipboard failure feedback.
- Verification: Expanded report self-test covers near-full-scale wording, stale-state clearing, and clipboard failure feedback; localhost browser checks covered two real WAV uploads, copy feedback, failed replacement, desktop preview states, and `390x844` mobile `?preview=both`.
- Risk: Human listening remains pending, so no noise, dynamics, or EQ threshold was changed.

## 2026-07-31

### Real audio report extraction

- Type: `audio logic`
- Files: `docs/audio-spot-check-results.md`, `docs/worklog.md`
- Completed: Recorded current tool output for two local mono voice WAV files without committing private audio; both samples showed low estimated loudness, raised noise floor, wide dynamics, and Clip Gain safety-cap behavior.
- Verification: Local static server loaded at `http://127.0.0.1:8123/`; the current `index.html` analysis/report functions were run against both WAV files.
- Risk: Human listening was not performed by Codex, so threshold changes remain blocked until audible match/miss/overreaction is confirmed.

### Real audio spot check workflow

- Type: `audio logic`, `refactor`
- Files: `docs/audio-spot-check.md`, `README.md`, `docs/iteration-checklist.md`, `.gitignore`, `index.html`
- Completed: Added a real-audio spot check workflow, ignored local private audio media, and aligned Clip Gain risk wording with the same 1 dB peak safety margin used by effect recommendations.
- Verification: Two full mono voice WAV files and one 5-minute excerpt from a large stereo WAV were analyzed with the current browser-analysis functions.
- Risk: The large stereo WAV was not analyzed end-to-end because hour-long uncompressed files remain a browser memory/performance risk.

### Analysis wording and heuristic framing pass

- Type: `audio logic`, `UI-only`
- Files: `index.html`
- Completed: Reframed remaining QC, measurement, standard, and safety wording toward browser-side estimates and beginner tuning suggestions; fixed mobile preview overflow from chain/path/table content.
- Verification: PowerShell smoke URL helper, PowerShell parser checks, `git diff --check`, report self-test through Codex Node REPL, localhost UI smoke on desktop and `390x844`, and GitHub Pages basic load check.
- Risk: Audio measurements remain heuristic estimates and still need real audio spot checks before expanding analysis claims.

### Repo-local Codex workflow setup

- Type: `refactor`
- Files: `.codex/skills/`, `docs/codex-workflow.md`, `docs/iteration-checklist.md`
- Completed: Added repo-local review and UI smoke-check guidance for future Codex iterations.
- Verification: Basic file presence and content checks.
- Risk: Future Codex skill auto-trigger behavior still needs observation in new threads.

### UI report guard and conservative wording

- Type: `UI-only`, `audio logic`
- Files: `index.html`
- Completed: Guarded copy report behavior before analysis and reduced overconfident positive wording.
- Verification: Preview states and report self-test were checked in prior iteration.
- Risk: Audio measurements remain browser-side heuristic estimates, not standards-grade QC.

### Preview smoke check documentation

- Type: `UI-only`
- Files: `docs/preview-smoke-check.md`
- Completed: Documented localhost preview URLs for empty, loading, error, and result states.
- Verification: Static URL check against `index.html` preview parameters.
- Risk: Manual browser check still required for real visual confirmation.

### Lightweight helper commands

- Type: `refactor`
- Files: `package.json`, `scripts/preview-smoke-urls.mjs`, `scripts/report-self-test.mjs`
- Completed: Added no-dependency npm helper entries for serving, manual smoke URL listing, and report self-test.
- Verification: Package scripts parsed; report self-test passed through Codex Node environment.
- Risk: Local machine PATH currently lacks `node` and `npm`.

### PowerShell fallbacks

- Type: `refactor`
- Files: `scripts/serve.ps1`, `scripts/preview-smoke-urls.ps1`, `README.md`, `docs/preview-smoke-check.md`, `docs/codex-workflow.md`
- Completed: Added Python-backed PowerShell helpers for environments without Node/npm.
- Verification: PowerShell preview URL script ran; both `.ps1` files passed parser checks.
- Risk: `serve.ps1` was not left running after verification to avoid occupying the terminal.

### Sync and portability checklist

- Type: `refactor`
- Files: `docs/sync-and-portability.md`, `README.md`, `docs/codex-workflow.md`
- Completed: Documented GitHub sync, portable folder contents, and GitHub Pages constraints.
- Verification: Static checks confirmed coverage of Git commands, portable files, `.codex/skills/`, and GitHub Pages notes.
- Risk: Current machine PATH lacks `git`, so repository status and commit state were not checked.
