# TASK_STATE

這是本專案跨對話的持續狀態檔。新對話應先讀本檔，再以目前檔案與 Git 狀態核對；若兩者不一致，以實際狀態為準並修正本檔。

最後更新：2026-12-18（v0.7.1 聲學公式校準與校準紀錄原始輸入 LUFS 完成）

## 目前目標

- 維持零後端、零執行期相依、可直接從根目錄 `index.html` 部署至 GitHub Pages 的原生 ES Modules 純靜態架構。
- 正式支援環境為 PC／桌面瀏覽器；手機僅維持基本可開啟與不嚴重崩版，不列入必要驗收。
- 定位為 **Premiere Pro Audio Track Mixer 專用音訊診斷與參數顧問**：不在網頁端做手動滑桿微調、假模擬 A/B 試聽或 WAV 匯出，專注於三步驟工作流（Step 1 人聲診斷 → Step 2 BGM 基準配置 → Step 3 三模式交片紅綠燈複檢＋PR 補救建議）、本機去識別化校準紀錄、1:1 槽位參數換算與原音查核。
- 嚴禁推薦任何無法量化驗證的黑箱 AI 效果；音訊分析維持 `estimated`、`heuristic`、`suggested`、`starting point` 定位，實際調整後仍應於 PR 內以耳機確認聽感。

## 已確認現況

- **核心架構、Safe Mode 與 EBU 合規（v0.5.0–v0.6.0）**：
  - 全頁為原生 ES Modules＋Web Worker 背景純分析，無網頁滑桿、無假模擬 A/B 試聽、無 WAV 匯出；預設規範為 `company_loud`（`-14 LUFS / -3.0 dBTP`），通過 EBU Tech 3341 / 3342 合成合規測試，並強制 `PR_V26_LIMITS` 硬性邊界、`SAFE_MODE_CAPS` 保守護欄（`DeNoise <= 40%`、`Dynamics Ratio <= 4.0:1`、EQ 柔和限幅）與 3.0s 語音 `P90 - P10 >= 8.0 LU` 段落落差警告。
- **Step 3 三模式複檢、PR 即時補救與校準紀錄本（v0.7.0）**：
  - `#qcModeSel` 支援 `mix`（預設、隱藏單軌底噪 3 列對帳）、`voice`（6 列對帳）與 `bgm`（依 `duckType` 對齊墊底目標如 `-31.0 LUFS` 與 5 列對帳），並針對紅／黃燈輸出符合 `PR_V26_LIMITS` 的軌道／Master 補救微調。
  - `src/rules/calibration-log.js` 與 `#calSection` 以去識別化純數值記錄最近 50 筆於 `localStorage`（`audio_qc_calibration_log_v1`），支援分模式統計、單刪／全清、複製 Markdown 與匯出 JSON，零音檔、零檔名、零 GitHub Issue 連結。
- **聲學公式校準與輸入基準補強（v0.7.1）**：
  - **Hard Limiter 預留 `0.2 dB` 樣本間安全緩衝**：於 `THRESHOLDS.limiterInterSampleMarginDb = 0.2` 設定餘裕，人聲 Slot 5 `Hard Limiter` 與 Step 3 PR `Master` 總軌補救建議之 `Maximum Amplitude` 皆鎖為 `clamp(targetTp - 0.2, ...)`（如 `-3.0 dBTP` → `-3.2 dB`、`-1.0 dBTP` → `-1.2 dB`）。
  - **人聲 `Dynamics MakeUp` 壓縮與 EQ 損耗補償**：先計算 Slot 4 EQ 與 HP 濾波設定，僅在啟用 `Dynamics` 時加入 `dynGrCompDb = round1(clamp((1 - 1 / ratioDefault) * 4.0, 0, 2.8))` 與 `eqCutCompDb = round1(clamp(voiceEqNegativeCutSum * 0.25 + (voiceHpEnabled ? 0.4 : 0), 0, 1.5))`，保留 `baseMakeUpDb >= 0` 與 `MakeUp` 嚴格夾限 `0–24 dB`。
  - **BGM `Track Fader` 避讓 EQ 與動態損耗補償**：先計算 Slot 1 Parametric EQ 與 Slot 2 Dynamics，將 `bgmEqCompDb`（`<= 5.0 dB`）與 `bgmDynCompDb`（`<= 2.5 dB`）加入 `rawDialogueFader` 與 `rawNoSpeechFader`，仍嚴格遵守 `Track Fader <= +15.0 dB` 並將溢位拆段至 Clip 右鍵 `Audio Gain`。
  - **校準紀錄 `sourceLufs` 純數值欄位**：`buildCalibrationEntry`、`formatCalibrationMarkdown` 與 `renderCalibrationLog` 新增 `sourceLufs`（`voice`/`mix` 取 Step 1 人聲 LUFS、`bgm` 取 Step 2 BGM LUFS，缺漏時為 `null`／`—`），維持零原始檔名、零音檔儲存。

## 本批變更範圍

| 檔案 | 用途 |
| --- | --- |
| `package.json`、`src/config.js` | 升版至 `APP_VERSION = '0.7.1'`（`2026-12-18`），新增 `THRESHOLDS.limiterInterSampleMarginDb = 0.2` |
| `src/rules/engine.js` | 實作 `0.2 dB` Limiter 樣本間緩衝（Voice Slot 5 ＋ Step 3 Master 補救）、人聲 `Dynamics MakeUp` 壓縮＋EQ 損耗補償與 BGM `Track Fader` EQ＋Dynamics 損耗補償 |
| `src/rules/calibration-log.js`、`src/ui/renderers.js`、`index.html` | 新增純數值 `sourceLufs` 欄位、Markdown「原始輸入 LUFS」欄位、UI 表格「原始輸入」欄位與隱私提示微調 |
| `scripts/report-self-test.mjs`、`tests/app.spec.mjs`、`tests/desktop-smoke.spec.mjs` | 更新 `0.7.1`／`-3.2 dB`／`-1.2 dB` 斷言，並新增第 17 項自檢（0.2 dB 緩衝、MakeUp／Fader 損耗補償＋溢位拆段、`sourceLufs` 與零檔名檢查） |
| `TASK_STATE.md`、`PROJECT_PROGRESS.md`、`README.md`、`docs/worklog.md` | 同步 `v0.7.1` 規格、測試數量與工作紀錄 |

## 驗證狀態

- 已通過 `! rg -n '0\.7\.0' tests/ scripts/ src/ index.html package.json`、`npm run build`、`npm run lint` 及全部 `tests/*.mjs` / `scripts/*.mjs` 之 `node --check`。
- 已通過 `npm run test:dsp`（16 項 DSP 測試，包含 EBU Tech 3341 / 3342 標準合規與語音段落落差偵測）。
- 已通過 `npm run test:report`（17 項規則／HTML／校準測試，含 v0.7.1 Limiter `0.2 dB` 緩衝、`MakeUp` / `Track Fader` 損耗補償與 `sourceLufs` 去識別化驗證）。
- 容器內未安裝 `node_modules`；已以本機預裝 Python Playwright（`/opt/ms-playwright`）對 `node scripts/dev-server.mjs` 通過靜態路由檢查（`200 OK` / `/.gitignore` `403`）、Chromium / Firefox / WebKit 跨瀏覽器桌面 smoke（含 `v0.7.1`、`-3.2 dB`、`?preview=qc` 三模式切換）及完整 Chromium E2E（含 `-1.2 dB` 連動、PR 補救與 `localStorage` 含數值 `sourceLufs` 之去識別化寫入／複製／清空）。

## 下一步

1. 建立 `feat/v0.7.1-gain-and-tp-calibration` 指向 `main` 的 Pull Request，於 GitHub Actions CI `Verify` 驗證 `npm ci` + `test:e2e` + `test:smoke:browsers` 並完成 merge。
2. 以真實公司人聲、BGM 與 PR 匯出成品累積 3–5 筆含 `sourceLufs` 之去識別化校準紀錄後，評估是否需進一步微調係數。

## 風險與限制

- 瀏覽器端量測仍是近似分析；Estimated True Peak 採 4x 12-tap polyphase FIR 插值（BS.1770-4 / EBU Tech 3341），數值與規則仍屬 starting point，不能取代專業 meter 或實際聆聽。
- mono downmix 對反相或複雜多聲道素材可能抵消頻段與噪音能量；反相時已停用 mono 衍生建議，>2 聲道維持 caveat 提醒。
- 部分瀏覽器或封裝格式可能無法快速讀取 metadata，系統會安全拒絕超時或超過 128 MiB / 5 分鐘的檔案。
- 本分支尚未於真實 Premiere Pro v26 專案完成人工實套驗證，且直接推送 `main` 受限於環境權限而需透過 PR 合併；手機僅維持基本版面不列為必要驗收。

## 維護方式

- 本檔只保留「現在仍有效」的目標、結論、修改範圍、驗證、下一步與風險；完成或失效的細節移至 `docs/worklog.md` 或刪除。
- 每次更新 `最後更新`，並同步修正本批變更範圍；不要只在檔尾持續追加紀錄。
- 不確定的資訊標成「待確認」，不要把推測寫成已完成事項。
