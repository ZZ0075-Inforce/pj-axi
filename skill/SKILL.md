---
name: pj-axi
description: 操作 LawPJ（公司的 Easy Redmine）。提到需求單號 ITX###-### 或 LawPJ issue 編號，要讀規格、附件、變更歷史，建立或更新 issue，建「[PG]上線 checklist」，查工時或登工時，或要跑 pj-axi 指令時用。原因不明的錯誤或異常，有安裝 inforce plugin 時走 inforce:debug。
argument-hint: "ITXXX-XXX 或 #issue-id＋要做什麼（查規格／查工時／建立＋大綱／更新＋要改什麼）"
---

# inforce-pj-axi

替使用者操作 LawPJ（公司的 Easy Redmine 4.0.3，`lawpj.lawbroker.com.tw`）。本檔放**所有模式共用**的名詞、工具總則、範圍紀律與確認閘；**第一步永遠先判斷模式**，判定後才 Read 對應的 `mode-*.md` 照做。

## 先判斷模式（開頭路由）

| 使用者的重點是… | 走 |
|----------------|----|
| 「這張單在講什麼／要我做什麼」——看需求內容、要開始做某單、改 bug、列我指派的 issue、看變更歷史、讀附件與需求單正本 | Read `mode-spec.md`（原因不明的錯誤或異常，看完內容就轉 `/inforce:debug`，有安裝 inforce plugin 才用，見該檔） |
| 「我花了多少時間／哪些專案有我的工時」——查某(些)專案的個人耗時 | Read `mode-hours.md` |
| 依大綱**建立**一批 issue（含父子 tree、建在某需求單或某 issue／里程碑底下） | Read `mode-create.md` |
| 建或回填 **`[PG]上線 checklist`**（上線步驟、hash 表）；把需求單的 **「DBA上線」issue 改成資料庫異動申請**、**「SE上版程式」issue 改名**（規則在 inforce 知識庫 `conventions.md`「上線」，有安裝 inforce plugin 才用） | Read `template-release-checklist.md`，再照它指的 `mode-create.md`／`mode-update.md` |
| **改**既有 issue——寫進概述（預設）、回覆／加討論（僅明確要求時）、改狀態、改優先級、換指派、改日期、上傳截圖、關掉它、整張需求單做完一次改已解決、加上或移除相關任務 | Read `mode-update.md` |
| **登工時**——「幫我填今天的工時」「今天我做了哪些單」 | 本檔「登工時」一節（不必載入模式檔） |

- 模式絕不混用：把查耗時做成列 issue、把抓需求做成算時數、把「改這張」做成「在這張底下建子任務」，都是搞錯方向。
- **給既有 issue 編號時，「建子任務」與「改這張」是完全不同的操作**；判斷不出來就先問，不要猜了就動手。
  - create 的說法：「在 #xxx 底下建／開／拆…」「幫 #xxx 加子任務」「建在里程碑03 底下」。
  - update 的說法：「回覆 #xxx」（討論）「把 #xxx 改成…」「#xxx 轉給…」「寫在／補到／記在 #xxx」「補到 #xxx 的概述」（概述）「附到 #xxx」「關掉 #xxx」「ITXXX-XXX 做完了，全部改已解決」「把 #yyy 加成 #xxx 的相關任務」「#xxx 跟 #yyy 關聯起來／取消關聯」。
  - 「相關任務／關聯」不是子任務：「加相關任務」走 update，不要建子單。
  - 寫進 issue 預設是概述；只有明確說「回覆、留言、討論、回給測試人員」才是討論。
  - 只給編號沒給動作（「#204178」）：先問要做什麼。
- 一句話跨模式很正常（例：「看完 #204178 的規格後在它底下建子任務」）：依序載入對應的模式檔，各自照做。

## 工具：一律用 `pj-axi`，不要手刻 curl

所有 LawPJ 操作都走 `pj-axi` 指令（`pj-axi` 已在 PATH，Bash／PowerShell 皆可直接呼叫。`<pj-axi repo>` 指從原始碼安裝時 `git clone` 出來的資料夾絕對路徑，不知道就請使用者提供；下載執行檔安裝的人本機沒有這個資料夾，文件看 https://github.com/ZZ0075-Inforce/pj-axi ）。它已經封好這台 Easy Redmine 踩過的坑：`set_filter=1`、需求單號→project_id、真實 user id、journals 排成時間正序、分頁、附件用原檔名下載且不覆蓋同名檔、UTC 換台灣時間、workflow 靜默忽略狀態、概述 CRLF……**手刻 curl 就是在重犯這些錯。**

- **用法以 `pj-axi <指令> --help` 為準**（含 plan JSON 格式、可改欄位）；本 skill 只寫 CLI 管不到的工作規則。`pj-axi --help` 列全部指令。
- `pj-axi`（不帶參數）：我是誰、未結案數、今天已登工時。
- 輸出是 TOON（像 YAML＋表格），尾端 `help[]` 是建議的下一步。
- 錯誤也寫在 stdout 的 `error:` 區塊（`code`／`message`／`hint`），exit code 1；用法錯 exit 2。照 `hint` 處理。
- 還沒包成指令的端點：唯讀的 `pj-axi api get <path> [--query k=v]...`（只能 GET；Git Bash 下 path 別加開頭的 `/`）。能讀什麼、哪些 403／401，記在 pj-axi 的 `docs/api-notes.md`。常用到的端點回 pj-axi 包成正式指令，不要長期靠 `api get`。
- 需要 `LAWPJ_API_KEY` 環境變數（40 字元）。`error.code: no_api_key`／`unauthorized` 時照 `hint` 請使用者設定。**不可請使用者把金鑰貼進對話**；查金鑰狀態只用 `pj-axi doctor`，不要讀取或印出環境變數的值。
- 輸出裡的 `***` 是 pj-axi 遮掉的金鑰或網址帳密，不是原文，整段取代概述時不可把它寫回 LawPJ。plan 裡有 `://***@` 會被拒收；原文要保留那段網址時，請使用者到網頁編輯。
- **中文與換行一律走檔案**（plan JSON、`--notes-file` 寫到 scratchpad），不要塞進命令列。含雙引號的討論文字也走 `--notes-file`：Windows PowerShell 5.1 會吃掉 `--notes` 文字裡的雙引號。
- **這些檔案一律存成 UTF-8**，否則回 `invalid_input`。Windows PowerShell 5.1 用 `Set-Content -Encoding utf8`（不加 `-Encoding` 的 `Set-Content`、`>` 與 `Out-File` 存的都不是 UTF-8）；讀既有的 UTF-8 檔也要 `Get-Content -Encoding utf8`，讀錯後存出的亂碼 pj-axi 擋不下來。
- **PowerShell 一律用檔案傳 plan**，不要用管線接 `--plan -`：中文會在途中變成問號。要在 PowerShell 把輸出接到變數或管線，先執行 `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8`。

## 登工時

1. `pj-axi time touched [--date <日期|today>]`：當天我動過的 issue（有我的變更紀錄或我建的；只登工時不算），附當天已登時數與每張我最近一筆工時的活動／備註（`lastActivity`／`lastComments`），登工時就沿用。
2. 時數問使用者，不要自己估；`time touched` 沒列到的單照使用者說的加。
3. 組 `pj-axi time create --plan` 的 plan（格式見 `--help`），照**確認閘**預覽→確認→`--apply`。預覽有 `warnings`（疑似重複登，或沒查到當天已登時數）時，先給使用者看，由使用者決定要不要登。
4. 有失敗時：**成功的幾筆已經登入，整份 plan 重跑會重複登工時**。照 `help[]` 查 plan 裡那幾天的工時，只把失敗與未送出的重組成新 plan；`結果不明` 那筆照「疑難排解」先查。

## 概述與討論的寫法（Textile）

- 連到 issue：句子裡寫 `#214808`；清單裡一行一張時寫 `##214808`，會顯示追蹤類型與標題。指到某則討論寫 `#214808-3`。
- 長的紀錄（log、查詢結果、逐步過程）收進摺疊區塊，結論留在外面。`{{collapse(標題)` 後面要換行，`}}` 自成一行，裡面不能再放摺疊區塊：
  ```
  {{collapse(執行紀錄)
  <pre><code class="sql">
  select * from dual;
  </code></pre>
  }}
  ```
- 程式碼用 `<pre><code class="語言">` 標語言。
- 不要用 `[[頁面]]`、`{{child_pages}}`、`{{include(…)}}`：在 issue 上不是照原文顯示，就是紅色錯誤框。
- 附件：`attachment:"檔名"` 只能指同一張單的附件，引號要加。HTML 檔用它只會開 LawPJ 的檢視頁，要讓人點了下載就寫 `"檔名":<LawPJ 網址>/attachments/download/<附件編號>/<編碼後檔名>`（附件編號看 `issue get --attachments`）；`upload --to description` 會自動寫成這樣。

## 名詞定義（務必先記，這是過去最常踩的雷）

- **需求單 ＝ 專案 ＝ project ＝ pj ＝ `ITX###-###` 代號**——全是同一個東西（Redmine 的一個 project）。使用者講「需求單」「單號」「pj」「專案」「ITG026-040」時，指的都是它。
- **issue** 是某需求單底下的**子任務／工項**，id 是 **6 位純數字**（如 `204178`）。**千萬別把「需求單」當成 issue**：「有工時的需求單」＝「有工時的**專案**」，要的是專案層級答案。
- **里程碑**是需求單的**頂層 issue**（追蹤類型「里程碑」，例：「里程碑03：程式開發完成」），**不是** Redmine 的版本；工項掛在它底下當子 issue。`pj-axi project milestones <需求單號>` 列得出來。
- **概述**＝issue 的說明內文（`description`）。要補內容一律以**統一小標題 `h4. ▼ YYYY-MM-DD <login>`** 附加在最下方，不動原文（見 `mode-update.md`）。區塊標題是 h4，內文小標用粗體或 h5。討論（`notes`）只在使用者明確要求回覆、留言時才用。
- **需求單正本**＝受理檔／SRS／SA，掛在專案的文件模組、**不在 issue 上**。issue 的概述空白是常態。

需求單號 → project_id：`pj-axi project resolve ITG026-040 [ITU025-042 …]`。`多筆相符`時全部列給使用者挑，不要猜。出現「沒有採用」的警告時把它轉告使用者，使用者確認是那個專案才改用它的 project_id。其他指令（`issue list --project`、`project docs`、`project milestones`、`hours`）也直接吃代號。

## 範圍紀律（使用者給定清單時必讀，所有模式都適用）

當使用者明確給了一份**專案／issue 清單**，把它當成**硬邊界**：

- 所有查詢、過濾、回報、寫入都**只限定在這份清單內**。不要為了「補充」「對照」「順便」去碰清單以外的東西，更不要把清單外的結果秀給使用者。
- 清單內查無、無權限、或不符條件的，就**如實標註**，不要改去找清單外的東西湊結果。
- 需要跨出清單才能回答時，**先問使用者**要不要擴大範圍。

## 確認閘（所有寫入共用，不可跳過）

**寫進 LawPJ 的東西都是對外的、且撤不回來**：issue 刪不掉（只能改成已關閉類狀態），討論貼錯也收不回（LawPJ 的 API 不給改、不給刪討論，`pj-axi` 只能再貼一則更正；使用者要刪，請使用者自己到網頁按該則討論設定選單的「刪除」），附件與更新還會通知關係人。

`pj-axi` 的寫入指令（`issue create`、`issue update`、`issue relate`／`unrelate`、`upload`、`time create`、`gantt set`…）**預設只預覽**，加 `--apply` 才寫。流程固定是：

1. 同一個指令先不帶 `--apply` 跑一次；`issue create`、`issue update`、`upload` 有寫概述或討論時，一律加 `--html <scratchpad>/pj-preview.html`；
2. 把預覽**完整**呈現給使用者。有 `--html` 時：用預設瀏覽器打開那個檔（PowerShell：`Invoke-Item "<檔>"`）並附上絕對路徑，概述與討論請使用者在網頁上看，不要另存純文字檔；對話裡列欄位變更、`warnings` 與 `displayWarnings`。`displayWarnings` 是送出後會顯示不對的地方，先改好 plan 再重新預覽，改不掉的講給使用者；
3. 取得明確確認（「建立」「送出」之類）。`time delete` 的預覽有 `warning`（不是使用者自己的工時）時，先把登記人講清楚再問。`gantt set` 的預覽有 `removed` 或 `unverified`（範圍外的排定時數）時，逐日講給使用者，問要不要把 plan 的範圍拉大再重新預覽；
4. 同一個指令加 `--apply`，照輸出回報結果。

使用者要改內容就回上一步重整 plan 再預覽。**沒有使用者明確確認，絕不加 `--apply`。** 預覽被擋（`invalid_input`，例如 workflow 不允許的狀態、不可指派的人）就原樣回報並問使用者，不要自己換一個值重試。

## 疑難排解

- `error.code: no_api_key`、`unauthorized` 或 `network`：**先跑 `pj-axi doctor`**，把 `fail` 那幾列與它的 `fix` 告訴使用者。
- `error.code: unauthorized`（401）：key 無效或過期。
- `error.code: forbidden`（403）：沒有權限，照實回報，不要換別的方法硬撈。
- `error.code: network`：連不上或逾時，照訊息裡的原因與 `hint` 回報（多半是沒在公司內網／VPN）。
- **`結果不明，可能已寫入`**（寫入送出後斷線或逾時、伺服器回 500／502／504，或回成功卻沒有預期的內容）或 **`PUT 成功但讀回失敗`**／**`寫入成功但讀回失敗`**：**不要重跑那個寫入指令**。先照 `help[]` 查現況，把查到的結果告訴使用者。伺服器可能還在處理：沒查到就隔幾分鐘再查一次，**兩次都沒有**且使用者同意，才重組只含那幾筆的 plan 重送。
- 批次寫入（`time create`、`issue create`／`update`／`resolve`／`relate`／`unrelate`）遇到第一筆 `結果不明` 就停下，其餘標 `前面有一筆結果不明，未送出`：這些沒有送到伺服器，查清楚不明那筆之後再重組 plan 送。
- 批次寫入的指令被中止（逾時、Ctrl+C）時，看已印出的 `送出`／`結果` 行：只有「送出」的那筆要先查，沒有「送出」的沒送。不要整份重跑。
- 懷疑 `pj-axi` 本身有 bug：原始碼在 `<pj-axi repo>/src/core/`，修那裡（有 vitest），不要在 skill 裡繞過它。本機沒有原始碼時，請使用者照 README「回報問題」開 issue。
