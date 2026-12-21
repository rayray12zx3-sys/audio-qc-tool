# PR Audio Track Mixer 音訊診斷與參數顧問

瀏覽器本機執行的純靜態音檔診斷與 Premiere Pro Audio Track Mixer 參數顧問工具（無後端、無 WAV 匯出、無網頁端手動調音）。輸出內容屬於瀏覽器端近似分析與調音起點建議，請在 Premiere Pro 套用後以耳機實際聆聽微調。

<!-- PROJECT_PROGRESS:START -->
## 開發進度

- **目前狀態：** 🟡 v0.7.2 增益後 DeNoise/SNR、Dynamics 校準、0.3 dB Limiter 緩衝與相對補救（待 PR 審查、遠端 CI 與 PR v26 實測）
- **Current milestone：** 尚未定義帶固定分母的後續 milestone，因此不顯示主觀百分比
- **目前驗證 Gate：** GitHub Actions CI `Verify` 與真實影片素材於 PR 實套／複檢檢查
- **自動驗證：** 本地 `build`、`lint`、`test:dsp`（16 項）、`test:report`（18 項，含增益後底噪／SNR 觸發、`Dynamics Threshold +1.0 dB`、`0.3 dB` Limiter 緩衝、相對補救與 `sourceLufs` 去識別化驗證）與 Python Playwright 等價跨瀏覽器 smoke／Chromium E2E 已通過（2026-12-21）
- **Next action：** 推送 `feat/v0.7.2-denoise-snr-and-dynamics-calibration` 建立 PR，執行遠端 CI 並以真實音檔驗證
- **Exit condition：** 遠端 CI 全部通過，且真實素材於 PR v26 Audio Track Mixer 實套與三模式 Step 3 複檢評估已記錄
- **Last verified：** 2026-12-21

```text
✅ v0.3.2 static / Pages baseline
✅ v0.4.0 ES Modules & Web Worker architecture
✅ v0.5.0 PR Audio Track Mixer pure diagnostic advisor
✅ v0.5.1 PR v26 parameter names & hard limits alignment
✅ v0.5.2 EBU Tech 3341/3342 conformance & True Peak/LRA calibration
✅ v0.6.0 Step 3 delivery QC traffic lights, Safe Mode caps & segment spread warning
✅ v0.7.0 Step 3 3-mode split, PR v26 remediation & local anonymized calibration log
✅ v0.7.1 Limiter 0.2 dB inter-sample margin, MakeUp/Fader loss compensation & sourceLufs
✅ v0.7.2 Boosted DeNoise/SNR, Dynamics threshold calibration, 0.3 dB margin & relative QC tips
🟡 PR -> GitHub Actions Verify & real PR v26 listening check  ← CURRENT
```

Detailed tree and evidence: [PROJECT_PROGRESS.md](PROJECT_PROGRESS.md)
<!-- PROJECT_PROGRESS:END -->

本工具以 PC／桌面瀏覽器為正式支援環境，方便直接選取本機音檔。手機僅維持基本可開啟與不嚴重崩版，不列入必要驗收。

為避免大型原始檔在瀏覽器解碼時耗盡記憶體，匯入前會檢查檔案大小與 metadata 時長：上限為 128 MiB、五分鐘，且五秒內無法確認時長會安全拒絕。請在 PR／AU 匯出不超過五分鐘的代表片段；工具不會強制繼續或在瀏覽器裁切原始檔。

## 核心工作流程（v0.7.2）

1. **設定目標規範**：預設為「公司影片標準・響亮版（`-14 LUFS / -3.0 dBTP`）」，另提供「自然版（`-16 LUFS / -3.0 dBTP`）」、Online / Podcast 與預設收合的進階自訂數值；切換任意設定時全頁建議與 Step 3 燈號 100% 即時重算。
2. **步驟 1 · 上傳人聲（Track 1）**：Web Worker 分析人聲響度、True Peak、底噪、頻譜與語音段落落差（`P90 - P10 >= 8.0 LU` 時警示先於時間軸分割 Clip Gain 並標出偏小／偏大段）；依增益後預估底噪／SNR（`> -50 dBFS` 或 `< 34 dB`）啟用 Safe Mode `DeNoise`（`<= 40%`），並以 `postGain + 1.0 dB` 校準 `Dynamics Threshold`、`MakeUp` 溢位（`<= 4.0 dB`）移轉 `Hard Limiter Input Boost`，且 `Slot 5 Hard Limiter` 預留 `0.3 dB` 樣本間緩衝（如 `-3.0 dBTP` → `-3.3 dB`），絕不推薦黑箱 AI 效果。
3. **步驟 2 · 上傳 BGM（Track 2）**：一律對齊步驟 1 人聲目標與實測頻譜，先計算 `Slot 1 Parametric EQ` 避讓頻段與選用 `Slot 2 Dynamics`，再將兩者預估響度損耗一併補入 `Track Fader`（仍嚴格 `<= +15.0 dB` 並拆段溢位至 Clip 右鍵 `Audio Gain`）；頁尾折疊區另附「選用 Essential Sound Ducking 參考（與手動 Track Fader 二選一，切勿重複套用）」。
4. **步驟 3 · 三模式交片紅綠燈複檢＋PR 相對補救**：選擇 `mix`、`voice` 或 `bgm`，任何紅／黃燈直接給出符合 `PR_V26_LIMITS` 的 `Master` Hard Limiter（含 `0.3 dB` 緩衝與擦邊超標相對下調提醒）或軌道相對放寬建議與試聽停止條件。
5. **本機去識別化校準紀錄本（`localStorage`）**：分析完 Step 3 後可加上備註寫入本機紀錄（僅保存純聲學數值、含 `sourceLufs`「原始輸入 LUFS」、建議摘要與燈號，最多 50 筆，嚴禁寫入音檔或原始檔名），累積 3–5 筆後可「複製 Markdown 校準報告」或「匯出 JSON 校準檔（`audio-qc-calibration-log.json`）」協助修正公式。
6. **波形定位與 3 秒原音查核**：波形標示爆音風險、齒音偏重、底噪停頓與段落音量偏大／偏小時間點，支援 Sticky 吸頂列點擊跳轉播放 3 秒原音、3 秒循環與 `Space` 播放／暫停。

## 使用方式

可從專案根目錄啟動本機靜態伺服器測試：

```powershell
npm run dev
```

或使用無 Node 依賴的靜態預覽：

```powershell
npm run serve
# 或 python -m http.server 8123 --bind 127.0.0.1
# 或 .\scripts\serve.ps1
```

開啟：

```text
http://127.0.0.1:3000/   # 使用 npm run dev 時
http://127.0.0.1:8123/   # 使用 npm run serve / python 時
```

## 開發檢查

```powershell
npm run build
npm run lint
npm run smoke:manual
npm run test:report
npm run test:dsp
npm run test:e2e
npm run test:smoke:browsers
```

- `build` / `lint`：以 `node --check` 檢查 `scripts/dev-server.mjs` 與所有 `src/` ES Modules 語法。
- `smoke:manual`：列出 preview smoke check URL（含 `?preview=qc`）；不會自動開瀏覽器。
- `test:report`：驗證 1:1 PR Audio Track Mixer 欄位順序、Safe Mode 上限、增益後 DeNoise/SNR 觸發、`Dynamics Threshold +1.0 dB`、`MakeUp` 溢位轉 `Input Boost`、`0.3 dB` Limiter 緩衝、MakeUp／Track Fader 損耗補償、Step 3 三模式（`mix`/`voice`/`bgm`）與相對補救、去識別化校準紀錄（含 `sourceLufs`、`localStorage`／Markdown／JSON）、段落落差警告、即時目標重算、全白話原因非空與 HTML 安全跳脫。
- `test:dsp`：驗證 mono、stereo、多聲道、極短音訊、EBU Tech 3341 / 3342 合規、`-3.0 dBTP` 峰值／齒音／底噪與語音段落落差波形標記。
- `test:e2e`：以 Chromium Playwright 進行完整 E2E（包含合成 WAV Worker 分析、三步驟流程、Step 3 三模式複檢與校準紀錄寫入數值 `sourceLufs`／去識別化／複製／清空、目標即時連動與原音播放器）。
- `test:smoke:browsers`：以 Firefox / WebKit 執行桌面 smoke coverage（`1440x900` 與 `1024x768` 版面、含 `?preview=qc` 三模式切換與零靜態錯誤）。

首次於新環境執行 E2E 與跨瀏覽器 smoke 時需安裝依賴：

```powershell
npm ci
npx playwright install --with-deps chromium firefox webkit
```

## 多聲道量測說明

- Sample Peak、Estimated True Peak 與 DC Offset 以各聲道最壞值計算；接近滿刻度以 sample frame 計數，同一 frame 多個聲道超標只算一次。
- Estimated Integrated Loudness 會先對每個聲道各自套用 K-weighting，再以等權方式合計區塊能量；相同 stereo 訊號相對 mono 約增加 3.01 dB。
- 頻譜、ZCR、noise 與波形為 mono downmix 衍生指標；若左右聲道負相關，畫面與複製報告會停用並標記這些指標信心降低。超過雙聲道時也會顯示等權合計與 mono 衍生指標的注意事項。

詳細 UI 檢查步驟見 `docs/preview-smoke-check.md`；真實音檔抽查流程見 `docs/audio-spot-check.md`；迭代紀錄見 `docs/worklog.md`。

## 靜態檔案結構

- `index.html`：三步驟介面結構（含 Step 3 三模式複檢、PR 補救與本機校準紀錄本）、Sticky 原音列與折疊設定區。
- `styles.css`：桌面版型、紅綠燈號、PR 補救卡片、校準紀錄本、對帳表格、警示橫幅、問題標記色系與單行略過卡樣式。
- `src/config.js`：版本號、`PR_V26_LIMITS`、`SAFE_MODE_CAPS`、`QC_MODES`、校準紀錄常數、目標規範與 PR Audio Track Mixer 槽位順序。
- `src/dsp/analysis-core.js`：純瀏覽器 K-Weighting、EBU Tech 3341 4x FIR True Peak、EBU Tech 3342 LRA、3.0s 語音段落落差偵測、STFT 頻譜與波形問題區段分析。
- `src/workers/audio-worker.js`、`src/workers/worker-client.js`：背景 Web Worker 分析與可取消管理。
- `src/rules/engine.js`：1:1 PR Audio Track Mixer 規則引擎、Safe Mode 保守護欄、段落落差警告、Step 3 三模式／PR 即時補救邏輯與三層白話原因。
- `src/rules/calibration-log.js`：嚴格去識別化本機 `localStorage` 校準紀錄模組、分模式統計、Markdown 報告與 JSON 匯出序列化。
- `src/audio/live-engine.js`：零濾波 3 秒原音查核播放器（`RawInspectionPlayer`）。
- `src/ui/waveform.js`、`src/ui/renderers.js`：波形標記繪製、參數卡片、Step 3 三模式複檢／補救卡片與校準紀錄本渲染。
- `src/main.js`：三步驟流程狀態、即時重算連動、校準紀錄互動、鍵盤快捷鍵與複製控制。

所有模組均為原生 ES Modules，零 runtime 外部套件、無需 bundler；透過靜態伺服器或 GitHub Pages 即可直接執行。

## 版本規則

- 網頁標題與複製清單會顯示相同的工具版本與更新日期。
- 版本採 Semantic Versioning：功能更新遞增 minor，修正遞增 patch。
- 開發分支上的版本屬候選內容；只有合併至 `main` 後才算正式發布。

## 部署與攜帶

- 專案維持純靜態網站形式，可由根目錄 `index.html` 直接部署至 GitHub Pages。
- 若要同步到 GitHub，需另外執行 `git add`、`git commit`、`git push`；本機修改不會自動推送。

詳細同步與打包檢查見 `docs/sync-and-portability.md`。
