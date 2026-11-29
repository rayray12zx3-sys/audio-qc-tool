# Project Progress — 音檔調音工具

此頁是 derived coordination view；現況仍以 `TASK_STATE.md`、實際 repository state、測試／CI evidence 與 `docs/worklog.md` 為準。

Last verified: 2026-11-30

## Current state

- Phase: **Post-release validation / maintenance**
- Current milestone progress: **N/A** — repository 尚未定義新的 bounded milestone 與 required denominator
- Current validation gate: **真實音檔人工聆聽**
- Current blocker: 無技術 blocker；threshold 調整刻意等待 human listening evidence
- Next action: 對真實樣本記錄 matched / missed / overreacted（並另案升級 Playwright 以支援新 runner 後再評估回到 `ubuntu-latest`）
- Exit condition: 聆聽結果已記錄，並對主觀 threshold 是否需要調整做出明確決策

## Compressed progress tree

```mermaid
flowchart TD
    P[音檔調音工具] --> R[✅ v0.3.2 release / history / Pages baseline]
    P --> S[✅ Static-only build & lockfile restored]
    P --> X[✅ Cross-browser smoke expanded & Verify #38 passed]
    P --> H[🟡 Human listening validation · CURRENT]
    H --> T[⬜ Threshold decision / bounded follow-up]
    T --> L[⬜ Optional later work: Worker / cancellation / Final Mix QC]
```

## Active path

```text
v0.3.2 baseline
└─ Static-only build fix, smoke sync & CI runner pin (f59134b..ea3d720)
   └─ Human listening validation  ← CURRENT
      └─ Threshold decision
         └─ only then create a bounded follow-up milestone if needed
```

## Evidence

| Area | State | Evidence |
| --- | --- | --- |
| v0.3.2 baseline | COMPLETE | release/history/privacy/Pages state recorded in `TASK_STATE.md` |
| Static-only build & lockfile | COMPLETE | `server.js` / `bun.lock` / `express` removed in `f59134b`; `npm ci`, `lint`, and `git diff --check` pass (2026-11-30) |
| DSP/report self-tests | COMPLETE | `npm run test:report` and `npm run test:dsp` pass (2026-11-30) |
| Chromium full E2E | COMPLETE | `Verify #38` (`46284266057`) at `ea3d720` passed on `ubuntu-24.04` (2026-11-30); local `file://` passed, local HTTP blocked by host AdGuard |
| Firefox/WebKit desktop smoke | COMPLETE | `dd16e59` / `31dcfe6` added `error-voice` / `error-bgm`; `Verify #38` (`46284266057`) at `ea3d720` passed on `ubuntu-24.04` (2026-11-30) |
| Human listening | ACTIVE / external | explicitly still pending in `TASK_STATE.md` |
| Threshold tuning | DEFERRED | intentionally blocked from change until listening evidence exists |

## Why no percentage

目前沒有正式宣告下一個 bounded milestone，也沒有固定 required-item denominator。為避免把維護型專案偽裝成可計算的 lifetime completion，本頁暫時顯示 `N/A`，直到下一個 milestone 有明確 scope 與 exit criteria。
