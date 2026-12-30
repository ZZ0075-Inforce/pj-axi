# 變更紀錄

每個版本是一個 git tag `v<版號>`，CLI 與 `skill/` 同版發布。格式參考 [Keep a Changelog](https://keepachangelog.com/zh-TW/1.1.0/)。

## v0.4.0（2026-12-30）

v0.3.0 之後併入 main 的改動。執行檔與 skill 壓縮檔一起更新。

**本版會改變既有行為的項目**：

1. `issue update` 與 `issue create` 的 plan 寫錯欄位或格式時整批不送、一張都不建：不認得的鍵、非整數的編號、壞日期、非正數的預估、非字串的文字欄位都回 `invalid_input`，訊息寫出位置與收到的值；不認得的鍵另列可用欄位。選填欄位的空字串與 null 照舊當沒填。
2. `issue create` 的 subject 或 description 給物件或陣列時整批不送（以前會建成 `[object Object]`，而且 issue 刪不掉）；subject 為空回「缺少 subject」。
3. `issue update` 用 `description` 整段取代概述時，plan 要帶上 `issue get` 印出的 `description_base`；沒帶、或概述已被別人改過就整批不送。概述原本空白時不用帶。plan 的文字含 pj-axi 的截斷標記時回 `invalid_input`。
4. `issue create` 遇到目標底下已有同名的單，預覽會列出它們，`--apply` 回 `invalid_input`、一張都不建。確定要建，加 `--allow-duplicate`。查詢失敗時寫明「沒有檢查同名」，仍可建立。
5. `issue resolve --apply` 只送預覽列過的單，預覽之後才指派進來的 issue 不會被一起改成已解決。新增 `--only`，預覽印出的完整指令會帶上它；清單或 `--except` 的編號對不上時整批不送。不帶 `--only` 的用法照舊。
6. `issue get` 的開立人員與指派對象、`issue update` 預覽（含 `--html`）的新指派對象改印「名稱 (編號)」。照舊的文字比對若依賴只有名字的輸出，會受影響。
7. 讀回應時斷線，寫入回報「結果不明」，不再當成一般失敗而繼續送。逾時改由 client 統一管理：預設 30 秒，上傳與下載 120 秒。
8. 「相關」任務功能（`issue relate`、`issue unrelate`）只在假伺服器上驗證過；真的 LawPJ 成員清單是否含全部可指派對象，尚未確認。

### 新增

- `issue get` 直接列出關聯的任務：類型、對方標題、狀態與專案。
- `issue relate`、`issue unrelate`：預設只預覽，加 `--apply` 才寫入並讀回核對；只新增與移除「相關」類型。
- `issue create`、`issue update`、`upload` 的預覽加 `--html <檔>`：產生照 LawPJ 網頁顯示的預覽檔，只讀不寫。並列出送出後會破圖、不會變連結、會被吃掉的文字。
- `time create` 的預覽列出當天已登時數，並提醒已登過、內容相同的一筆（會列出它的編號）；查不到當天工時就寫明沒查到，不當成 0。

### 修正

- `issue create` 與 `issue update` 的批次預覽一次查標題、同時查多張，寫入仍逐筆送出；清單少了哪一張就回 `not_found` 並列出編號。
- `issue get` 與更新預覽的人員併列使用者編號，skill 交還開立人員時直接用 author 括號內的編號。
- AGENTS.md 補上改 core 行為時的 SlimeKit 驗證規則。
- 測試逐欄比對送到假伺服器的內容（上傳位元組與檔名、建單的概述與指派、更新的開始日與完成日、讀回不符的欄位）。

## v0.3.0（2026-12-27）

v0.2.1 之後併入 main 的改動。執行檔與 skill 壓縮檔一起更新。

**本版會改變既有行為的項目**：

1. 更新 skill 的指令會先刪掉舊的 `pj-axi` skill 目錄再解壓新檔；壓縮檔多了 `VERSION` 檔，裝完會印出版號。README 第 7 步照做即可，不要只覆蓋解壓。
2. `issue create` 的指派對象不能指派時，整批停下並回報，不會只略過那一筆。只在假伺服器上驗證過；真的 LawPJ 可指派成員清單是否涵蓋所有對象，尚未確認。
3. `attachment get --out` 遇到同名檔不再覆蓋，改用帶附件編號的檔名存檔（例如 `image-502.png`），輸出寫實際路徑。
4. `issue get`、`issue list --fields updated`、`issue search`、`attachment get`、`project docs` 的時間改印台灣時間（以前是 UTC）。
5. 不再自動跟隨轉址：收到 3xx 時回報被轉到哪裡，金鑰與寫入內容不會送過去。
6. 附件只從和 `LAWPJ_BASE_URL` 相同來源的網址下載。
7. 所有指令的輸出把目前的金鑰、`api_key` 欄位與網址裡的帳密換成 `***`（原本只有 `doctor` 遮金鑰）。
8. `--plan` 與 `--notes-file` 讀到不是 UTF-8 的檔案，或 plan 裡有遮蔽過的網址（`://***@`），一律回 `invalid_input`、不寫回 LawPJ。

### 新增

- `issue list --keyword <字>`：列標題或概述含這段文字的 issue。LawPJ 內建搜尋（`issue search`）會漏單，查舊單改用這個。
- `issue list --main-project <id>`：列某專案與底下所有子專案的 issue，母專案本身不能讀時也能用。

### 修正

- 說明、預覽和實際行為一致：`issue list --help` 寫出 `--parent`，`issue list`／`issue search` 寫出預設筆數；`issue get`、`issue list --fields updated`、`issue search`、`attachment get`、`project docs` 的時間改印台灣時間；`issue create` 先檢查指派對象能否指派並印人名；`attachment get --out` 不覆蓋同名檔；`issue get --details` 的狀態與指派併列名稱與編號；`activity --all` 寫明還有幾筆沒列；`issue create`／`update` 加 `--apply` 也印 `warnings`。
- README 更新 skill 的指令改為裝下載資料夾裡最新的壓縮檔（以前瀏覽器把新檔存成 `(1)` 時會裝回舊版）、先移除舊目錄、遇到連結就停下，並印出 skill 版號；壓縮檔裡多一個 `VERSION` 檔。
- `--plan <檔案>` 與 `--notes-file` 讀到不是 UTF-8 的檔案（Big5、UTF-16）時回 `invalid_input`、不送出；以前會把亂碼寫進 LawPJ 並回報成功。
- 避免重跑造成重複寫入：寫入收到 HTTP 500 或沒有預期內容的成功回應時改報「結果不明」；批次寫入遇到第一筆結果不明就停下並逐筆印出進度；`time create` 部分失敗、概述補充段已寫入、`upload --to description` 讀回不符時，訊息寫明哪些已經送出；結果不明的提示加上「隔幾分鐘再查一次」。
- `gantt set` 的預覽與 `--apply` 逐日列出 `from`～`to` 之外（含週末）不會寫回、因整包取代而消失的排定時數；以前不會提。寫入的內容沒有改。

### 變更

- 不再自動跟隨轉址：收到 3xx 時回報被轉到哪裡，金鑰與寫入內容不會送過去。
- 附件只從和 `LAWPJ_BASE_URL` 相同來源的網址下載。
- 所有指令的輸出把目前的金鑰、`api_key` 欄位與網址裡的帳密換成 `***`（原本只有 `doctor` 遮金鑰）。
- `LAWPJ_BASE_URL` 夾帳號密碼時回 `invalid_input`。
- plan 裡有遮蔽過的網址（`://***@`）時回 `invalid_input`，不寫回 LawPJ。
- 提示與 README 改用「編輯您的帳戶的環境變數」視窗設定金鑰，不再教 `setx`。
- `issue resolve` 只結指派給你本人的 issue（指派給群組或別人的列在 `skipped`），預覽多一欄指派對象。
- `time delete` 的預覽與結果加上登記人、專案與 issue 標題，不是你的工時另列 `warning`；`time list --anyone` 多一欄登記人。
- 需求單號只認名稱以代號開頭的專案；只在標題裡提到代號的專案不採用，並警告。搜尋改為只要求專案類型。
- 上線 checklist 範本第 16、21 行註明「有安裝 inforce plugin 才用，沒有就由發版的人自己填」，沒裝外掛的人不會看到沒人回填的指示。
- README 依新同事的安裝順序重排（下載、金鑰、doctor、skill 連續排列），修正寫錯與互相矛盾的地方；`pj-axi doctor` 的回報提示改為先遮掉登入帳號。
- `issue create` 的 plan 與節點出現不認得的鍵會直接報錯（以前靜默丟掉）。
- `issue update` 給空字串或 `null` 會回「不支援清空」（以前略過那個欄位照樣回成功）。
- `issue create` 建立後比對回應的追蹤類型、父單、指派、起訖、預估，不同的列在 `notApplied`、`ok: false`；issue 已經建立，不要重建。
- `gantt set` 改完起訖後讀回，不符或讀不到的那張 `ok: false`、分配不寫。
- 允許狀態與可指派清單查詢回 5xx 或非 JSON 時，指令直接失敗（以前當成沒有這個端點而不檢查）。

## v0.2.1（2026-12-23）

第一個附執行檔的版本。指令行為與 v0.2.0 相同。

### 新增

- Release 附上 Windows 的 `pj-axi.exe`：下載一個檔案就能用，不用裝 Node.js、pnpm 與 git。執行檔沒有程式碼簽章。
- Release 附上 `pj-axi-skill.zip`：給用執行檔安裝的人解壓到 Claude Code 的 skills 目錄。

### 變更

- `pj-axi doctor` 在執行檔裡顯示內含的 Node.js 版本。

### 文件

- README 的安裝改以下載執行檔為主，從原始碼安裝留給要改程式的人。

## v0.2.0（2026-12-23）

第二個版本，第一版給同事安裝使用。

**本版會改變既有行為的三項**：

1. 逾時、連不上與寫入結果不明時，錯誤訊息改為給出原因與處理方式；寫入後斷線會回報「結果不明」，請先查現況再決定是否重跑。
2. `--plan -` 從 stdin 傳入、中文已變成問號的 plan 會被擋下（`invalid_input`）。
3. `--version` 的輸出多了 git commit。

### 新增

- `pj-axi doctor`：逐項檢查 Node 版本、pj-axi 版本、金鑰、網址、連線與身分，`fail` 的那一列附處理方式（`fix`）。
- README 補上回報問題、金鑰外洩或換人時的處理方式，以及 skill 的兩種安裝方式。
- GitHub issue 範本「回報問題」。
- CI：每個 PR 與 `main` 的推送，在 Windows 與 Ubuntu 上跑 `pnpm test` 與 `pnpm typecheck`。
- `AGENTS.md`：開發規則、檢查門檻與發版步驟。

### 變更

- 逾時預設 30 秒；上傳與下載附件 120 秒。可用 `LAWPJ_TIMEOUT_MS` 統一覆蓋。
- 連不上、逾時時，錯誤訊息會給出實際原因與處理方式，不再只顯示 `fetch failed`。
- 寫入送出後才斷線或逾時，會回報「結果不明，可能已寫入」，並提示先查現況、不要直接重跑。
- `--version` 同時顯示 git commit。

### 修正

- 從 stdin（`--plan -`）傳入、中文已被換成問號的 plan 會被擋下，回傳 `invalid_input`。
- 錯誤回應的 `errors` 項目不再顯示成 `[object Object]`。
- `issue update` 預覽補上 `done_ratio` 前後對照。
- `gantt`：寫回前擋下沒填預估工時的 issue；422 的說明不再列誤導的猜測。

### 文件

- README 移除對內部 repo 相對路徑的假設，改為對外可讀的說明。
- `template-release-checklist` 的骨架由開發 session 在 merge 時建立。
- LawPJ 的 API 不給改、不給刪討論的實測結果寫進 README 的注意事項（見 `docs/api-notes.md`）。

### 其他

- `upload` 一次可傳多個檔案，共用一個小標題與一則討論。
- `issue create` 的 requirement 模式接受純數字的 `project_id`；預覽補上 `--full`。
- skill：開放 session 自己叫用；原因不明的錯誤或異常單，看完內容轉 `inforce:debug`。

## v0.1.0（2026-11-05）

第一個版本。
