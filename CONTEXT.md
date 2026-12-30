# CONTEXT — 詞彙表

本檔只收錄 LawPJ 領域詞彙的唯一定義，不含實作細節。實作決策見 `docs/adr/`。

> **LawPJ**：公司的專案管理系統，架在 Easy Redmine（Redmine 4.0.3）上，網址 `lawpj.lawbroker.com.tw`。本 repo 所有詞彙都指 LawPJ 裡的東西。

| 詞彙 | 英文／識別字 | 定義 |
|---|---|---|
| 需求單 | project（`ITX###-###` 代號，如 `ITG026-040`） | **需求單＝專案＝pj**，是同一個東西：Redmine 的一個 project，名稱以代號開頭。使用者說「需求單」「單號」「pj」「專案」都指它。**不是 issue**——「有工時的需求單」是專案層級的問題。 |
| issue | issue（6 位數純數字 id，如 `214808`） | 某需求單底下的子任務／工項。可以有父子關係（父 issue 底下的子任務）。**刪不掉**，只能改成已關閉的狀態。 |
| 關聯（相關任務） | relation（issue relation，有自己的關聯編號） | 兩張 issue 之間的連結，可跨專案；類型有相關、重複、阻擋、先後、複製。LawPJ 網頁標籤叫「相關任務」。**和父子單不是同一件事**。 |
| 追蹤類型 | tracker（如「任務」「臭蟲」） | issue 的種類。不同追蹤類型可走的狀態轉換不同。 |
| 討論 | notes（journal 上的文字） | 對 issue 的一則回覆。**pj-axi 送出後收不回**（LawPJ 的 API 不給改、不給刪討論），只能再貼一則更正，或由本人到網頁刪除。 |
| 變更紀錄 | journal | issue 的一筆變更：一則討論與同一次送出的欄位變更（狀態、指派…）同屬一筆。 |
| 工時 | time entry | 某人在某天、某張 issue 上登記的時數，附一個**活動**與一段備註。 |
| 活動 | time entry activity（如「系統開發」「會議」） | 工時的種類。LawPJ 沒有預設活動，每筆工時都要指定。 |
| 甘特分配 | gantt allocation（resource） | 某張 issue 在某一天**排定**的時數（計畫值，不是實際登的工時）。 |
| 手動調整分配 | custom allocation（`custom: true`） | 使用者親手固定的甘特分配；沒固定的那些由系統依起訖日與預估自動攤。用語取自 LawPJ 甘特面板圖例。 |
| 需求單正本 | requirement documents（受理檔／SRS／SA） | 需求單的原始規格文件，掛在專案的文件模組，**不在 issue 上**。issue 的描述空白是常態，正本才是需求主體。 |
| 附件 | attachment | 掛在 issue（或文件）上的檔案，例如截圖。 |
| 動過的 issue | touched issue | 某天（台灣時間）有我寫的變更紀錄（討論或改欄位），或當天由我建立的 issue。**只登工時不算**（工時不產生變更紀錄）；「我曾經更新過、今天別人改了」也不算。 |
| 活動紀錄 | activity（`/activity.json`） | 某人在 LawPJ 上**寫入過**的事件流（建 issue、改欄位、討論、上傳附件、登工時）。**不含瀏覽**——只看不改的 issue 不會出現。 |
| 概述 | description | issue 的說明內文（LawPJ 介面標籤叫「概述」）。整段取代會蓋掉原文；要補內容（截圖、AI 補寫）一律用**概述補充段**附加在最下方。 |
| 概述補充段 | description append block | 以統一小標題 `h4. ▼ YYYY-MM-DD <login>` 開頭、接在概述最下方的一段（內文選填，截圖時再加嵌圖）。只附加、不動原文。 |
| 存檔查詢 | saved query（`easy_queries`，`query_id`） | 使用者在 LawPJ 存下來的 issue 篩選條件，有公開與個人兩種。用它列 issue 時，條件完全照存檔的走，另外加的篩選不生效。 |
| 優先級 | priority（`priority_id`） | issue 的處理時限：8hr 應處理、16hr 應處理、高-五日內處理、正常-七日內處理（預設）、低-空檔處理，另有一個名為「里程碑」的優先級（和追蹤類型「里程碑」不是同一個東西）。 |
| 里程碑 | milestone（追蹤類型「里程碑 」的 issue） | 需求單的階段節點（如「里程碑03：程式開發完成」）。在 LawPJ 是**頂層 issue**，不是 Redmine 的版本（version）；工項掛在它底下當子任務。「建在某個里程碑底下」＝以該里程碑 issue 為父。 |
