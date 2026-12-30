# pj-axi

LawPJ（Easy Redmine 4.0.3，預設連 `https://lawpj.lawbroker.com.tw`）的命令列工具。
輸出格式與互動方式遵循 [AXI](https://axi.md/)，主要給 AI 代理（如 Claude Code）呼叫，人也可以直接在終端機使用。

## 能做什麼

| 類別 | 功能 |
|---|---|
| 查詢 | 看 issue（描述、相關任務、討論、附件、子任務、變更明細）、列我的 issue、全站搜尋、需求單正本、里程碑、下載附件 |
| 工時 | 查某天我動過的 issue、查／登／刪工時、統計我在某幾張需求單的總工時 |
| 建立 | 依大綱一次建出含父子結構的 issue tree（可建在需求單或里程碑底下） |
| 更新 | 改狀態、優先級、指派、日期、預估、概述、加討論、上傳截圖；整張需求單做完時批次改「已解決」；加上或移除相關任務 |
| 甘特 | 查逐日分配、調整起訖與分配 |

**寫入預設只預覽**：會改資料的指令不加 `--apply` 就只顯示「將會做什麼」。

> **注意**：LawPJ 上的 issue 建立後**無法刪除**，討論送出後**無法用 pj-axi 收回**（只能由本人到網頁按該則討論設定選單的「刪除」）。請先看預覽。

**名詞**：需求單＝專案＝pj，代號格式 `ITX###-###`（如 `ITG026-040`）；issue 是需求單底下的子任務，6 位數 id（如 `214808`）。完整詞彙見 [CONTEXT.md](CONTEXT.md)。

## 安裝（Windows）

需要：Windows 10／11（64 位元）、一把個人的 LawPJ API key、能連到 LawPJ（公司內網／VPN）。不用裝 Node.js、pnpm 與 git。
要改程式，或用 macOS／Linux，請看[從原始碼安裝](#從原始碼安裝)。

1. **下載**：到[最新版 Release](https://github.com/ZZ0075-Inforce/pj-axi/releases/latest) 下載 `pj-axi.exe`（約 96 MB；不用登入 GitHub）。
2. **放到固定位置**：在檔案總管的網址列輸入 `%LOCALAPPDATA%\Programs` 按 Enter，新增資料夾 `pj-axi`，把 `pj-axi.exe` 移進去。
3. **解除封鎖**：執行檔沒有程式碼簽章。在 `pj-axi.exe` 按右鍵 →「內容」，下方有「解除封鎖」就勾起來按「確定」。
4. **加進 PATH**：開始功能表搜尋「編輯您的帳戶的環境變數」→ 選 `Path` →「編輯」→「新增」，填 `%LOCALAPPDATA%\Programs\pj-axi`，按確定。
5. **設定 API key**：到 LawPJ 的「我的帳戶」頁，在右側取得 API key（40 字元）。開始功能表搜尋「編輯您的帳戶的環境變數」→ 上半部的使用者變數按「新增」，名稱填 `LAWPJ_API_KEY`，值貼上金鑰，按確定。不要把金鑰打在命令列（會留在命令歷史）。
6. **檢查**：**重開終端機**，執行 `pj-axi doctor`。逐項列出 Node 版本（執行檔顯示它內含的版本）、pj-axi 版本、金鑰、網址、連線與身分。每一列都是 `ok` 就裝好了；`fail` 的那一列附處理方式。
7. **裝 Claude Code skill**（不用 Claude Code 就略過）：從第 1 步的 Release 頁下載 `pj-axi-skill.zip`，在 PowerShell 貼上下面這一行執行（安裝與更新都是這一行），再重開 Claude Code，輸入 `/pj-axi`：

   ```
   & { $ErrorActionPreference='Stop'; $s="$HOME\.claude\skills"; $d="$s\pj-axi"; $z=Get-ChildItem "$HOME\Downloads\pj-axi-skill*.zip" | Sort-Object LastWriteTime | Select-Object -Last 1; if (-not $z) { throw '下載資料夾裡沒有 pj-axi-skill*.zip' }; $o=Get-Item $d -Force -ErrorAction Ignore; if ($o.LinkType) { throw "$d 是連結（從原始碼安裝的），沒有改動任何檔案" }; if ($o) { Remove-Item $d -Recurse -Force }; Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::ExtractToDirectory($z.FullName, $s); "已安裝 $($z.Name)"; Get-Content "$d\VERSION" -ErrorAction Ignore }
   ```

   - 下載資料夾裡有好幾個（`pj-axi-skill (1).zip`…）時，用修改時間最新的那一個，並印出檔名。
   - 舊的 `pj-axi` 目錄會**整個刪掉**再解壓，自己加在裡面的檔不會留著。`pj-axi` 是連結（從原始碼安裝）時不動任何檔案，直接報錯。
   - 最後一行是 skill 的版號，應該和 `pj-axi --version` 一致。v0.2.1 的壓縮檔沒有版號，不會印。
   - 有公司的 `inforce` plugin 時，把指令裡的 `$HOME\.claude\skills` 換成該 plugin 的 skills 目錄，指令名稱是 `/inforce:pj-axi`。

原本從原始碼裝過的人，先執行 `pnpm remove -g @inforce/pj-axi`，並在檔案總管刪掉 skills 目錄裡的 `pj-axi` 連結，否則會用到舊的那一份。

**API key 是個人憑證**：不要分享、貼進對話或 commit。環境變數是明文，同一個帳號下的程式都讀得到。pj-axi 的輸出會把目前的金鑰、`api_key` 欄位與網址裡的帳密換成 `***`。外洩或換人時，到「我的帳戶」頁重設，再重做第 5、6 步。

## 開始使用

裝了 skill 的人直接在 Claude Code 用一句話說要做什麼，代理會照預覽 → 確認 → 送出的流程走。在終端機使用時：

```
pj-axi                    # 我是誰、未結案數、今天已登的工時
pj-axi --help             # 列出全部指令
pj-axi <指令> --help      # 單一指令的用法與 plan 格式
```

輸出尾端的 `help[]` 會建議下一步。

### 查詢與工時

```
pj-axi issue list                     # 指派給我、未結案的 issue
pj-axi issue get 214808               # 看單張 issue（摘要＋描述＋相關任務）
pj-axi issue list --keyword 關鍵字 --anyone --status all  # 標題或概述含關鍵字的所有 issue
pj-axi issue list --main-project 90001 --anyone          # 某專案與底下所有子專案的 issue
pj-axi issue search 關鍵字            # LawPJ 內建的全站搜尋（會漏）
pj-axi project resolve ITG026-040     # 需求單號 → project_id 與專案名
pj-axi project docs ITG026-040        # 需求單正本（受理檔／SRS／SA）
pj-axi project milestones ITG026-040  # 需求單的里程碑
pj-axi attachment get <附件id> --out ./下載資料夾
pj-axi time touched                   # 今天我動過的 issue（登工時前先看這個）
pj-axi time list                      # 我今天已登的工時
pj-axi hours ITG026-040               # 我在這張需求單花了多少工時
```

- 輸出裡的時間是台灣時間（`api get` 是伺服器原文，不換算）。
- `issue list` 預設最多 50 筆、`issue search` 25 筆；要更多加 `--limit`。`activity` 最多列 200 筆，超過會寫明還有幾筆。
- `attachment get --out` 不覆蓋同名檔：改用帶附件編號的檔名，輸出寫實際路徑。

### 寫入（預覽 → `--apply`）

所有寫入指令都先不加 `--apply` 預覽，內容正確再加 `--apply` 送出。送出後有核對的只有下列幾種，其他（`time create`、`time delete`、`upload --to notes`、`gantt set` 的逐日分配）不讀回，要確認就自己查：

| 指令 | 送出後核對什麼 | 不符時 |
|---|---|---|
| `issue update`、`issue resolve` | 讀回 issue 比對送出的欄位（討論不比） | 列在 `notApplied`、`ok: false` |
| `issue create` | 不另外讀回；比對建立回應的追蹤類型、父單、指派、起訖、預估 | 列在 `notApplied`、`ok: false`（issue 已建立，不要重建） |
| `upload --to description` | 讀回概述，核對原文與新段落 | 回報錯誤 |
| `issue relate`、`issue unrelate` | 讀回這張單的關聯，核對那筆在（或不在） | `ok: false` |
| `gantt set` | 改完起訖後讀回 | 該張 `ok: false`、分配不寫 |

`issue create`、`issue update` 的 plan 出現不認得的鍵或格式不對的值，會直接報錯、整批不送，不會略過。`issue update` 給空字串或 `null` 也會報錯（不支援清空欄位）；`issue create` 的選填欄位給空字串或 `null` 當沒填。

`issue create`、`issue update`、`time create`、`gantt set` 要先把內容寫成 plan JSON 檔（UTF-8）；`issue resolve`、`issue relate`、`issue unrelate`、`upload`、`time delete` 直接在指令後面給編號或檔案。例：登工時（`entries.json`）

```json
{ "entries": [ { "issue_id": 214808, "hours": 1.5, "activity_id": 9, "comments": "單元測試", "spent_on": "2026-09-23" } ] }
```

```
pj-axi time create --plan entries.json            # 預覽
pj-axi time create --plan entries.json --apply    # 送出
```

預覽另列每天你已登、這次與合計的時數。已登過日期、issue、時數、活動都相同的一筆時列在 `warnings`（`--apply` 也印）；只提醒，不擋。

例：更新 issue（`plan.json`，用 `pj-axi issue update --plan plan.json`）

```json
{ "targets": [ { "key": 210459, "notes": "已修正，麻煩重測", "status_id": 6, "assigned_to_id": 123 } ] }
```

加 `--html <檔>` 會另外產生一個網頁檔，照 LawPJ 網頁的樣子顯示要寫入的概述與討論（含嵌圖），用瀏覽器打開就能看；`issue create`、`issue update`、`upload` 可用。

```
pj-axi issue update --plan plan.json --html preview.html
```

- `{{collapse}}` 摺疊區塊顯示成可展開的區塊。
- 送出後會破圖的嵌圖、不會變成連結的附件、會被吃掉的文字、會變成錯誤框的 `{{child_pages}}`／`{{include}}`、格式不對的摺疊區塊，列在網頁上方與輸出的 `displayWarnings`。
- 這是本機模擬：程式碼沒有上色，其他巨集（`{{toc}}` 等）與 wiki 連結（`[[…]]`）不模擬、只提醒。
- 檔案裡有 issue 內容與附件圖片，看完自行刪除。已存在而且不是 pj-axi 產生的檔案不會被覆寫。

`upload --to description` 上傳的 `.html`／`.htm` 在概述裡寫成下載連結（點了就下載，不開 LawPJ 的檢視頁）；附件編號上傳時才決定，預覽以「（附件編號）」代替。其他非圖片檔寫成 `attachment:"檔名"`。

概述與討論常用的寫法：`#214808` 連到 issue、清單裡用 `##214808` 帶出標題、`#214808-3` 指到某則討論；長紀錄收進摺疊區塊（`{{collapse(標題)` 換行、內文、`}}` 自成一行）。`[[Wiki 頁]]` 在 issue 上不會變成連結。

例：相關任務（直接給 issue 編號，不用 plan 檔）

```
pj-axi issue relate 214808 214809 214810            # 預覽
pj-axi issue relate 214808 214809 214810 --apply    # 新增
pj-axi issue unrelate 214808 214809 --apply         # 移除
```

只處理「相關」類型，重複、阻擋、先後、複製請到 LawPJ 網頁。兩張之間已有關聯的不會再送。

其他指令的 plan 格式一律看 `pj-axi <指令> --help`。

- 中文與換行請寫進 plan 檔，不要塞命令列。**PowerShell 一律用檔案傳 plan**（`--plan <檔案路徑>`），不要用管線接 `--plan -`：Windows PowerShell 會在 pj-axi 收到前把中文換成問號。疑似發生時 pj-axi 回 `invalid_input`，但這個檢查抓不到所有情況（例如整份 plan 只有零星的單一中文字）。
- plan 檔與 `--notes-file` 的文字檔要存成 UTF-8（帶不帶 BOM 都可以），否則 pj-axi 回 `invalid_input`、不送出。Windows PowerShell 5.1 不加 `-Encoding` 的 `Set-Content` 存成 Big5、`>` 與 `Out-File` 存成 UTF-16；要這樣寫：

  ```
  Set-Content -Encoding utf8 -Path note.txt -Value '已修正，麻煩重測'
  ```

  改寫既有的 UTF-8 檔時，`Get-Content` 也要加 `-Encoding utf8`：讀錯後再存出的亂碼是合法的 UTF-8，pj-axi 擋不下來。
- 含雙引號的討論文字也要走 `--notes-file`：Windows PowerShell 5.1 會吃掉 `--notes <文字>` 裡的雙引號。
- 要在 PowerShell 把 pj-axi 的輸出接到變數或管線（`$r = pj-axi …`、`pj-axi … | Select-String …`），先執行下面這行，否則中文是亂碼（只影響目前的視窗）：

  ```
  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
  ```

- 要補內容到 issue，預設用「概述補充段」（`description_append`）附加在概述最下方，不會蓋掉原文；`description` 是整段取代，要先取回原文再改：`pj-axi issue get <id> --full` 會印 `description_base`，plan 同一筆要帶上它；預覽或 `--apply` 時概述和取文時不同（只差換行或行尾空白不算）就整批不送。概述原本空白時不用帶。LawPJ 不提供版本鎖，重讀到送出之間仍有很短的空窗。
- plan 的文字含 pj-axi 的截斷標記（`…（已截斷，共 N 字…）`）會回 `invalid_input`、不送出；加 `--full` 取回全文再改。
- 狀態轉換受 workflow 限制，不允許的狀態在預覽階段就會被擋；允許狀態或可指派清單查詢出錯（5xx、非 JSON）時預覽直接失敗，稍後再跑。`issue resolve` 只會把狀態改成「已解決」；撤銷、已結束請用 `issue update`。
- `issue create` 的預覽與 `--apply` 都先檢查寫明的指派對象能不能指派，不能就整批不建；沒寫指派的會指派給自己。
- `issue create` 的預覽與 `--apply` 都先查目標底下（父單的直接子單，或需求單的頂層）任何狀態的單；標題和 plan 頂層節點完全相同就列出來，`--apply` 整批不建。確定要再建同名的單才加 `--allow-duplicate`。查詢失敗時會寫「沒有檢查同名」，照樣可以建。
- `issue resolve` 只動指派給你本人的 issue；指派給群組或別人的列在 `skipped`。照預覽印出的指令（帶 `--only <id,id>`）執行，只送看過的那幾張；清單或 `--except` 的編號對不上時整批不送。
- `time delete` 的預覽列出登記人、專案與 issue 標題，不是你的工時另列 `warning`。要看某張 issue 上各筆工時是誰的：`pj-axi time list --issue <id> --anyone`。
- 需求單號只認名稱以代號開頭的專案；只在標題裡提到代號的專案不會採用。

**查代號對照**：狀態、優先級、成員、活動都用 id 指定，名稱換 id 用 `pj-axi ref`：

```
pj-axi ref statuses --issue 214808    # 這張 issue 目前能轉的狀態
pj-axi ref priorities
pj-axi ref members --issue 214808     # 可指派的使用者與群組
pj-axi ref activities                 # 登工時一定要指定活動
```

### 選用設定

- `LAWPJ_BASE_URL`：改連其他 LawPJ／Redmine 網址（預設即公司的 LawPJ）。不可夾帳號密碼。pj-axi 不跟隨轉址，附件也只從這個網址的同一個來源（協定、主機、埠）下載，金鑰不會送到別的地方。
- `LAWPJ_TIMEOUT_MS`：每個請求最多等多久（毫秒）。不設時是 30 秒，上傳與下載附件 120 秒；設了就全部用這個值。

## 更新

`pj-axi --version` 顯示目前的版號與 git commit，每版改了什麼見 [CHANGELOG.md](CHANGELOG.md)。同事一律跟**發版標籤**更新：只會拿到已發版的改動，main 上還沒發版的修正要等下一版。

**這份 README 寫的是 main**，可能提到還沒發版的功能。已發版的內容看該版標籤的 README：在 GitHub 的分支選單切到 Tags，選 `v<版號>`。

**執行檔**：到[最新版 Release](https://github.com/ZZ0075-Inforce/pj-axi/releases/latest) 下載新的 `pj-axi.exe` 蓋掉舊檔，再照「安裝」第 3 步解除封鎖，跑 `pj-axi doctor`。有裝 skill 的再做第 7 步。[Releases](https://github.com/ZZ0075-Inforce/pj-axi/releases) 放版本說明；v0.2.1 起附 `pj-axi.exe` 與 `pj-axi-skill.zip`。

**原始碼**：見「從原始碼安裝」一節的「更新」一段。

## 常見問題

| 現象 | 處理 |
|---|---|
| 不知道哪裡沒設好 | 跑 `pj-axi doctor`，照 `fail` 那幾列的 `fix` 處理 |
| 找不到 `pj-axi` 指令 | 終端機是在安裝前開的，重開一個。仍找不到：執行檔確認資料夾有加進 PATH（「安裝」第 4 步）；原始碼安裝確認全域安裝有成功 |
| Windows 或防毒擋下 `pj-axi.exe`，或執行後沒有任何輸出 | 執行檔沒有簽章。先照「安裝」第 3 步解除封鎖；仍被擋就開 issue 回報，不要自行關掉防毒 |
| `no_api_key` | `LAWPJ_API_KEY` 沒設，或設完沒重開終端機 |
| `unauthorized` | API key 錯誤，或該帳號沒有 REST API 權限；到「我的帳戶」重新確認 |
| `code: network`（逾時、連線被拒、找不到網域） | 訊息後半是實際原因。確認在公司內網或 VPN，並檢查 `LAWPJ_BASE_URL`；伺服器只是慢就調大 `LAWPJ_TIMEOUT_MS` |
| `HTTP 3xx 被轉到 …，沒有跟過去` | 多半是公司代理、登入頁，或 `LAWPJ_BASE_URL` 寫成舊網址（例如 `http` 被轉到 `https`）。確認網址；寫入指令另照 `help[]` 先查有沒有寫進去 |
| `附件網址指向 …不是同一個來源` | 伺服器給的下載網址和 `LAWPJ_BASE_URL` 的協定、主機或埠不同，pj-axi 不帶金鑰過去。確認 `LAWPJ_BASE_URL`，仍不行就開 issue 回報 |
| `plan 裡有遮蔽過的網址` | plan 的文字是從 pj-axi 的輸出複製的，`://***@` 不是原文。要保留原網址就到網頁上編輯 |
| `LAWPJ_BASE_URL 不可夾帶帳號或密碼` | 把網址改成只有主機與路徑，或清掉這個環境變數 |
| 回應是 HTML 頁面 | 可能被公司代理或登入頁攔下；檢查網路與 `LAWPJ_BASE_URL` |
| `結果不明，可能已寫入` | 寫入送出後才斷線或逾時、伺服器回 500／502／504，或回成功卻沒有預期的內容。**不要直接重跑**（issue 刪不掉，工時會重複登）：先照 `help[]` 的指令查。伺服器可能還在處理，隔幾分鐘再查一次，兩次都沒有才重送那幾筆 |
| `前面有一筆結果不明，未送出` | 批次寫入遇到第一筆結果不明就停下，這些筆沒有送到伺服器；不明那筆查清楚後再送 |
| `time create` 有幾筆失敗 | 成功的幾筆**已經登入**，整份 plan 重跑會重複登工時：只重送失敗與未送出的 |
| 批次寫入中途被中止 | 看已印出的 `送出`／`結果` 行：只有「送出」的那筆要先查，沒有「送出」的沒送；不要整份重跑 |
| `PUT 成功但讀回失敗` | 已經寫進去、只是沒核對到；先看該 issue，不要直接重送 |
| `ok: false` 與 `notApplied` | 伺服器沒接受某些欄位（多半是 workflow 不允許的狀態）；先用 `ref statuses --issue <id>` 查可轉狀態。`issue create` 出現時 issue 已經建立，不要重建，用 `issue update` 或到網頁補改 |
| 中文變問號或亂碼，或 `--plan -` 回 `invalid_input` | 見「寫入」一節：改用 UTF-8 檔案加 `--plan <檔案路徑>`，不要用管線，也不要直接在命令列帶中文 |
| `invalid_input`：檔案「不是 UTF-8」 | 見「寫入」一節：把 plan 檔或討論檔存成 UTF-8 再重跑 |
| 某端點回 401／403／404 | 見 [docs/api-notes.md](docs/api-notes.md)，記錄了一般使用者權限下哪些端點可用 |

## 回報問題

到 [GitHub issues](https://github.com/ZZ0075-Inforce/pj-axi/issues/new/choose) 選「回報問題」範本（**要登入 GitHub 帳號**），附上：

1. `pj-axi doctor` 的整段輸出（已含版號）。
2. 重現步驟：照順序列出執行的指令、看到的結果、預期的結果。
3. 錯誤訊息的整段輸出。

這個 repo 是公開的：貼出前遮掉登入帳號、案件與個人資料（改過 `LAWPJ_BASE_URL` 的人也遮掉那個網址），**絕對不要貼 `LAWPJ_API_KEY`**。

## 從原始碼安裝

給要改程式，或用 macOS／Linux 的人。需要 [Node.js](https://nodejs.org) ≥ 23.6（建議裝目前的 LTS）、[pnpm](https://pnpm.io/)（`npm install -g pnpm`）與 git。`pj-axi` 指令是 pnpm 產生的啟動檔，用 Node.js 執行 clone 目錄裡的原始碼，所以一定要有 Node.js。

```
pnpm setup                        # 只需做一次；做完重開終端機
git clone https://github.com/ZZ0075-Inforce/pj-axi.git
cd pj-axi
git checkout <最新的版本標籤>      # 只使用、不改程式的人；git tag --sort=-v:refname 第一行
pnpm install --frozen-lockfile
pnpm add -g link:<clone 出來的目錄的絕對路徑>
```

再照「安裝」第 5、6 步設金鑰、跑 `pj-axi doctor`。macOS／Linux 把 `export LAWPJ_API_KEY="<你的 API key>"` 寫進 `~/.bashrc` 或 `~/.zshrc`。

- 出現 `ERR_PNPM_GLOBAL_BIN_DIR_NOT_IN_PATH`：還沒做 `pnpm setup`，或做完沒重開終端機。
- 出現 `node_too_old`：Node.js 低於 23.6，升級後重開終端機。
- 不想裝全域：在 clone 目錄內用 `node src/cli/main.ts <指令>` 代替 `pj-axi <指令>`。

**更新**：在 clone 目錄內執行 `git fetch --tags`，再重做上面的 `git checkout` 與 `pnpm install --frozen-lockfile`（顯示 detached HEAD 是正常的）。

**skill**：把 `skill/` 連結成名為 `pj-axi` 的目錄，之後跟著 clone 一起更新（PowerShell，不需要系統管理員權限）：

```
New-Item -ItemType Directory -Force -Path "$HOME\.claude\skills" | Out-Null
New-Item -ItemType Junction -Path "$HOME\.claude\skills\pj-axi" -Target "<clone 的絕對路徑>\skill"
```

有公司的 `inforce` plugin 時，兩行的 `$HOME\.claude\skills` 與 `$HOME\.claude\skills\pj-axi` 換成該 plugin 的 skills 目錄與其下的 `pj-axi`，指令名稱是 `/inforce:pj-axi`。裝好後重開 Claude Code 才看得到。skill 內提到的 `/inforce:debug`、`/inforce:release` 與公司知識庫 `conventions.md` 只在有安裝 `inforce` plugin 時才有，沒有的話 skill 會略過那一段。

## 開發與文件

- [AGENTS.md](AGENTS.md)：檢查門檻（`pnpm test`、`pnpm typecheck`，PR 必須通過才能合併）、開發規則、發版步驟，與 SlimeKit 的關係
- [CONTEXT.md](CONTEXT.md)：領域詞彙表
- [docs/adr/0001-shared-core-and-axi-cli.md](docs/adr/0001-shared-core-and-axi-cli.md)：架構決策
- [docs/api-notes.md](docs/api-notes.md)：LawPJ API 實測筆記（寫入行為、可讀／不可讀端點、甘特的坑）
