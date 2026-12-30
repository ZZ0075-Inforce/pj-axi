# 模式 spec — 搜尋／查看 issue、確認規格（抓需求）

（名詞定義、範圍紀律、`pj-axi` 用法見 `SKILL.md`，本檔直接沿用。）

**核心目標**：雜訊很多的 issue → 結構化摘要 → 反覆問答補完規格 → 使用者拍板「OK 開始做」→ 才寫 code。**不要**抓完 issue 就直接寫 code。

典型開場白：「幫我抓 ITG026-040 指派給我的 issue」「我要開始做 #204178」「lawpj 上有 bug 要改」「看一下我指派的 issue」。

## A1. 列出指派給我的 open issue

```
pj-axi issue list --project ITG026-040          # 某需求單、指派給我、未結案
pj-axi issue list                               # 跨專案：我目前所有未結案
pj-axi issue list --project ITG026-040 --status all --fields due,tracker
```

預設就是「指派給我＋未結案」（要看已結案才加 `--status all`／`closed`；要看別人的加 `--anyone`）。回給使用者短列表，問從哪筆開始。

`issue list` 不一定列完：輸出的 `totalCount` 大於 `shown` 時，照 `help[]` 加 `--limit` 看完，再說「全部」或「沒有」。

## A2. 抓單筆完整內容

```
pj-axi issue get 204178 --journals --attachments --children
```

- 輸出已是結構化摘要（編號／專案／狀態／tracker／截止／建立者／描述／相關任務／討論／附件／子任務）；討論**已排成時間正序**，最後一筆就是最新。
- `relations` 列的相關任務常是舊案或前置工作：內容和手上這張有關就用 `issue get` 讀它，不要只看標題。
- 描述或討論過長會截斷並提示，要全文加 `--full`。
- `description` 空白不代表沒需求——需求單正本在 documents 模組，一律照 A3 撈完再下判斷。

**看變更歷史（issue diff）**：`--journals` 只列有文字的討論，會濾掉「只改欄位」的變更——**別把沒有討論當成沒歷史**。要看誰在何時把描述／狀態／指派改成什麼：

```
pj-axi issue get 204178 --details --full
```

`changes` 表的 `field: description` 那筆留著需求描述的前後全文，能看出「這是第幾輪回饋、規格怎麼演變」。

**兩種 diff 別搞混**：以上是 **issue diff**（需求單本身，API 拿得到）。**code diff**（你 commit 的程式變更）Redmine 這台拿不到——程式差異一律走**本機 `git diff`**。

## A3. 取檔：issue 附件與需求單正本

**需求單正本**——受理檔、SRS、SA 分析文件——掛在專案的 documents 模組，不在 issue 上。issue 的描述空白是常態，正本才是需求主體，抓需求時兩邊都要拿。

```
pj-axi project docs ITG026-040                   # 列正本（同檔名只留最新版）
pj-axi attachment get 125703 --out <scratchpad>  # 下載（原檔名，同名不覆蓋）
```

- issue 附件的 id 在 A2 的 `attachments` 表；正本的 id 在 `project docs` 的 `attachmentId`。兩者下載方式相同。
- 資料夾裡已有同名檔時會改用帶附件編號的檔名：讀輸出的 `saved.path` 那個檔，不要照原檔名開。
- feed 一次最多 15 筆：`help[]` 若提示「可能還有更舊的」，照它給的 `--before` 再撈一批。
- **圖片／PDF 下載到 scratchpad 後，用 Read 工具直接看**（Read 原生 render 圖片與 PDF，不靠 OCR、不用猜內容）；Word／Excel 用 `markitdown` 或 `office2text` 轉文字。目標是把內容 **render 出來看到**，不是列檔名了事；只有圖真的判讀不出、或需要業務語意時，才**列出 filename 反問使用者**。

## 錯誤或異常的單：轉 `inforce:debug`（有安裝 inforce plugin 才用），不進 A4

看完內容後，單子是在回報錯誤訊息、資料不對或功能失效，而且**原因還沒查明**（例：「灌檔上傳失敗」「業代查不到自己」），就不要在這裡往下追：

1. 給一段摘要：症狀、畫面或批次、錯誤代碼、附件裡看到的重點。
2. 用 Skill 工具叫用 `inforce:debug`（沒有安裝 inforce plugin 就略過這步，改把摘要回報使用者），參數 `#<issue id>`，照它往下追：它會先查舊案，結案寫進除錯案例庫。

使用者說只要看內容，或原因已經清楚、只差照著改 → 照常往 A4。

## A4. 反覆確認需求（這個模式的核心）

對每筆 issue **先給結構化摘要**，然後**主動列模糊點**讓使用者補（描述空白要做什麼？驗收標準？API 規格？錯誤處理？）。**一輪只問一組聚焦問題（3–5 個）**，等答完再開下一輪，別一次丟 20 題。

「需求齊備」訊號：知道要動哪些檔案／module、輸入輸出明確、驗收方式明確、與既有 code 的整合點清楚。使用者說「OK 開始做／夠了／需求 OK」之後才進 A5。

## A5. 進實作

拍板後**直接動工**，不再回頭問「要我開始嗎」：①把確認過的需求整理成內部 task list ②Read/Glob/Grep 找相關 code ③開始改。

## 情境速查

- **只給 6 位數 issue id、不知道專案**：直接 A2。
- **只記得關鍵字、要找相似舊單**：`pj-axi issue list --keyword <關鍵字> --anyone --status all`，查標題與概述；知道在哪個專案就加 `--project <需求單號>`，要含底下所有子專案改用 `--main-project <id>`。`issue search` 是 LawPJ 內建搜尋，會漏，不要拿它的結果說「沒有」。諮詢類的單常含客戶個資：引用時只寫單號與問題摘要，姓名、保單號等不寫進回覆、commit 或文件。
- **想知道這張 issue 上登了多少工時**：`pj-axi time list --issue <id> --anyone`。
- **看需求單的里程碑與底下工項**：`pj-axi project milestones <需求單號>`，再 `pj-axi issue list --parent <里程碑 id> --anyone --status all`。
- **看完要建子任務或改這張**：接著 Read `mode-create.md` 或 `mode-update.md`，照確認閘走。
