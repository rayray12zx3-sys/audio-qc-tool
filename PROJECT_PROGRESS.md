# Project Progress — PR Audio Track Mixer 音訊診斷與參數顧問

此頁是 derived coordination view；現況仍以 `TASK_STATE.md`、實際 repository state、測試／CI evidence 與 `docs/worklog.md` 為準。

Last verified: 2026-12-17

## Current state

- Phase: **v0.5.2 EBU Tech 3341 / 3342 conformance tests & True Peak / LRA calibration (ready for PR & CI validation)**
- Current milestone progress: **N/A** — repository 尚未定義帶固定 denominator 的後續 bounded milestone
- Current validation gate: **真實人聲＋BGM 樣本於 Premiere Pro v26 實測與遠端 GitHub Actions CI Verify**
- Current blocker: 本地容器無 `node_modules`（`npm run test:e2e` 需於本機或 GitHub Actions `npm ci` 後執行）；本地已以 Python Playwright 完成等價瀏覽器驗證架構
- Next action: 推送 `feat/v0.5.2-ebu-conformance` 建立指向 `main` 的 PR 以觸發 CI `Verify`，並以真實影片素材進行 PR v26 實套耳聽檢查
- Exit condition: GitHub Actions `Verify` 全數通過，且真實素材於 PR v26 Audio Track Mixer 實套後的聽感與門檻評估完成記錄

## Compressed progress tree

```mermaid
flowchart TD
    P[audio-qc-tool] --> R[✅ v0.3.2 static / Pages baseline]
    P --> M[✅ v0.4.0 ES Modules & Web Worker split]
    P --> V5[✅ v0.5.0 PR Audio Track Mixer 純診斷顧問重構]
    V5 --> V51[✅ v0.5.1 PR v26 參數名稱與硬性上下限對齊]
    V51 --> V52[✅ v0.5.2 EBU Tech 3341 / 3342 合規與 True Peak / LRA 校準]
    V52 --> CI[🟡 PR & GitHub Actions Verify / PR v26 實測 · CURRENT]
    CI --> T[⬜ Threshold calibration if needed]
```

## Active path

```text
v0.5.0 PR Audio Track Mixer pure diagnostic advisor (merged)
└─ v0.5.1 PR v26 parameter names & hard limits alignment (merged)
   └─ v0.5.2 EBU Tech 3341 / 3342 conformance & True Peak / LRA calibration (feat/v0.5.2-ebu-conformance)
      └─ PR -> GitHub Actions Verify + real PR v26 listening check  ← CURRENT
         └─ Optional follow-up calibration based on real listening notes
```

## Evidence

| Area | State | Evidence |
| --- | --- | --- |
| v0.5.1 PR v26 limits & naming alignment | COMPLETE | PR #20 (`111d052`) 已合併至 `main`（2026-12-17） |
| v0.5.2 True Peak 4x FIR & EBU 3342 LRA | COMPLETE | `src/dsp/analysis-core.js` 升級 `truePeak`/`computeWindowPeakDb` 為 4x 12-tap Kaiser-sinc FIR（ISP 誤差自 `-1.0721` 降至 `+0.0150 dBTP`）並實作匯出 EBU Tech 3342 雙門控 `loudnessRange`（10 dB 含靜音實測 `10.0000 LU`）；既有 `integratedLoudness` / `kwCoeffs` 誤差 `<= 0.0656 LU` 保持未改動（2026-12-17） |
| DSP EBU 3341 / 3342 conformance tests | COMPLETE | `npm run test:dsp` 15 項測試全數通過（含 1 kHz 參考 `-0.0353 LU`、`-70 LUFS / -10 LU` gating `-0.0656 / -0.0635 LU`、`fs/4 45°` ISP `+0.0150 dBTP` 與 EBU 3342 LRA `10.0 / 15.0 / 0.0 / 11.53 LU`）（2026-12-17） |
| PR Mixer rules & extreme stress tests | COMPLETE | `npm run test:report` 11 項自檢全數通過（`APP_VERSION === '0.5.2'` 與 PR v26 極端邊界壓力測試）（2026-12-17） |
| Local Chromium E2E & 3-browser smoke | COMPLETE (Python Playwright) | 透過 VM 預裝 Python Playwright + `/opt/ms-playwright` 驗證靜態路由、`chromium`/`firefox`/`webkit` smoke（含 `v0.5.2`）與完整 Chromium E2E 全數通過（2026-12-17） |
| GitHub Actions CI (`test:e2e` / `test:smoke:browsers`) | PENDING | `tests/app.spec.mjs` 與 `tests/desktop-smoke.spec.mjs` 已更新至 `v0.5.2`，待推送 PR 執行遠端 CI |
| Human listening in PR | PENDING | 尚未於真實 Premiere Pro v26 專案進行實套耳聽紀錄 |

## Why no percentage

目前沒有正式宣告帶固定分母的長期里程碑；為避免以主觀百分比誤導現況，本頁依 `AGENTS.md` 維持顯示 `N/A`，進度以實際測試與驗證證據為準。
