# Project Progress — PR Audio Track Mixer 音訊診斷與參數顧問

此頁是 derived coordination view；現況仍以 `TASK_STATE.md`、實際 repository state、測試／CI evidence 與 `docs/worklog.md` 為準。

Last verified: 2026-12-17

## Current state

- Phase: **v0.6.0 delivery QC traffic lights, Safe Mode guardrails & speech segment spread warning (ready for PR & CI validation)**
- Current milestone progress: **N/A** — repository 尚未定義帶固定 denominator 的後續 bounded milestone
- Current validation gate: **真實人聲＋BGM＋PR 匯出成品於 Premiere Pro v26 實測與遠端 GitHub Actions CI Verify**
- Current blocker: 本地容器無 `node_modules`（`npm run test:e2e` 需於本機或 GitHub Actions `npm ci` 後執行）；本地已以 Python Playwright 完成等價瀏覽器驗證架構
- Next action: 推送 `feat/v0.6.0-qc-guardrails` 建立指向 `main` 的 PR 以觸發 CI `Verify`，並以真實影片素材進行 PR v26 實套與 Step 3 交片複檢確認
- Exit condition: GitHub Actions `Verify` 全數通過，且真實素材於 PR v26 Audio Track Mixer 實套與 Step 3 交片複檢的聽感評估完成記錄

## Compressed progress tree

```mermaid
flowchart TD
    P[audio-qc-tool] --> R[✅ v0.3.2 static / Pages baseline]
    P --> M[✅ v0.4.0 ES Modules & Web Worker split]
    P --> V5[✅ v0.5.0 PR Audio Track Mixer 純診斷顧問重構]
    V5 --> V51[✅ v0.5.1 PR v26 參數名稱與硬性上下限對齊]
    V51 --> V52[✅ v0.5.2 EBU Tech 3341 / 3342 合規與 True Peak / LRA 校準]
    V52 --> V60[✅ v0.6.0 Step 3 交片複檢、Safe Mode 護欄與段落落差警告]
    V60 --> CI[🟡 PR & GitHub Actions Verify / PR v26 實測 · CURRENT]
    CI --> T[⬜ Threshold calibration if needed]
```

## Active path

```text
v0.5.0 PR Audio Track Mixer pure diagnostic advisor (merged)
└─ v0.5.1 PR v26 parameter names & hard limits alignment (merged)
   └─ v0.5.2 EBU Tech 3341 / 3342 conformance & True Peak / LRA calibration (merged)
      └─ v0.6.0 Step 3 delivery QC lights, Safe Mode caps & speech segment spread warning (feat/v0.6.0-qc-guardrails)
         └─ PR -> GitHub Actions Verify + real PR v26 listening check  ← CURRENT
            └─ Optional follow-up calibration based on real listening notes
```

## Evidence

| Area | State | Evidence |
| --- | --- | --- |
| v0.5.2 EBU 3341 / 3342 calibration | COMPLETE | PR #21 (`29af29c`) 已合併至 `main`（2026-12-17） |
| v0.6.0 Step 3 delivery QC & comparison | COMPLETE | `evaluateDeliveryQc` ＋ `#qcSection`（3 紅綠燈號、Step 1 原音在場時顯示 6 項改前／改後對帳表、全目標切換即時重算、3 秒原音查核與 `?preview=qc`）（2026-12-17） |
| v0.6.0 Safe Mode caps & segment spread | COMPLETE | `SAFE_MODE_CAPS`（DeNoise `<= 40%`＋重度底噪提醒、Ratio `<= 4.0:1`、EQ `-4.0` / `+3.0` / `+1.2 dB`）＋ 3.0s 語音 `P90 - P10` 段落落差偵測（`>= 8.0 LU` 警告與 `quiet`/`loud` 波形跳轉標記）（2026-12-17） |
| DSP EBU + segment spread tests | COMPLETE | `npm run test:dsp` 16 項測試全數通過（含 EBU 3341/3342 合規與 10 dB 段落落差 `10 LU` / 穩定語音 `0 LU` 驗證）（2026-12-17） |
| Rules, Safe Mode & QC self-tests | COMPLETE | `npm run test:report` 14 項自檢全數通過（`APP_VERSION === '0.6.0'`、Safe Mode 上限、Step 3 PASS/WARN/FAIL 對帳、段落落差與 PR v26 壓力測試）（2026-12-17） |
| Local Chromium E2E & 3-browser smoke | COMPLETE (Python Playwright) | 透過 VM 預裝 Python Playwright + `/opt/ms-playwright` 驗證靜態路由、`chromium`/`firefox`/`webkit` smoke（含 `v0.6.0` 與 `?preview=qc`）及完整 Chromium E2E（含 Step 3 實傳複檢）全數通過（2026-12-17） |
| GitHub Actions CI (`test:e2e` / `test:smoke:browsers`) | PENDING | `tests/app.spec.mjs` 與 `tests/desktop-smoke.spec.mjs` 已更新至 `v0.6.0`，待推送 PR 執行遠端 CI |
| Human listening in PR | PENDING | 尚未於真實 Premiere Pro v26 專案進行實套與 Step 3 複檢耳聽紀錄 |

## Why no percentage

目前沒有正式宣告帶固定分母的長期里程碑；為避免以主觀百分比誤導現況，本頁依 `AGENTS.md` 維持顯示 `N/A`，進度以實際測試與驗證證據為準。
