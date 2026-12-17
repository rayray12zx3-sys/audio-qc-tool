# Project Progress — PR Audio Track Mixer 音訊診斷與參數顧問

此頁是 derived coordination view；現況仍以 `TASK_STATE.md`、實際 repository state、測試／CI evidence 與 `docs/worklog.md` 為準。

Last verified: 2026-12-17

## Current state

- Phase: **v0.5.0 refactor complete (local verification passed; pending push / CI & PR practical validation)**
- Current milestone progress: **N/A** — repository 尚未定義帶固定 denominator 的後續 bounded milestone
- Current validation gate: **真實人聲＋BGM 樣本於 Premiere Pro 實測與遠端 GitHub Actions CI Verify**
- Current blocker: 本地容器無 `node_modules`（`npm run test:e2e` 需於本機或 GitHub Actions `npm ci` 後執行）；本地已以 Python Playwright 完成等價 Chromium E2E 與三瀏覽器 smoke 驗證
- Next action: 審核變更並推播至 `origin/main` 觸發 CI `Verify`，並以真實影片素材進行 PR 實套耳聽檢查
- Exit condition: GitHub Actions `Verify` 全數通過，且真實素材於 PR Audio Track Mixer 實套後的聽感與門檻評估完成記錄

## Compressed progress tree

```mermaid
flowchart TD
    P[audio-qc-tool] --> R[✅ v0.3.2 static / Pages baseline]
    P --> M[✅ v0.4.0 ES Modules & Web Worker split]
    P --> V5[✅ v0.5.0 PR Audio Track Mixer 純診斷顧問重構]
    V5 --> CI[🟡 Push & GitHub Actions Verify / PR 實測 · CURRENT]
    CI --> T[⬜ Threshold calibration if needed]
```

## Active path

```text
v0.4.0 ES Modules + Worker architecture
└─ v0.5.0 PR Audio Track Mixer pure diagnostic advisor (local uncommitted)
   └─ User review & push -> GitHub Actions Verify + real PR listening check  ← CURRENT
      └─ Optional follow-up calibration based on real listening notes
```

## Evidence

| Area | State | Evidence |
| --- | --- | --- |
| v0.5.0 pure static subtraction | COMPLETE | `src/dsp/mastering-core.js`、匯出路徑與網頁滑桿已移除；`npm run build` / `lint` 全數通過（2026-12-17） |
| DSP markers & -3.0 dBTP tests | COMPLETE | `npm run test:dsp` 11 項測試全數通過（含公司 `-3.0 dBTP` 峰值、齒音、底噪標記與 Top-5 上限）（2026-12-17） |
| PR Mixer rules & report tests | COMPLETE | `npm run test:report` 10 項自檢全數通過（含 1:1 PR 欄位、兩步驟基準、即時重算與全白話原因非空）（2026-12-17） |
| Local Chromium E2E & 3-browser smoke | COMPLETE (Python Playwright) | 透過 VM 預裝 Python Playwright + `/opt/ms-playwright` 驗證靜態路由、`chromium`/`firefox`/`webkit` smoke 與完整 Chromium E2E 全數通過（2026-12-17） |
| GitHub Actions CI (`test:e2e` / `test:smoke:browsers`) | PENDING | `tests/app.spec.mjs` 與 `tests/desktop-smoke.spec.mjs` 已更新並通過語法檢查，待 push 至 GitHub 執行遠端 CI |
| Human listening in PR | PENDING | 尚未於真實 Premiere Pro 專案進行實套耳聽紀錄 |

## Why no percentage

目前沒有正式宣告帶固定分母的長期里程碑；為避免以主觀百分比誤導現況，本頁依 `AGENTS.md` 維持顯示 `N/A`，進度以實際測試與驗證證據為準。
