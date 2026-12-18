# Project Progress — PR Audio Track Mixer 音訊診斷與參數顧問

此頁是 derived coordination view；現況仍以 `TASK_STATE.md`、實際 repository state、測試／CI evidence 與 `docs/worklog.md` 為準。

Last verified: 2026-12-18

## Current state

- Phase: **v0.7.1 acoustic formula calibration & anonymized sourceLufs logging (PR #23 v0.7.0 merged; ready for PR & CI validation)**
- Current milestone progress: **N/A** — repository 尚未定義帶固定 denominator 的後續 bounded milestone
- Current validation gate: **真實人聲＋BGM＋PR 匯出成品於 Premiere Pro v26 實測與遠端 GitHub Actions CI Verify**
- Current blocker: 本地容器無 `node_modules`（`npm run test:e2e` 需於本機或 GitHub Actions `npm ci` 後執行）；本地已以 Python Playwright 完成等價瀏覽器驗證架構
- Next action: 推送 `feat/v0.7.1-gain-and-tp-calibration` 建立指向 `main` 的 PR 以觸發 CI `Verify`，並以真實影片素材累積 3–5 筆含 `sourceLufs` 之去識別化校準紀錄
- Exit condition: GitHub Actions `Verify` 全數通過，且真實素材於 PR v26 Audio Track Mixer 實套與三模式 Step 3 複檢評估完成記錄

## Compressed progress tree

```mermaid
flowchart TD
    P[audio-qc-tool] --> R[✅ v0.3.2 static / Pages baseline]
    P --> M[✅ v0.4.0 ES Modules & Web Worker split]
    P --> V5[✅ v0.5.0 PR Audio Track Mixer 純診斷顧問重構]
    V5 --> V51[✅ v0.5.1 PR v26 參數名稱與硬性上下限對齊]
    V51 --> V52[✅ v0.5.2 EBU Tech 3341 / 3342 合規與 True Peak / LRA 校準]
    V52 --> V60[✅ v0.6.0 Step 3 交片複檢、Safe Mode 護欄與段落落差警告]
    V60 --> V70[✅ v0.7.0 Step 3 三模式分流、PR 補救微調與去識別化校準紀錄本]
    V70 --> V71[✅ v0.7.1 Limiter 0.2 dB 緩衝、MakeUp/Fader 損耗補償與 sourceLufs]
    V71 --> CI[🟡 PR & GitHub Actions Verify / PR v26 實測 · CURRENT]
    CI --> T[⬜ Threshold calibration from 3-5 calibration entries]
```

## Active path

```text
v0.5.0–v0.7.0 PR Audio Track Mixer advisor + Safe Mode + Step 3 3-mode QC + calibration log (merged)
└─ v0.7.1 Limiter 0.2 dB margin, MakeUp/Fader loss compensation & sourceLufs (feat/v0.7.1-gain-and-tp-calibration)
   └─ PR -> GitHub Actions Verify + real PR v26 listening check  ← CURRENT
      └─ Accumulate 3-5 anonymized entries to evaluate further tuning
```

## Evidence

| Area | State | Evidence |
| --- | --- | --- |
| v0.7.0 Step 3 3-mode QC & calibration log | COMPLETE | PR #23 (`2824860`) 已合併至 `main`（2026-12-17） |
| v0.7.1 Limiter 0.2 dB margin & gain compensation | COMPLETE | Voice Slot 5 `Hard Limiter` 與 Step 3 `Master` 補救預留 `0.2 dB`（`-3.2` / `-1.2 dB`）；`Dynamics MakeUp` 納入壓縮＋EQ 損耗補償；BGM `Track Fader` 納入 EQ＋Dynamics 損耗補償並維持 `<= +15.0 dB` 溢位拆段（2026-12-18） |
| v0.7.1 anonymized `sourceLufs` log column | COMPLETE | `buildCalibrationEntry`、`formatCalibrationMarkdown` 與 `renderCalibrationLog` 新增純數值 `sourceLufs` 與「原始輸入 LUFS」欄，維持零檔名／零音檔（2026-12-18） |
| DSP conformance & segment spread tests | COMPLETE | `npm run test:dsp` 16 項測試全數通過（2026-12-18） |
| Rules, calibration math & sourceLufs tests | COMPLETE | `npm run test:report` 17 項自檢全數通過（`APP_VERSION === '0.7.1'`、`0.2 dB` 緩衝、`MakeUp`/`Track Fader` 損耗補償與 `sourceLufs` 去識別化驗證）（2026-12-18） |
| Local Chromium E2E & 3-browser smoke | COMPLETE (Python Playwright) | 透過 VM 預裝 Python Playwright + `/opt/ms-playwright` 驗證靜態路由、`chromium`/`firefox`/`webkit` smoke（含 `v0.7.1`、`-3.2 dB`、`?preview=qc` 三模式切換）及完整 Chromium E2E（含 `-1.2 dB` 與校準紀錄寫入數值 `sourceLufs`／去識別化／清空）全數通過（2026-12-18） |
| GitHub Actions CI (`test:e2e` / `test:smoke:browsers`) | PENDING | `tests/app.spec.mjs` 與 `tests/desktop-smoke.spec.mjs` 已更新至 `v0.7.1`，待推送 PR 執行遠端 CI |
| Human listening & 3-5 calibration samples | PENDING | 尚未於真實 Premiere Pro v26 專案進行實套耳聽與累積校準樣本 |

## Why no percentage

目前沒有正式宣告帶固定分母的長期里程碑；為避免以主觀百分比誤導現況，本頁依 `AGENTS.md` 維持顯示 `N/A`，進度以實際測試與驗證證據為準。
