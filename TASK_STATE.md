# TASK_STATE

這是本專案跨對話的持續狀態檔。新對話應先讀本檔，再以目前檔案與 Git 狀態核對；若兩者不一致，以實際狀態為準並修正本檔。

最後更新：2026-12-21（v0.7.2 增益後降噪／SNR 判斷、Dynamics Threshold 校準、0.3 dB Limiter 緩衝與相對補救建議完成）

## 目前目標

- 維持零後端、零執行期相依、可直接從根目錄 `index.html` 部署至 GitHub Pages 的原生 ES Modules 純靜態架構。
- 正式支援環境為 PC／桌面瀏覽器；手機僅維持基本可開啟與不嚴重崩版，不列入必要驗收。
- 定位為 **Premiere Pro Audio Track Mixer 專用音訊診斷與參數顧問**：不在網頁端做手動滑桿微調、假模擬 A/B 試聽或 WAV 匯出，專注於三步驟工作流（Step 1 人聲診斷 → Step 2 BGM 基準配置 → Step 3 三模式交片紅綠燈複檢＋PR 相對補救建議）、本機去識別化校準紀錄、1:1 槽位參數換算與原音查核。
- 嚴禁推薦任何無法量化驗證的黑箱 AI 效果；音訊分析維持 `estimated`、`heuristic`、`suggested`、`starting point` 定位，實際調整後仍應於 PR 內以耳機確認聽感。

## 已確認現況

- **核心架構、Safe Mode 與 EBU 合規（v0.5.0–v0.6.0）**：
  - 全頁為原生 ES Modules＋Web Worker 背景純分析，無網頁滑桿、無假模擬 A/B 試聽、無 WAV 匯出；預設規範為 `company_loud`（`-14 LUFS / -3.0 dBTP`），通過 EBU Tech 3341 / 3342 合成合規測試，並強制 `PR_V26_LIMITS` 硬性邊界、`SAFE_MODE_CAPS` 保守護欄（`DeNoise <= 40%`、`Dynamics Ratio <= 4.0:1`、EQ 柔和限幅）與 3.0s 語音 `P90 - P10 >= 8.0 LU` 段落落差警告。
- **Step 3 三模式複檢與本機去識別化校準紀錄本（v0.7.0–v0.7.1）**：
  - `#qcModeSel` 支援 `mix`（預設、隱藏單軌底噪 3 列對帳）、`voice`（6 列對帳）與 `bgm`（依 `duckType` 對齊墊底目標如 `-31.0 LUFS` 與 5 列對帳）。
  - `src/rules/calibration-log.js` 與 `#calSection` 以去識別化純數值記錄最近 50 筆於 `localStorage`（含 `sourceLufs`「原始輸入 LUFS」欄位），支援分模式統計、單刪／全清、複製 Markdown 與匯出 JSON，零音檔、零檔名、零 GitHub Issue 連結。
- **真實 `-39.3 LUFS` 錄音實測修正與聲學公式校準（v0.7.2）**：
  - **DeNoise 改採「增益後預估底噪與訊噪比（SNR）」判斷**：`THRESHOLDS` 新增 `projectedNoiseWarnDbfs: -50` 與 `voiceSnrWarnDb: 34`。`voiceFlags`／`diagVoice`／`buildVoiceChain` 以 `estTotalBoostDb`、`projectedNoiseFloor`、`snrDb` 與 `effectiveNoiseFloor` 觸發 Slot 1 `DeNoise`（仍嚴守 `<= 40%` 安全上限與 `> -42 dBFS` 保守警示、零黑箱 AI 推薦），並於增益放大觸發時清楚列出「原始底噪、套用增益、預估放大後底噪」。
  - **人聲 `Dynamics Threshold` 調高與 `MakeUp`／`Input Boost` 分配**：`Threshold` 基準由 `postGain - 3` 調高至 `postGain + 1.0 dB`（避免 PR 峰值偵測壓縮器過度壓扁 LRA）；`dynGrCompDb` 校準為 `clamp((1 - 1 / ratio) * 5.0, 0, 3.5)`；若超小聲素材使 `MakeUp` 頂到 `24.0 dB` 上限，剩餘差額保守夾限 `<= 4.0 dB` 移轉至 Slot 5 `Hard Limiter Input Boost`（未頂上限維持 `0.0 dB`）。
  - **Hard Limiter 樣本間安全緩衝提高至 `0.3 dB`**：`THRESHOLDS.limiterInterSampleMarginDb` 由 `0.2` 調升為 `0.3`（`-3.0 dBTP` → `-3.3 dB`、`-1.0 dBTP` → `-1.3 dB`）。
  - **Step 3 相對補救建議與停止條件**：LRA 過窄不再印固定 `2.2:1`，改指示相對放寬 `Ratio -0.5:1`（最低 `1.5:1`）、`Threshold +3.0 dB`，並附「若原本語氣就平穩且 3 秒試聽聽感自然，黃燈可直接交片，不必反覆重調」；微小峰值超標（`<= 0.5 dB`）除基準 `-3.3 dB` 外，明確提示若已設過同值須再往下拉低 `max(0.3, overshoot + 0.2)` dB（例如 `-3.6 dB`），不要重複填入相同數值。

## 本批變更範圍

| 檔案 | 用途 |
| --- | --- |
| `package.json`、`src/config.js` | 升版至 `APP_VERSION = '0.7.2'`（`2026-12-21`），新增 `projectedNoiseWarnDbfs: -50`、`voiceSnrWarnDb: 34`，將 `limiterInterSampleMarginDb` 調升至 `0.3` |
| `src/rules/engine.js` | 實作增益後底噪／SNR 降噪觸發、人聲 `Dynamics Threshold` `+1.0 dB` 與 `dynGrCompDb` 校準、`MakeUp > 24 dB` 溢位保守轉入 `Input Boost <= 4.0 dB`、`0.3 dB` Limiter 緩衝、Step 3 相對補救與 `item.tip` 報告匯出 |
| `src/ui/renderers.js`、`styles.css` | 於 Step 3 補救卡片新增 `.qc-remedy-tip` 黃色提醒列 |
| `scripts/report-self-test.mjs`、`tests/app.spec.mjs`、`tests/desktop-smoke.spec.mjs` | 更新 `0.7.2`／`-3.3 dB`／`-1.3 dB` 與 Check 7 MakeUp 數值，並新增第 18 項自檢（`-39.3 LUFS`／`-64 dBFS` DeNoise 啟用與理由、`Threshold`、`MakeUp` 溢位轉 `Input Boost`、`0.3 dB` 緩衝與相對補救文案） |
| `TASK_STATE.md`、`PROJECT_PROGRESS.md`、`README.md`、`docs/worklog.md` | 同步 `v0.7.2` 規格、測試數量與工作紀錄 |

## 驗證狀態

- 已通過 `! rg -n '0\.7\.1' tests/ scripts/ src/ index.html package.json`、`! rg -n 'Enhance Speech|issues/new' src/ index.html`、`npm run build`、`npm run lint` 及全部 `tests/*.mjs` / `scripts/*.mjs` 之 `node --check`。
- 已通過 `npm run test:dsp`（16 項 DSP 測試，包含 EBU Tech 3341 / 3342 標準合規與語音段落落差偵測）。
- 已通過 `npm run test:report`（18 項規則／HTML／校準測試，含 Check 18 驗證 v0.7.2 全部四項規格）。
- 容器內未安裝 `node_modules`；已以本機預裝 Python Playwright（`/opt/ms-playwright`）對 `node scripts/dev-server.mjs` 通過靜態路由檢查（`200 OK` / `/.gitignore` `403`）、Chromium / Firefox / WebKit 跨瀏覽器桌面 smoke（含 `v0.7.2`、`-3.3 dB`、`?preview=qc` 三模式切換）及完整 Chromium E2E（含 `-1.3 dB` 連動、PR 補救與 `localStorage` 含數值 `sourceLufs` 之去識別化寫入／複製／清空）。

## 下一步

1. 建立 `feat/v0.7.2-denoise-snr-and-dynamics-calibration` 指向 `main` 的 Pull Request，於 GitHub Actions CI `Verify` 驗證 `npm ci` + `test:e2e` + `test:smoke:browsers` 並完成 merge。
2. 以真實 `-39.3 LUFS` 與一般公司錄音於 Premiere Pro v26 重新實套與 Step 3 複檢，確認 DeNoise、LRA 與 WAV True Peak 表現。

## 風險與限制

- 瀏覽器端量測仍是近似分析；Estimated True Peak 採 4x 12-tap polyphase FIR 插值（BS.1770-4 / EBU Tech 3341），數值與規則仍屬 starting point，不能取代專業 meter 或實際聆聽。
- mono downmix 對反相或複雜多聲道素材可能抵消頻段與噪音能量；反相時已停用 mono 衍生建議，>2 聲道維持 caveat 提醒。
- 部分瀏覽器或封裝格式可能無法快速讀取 metadata，系統會安全拒絕超時或超過 128 MiB / 5 分鐘的檔案。
- 本分支尚未於真實 Premiere Pro v26 專案完成人工實套驗證，且直接推送 `main` 受限於環境權限而需透過 PR 合併；手機僅維持基本版面不列為必要驗收。

## 維護方式

- 本檔只保留「現在仍有效」的目標、結論、修改範圍、驗證、下一步與風險；完成或失效的細節移至 `docs/worklog.md` 或刪除。
- 每次更新 `最後更新`，並同步修正本批變更範圍；不要只在檔尾持續追加紀錄。
- 不確定的資訊標成「待確認」，不要把推測寫成已完成事項。
