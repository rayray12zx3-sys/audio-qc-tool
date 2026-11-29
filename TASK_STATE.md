# TASK_STATE

這是本專案跨對話的持續狀態檔。新對話應先讀本檔，再以目前檔案與 Git 狀態核對；若兩者不一致，以實際狀態為準並修正本檔。

最後更新：2026-11-30（固定 CI runner 為 ubuntu-24.04，完成推播與 Verify #38 全綠驗證）

## 目前目標

- 維持瀏覽器端、可部署至 GitHub Pages 的 PR / AU 新手調音建議工具。
- 正式支援環境改為 PC／桌面瀏覽器；手機僅維持基本可開啟，不列入必要驗收。
- 維持純靜態 HTML／CSS／classic JS 架構與 Python／Playwright 本機靜態驗證流程，不引入後端 server 或額外 runtime dependency。
- 已補齊 Firefox / WebKit 輕量桌面 smoke coverage（含 `error-voice`／`error-bgm`），同時維持既有 Chromium 完整 E2E 與 DSP／report 驗證。
- `main`／`origin/main` 已包含 `v0.3.2`（`ce5b22c`）、CI runtime maintenance（`810424b`／`1f918fc`）、`error-voice`／`error-bgm` smoke（`dd16e59`、`31dcfe6`）、Project Progress view（`47b57ca`）、靜態修正（`f59134b`）、狀態同步（`0310067`）與固定 `ubuntu-24.04` runner（`ea3d720`），並已通過 GitHub Actions `Verify #38`。
- 音訊判斷維持 `estimated`、`heuristic`、`suggested`、`starting point` 定位，不宣稱為標準級 QC 或取代人工聆聽。
- 公開 repo 已補強 secrets／local configuration ignore 規則與憑證／個資提交規範；repository-local Git author 改用 GitHub noreply email。

## 已確認現況

- DSP 邊界已補正：短於 400 ms 的 loudness 與完整 block 公式連續、True Peak 插值涵蓋首尾區間、STFT 納入最後一個完整 frame、零長度輸入維持有限值。
- `P_Sib` 改用 Hann window 實際 coherent gain 正規化；對應 air gate 由 `-15` 移至 `-9 dBFS` 僅補償同一個約 `+6.02 dB` 尺度差，不是聆聽調參。
- 立體聲寬度改為 `(1 - correlation) / 2`，同相為 0、反相為 1；負相關時停用依賴 mono downmix 的 Noise、EQ、ZCR、LRA、BGM masking 與 Stereo Expander 建議，並明示低信心與相位風險。
- `crest` 在 UI／報告改稱 `Peak-to-Loudness difference (PLR-like)`，noise 指標改稱 `Estimated noise-floor proxy`；True Peak、Limiter、Clip Gain 與 masking 文案不再暗示保證或跨軌實測。
- BGM 混音改為先以 `BGM Gain` 對齊無對白目標，再只套用一次 Duck Amount；畫面與報告分開顯示 LUFS 目標與 dB 增益，不再把相同衰減重複計算。
- 自訂目標接受合法的 `0`，空值、非有限值與超界值會顯示錯誤並設定 `aria-invalid`；select／number input、結果 region 與 loading／完成狀態已補 accessibility 關聯。
- 效果鏈可作用節點改為真正的 `<button>`，檔名進入 `innerHTML` 前會 escape，長檔名可換行且不會擠壓「重新選擇」按鈕；文字對比亦已提高。
- 頁首 badge、package metadata、複製報告與 E2E 期望值已同步為 `v0.3.2 · 更新 2026-08-19`。
- 原有每軌 run token、共用 loading count、128 MiB／300 秒 metadata preflight、classic script 靜態架構與 `file://` 相容性均保留。
- Firefox / WebKit 輕量桌面 smoke coverage（`tests/desktop-smoke.spec.mjs`）已擴充至 `?preview=loading`、`?preview=error-voice`（`dd16e59`）、`?preview=error-bgm`（`31dcfe6`）、`?preview=both` 與直接 `file://` 載入，驗證核心版面、錯誤提示、無水平溢位與零 console/page errors；完整合成 WAV upload/decode 仍由 Chromium E2E 驗證。
- 已移除 commit `4e71ec7` 誤引入的 `server.js`（Express, `0.0.0.0`）、`bun.lock` 與 `package.json` 的 `express` dependency／`dev`／`start` scripts，並將 `build`／`lint` 恢復為 `node --check audio-analysis.js && node --check app.js`（`f59134b`）：主因是該後端 server 與純靜態／GitHub Pages／不預設後端原則衝突、與既有 `npm run serve`（`python -m http.server 8123 --bind 127.0.0.1`）重複，且 `package-lock.json` 未包含 `express` 會導致 CI `npm ci` 失敗；移除後已恢復與 `package-lock.json` 一致。
- 尚未完成人工聆聽，因此 Noise、Dynamics、EQ、DeEsser、Stereo Width 與 Ducking 的主觀門檻未調整；Worker／取消與 Final Mix QC 也未納入本批。

## 本批變更範圍

| 檔案 | 用途 |
| --- | --- |
| `package.json`、`package-lock.json` | 維持純靜態與 Playwright devDependency 一致；移除 `express`／`dev`／`start`，恢復 `build`／`lint` 並刪除 `server.js`、`bun.lock`（`f59134b`） |
| `tests/desktop-smoke.spec.mjs`、`playwright.config.mjs` | Firefox / WebKit 輕量桌面 smoke coverage（含 `dd16e59` `error-voice`、`31dcfe6` `error-bgm`）與 Playwright projects |
| `TASK_STATE.md`、`PROJECT_PROGRESS.md`、`docs/worklog.md` | 同步現況、derived progress view 與迭代紀錄 |
| `audio-analysis.js`、`app.js`、`index.html`、`styles.css` | `v0.3.2` 純靜態前端核心（本輪未更動） |
| `.github/workflows/verify.yml`、`README.md` | CI runner 固定 `ubuntu-24.04` 以支援 Playwright `1.55.0`（`ea3d720`）；`README.md` 本輪未更動 |

正式基準分支：`main`；`f59134b`、`0310067` 與 `ea3d720` 均已 fast-forward push 至 `origin/main`，本狀態文件更新追加其上。Repository 已公開；GitHub Pages source 為 `main`／`(root)`，公開網址為 `https://rayray12zx3-sys.github.io/audio-qc-tool/`。

## 驗證狀態

- 2026-11-30（靜態修正後）：`npm.cmd ci`、`npm.cmd run lint`（`node --check audio-analysis.js && node --check app.js`）、`npm.cmd run test:report`（`{"ok":true,"failures":[],"interaction":"passed"}`）、`npm.cmd run test:dsp`（7 fixtures 全部通過）與 `git diff --check` 通過。
- 2026-11-30 GitHub Actions `Verify #38`（run ID `46284266057`，commit `ea3d720`）已於 `ubuntu-24.04` 通過（1 分 53 秒）：`npm ci`、`npm run test:report`、`npm run test:dsp`、`npx playwright install --with-deps chromium firefox webkit`、`npm run test:e2e`（Chromium 完整 E2E）與 `npm run test:smoke:browsers`（Firefox／WebKit smoke，含 `error-voice`／`error-bgm`）全數通過。
- 前次 `Verify #37`（run ID `46284090389`，commit `0310067`）已確認 `npm ci`、`test:report` 與 `test:dsp` 通過，但因 `ubuntu-latest` 已升級至 `ubuntu26.04-x64` 而專案鎖定的 Playwright `1.55.0` 不支援，於 `npx playwright install` 失敗；因此在 `ea3d720` 將 `.github/workflows/verify.yml` 固定為 `ubuntu-24.04` 並重測全過。
- 2026-11-30 本機 Windows Playwright 補充實測（Chromium 140 / Firefox 141 / WebKit 26.0）：`file://` 直接開啟靜態資產於三種瀏覽器皆通過；`http://127.0.0.1:8123/` 測試受本機 AdGuard 攔截 loopback HTTP 流量（注入 `http://local.adguard.org/...`、`ERR_CONNECTION_RESET`／`NS_ERROR_NET_RESET`）與逾時干擾，未能在該主機取得全過（已由 `Verify #38` 驗證通過）。
- 既有歷史／線上基準仍有效：2026-09-09 history rewrite（36 commits／17 refs 無非 `noreply` author 與憑證／私人音檔路徑）與 GitHub Pages 公開網址可載入 `v0.3.2`。
- 本批仍未執行真實音檔聆聽；Firefox / WebKit 尚未驗證真實 codec upload/decode 行為。

## 下一步

1. 由使用者對真實樣本完成人工聆聽，標記工具建議的 matched、missed、overreacted，再決定是否調整主觀門檻。
2. 另案升級 Playwright 以支援新 runner 後再評估回到 `ubuntu-latest`。
3. 若要處理長檔或完整成品 QC，再另案評估 Worker、分批處理／取消及 Final Mix QC；不要與本批客觀修正綁在一起。

## 風險與限制

- 被較新選取取代的分析只會停止渲染，不會中止已開始的 decode/analysis，仍可能消耗 CPU 與記憶體。
- 瀏覽器端量測仍是近似分析；Estimated True Peak 仍採 4x Catmull-Rom 插值，數值與規則不能取代專業 meter 或實際聆聽。
- `index.html` 必須和 `styles.css`、`audio-analysis.js`、`app.js` 一起複製或部署；缺少任一檔案都會使頁面失效。
- 部分格式或瀏覽器可能無法快速提供 metadata；此批選擇安全拒絕而非解碼原始大檔，使用者需改輸出代表片段。
- mono downmix 對反相或複雜多聲道素材可能抵消頻段與噪音能量；目前會抑制相關建議，但尚未提供逐聲道頻譜，>2 聲道仍只有 caveat。
- Chromium 仍是完整 synthetic WAV upload/decode E2E 的自動驗證瀏覽器；Firefox / WebKit 目前只做不依賴真實 codec 的輕量 desktop smoke，真實 codec/Web Audio 行為仍可能不同。
- CI runner 目前固定於 `ubuntu-24.04`；另案升級 Playwright 以支援新 runner 後再評估回到 `ubuntu-latest`。
- 本機 Windows 若啟用 AdGuard 過濾 loopback HTTP 流量，會干擾 Playwright 對 `http://127.0.0.1:8123/` 的測試（`Verify #38` 已於潔淨 CI 環境驗證全過）。
- 手機不再是正式支援環境，未執行本批手機版 smoke check。
- `真實音檔/` 及私人來源檔不可提交或上傳。
- 目前 tracked files 與 reachable rewritten history 未發現明顯 API Key、token、password、email-like content 或私人音檔路徑；原始 pre-rewrite history 僅保留在本機 reflog／暫存 backup bundle 與 mirror，這些檔案不可分享或提交。GitHub 對遠端 unreachable object／cache 的清理時間不由本 repo 控制。

## 維護方式

- 本檔只保留「現在仍有效」的目標、結論、修改範圍、驗證、下一步與風險；完成或失效的細節移至 `docs/worklog.md` 或刪除。
- 每次更新 `最後更新`，並同步修正本批變更範圍與分支；不要只在檔尾持續追加紀錄。
- 不確定的資訊標成「待確認」，不要把推測寫成已完成事項。
