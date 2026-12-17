# TASK_STATE

這是本專案跨對話的持續狀態檔。新對話應先讀本檔，再以目前檔案與 Git 狀態核對；若兩者不一致，以實際狀態為準並修正本檔。

最後更新：2026-12-17（v0.6.0 交片紅綠燈複檢、Safe Mode 防翻車上限與段落音量落差警告完成）

## 目前目標

- 維持零後端、零執行期相依、可直接從根目錄 `index.html` 部署至 GitHub Pages 的原生 ES Modules 純靜態架構。
- 正式支援環境為 PC／桌面瀏覽器；手機僅維持基本可開啟與不嚴重崩版，不列入必要驗收。
- 定位為 **Premiere Pro Audio Track Mixer 專用音訊診斷與參數顧問**：不在網頁端做手動滑桿微調、假模擬 A/B 試聽或 WAV 匯出，專注於三步驟工作流（Step 1 人聲診斷 → Step 2 BGM 基準配置 → Step 3 PR 匯出成品交片紅綠燈複檢）、1:1 槽位參數換算、波形問題定位與原音查核。
- 嚴禁推薦任何無法量化驗證的黑箱 AI 效果；音訊分析維持 `estimated`、`heuristic`、`suggested`、`starting point` 定位，實際調整後仍應於 PR 內以耳機確認聽感。

## 已確認現況

- **核心架構與 PR v26 對齊（v0.5.0–v0.5.2）**：
  - 全頁為原生 ES Modules＋Web Worker 背景純分析，無網頁滑桿、無假模擬 A/B 試聽、無 WAV 匯出；預設規範為 `company_loud`（`-14 LUFS / -3.0 dBTP`），所有目標切換皆 100% 即時重算，所有輸出參數皆受 `PR_V26_LIMITS` 硬性夾限，並通過 EBU Tech 3341 / 3342 合成基準合規測試（4x 12-tap Kaiser-sinc True Peak 與雙門控 LRA）。
- **Step 3 · 交片紅綠燈複檢與改前／改後對帳（v0.6.0）**：
  - 於 Step 2 後方新增 `#qcSection`（沿用 128 MiB / 5 分鐘與既有分析 Worker `analyzeTrack`），可上傳於 PR 套用設定後匯出的成品音檔。
  - 依目前目標規範即時計算 **3 顆紅／黃／綠燈號**：**峰值防線（True Peak）**、**整體響度（Integrated LUFS）** 與 **動態與清晰度（LRA）**，並同步連動目標切換重算。
  - 若 Step 1 人聲原音已分析，自動產生 **6 項改前 vs. 改後對帳表**（`Integrated LUFS`、`True Peak`、`LRA`、中低頻濁厚佔比、`5–8 kHz` 齒音佔比、底噪 proxy）；並配備波形與 Top-5 問題點跳轉標籤（支援 3 秒原音查核播放器）。
- **Safe Mode 保守防翻車上限（v0.6.0）**：
  - 新增 `SAFE_MODE_CAPS`（全部位於 `PR_V26_LIMITS` 內）：人聲 `DeNoise Amount` 自動建議上限收斂至 **`<= 40%`**（重度底噪 `noiseFloor > -42 dBFS` 且 `noiseReliable` 時改亮黃色提示僅能有限改善，不強拉 Amount 且絕不推薦黑箱 AI 效果）；人聲 `Dynamics Ratio <= 4.0 : 1`；人聲 `Parametric Equalizer` 中低頻 Cut 上限 **`-4.0 dB`**、臨場感 Boost 上限 **`+3.0 dB`**、高頻空氣感 Shelf 上限 **`+1.2 dB`**（有損輸出維持 **`+1.0 dB`**）。
- **段落音量落差過大警告（v0.6.0）**：
  - `src/dsp/analysis-core.js` 利用既有 100ms K-weighting 子區塊能量計算 3.0s 滑動短時響度，篩選有效語音段（`> Math.max(-55, loudAbs - 20)` LUFS 且有效區塊 `>= 20`）計算 `P90 - P10` 落差（`segmentSpreadLu`）。
  - 當 `segmentSpreadLu >= 8.0 LU` 時，於人聲診斷與複製清單發出 Clip Gain 分段剪輯警告，並於人聲波形與快速跳轉標籤標記最偏小聲段（`quiet`）與最偏大聲段（`loud`）供點擊定位 3 秒原音。

## 本批變更範圍

| 檔案 | 用途 |
| --- | --- |
| `package.json` | 升級版本至 `0.6.0`；維持精簡 `build` / `lint` 與純靜態零執行期依賴 |
| `src/config.js` | 升版至 `APP_VERSION = '0.6.0'`，新增匯出 `SAFE_MODE_CAPS` 與 `THRESHOLDS` 段落音量落差門檻 |
| `src/dsp/analysis-core.js` | 抽出 `computeShortTerm3sBlocks`，新增匯出 `analyzeSegmentSpread` 與 `segmentSpreadLu` / `segmentMarkers`，擴充 `resolveProblemMarkers` 支援 `'quiet'` / `'loud'` 標記 |
| `src/rules/engine.js` | 套用 Safe Mode 保守上限與重度底噪黃色提醒、新增段落落差警告整合至診斷與複製文字、並實作匯出 `evaluateDeliveryQc`（3 燈號＋6 項改前／改後對帳） |
| `src/ui/waveform.js`、`src/ui/renderers.js` | 擴充 `'loud'` / `'quiet'` 問題標記色系與 `'qc'` 琥珀色波形、新增警示橫幅 `.summary-warn-banner` / `.fx-warning` 與匯出 `renderDeliveryQc` |
| `index.html`、`styles.css`、`src/main.js` | 新增 Step 3 `#qcSection`（上傳、3 燈號、6 項對帳表、Waveform、Player、`?preview=qc` 與頂部導覽）與全目標切換即時連動 |
| `tests/dsp-self-test.mjs`、`scripts/report-self-test.mjs`、`tests/app.spec.mjs`、`tests/desktop-smoke.spec.mjs` | 新增段落落差 DSP 測試（共 16 項）、Safe Mode／Step 3 QC／落差警告報告測試（共 14 項）及 `v0.6.0` E2E / Smoke 斷言 |
| `TASK_STATE.md`、`PROJECT_PROGRESS.md`、`README.md`、`docs/worklog.md` | 同步 `v0.6.0` 規格、測試數量與工作紀錄 |

## 驗證狀態

- 已通過 `npm run build` 與 `npm run lint`（全部產品模組與測試腳本 `node --check` 通過）。
- 已通過 `npm run test:dsp`（16 項 DSP 測試，包含 EBU Tech 3341 / 3342 標準合規與 `speech-segment-spread-detection`：10 dB 落差語音實測 `10 LU` 觸發警告與 `quiet`/`loud` 時間點、穩定語音 `0 LU` 不誤觸發）。
- 已通過 `npm run test:report`（14 項規則／HTML 自檢，包含 `APP_VERSION === '0.6.0'`、Safe Mode 上限與重度底噪提醒、Step 3 PASS/WARN/FAIL 紅綠燈與對帳表、段落落差警告與 PR v26 壓力測試）。
- 容器內未安裝 `node_modules`；已以本機預裝 Python Playwright（`/opt/ms-playwright`）對 `node scripts/dev-server.mjs` 通過靜態路由檢查、Chromium / Firefox / WebKit 跨瀏覽器桌面 smoke（含 `v0.6.0` 與 `?preview=qc`）及完整 Chromium E2E（含 Step 3 WAV 上傳驗證、3 燈號、對帳表與即時重算）。

## 下一步

1. 建立 `feat/v0.6.0-qc-guardrails` 指向 `main` 的 Pull Request，於 GitHub Actions CI `Verify` 驗證 `npm ci` + `test:e2e` + `test:smoke:browsers` 並完成 merge。
2. 以真實公司人聲、BGM 與 PR 匯出成品音檔實際測試 Step 1–3 全流程，收集耳聽與操作回饋。

## 風險與限制

- 瀏覽器端量測仍是近似分析；Estimated True Peak 採 4x 12-tap polyphase FIR 插值（BS.1770-4 / EBU Tech 3341），數值與規則仍屬 starting point，不能取代專業 meter 或實際聆聽。
- mono downmix 對反相或複雜多聲道素材可能抵消頻段與噪音能量；反相時已停用 mono 衍生建議，>2 聲道維持 caveat 提醒。
- 部分瀏覽器或封裝格式可能無法快速讀取 metadata，系統會安全拒絕超時或超過 128 MiB / 5 分鐘的檔案。
- 本分支尚未於真實 Premiere Pro v26 專案完成人工實測，且直接推播 `main` 受限於環境權限而需透過 PR 合併；手機僅維持基本版面不列為必要驗收。

## 維護方式

- 本檔只保留「現在仍有效」的目標、結論、修改範圍、驗證、下一步與風險；完成或失效的細節移至 `docs/worklog.md` 或刪除。
- 每次更新 `最後更新`，並同步修正本批變更範圍；不要只在檔尾持續追加紀錄。
- 不確定的資訊標成「待確認」，不要把推測寫成已完成事項。
