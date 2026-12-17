# TASK_STATE

這是本專案跨對話的持續狀態檔。新對話應先讀本檔，再以目前檔案與 Git 狀態核對；若兩者不一致，以實際狀態為準並修正本檔。

最後更新：2026-12-17（v0.5.1 對齊 Premiere Pro v26 參數名稱與硬性上下限完成）

## 目前目標

- 維持零後端、零執行期相依、可直接從根目錄 `index.html` 部署至 GitHub Pages 的原生 ES Modules 純靜態架構。
- 正式支援環境為 PC／桌面瀏覽器；手機僅維持基本可開啟與不嚴重崩版，不列入必要驗收。
- 定位為 **Premiere Pro Audio Track Mixer 專用音訊診斷與參數顧問**：不在網頁端做手動滑桿微調、假模擬 A/B 試聽或 WAV 匯出，專注於兩步驟基準分析、1:1 槽位參數換算、波形問題定位與原音查核。
- 音訊分析維持 `estimated`、`heuristic`、`suggested`、`starting point` 定位，實際調整後仍應於 PR 內以耳機確認聽感。

## 已確認現況

- **核心減法與純顧問架構（v0.5.0）**：
  - 已刪除 `src/dsp/mastering-core.js`、Worker 內的 `finalize-export` 路徑，以及 `Original / Tuned` 模擬試聽圖（`buildVoiceWebAudioGraph` / `buildBgmWebAudioGraph` / `renderTrackOffline`）。
  - 已移除網頁手動滑桿（`.fx-range`）、單顆啟用勾選框、重設按鈕、`session.overrides`、`bitDepthSel`、`bgmLevelModeSel`、獨立 WAV 匯出與匯出驗證面板，並同步清理 `package.json` 的 `build` / `lint` 檢查目標。
- **兩步驟流程與即時目標連動**：
  - 介面改為 **Step 1：上傳人聲（Track 1）** → **Step 2：上傳 BGM（Track 2）**；人聲未分析前於 Step 2 顯示防呆引導（仍可先進行單軌估算不報錯），補齊人聲後自動鎖定目標響度與實測頻譜基準重算 BGM 推桿與避讓 EQ。
  - `src/config.js` 預設改為 `company_loud`（`-14 LUFS / -3.0 dBTP`），新增 `company_natural`（`-16 LUFS / -3.0 dBTP`），保留 `youtube`、`podcast` 與預設收合於 `<details>` 的 `custom` 進階自訂；因已無殘留 `overrides`，切換規範、修改自訂數值或預期輸出格式時全頁診斷、Audio Gain、Dynamics、Hard Limiter、BGM Track Fader 與波形爆音標記皆 100% 即時重算。
- **1:1 PR Audio Track Mixer 對齊與全程白話原因（v0.5.1 對齊 PR v26）**：
  - 人聲 Track 1 依序對應前置 `Audio Gain`（`-96` 至 `+96 dB`，極小聲素材優先於此補足主要響度缺口）、`Slot 1 · DeNoise`（標註 PR v26 `Processing Focus` 5 顆圖示按鈕位置、`Amount 0–100%`、`Gain 0–20 dB`、`Output Noise Only: False`）、`Slot 2 · DeEsser`（預設 `Multiband`、`Threshold -80–0 dB`、`Center Frequency 500–12000 Hz`、`Bandwidth 100–7500 Hz`）、`Slot 3 · Dynamics`（明確勾選 `Compressor`，`Threshold -60–0 dB`、`Ratio 1.0–8.0:1`、`Attack 3–10 ms`、`Release 10–500 ms`、`MakeUp 0–24 dB` 絕不為負，含 `AutoGate`）、`Slot 4 · Parametric Equalizer`（左側總增益改名 `Gain（左側總增益）`、HP 斜率僅選 `[6, 12, 18, 24, 30, 36, 48] dB/Oct`、`H` 僅列 `Frequency` 與 `Gain`）、`Slot 5 · Hard Limiter`（`Maximum Amplitude -100–0 dB` 鎖定目標峰值上限、`Input Boost -100–50 dB`、`Look-Ahead Time 5–20 ms` 預設 `7 ms`、`Release Time 40–200 ms` 預設 `100 ms`）。
  - BGM Track 2 依序對應 `Track Fader`（嚴格夾限 `<= +15.0 dB`，超量時於原因註明剩餘 dB 改用右鍵 `Audio Gain` 補足）、`Slot 1 · Parametric Equalizer`（HP `12 dB/Oct` 與雙軌／單軌避讓）、`Slot 2 · Dynamics`（選用）。
  - 強制三層白話原因：效果卡標題下方實測原因、參數表右側具體數值原因、略過項目自動收合為單行並說明略過理由；支援「單張效果一鍵複製」與「複製完整 PR 設定清單」。
  - `Essential Sound Ducking` 移至頁尾預設收合 `<details>`，明確標示「與 Audio Track Mixer 手動拉低 Track Fader 二選一，切勿重複套用」。
- **波形問題標記與純原音 3 秒查核播放器**：
  - `src/dsp/analysis-core.js` 與 `src/ui/waveform.js` 標記超目標峰值（爆音風險）、齒音偏重段與底噪停頓段，波形下方列出最多前 5 個關鍵時間點快速跳轉標籤。
  - `src/audio/live-engine.js` 精簡為零濾波 `RawInspectionPlayer` Sticky 吸頂列，支援點擊波形或標記播放 3 秒原音、單次／3 秒循環切換及 `Space` 快捷鍵（焦點在輸入元件或按鈕外生效）。

## 本批變更範圍

| 檔案 | 用途 |
| --- | --- |
| `package.json` | 升級版本至 `0.5.1`；維持精簡 `build` / `lint` 與純靜態零執行期依賴 |
| `src/config.js` | 升版至 `APP_VERSION = '0.5.1'`，新增 `PR_V26_LIMITS` 權威邊界常數表與 `DENOISE_FOCUS_BUTTONS` 5 顆圖示對照，維持公司預設情境與 1:1 PR 槽位鏈順序 |
| `src/dsp/analysis-core.js` | 新增 100ms 視窗峰值偵測、齒音片段與底噪停頓偵測及動態 `resolveProblemMarkers`（最多前 5 筆） |
| `src/dsp/mastering-core.js` | 已刪除（移除離線 WAV mastering 與編碼） |
| `src/workers/audio-worker.js`、`src/workers/worker-client.js` | 移除 `finalize-export` 路徑，僅保留純分析 Worker 與傳輸 `problemTimeline` buffer |
| `src/rules/engine.js` | 對齊 Premiere Pro v26 實機欄位名稱、硬性上下限夾限、`Audio Gain`/`Track Fader <= +15.0 dB` 溢位拆段、PR 1:1 槽位規則與三層白話原因 |
| `src/audio/live-engine.js` | 精簡為零濾波 `RawInspectionPlayer`（3 秒原音播放與循環控制） |
| `src/ui/waveform.js`、`src/ui/renderers.js` | 新增波形問題區段疊圖與 Top-5 跳轉標籤；移除滑桿／勾選框，改為 PR 參數卡、單行略過卡與選用 Ducking 折疊區 |
| `index.html`、`styles.css`、`src/main.js` | 重構為兩步驟上傳流程、預設收合自訂與 Essential Sound `<details>`、Sticky 吸頂原音列、全域即時連動與 `Space` 快捷鍵 |
| `tests/dsp-self-test.mjs`、`scripts/report-self-test.mjs`、`tests/app.spec.mjs`、`tests/desktop-smoke.spec.mjs` | 更新覆蓋公司 `-3.0 dBTP` 標記、兩步驟防呆、即時連動、1:1 PR v26 欄位／硬性邊界壓力測試（`11` 項）及 E2E / smoke 測試 |
| `TASK_STATE.md`、`PROJECT_PROGRESS.md`、`README.md`、`docs/worklog.md` | 同步 v0.5.1 PR v26 對齊範圍、驗證現況與工作紀錄 |

## 驗證狀態

- 已通過 `npm run build` 與 `npm run lint`（產品 JS 模組與測試腳本 `node --check` 皆通過）。
- 已通過 `npm run test:dsp`（11 項 DSP 測試，包含 `-3.0 dBTP` 峰值上限標記、齒音／底噪標記與 Top-5 上限）。
- 已通過 `npm run test:report`（11 項規則／HTML 自檢，含 PR v26 極端邊界壓力測試：`-50 LUFS`、`-4 LUFS / +1 dBTP`、`PLR/LRA 50`、極端齒音、全 5 組 DeNoise Focus 與 `-55 LUFS` BGM 推桿超量自動轉 `Audio Gain` 拆段，確保 100% 數值落於 `PR_V26_LIMITS` 內）。
- 容器內未安裝 `node_modules`（離線環境無法執行 `npm run test:e2e` / `test:smoke:browsers`，執行 `npm run test:e2e` 回傳 `error: unknown command 'test'`）；已改以本機預裝 Python Playwright（`/opt/ms-playwright`）對 `node scripts/dev-server.mjs` 執行完整等價驗證通過：
  - 靜態路由檢查（11 條主要頁面與 ES module 路由 `200`、`/.gitignore` 回傳 `403`）
  - Chromium / Firefox / WebKit 跨瀏覽器桌面 smoke（`1440x900` & `1024x768`，含 `v0.5.1`、`Multiband`、`Gain（左側總增益）`、`Look-Ahead Time`，零水平溢位、零本地 console／page error）
  - Chromium 完整 E2E（含兩步驟先 BGM 後補 Voice、合成 WAV Worker 分析、問題標記點擊跳轉與 Sticky 吸頂檢查、Loop 與 `Space` 快捷鍵、單張與完整複製、目標規範即時連動、自訂驗證、無效檔案拒絕與 XSS 檔名跳脫）

## 下一步

1. 建立 `feat/v0.5.1-pr-v26-limits` 指向 `main` 的 Pull Request，於 GitHub Actions CI `Verify` 驗證 `npm ci` + `test:e2e` + `test:smoke:browsers` 並完成 merge。
2. 以真實公司人聲與 BGM 樣本於 Premiere Pro v26 實際套用建議清單，收集人工耳聽與實務操作回饋。

## 風險與限制

- 瀏覽器端量測仍是近似分析；Estimated True Peak 採 4x Catmull-Rom 插值，數值與規則仍屬 starting point，不能取代專業 meter 或實際聆聽。
- mono downmix 對反相或複雜多聲道素材可能抵消頻段與噪音能量；反相時已停用 mono 衍生建議，>2 聲道維持 caveat 提醒。
- 部分瀏覽器或封裝格式可能無法快速讀取 metadata，系統會安全拒絕超時或超過 128 MiB / 5 分鐘的檔案。
- 本分支尚未於真實 Premiere Pro v26 專案完成人工實測，且直接推播 `main` 受限於環境權限而需透過 PR 合併；手機僅維持基本版面不列為必要驗收。

## 維護方式

- 本檔只保留「現在仍有效」的目標、結論、修改範圍、驗證、下一步與風險；完成或失效的細節移至 `docs/worklog.md` 或刪除。
- 每次更新 `最後更新`，並同步修正本批變更範圍；不要只在檔尾持續追加紀錄。
- 不確定的資訊標成「待確認」，不要把推測寫成已完成事項。
