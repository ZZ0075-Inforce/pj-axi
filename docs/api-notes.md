# LawPJ API 實測筆記

本檔收錄對 LawPJ（Easy Redmine 4.0.3）實際打過的寫入行為與端點結果，改 core 前先讀。

## 實測過的寫入行為（2026-09-23，在範例 issue #214808）

| 動作 | 結果 |
|---|---|
| `issue update`（notes＋estimated_hours） | 同一筆 journal；換行保留 |
| `upload`（POST `/uploads.json` → PUT issue 帶 `uploads[]`＋notes） | 附件與 `!檔名!` 嵌圖討論都在；下載回來位元組相同 |
| `time create` → `time delete` | 自己的工時**可以刪**（issue 不行） |
| `gantt set`（PUT `/easy_gantt_resources/bulk_update_or_create.json`） | 見下 |
| `issue create --apply` | 在 #214808 底下建出子任務 #214859 一次成功；子任務起訖與父相同時，父 issue 的起訖／預估／概述讀回都沒變。測完改「已撤銷」 |
| `issue update` 改概述（`description`） | 整段取代；一筆只有 `details`（attr description，含新舊值）、無 notes 的 journal。**送 LF 存成 CRLF**，讀回比對要先正規化換行 |
| `upload --to description`（上傳 → 讀最新概述 → PUT `uploads`＋`description`、不帶 notes → 讀回） | 一筆 journal：附件＋概述變更、無 notes。原概述完整保留；網頁上 `h4. ▼ …` 標題、`▼` 與全形字、`!檔名!` 嵌圖都正常渲染（文字與圖在同一段、以換行分隔） |
| 概述補充段的統一標題（2026-09-23 改） | 截圖（`upload --to description`）與 AI（`issue update` 的 `description_append`）共用 `h4. ▼ YYYY-MM-DD <login>`，格式與讀回核對在 `src/core/description.ts`。之前寫入的段落標題是「▼ 截圖補充 …」，不回頭改 |
| `issue update` 的 `description_append`（2026-09-24） | 預覽＝`descriptions` 表 `mode: 附加到最下方`；`--apply` 讀最新概述接上補充段、一次 PUT、讀回核對，`ok: true`。原有三段補充段完整保留 |
| `issue update` 改優先級（2026-09-24） | 「任務」新建立、子任務已撤銷的 #214808：正常-七日內 → 高-五日內 → 改回，兩次讀回都生效（一般使用者角色可改、沒被子任務推導擋下） |
| `issue create` 帶 `priority_id`（2026-09-24） | 在 #214808 底下建 #214866、`priority_id: 3`，讀回「高-五日內處理」。測完改「已撤銷」 |
| `issue update` 改狀態 | **workflow 不允許的 `status_id` 回 2xx 但靜默忽略**，同一次的 notes 照寫（「任務」新建立→已結束被忽略；→已解決、→已撤銷可以）。所以 `applyUpdates` 一律讀回比對，沒生效的欄位列在 `notApplied`、`ok: false` |
| 改／刪討論（PUT `/journals/:id.json`，2026-12-15） | **401，API key 不能用**，所以 pj-axi 沒有刪討論的指令。用不存在的編號 999999999 送 `{"journal":{"notes":""}}` 測的：有收 API key 的話應該回 404（同一把 key 讀 `/issues/999999999.json` 就是 404）。與標準 Redmine 一致：4.0 的 `journals#update` 不收 API key，5.0 起才收（Feature #10171）。標準 Redmine 清空討論時，該筆沒有欄位變更才整筆消失，有的話只剩變更紀錄；**LawPJ 網頁有「編輯」「刪除」**（自己的討論旁的設定選單；刪除鈕送的就是 PUT `/journals/:id?journal[notes]=`，認網頁登入），使用者實際按過：#214808 的 963922 文字清空、因為同筆有欄位變更所以 journal 還在，issue 的 `updated_on` 不變。同樣的請求改帶 API key 也不行（都用編號 999999999 測）：`.json`／`.xml`／Basic auth 是 401；照網頁的寫法（不帶副檔名或 `.js`）先因缺 CSRF token 回 422，補上有效的 token 再帶 key 仍是 401。改用網頁登入身分（autologin cookie）來刪的做法考慮過，使用者決定不做（2026-12-15），要刪就到網頁按。LawPJ 升到 5.0 以上再重測 |

## 概述與討論的顯示（2026-12-30）

`src/core/textile.ts` 照網頁的規則把 textile 轉成 HTML，給 `--html` 預覽用。拿 206 段真實的概述與討論，和網頁上的 HTML 去掉空白、標題錨點、上色後比對（屬性只比連結與圖片的目標），205 段相同；不同的 1 段用了 `{{toc}}`（不模擬）。沒找到真實例子、只照 Redmine 4.0 原始碼的印象寫的：`??引用??`、`__斜體__`、段落對齊（`p=.`）、嵌圖的對齊與樣式、樣式白名單。

| 項目 | 結果 |
|---|---|
| `GET /issues/:id`（不帶 `.json`，API key） | 200，回整頁 HTML；概述在 `#show_issue_description`、討論在 `#journal-<id>-notes`。改 `textile.ts` 時拿它對照 |
| 讓伺服器代轉還沒存的文字 | 做不到：`/preview/text` 轉到登入頁，`/preview/issue`、`/issues/preview/new/:project`、`/issues/preview/edit/:id` 都是 404 |
| `attachment:檔名` 沒加雙引號 | 檔名裡標點後面接的不是英數字（`224032-除錯報告.html`）時只認到標點前，顯示成純文字。加雙引號 `attachment:"檔名"` 就會變連結；`upload` 送出的都有加 |
| `*粗體*`、`_斜體_` 等 | 前面要是行首、空白、`(` 或 `>`；緊接在全形標點後面不生效 |
| `DECODE(a,b)` | 兩個以上大寫英數字接半形括號，會變成 `DECODE`、括號內容只剩滑鼠停留才看得到；前面緊接中文字時不會。寫進 `<pre>` 或 `@…@` 可避免 |
| `文字[1]` | 緊接在文字後面的 `[數字]` 變成上標的註腳連結，`arr[0]` 也會 |
| `!檔名!` 對到附件的副檔名（沒實測，照 Redmine 4.0） | bmp、gif、jpg、jpe、jpeg、png。沒有這個附件就是破圖 |
| `{{collapse(標題)⏎…⏎}}` | 可用（2026-12-30 實測）。內文前後都要換行，取最近的 `}}`，不能巢狀（照 Redmine 4.0 `MACROS_RE`） |
| `{{child_pages}}`、`{{include(頁)}}` | 在 issue 概述是紅色錯誤框（2026-12-30 實測） |
| `[[Wiki 頁]]` | 在實測的專案照原文顯示（2026-12-30） |
| `attachment:"r.html"` | 連到 LawPJ 的檢視頁，不下載；html、txt、md、png、svg 都是。`/attachments/download/<id>/<檔名>` 一律下載（依回應標頭判定，2026-12-30） |
| `##123` | Easy 專用：顯示成「任務 #123: 標題」的連結；`#123` 只有編號 |

## 關聯（2026-12-30，測試單 #214866、#214859，API key）

| 動作 | 結果 |
|---|---|
| `POST /issues/214866/relations.json`，body `{"relation":{"issue_to_id":214859,"relation_type":"relates"}}` | 201。回應的 **`id` 是 `null`**，`issue_id`／`issue_to_id` 照送出的方向；要拿關聯編號得讀回 |
| 讀回（`/issues/:id/relations.json` 或 `include=relations`） | 兩張都看得到同一筆；「相關」存成**編號小的在前**（`issue_id` 214859），不代表方向 |
| `DELETE /relations/<id>.json` | 200、空內容。兩張讀回 0 筆 |
| 變更紀錄 | 每加一次、移除一次，兩張各多一筆（`property: relation`、`name: relates`；新增看 `new_value`、移除看 `old_value`，值是對方編號），刪不掉 |
| `updated_on` | 兩張都**沒有變**。所以只加關聯的單，`time touched` 不會列出 |

沒實測：「相關」以外的類型（`issue relate`／`unrelate` 因此只處理「相關」）、會不會寄通知信。Redmine 原始碼裡「先後」會改後面那張單的起訖日，移除後不會改回。

甘特寫入的三個坑（都已封進 core，改之前先讀 `src/core/planner.ts` 的 `allocationWrites`／`issuesMissingEstimate`）：

1. **欄位是 `issue_id`，不是 `id`**。送錯鍵名伺服器照樣回 200、靜默忽略。
2. **每張有送到的 issue 是整包取代**：只送改過的日子，其他日子（包括 allocator 自動攤的）會被刪掉。
   所以要送該 issue 在窗內的完整分配。另外改起訖日會觸發 allocator 重攤非手動的日子，
   所以流程是「先改起訖、再送整包分配」，封在 core 的 `applyPlan`（`src/core/gantt.ts`）：起訖改失敗的那張不寫分配，其他張照寫。
3. **沒填預估工時的 issue 不能排時數**（2026-11-27 #219713）：整包回 422，`errors` 是物件陣列，
   每筆 `{issue_id, user_id, hours, date, custom, reason: "預估的小時數無效"}`（同一包裡其他 issue 有沒有寫進去沒確認）。
   `applyPlan` 在改起訖之前就擋（`issuesMissingEstimate`）。排的總時數超過預估會不會也被擋還沒實測。

建出來的 issue 刪不掉：再建測試單前先問使用者，建完改成已關閉類狀態並讀回確認。

## 實測過的唯讀端點（2026-09-23，一般使用者權限）

探索用 `pj-axi api get <path> [--query k=v]...`（只能 GET；Git Bash 下 path 別加開頭的 `/`，
會被 MSYS 改寫成 `C:/Program Files/Git/...`）。

| 端點 | 結果 |
|---|---|
| `/issues/:id.json?include=children` | 有，回子任務清單 |
| `include=relations` | 沒有關聯時整個鍵不出現；`/issues/:id/relations.json` 可讀（空陣列）。寫入見上方「關聯」 |
| `include=watchers` | **不回**（鍵不出現，權限不足或未開放）；`/issues/:id/watchers.json` 404（Redmine 本來就沒有這個 GET） |
| `include=changesets` | 有鍵（空陣列） |
| `include=allowed_statuses` | 不支援（Redmine 5 才有）；改用下方 Easy 的 `allowed_issue_statuses` |
| issue 的 `custom_fields` | 預設就回（範例 issue 只有「實際完成日期」cf 32） |
| `/queries.json` | 回 `easy_queries`（不是標準的 `queries`），預設一頁 25、有 `total_count`，可帶 `limit=100`；只列公開＋自己的 |
| `/issues.json?query_id=N` | 可用。**帶了 `query_id` 其他篩選一律被忽略**（`status_id=*` 無效），`set_filter` 帶不帶都一樣 |
| `query_id=992`（甘特頁用的） | 404——不是 issue 查詢，`/queries.json` 裡也沒有 |
| `/projects/:id.json?include=enabled_modules,trackers` | 可讀；範例專案啟用 issue_tracking、time_tracking、documents、repository、easy_baselines、easy_checklists、easy_gantt |
| `/projects/:id/versions.json`、`/news.json` | 可讀（範例專案皆空）。**里程碑不是版本**：ITG025-190 的甘特里程碑是追蹤類型「里程碑 」（id 20，名稱尾端有空白）的頂層 issue、狀態「追蹤 」，工項是它的子 issue——見 `project milestones` |
| `/time_entries.json` 的日期（2026-09-24） | 帶 `set_filter=1` 時**只給 `from` 或只給 `to` 會被靜默忽略**（回全部工時），兩個都給才生效；`spent_on=>=日期`／`<=日期`／`><起\|迄` 都正常，`listTimeEntries` 一律轉成 `spent_on` |
| `/time_entries.json` 的 `issue_id` | **只吃一個 id**：逗號、`\|`、`f[]`/`v[]` 陣列寫法都只取第一個或整個被忽略；`issue_id=~N`、`=N\|M` 回 404。`sort=spent_on:desc,created_on:desc` 有效（`id:desc` 無效） |
| `/issues.json?updated_on=>=日期`、`created_on=>=日期` | 日期依**使用者時區**判定（台灣 00:xx 的寫入在 `>=當天` 裡）。`updated_by=me` 只代表「我曾經更新過」：9/23 的 80 張候選只有 2 張當天有我的 journal——見 `worklog.ts` 的 `touchedIssues` |
| `/issues.json?main_project=N`（2026-12-24） | 這個專案與底下所有子專案的 issue。母專案沒有讀取權限時 `project_id=N` 回 403，這個照樣可用；和 `project_id`、`status_id`、`assigned_to_id`、`updated_on`、`sort` 並用都生效 |
| `/issues.json?subject=~字`、`description=~字`（2026-12-24） | 包含比對，不分大小寫。拿一個專案的全部 issue 在本機比對過，張數一致，標點與空格照字面算。例外：`%`、`_` 是萬用字元、`\` 是跳脫字元，前面都要加 `\`；`\|` 之後的字被靜默丟掉；空字串等於沒篩選。兩個並用是「而且」，要「或」得各查一次合併（`listIssuesByKeyword`）。`/search.json` 對同一個關鍵字只找到一小部分 |
| `/issues.json` 帶不認得的篩選名 | 靜默忽略，回全部；`text`、`any_searchable` 都不認得。新增篩選要先確認張數真的變少 |
| `/enumerations/issue_priorities.json` | 可讀，有 `is_default`。6 種：8hr／16hr 應處理、高-五日內、正常-七日內（預設）、低-空檔處理、**里程碑**（id 31）。已包成 `ref priorities`，`issue create`／`update` 可帶 `priority_id` |
| `/roles.json` | 可讀 |
| `/projects/:id/issue_categories.json`、`/custom_fields.json`、`/users.json`、`/groups.json`、`/easy_attendances.json` | 403 |
| `/easy_checklists.json`、`/projects/:id/easy_checklists.json`、`/easy_to_do_lists.json`、`/easy_money.json`、`/easy_calendar/feed.json`、`/my/account.json` | 401——這些 controller 不吃 API key（只認網頁登入），不是權限問題 |
| `/projects/:id/wiki/index.json`、`/journals.json`、`/issues/:id/journals.json`、`/easy_meetings.json`、`/easy_timesheets.json` | 404 |
| `/my/page.json` | 500 |

### Easy 專屬端點（從網頁反查，2026-09-23）

找法：用瀏覽器開 LawPJ 頁面，讀 HTML 裡就地編輯欄位的 `data-source`、甘特頁的 `ysy.settings.paths`，
再用 API key 打 GET 確認。

| 端點 | 結果 |
|---|---|
| `GET /easy_autocompletes/allowed_issue_statuses.json?issue_id=N` | **API key 可讀**。回 `[{text, value}]`＝這張 issue 以目前使用者身分現在能轉的狀態（含目前狀態）；與 workflow 實測一致（「任務」新建立回 1/2/3/8/10，沒有會被靜默忽略的 5）。已關閉的 issue 回 `[]`。已接進 `issue update` 預覽與 `ref statuses --issue` |
| `GET /easy_autocompletes/assignable_users.json?issue_id=N` | API key 可讀。回 `[["",""], {text:"使用者", children:[{id:名稱}]}, {text:"群組：", children:[…]}]`——**可指派對象含群組**，比 memberships 精確（範例專案成員 50、可指派使用者 47）。已接進 `issue update` 預覽與 `ref members --issue` |
| `GET /easy_autocompletes/issue_priorities.json` | API key 可讀，`[{text, value}]`；和標準 `/enumerations/issue_priorities.json` 同一份但**少了預設標記**，所以不用它 |
| `GET /easy_time_entries.json` | API key 可讀，外形同 `/time_entries.json`，多了 `easy_range_from/to`、`easy_is_billable`、`easy_billed`。沒帶篩選時是**全公司**的工時（十幾萬筆），要用就帶 `user_id`。目前 `hours` 用標準端點就夠，沒包 |
| `GET /easy_gantt/projects.json` | API key 可讀（`easy_gantt_data.projects`：甘特的專案樹，含起訖、`has_subprojects`、`permissions.editable`）。目前用不到，沒包 |
| `/easy_issue_timers`、`/easy_time_entries/report` | 401（只認網頁登入） |
| 甘特 `ysy.settings.paths` 其他項 | `users_sums/:variant/:start/:end.json`、`allocated_issues.json` 是**以 POST 查詢**（`$.ajax type: POST`，body 帶 `user_ids`／`except_issue_ids`），`easy_gantt_reservations/*` 是資源保留的寫入。都還沒實打 |
| 甘特設定值 | 每日容量 `hoursOnWeek` 是 **週一～五各 7.2h**、週末 0（`hoursPerDay: 8` 只是顯示用）；`holidays` 為空；`decimalAllocation: true` |
| `/easy_resource_availabilities` | 網頁是逐小時「可用／不可用」格子，範例使用者全部是可用——看起來沒人在用 |

