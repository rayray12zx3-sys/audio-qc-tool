# TASK_STATE

這是本專案跨對話的持續狀態檔。新對話應先讀本檔，再以目前檔案與 Git 狀態核對；若兩者不一致，以實際狀態為準並修正本檔。

最後更新：2026-12-01（v0.4.0 分軌獨立輸出、連續數據客製化參數引擎與 BGM 三段式輸出電平模式完成）

## 目前目標

- 維持零後端、零執行期相依、可直接部署至 GitHub Pages 的純靜態瀏覽器端音訊調音與無損 WAV 輸出工作站。
- 正式支援環境為 PC／桌面瀏覽器；手機僅維持基本可開啟與不嚴重崩版，不列入必要驗收。
- 以「獨立分軌調音輸出（Voice WAV / BGM WAV）」＋「雙軌頻譜交叉比對與 PR / AU 時間軸 Ducking 參考」為核心工作流，完全保留剪輯軟體內的時間軸裁切與進場點彈性。
- 音訊分析維持 `estimated`、`heuristic`、`suggested`、`starting point` 定位，匯出後提供實測 LUFS／dBTP 驗證，最終聽感仍以耳機聆聽為準。

## 已確認現況

- **模組化靜態架構（v0.4.0）**：採用原生 ES Modules（`/src/config.js`、`/src/dsp/*`、`/src/rules/engine.js`、`/src/audio/live-engine.js`、`/src/workers/*`、`/src/ui/*`、`/src/main.js`），不依賴外部 runtime package；本機開發與預覽伺服器採零相依 Node 內建 `scripts/dev-server.mjs`（Port 3000），`package.json` 維持零 `dependencies` 以相容 `package-lock.json` 與 CI `npm ci`。
- **Web Worker 背景分析與取消機制**：100ms sub-block K-weighted loudness、剪枝 4x Catmull-Rom True Peak、零 GC twiddle-table 2048-pt STFT、pause-aware 底噪信心判斷與預先降採樣波形，皆於背景 Worker 執行，提供進度條與即時 `worker.terminate()` 取消。
- **連續數據客製化規則引擎**：
  - Voice EQ 的低切頻率、中低頻濁厚 Cut（`-1.5 ~ -5.5 dB`）、臨場感 Boost（`+1.5 ~ +4.5 dB`，高齒音保守收斂至 `+2.5 dB`）、空氣感 Shelf（`+0.6 ~ +1.5 dB`）皆依實測超標／缺口連續計算，並依 1/3 Octave 能量集中度連續計算動態 Q 值（`mudQ 1.1~2.0`、`presQ 0.9~1.3`）。
  - Voice Dynamics 的 `Ratio (1.8~5.0)`、`Attack (6~18 ms)`、`Release (100~220 ms)` 依實測 PLR、LRA 與靜音停頓密度連續計算，並直接套用於即時 A/B 試聽與離線 WAV 輸出。
  - BGM Masking EQ 在雙軌比對與單軌推測下皆依重疊／超標強度連續計算衰減量與集中度 Q 值；BGM Dynamics 亦依 LRA 連續調整 Ratio / Attack / Release。
- **移除綁死混音、改採獨立分軌 WAV 與三段式 BGM 電平模式**：
  - 移除從 `0:00` 強制合併的雙軌混音試聽與 WAV 匯出（`mixVoiceAndBgm` / `#export-mix` / `#play-mix`）。
  - BGM 獨立輸出新增 `#bgmLevelModeSel` 三種模式：`keep`（保留原曲響度）、`reference`（對齊無對白基準）、`bed`（直接輸出對白墊底電平），即時連動 BGM A/B 試聽增益、獨立 WAV 匯出目標響度與檔名尾綴。
  - 下方區塊聚焦為「PR / AU 時間軸分軌混音與 Ducking 參考」，依 `bgmLevelMode` 自動連動 PR / AU Base Gain 與 Duck Amount，在 `bed` 模式下自動將 Duck Amount 歸零避免重複衰減。
- **零重複與邏輯一致性**：標準人聲效果鏈順序統一為 `Clip Gain → DeNoise → DeEsser → Dynamics → EQ → Limiter`；DeEsser 門檻隨 Clip Gain 平移；無靜音停頓素材自動抑制誤判高強度 DeNoise；滑桿拖曳期間不再重建 DOM 遺失焦點。

## 本批變更範圍

| 檔案 | 用途 |
| --- | --- |
| `src/config.js` | 新增 `BGM_LEVEL_MODES` 設定與更新版本日期 `2026-12-01` |
| `src/rules/engine.js` | 新增 `bandConcentration`、`computeBgmLevelPlan`；升級 Voice/BGM EQ 與 Dynamics 為連續比例與動態 Q/Attack/Release 公式；同步 `buildMixPlan` 與報告文案防重複衰減 |
| `src/audio/live-engine.js` | 套用動態 Q / Attack / Release、BGM 試聽電平模式增益與保護限幅；移除綁死混音播放分支 |
| `src/dsp/mastering-core.js`、`src/workers/audio-worker.js`、`src/workers/worker-client.js` | 移除綁死混音函式與 Worker 路徑；放寬獨立分軌響度校準區間至 `[-30, +24] dB` 以精準支援 BGM 墊底模式 |
| `index.html`、`styles.css`、`src/ui/renderers.js`、`src/main.js` | 新增 `#bgmLevelModeSel`、獨立輸出人聲／BGM WAV、精簡時間軸 Ducking 參考區、修正 `keep` 模式後測顯示與滑桿順暢拖曳 |
| `tests/dsp-self-test.mjs`、`scripts/report-self-test.mjs`、`tests/app.spec.mjs`、`tests/desktop-smoke.spec.mjs` | 覆蓋獨立 BGM 三模式匯出、連續客製化單調性、防重複衰減同步與精簡後 E2E 流程 |

## 驗證狀態

- 已通過 `npm run test:dsp`（11 項 DSP 測試，含 `independent-bgm-level-modes`）、`npm run test:report`（13 項規則與 HTML 自我檢查）、`compile_applet`、`lint_applet`（11 支 JS/MJS 語法檢查）。
- 已通過本機預覽伺服器 `http://127.0.0.1:3000` 靜態路由檢查（8 條主要頁面與模組路由皆 `200`、`/.gitignore` 回傳 `403`，且首頁包含 `#bgmLevelModeSel`、無 `#export-mix`）。
- 容器環境未預裝 Playwright Chromium binary，無法於容器內直接執行 `npm run test:e2e`，完整瀏覽器 E2E 須於本機或 GitHub Actions CI 執行。

## 下一步

1. 以真實人聲與 BGM 樣本進行人工耳聽 A/B 實測，評估連續公式的預設係數與上限是否需要進一步微調。
2. 於本機或 GitHub Actions CI 執行 `npm run test:e2e` 與 `npm run test:smoke:browsers` 驗證完整瀏覽器互動與下載行為。

## 風險與限制

- 瀏覽器端量測仍是近似分析；Estimated True Peak 採 4x Catmull-Rom 插值，數值與規則不能取代專業 meter 或實際聆聽。
- mono downmix 對反相或複雜多聲道素材可能抵消頻段與噪音能量；反相時已停用 mono 衍生建議，>2 聲道維持 caveat 提醒。
- 部分瀏覽器或封裝格式可能無法快速讀取 metadata，系統會安全拒絕超時或超過 128 MiB / 5 分鐘的檔案。
- 手機不列入正式驗收；私人音檔、金鑰與個資不可提交至公開 repository。

## 維護方式

- 本檔只保留「現在仍有效」的目標、結論、修改範圍、驗證、下一步與風險；完成或失效的細節移至 `docs/worklog.md` 或刪除。
- 每次更新 `最後更新`，並同步修正本批變更範圍；不要只在檔尾持續追加紀錄。
- 不確定的資訊標成「待確認」，不要把推測寫成已完成事項。
