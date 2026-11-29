# Project Progress — 音檔調音工具

此頁是 derived coordination view；現況仍以 `TASK_STATE.md`、實際 repository state、測試／CI evidence 與 `docs/worklog.md` 為準。

Last verified: 2026-11-30

## Current state

- Phase: **Post-release validation / maintenance**
- Current milestone progress: **N/A** — repository 尚未定義新的 bounded milestone 與 required denominator
- Current validation gate: **真實音檔人工聆聽（並待 push 後由 GitHub Actions 複核 CI）**
- Current blocker: 無產品／程式技術 blocker；threshold 調整刻意等待 human listening evidence（本機 Chromium/Firefox localhost 測試受本機 AdGuard HTTP 過濾干擾）
- Next action: 推送靜態修正與文件同步 commits 至 `origin/main` 確認 CI 全綠，並對真實樣本記錄 matched / missed / overreacted
- Exit condition: 聆聽結果已記錄，並對主觀 threshold 是否需要調整做出明確決策

## Compressed progress tree

```mermaid
flowchart TD
    P[音檔調音工具] --> R[✅ v0.3.2 release / history / Pages baseline]
    P --> S[✅ Static-only build & lockfile restored]
    P --> X[🟡 Cross-browser smoke expanded · CI re-verify pending push]
    P --> H[🟡 Human listening validation · CURRENT]
    H --> T[⬜ Threshold decision / bounded follow-up]
    T --> L[⬜ Optional later work: Worker / cancellation / Final Mix QC]
```

## Active path

```text
v0.3.2 baseline
└─ Static-only build fix & cross-browser smoke sync (f59134b)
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
| Chromium full E2E | LOCAL BLOCKED (CI pending) | 2026-11-30 local: `file://` passed (1/4); localhost HTTP (3/4) failed due to host AdGuard interception on `headless_shell.exe` |
| Firefox/WebKit desktop smoke | PARTIAL LOCAL (CI pending) | `dd16e59` / `31dcfe6` added `error-voice` / `error-bgm`; 2026-11-30 local: `file://` passed on both (2/4 latest, 3/4 earlier); localhost blocked/timed out on host (AdGuard on Firefox, 30s timeout on latest WebKit) |
| Human listening | ACTIVE / external | explicitly still pending in `TASK_STATE.md` |
| Threshold tuning | DEFERRED | intentionally blocked from change until listening evidence exists |

## Why no percentage

目前沒有正式宣告下一個 bounded milestone，也沒有固定 required-item denominator。為避免把維護型專案偽裝成可計算的 lifetime completion，本頁暫時顯示 `N/A`，直到下一個 milestone 有明確 scope 與 exit criteria。
