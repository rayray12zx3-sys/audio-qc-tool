# TASK_STATE

這是本專案跨對話的持續狀態檔。新對話應先讀本檔，再以目前檔案與 Git 狀態核對；若兩者不一致，以實際狀態為準並修正本檔。

最後更新：2026-12-17（v0.7.0 Step 3 三模式分流、PR v26 即時補救微調與本機去識別化校準紀錄本完成）

## 目前目標

- 維持零後端、零執行期相依、可直接從根目錄 `index.html` 部署至 GitHub Pages 的原生 ES Modules 純靜態架構。
- 正式支援環境為 PC／桌面瀏覽器；手機僅維持基本可開啟與不嚴重崩版，不列入必要驗收。
- 定位為 **Premiere Pro Audio Track Mixer 專用音訊診斷與參數顧問**：不在網頁端做手動滑桿微調、假模擬 A/B 試聽或 WAV 匯出，專注於三步驟工作流（Step 1 人聲診斷 → Step 2 BGM 基準配置 → Step 3 三模式交片紅綠燈複檢＋PR 補救建議）、本機去識別化校準紀錄、1:1 槽位參數換算與原音查核。
- 嚴禁推薦任何無法量化驗證的黑箱 AI 效果；音訊分析維持 `estimated`、`heuristic`、`suggested`、`starting point` 定位，實際調整後仍應於 PR 內以耳機確認聽感。

## 已確認現況

- **核心架構、Safe Mode 與 EBU 合規（v0.5.0–v0.6.0）**：
  - 全頁為原生 ES Modules＋Web Worker 背景純分析，無網頁滑桿、無假模擬 A/B 試聽、無 WAV 匯出；預設規範為 `company_loud`（`-14 LUFS / -3.0 dBTP`），通過 EBU Tech 3341 / 3342 合成合規測試，並強制 `PR_V26_LIMITS` 硬性邊界、`SAFE_MODE_CAPS` 保守護欄（`DeNoise <= 40%`、`Dynamics Ratio <= 4.0:1`、EQ 柔和限幅）與 3.0s 語音 `P90 - P10 >= 8.0 LU` 段落落差警告。
- **Step 3 · 三模式交片紅綠燈複檢（v0.7.0）**：
  - 於 `#qcSection` 新增 `#qcModeSel` 支援三種模式，且上傳前後切換皆即時重算燈號、補救建議與對帳表：
    - **`mix`（預設）**：核對交片最終紅線（`±1.5 LU` 綠燈、`1.5–3.0 LU` 黃燈、`> 3.0 LU` 紅燈與 `<= targetTp`），自動隱藏受音樂干擾的單軌底噪列（僅比對 LUFS / True Peak / LRA 3 項）。
    - **`voice`（單獨人聲成品）**：核對目標 LUFS／True Peak，並與 Step 1 原音進行完整 6 項 1:1 對帳。
    - **`bgm`（單獨 BGM 成品）**：依目前目標 LUFS 扣除目前 `duckType` 建議落差計算「有對白墊底目標響度」（例 `-14 - 17 = -31.0 LUFS`，容許 `±2.0 LU` 綠燈、`2.0–4.0 LU` 黃燈、`> 4.0 LU` 紅燈），並於 Step 2 原曲存在時對帳原曲 vs. 成品的響度與人聲重疊頻段能量變化（5 項）。
- **PR v26 即時補救微調建議（v0.7.0）**：
  - `evaluateDeliveryQc` 與 `renderDeliveryQc` 針對紅／黃燈直接輸出可回 PR v26 Audio Track Mixer 修正的具體數值（全數夾限於 `PR_V26_LIMITS`）：峰值超標建議 PR `Master` 總軌掛載 `Hard Limiter`（`Maximum Amplitude: targetTp`、`Input Boost: 0.0 dB`、`Look-Ahead: 7 ms`、`Release: 100 ms`）；響度偏差依模式輸出 Track 1 `Audio Gain` / `MakeUp`、Track 2 `Track Fader`（嚴格 `<= +15.0 dB` 含右鍵 `Audio Gain` 溢位拆段）或兩軌等量微調差額；LRA 過寬提示 Clip Gain 分段／BGM Slot 2 Dynamics、過扁提示放寬 `Ratio` 與 `Threshold +3.0 dB`；全綠燈顯示「已達交片標準，無需額外補救」。
- **本機去識別化校準紀錄本（v0.7.0）**：
  - 新增獨立模組 `src/rules/calibration-log.js` 與 `#calSection`，寫入 `localStorage`（key `audio_qc_calibration_log_v1`、上限保留最近 50 筆）。
  - 嚴格去識別化且零音檔儲存：僅記錄 `recordedAt`、`appVersion`、`qcMode`、`targetLufs`、`targetTp`、`sourceMetrics`、`suggestedSummary`、`qcMetrics`、`deltas`、`statuses` 與使用者選填備註，絕不寫入任何原始檔名（`file.name`）或音訊本體。
  - 顯示累積統計（筆數、各模式平均 LUFS 偏差與峰值超標次數），提供單筆刪除、全部清空、「複製 Markdown 校準報告」與「匯出 JSON 校準檔（`audio-qc-calibration-log.json`）」，不實作 GitHub Issue 跳轉。

## 本批變更範圍

| 檔案 | 用途 |
| --- | --- |
| `package.json` | 升級版本至 `0.7.0`；於 `build` / `lint` 加入 `src/rules/calibration-log.js` 語法檢查 |
| `src/config.js` | 升版至 `APP_VERSION = '0.7.0'`，新增匯出 `QC_MODES`、`DEFAULT_QC_MODE`、`CALIBRATION_LOG_KEY`、`CALIBRATION_LOG_MAX` |
| `src/rules/engine.js` | 重構 `evaluateDeliveryQc` 與 `formatReportText` 支援 `mix` / `voice` / `bgm` 三模式分流、BGM 墊底目標響度、模式對應對帳與 PR v26 即時補救微調建議 |
| `src/rules/calibration-log.js` | 新增去識別化 `localStorage` 校準紀錄模組（建構、50 筆保留上限、分模式統計、單筆／全部管理、Markdown 報告與 JSON 序列化） |
| `src/ui/renderers.js`、`index.html`、`styles.css`、`src/main.js` | 新增 `#qcModeSel`、`#qcRemediation`、`#calSection`（統計、備註寫入、複製 MD、匯出 JSON、單刪／全清）與完整即時重算連動 |
| `scripts/report-self-test.mjs`、`scripts/preview-smoke-urls.mjs`、`tests/app.spec.mjs`、`tests/desktop-smoke.spec.mjs` | 新增三模式與 PR 補救／去識別化校準紀錄測試（`test:report` 共 16 項檢查）及 `v0.7.0` 跨瀏覽器 E2E / Smoke 斷言 |
| `TASK_STATE.md`、`PROJECT_PROGRESS.md`、`README.md`、`docs/worklog.md` | 同步 `v0.7.0` 規格、測試數量與工作紀錄 |

## 驗證狀態

- 已通過 `! rg -n '0\.6\.0' tests/ scripts/ src/ index.html package.json`、`npm run build` 與 `npm run lint`（全部產品模組與測試腳本 `node --check` 通過）。
- 已通過 `npm run test:dsp`（16 項 DSP 測試，包含 EBU Tech 3341 / 3342 標準合規與語音段落落差偵測）。
- 已通過 `npm run test:report`（16 項規則／HTML／校準測試，含三模式 `mix`/`voice`/`bgm`、BGM `-31.0 LUFS` 判定、PR v26 補救上限、50 筆留存上限與去識別化零檔名／零 Issue 驗證）。
- 容器內未安裝 `node_modules`；已以本機預裝 Python Playwright（`/opt/ms-playwright`）對 `node scripts/dev-server.mjs` 通過靜態路由檢查、Chromium / Firefox / WebKit 跨瀏覽器桌面 smoke（含 `v0.7.0`、`?preview=qc` 三模式切換）及完整 Chromium E2E（含 Step 3 三模式切換、PR 補救與 `localStorage` 去識別化寫入／複製／清空）。

## 下一步

1. 建立 `feat/v0.7.0-qc-modes-and-calibration-log` 指向 `main` 的 Pull Request，於 GitHub Actions CI `Verify` 驗證 `npm ci` + `test:e2e` + `test:smoke:browsers` 並完成 merge。
2. 以真實公司人聲、BGM 與 PR 匯出成品累積 3–5 筆去識別化校準紀錄後，評估是否微調 `THRESHOLDS` 或 `DUCK_MATRIX` 係數。

## 風險與限制

- 瀏覽器端量測仍是近似分析；Estimated True Peak 採 4x 12-tap polyphase FIR 插值（BS.1770-4 / EBU Tech 3341），數值與規則仍屬 starting point，不能取代專業 meter 或實際聆聽。
- mono downmix 對反相或複雜多聲道素材可能抵消頻段與噪音能量；反相時已停用 mono 衍生建議，>2 聲道維持 caveat 提醒。
- 部分瀏覽器或封裝格式可能無法快速讀取 metadata，系統會安全拒絕超時或超過 128 MiB / 5 分鐘的檔案。
- 本分支尚未於真實 Premiere Pro v26 專案完成人工實測，且直接推播 `main` 受限於環境權限而需透過 PR 合併；手機僅維持基本版面不列為必要驗收。

## 維護方式

- 本檔只保留「現在仍有效」的目標、結論、修改範圍、驗證、下一步與風險；完成或失效的細節移至 `docs/worklog.md` 或刪除。
- 每次更新 `最後更新`，並同步修正本批變更範圍；不要只在檔尾持續追加紀錄。
- 不確定的資訊標成「待確認」，不要把推測寫成已完成事項。
