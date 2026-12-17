# Project Progress — PR Audio Track Mixer 音訊診斷與參數顧問

此頁是 derived coordination view；現況仍以 `TASK_STATE.md`、實際 repository state、測試／CI evidence 與 `docs/worklog.md` 為準。

Last verified: 2026-12-17

## Current state

- Phase: **v0.5.1 PR v26 parameter names & hard limits alignment complete (local verification passed; pending PR review / CI & PR practical validation)**
- Current milestone progress: **N/A** — repository 尚未定義帶固定 denominator 的後續 bounded milestone
- Current validation gate: **真實人聲＋BGM 樣本於 Premiere Pro v26 實測與遠端 GitHub Actions CI Verify**
- Current blocker: 本地容器無 `node_modules`（`npm run test:e2e` 需於本機或 GitHub Actions `npm ci` 後執行）；本地已以 Python Playwright 完成等價 Chromium E2E 與三瀏覽器 smoke 驗證
- Next action: 推送 `feat/v0.5.1-pr-v26-limits` 建立指向 `main` 的 PR 以觸發 CI `Verify`，並以真實影片素材進行 PR v26 實套耳聽檢查
- Exit condition: GitHub Actions `Verify` 全數通過，且真實素材於 PR v26 Audio Track Mixer 實套後的聽感與門檻評估完成記錄

## Compressed progress tree

```mermaid
flowchart TD
    P[audio-qc-tool] --> R[✅ v0.3.2 static / Pages baseline]
    P --> M[✅ v0.4.0 ES Modules & Web Worker split]
    P --> V5[✅ v0.5.0 PR Audio Track Mixer 純診斷顧問重構]
    V5 --> V51[✅ v0.5.1 PR v26 參數名稱與硬性上下限對齊]
    V51 --> CI[🟡 PR & GitHub Actions Verify / PR v26 實測 · CURRENT]
    CI --> T[⬜ Threshold calibration if needed]
```

## Active path

```text
v0.4.0 ES Modules + Worker architecture
└─ v0.5.0 PR Audio Track Mixer pure diagnostic advisor (merged to main)
   └─ v0.5.1 PR v26 parameter names & hard limits alignment (feat/v0.5.1-pr-v26-limits)
      └─ PR -> GitHub Actions Verify + real PR v26 listening check  ← CURRENT
         └─ Optional follow-up calibration based on real listening notes
```

## Evidence

| Area | State | Evidence |
| --- | --- | --- |
| v0.5.0 pure static subtraction | COMPLETE | `src/dsp/mastering-core.js`、匯出路徑與網頁滑桿已移除；`npm run build` / `lint` 全數通過（2026-12-17） |
| v0.5.1 PR v26 limits & naming alignment | COMPLETE | `src/config.js` 匯出 `PR_V26_LIMITS` 與 `DENOISE_FOCUS_BUTTONS`；`src/rules/engine.js` 對齊 Attack `3–10 ms`、非負 `MakeUp`、`DeEsser: Multiband`、`Parametric EQ: Gain（左側總增益）`、`HP` 合法斜率、`H` 無 Q/Width、`Hard Limiter` `Look-Ahead Time`/`Release Time`、與 `Track Fader <= +15.0 dB` / `Audio Gain` 拆段（2026-12-17） |
| DSP markers & -3.0 dBTP tests | COMPLETE | `npm run test:dsp` 11 項測試全數通過（含公司 `-3.0 dBTP` 峰值、齒音、底噪標記與 Top-5 上限）（2026-12-17） |
| PR Mixer rules & extreme stress tests | COMPLETE | `npm run test:report` 11 項自檢全數通過（含 PR v26 極端邊界壓力測試：`-50 LUFS`、`-4 LUFS / +1 dBTP`、`PLR/LRA 50`、極端齒音、5 組 DeNoise Focus 與 `-55 LUFS` BGM 溢位拆段）（2026-12-17） |
| Local Chromium E2E & 3-browser smoke | COMPLETE (Python Playwright) | 透過 VM 預裝 Python Playwright + `/opt/ms-playwright` 驗證靜態路由、`chromium`/`firefox`/`webkit` smoke 與完整 Chromium E2E（含 `Multiband`、`Gain（左側總增益）`、`Look-Ahead Time`）全數通過（2026-12-17） |
| GitHub Actions CI (`test:e2e` / `test:smoke:browsers`) | PENDING | `tests/app.spec.mjs` 與 `tests/desktop-smoke.spec.mjs` 已更新至 `v0.5.1` 並通過語法檢查，待推送 PR 執行遠端 CI |
| Human listening in PR | PENDING | 尚未於真實 Premiere Pro v26 專案進行實套耳聽紀錄 |

## Why no percentage

目前沒有正式宣告帶固定分母的長期里程碑；為避免以主觀百分比誤導現況，本頁依 `AGENTS.md` 維持顯示 `N/A`，進度以實際測試與驗證證據為準。
