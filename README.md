# pj-axi

LawPJ（公司的 Easy Redmine 4.0.3，`lawpj.lawbroker.com.tw`）的**共用核心＋給 AI 代理用的 CLI**。
CLI 遵循 [axi.md](https://axi.md/)：TOON 輸出、預設少欄位、明確空狀態、錯誤結構化寫 stdout、
寫入預設只預覽（`--apply` 才寫）。決策見 `docs/adr/0001-shared-core-and-axi-cli.md`，詞彙見 `CONTEXT.md`。

兩個消費者：

- **CLI**（`src/cli/`）：Claude Code 的 `/inforce:pj-axi` skill 呼叫它（2026-09-23 前是 `pj-query`／`pj-write` 兩支，已合併）。
  skill 本體就在本 repo 的 `skill/`（見「安裝」）。
- **SlimeKit**（`../SlimeKit`）：以 `link:../pj-axi` 直接 import `src/core/` 的 TS 原始碼。
  所以 core **不准依賴 node 或 DOM**（`tsconfig.json` 以 `types: []` 守住）。

## 安裝

需要 node ≥ 23.6（原生剝除型別，零 build）與 pnpm。

```
pnpm install
pnpm add -g link:D:/lawFile/sideProject/pj-axi   # 把 pj-axi 放上 PATH（pnpm 11 已無 link --global）
setx LAWPJ_API_KEY "<個人 API key>"                # 設完重開終端機
pj-axi                                             # 我是誰、未結案數、今天已登
pj-axi --help
```

AI 代理 skill（`/inforce:pj-axi`）：`skill/` 以 junction 掛進 skills repo 的 inforce plugin（該路徑在 skills repo 已列入 `.gitignore`），重開 session 生效。

```
New-Item -ItemType Junction -Path D:\lawFile\sideProject\skills\inforce\skills\pj-axi -Target D:\lawFile\sideProject\pj-axi\skill
```

## 開發

```
pnpm test        # vitest
pnpm typecheck   # core（無 node/DOM）＋ cli 兩份 tsconfig
```

**改 core 的 export 名稱或型別形狀前**，先查 SlimeKit 實際用了哪些（它以 `@inforce/pj-axi` 引入）：
`grep -rn "@inforce/pj-axi" ../SlimeKit/src`。新增 export 不受影響。

**改 CLI 行為（新指令、旗標、工作流程）時，同一個 commit 一起改 `skill/`**。skill 只寫 CLI 管不到的工作規則，用法以 `pj-axi <指令> --help` 為準，不要抄進 skill。

只能用可剝除的 TS 語法（`erasableSyntaxOnly`：不用 enum、namespace、參數屬性），相對 import 一律帶 `.ts`。
TypeScript 版本與 SlimeKit 對齊（~5.8）——core 會被 SlimeKit 的 tsc 當成自家原始碼檢查。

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

甘特寫入的兩個坑（都已封進 core，改之前先讀 `src/core/planner.ts` 的 `allocationWrites`）：

1. **欄位是 `issue_id`，不是 `id`**。送錯鍵名伺服器照樣回 200、靜默忽略。
2. **每張有送到的 issue 是整包取代**：只送改過的日子，其他日子（包括 allocator 自動攤的）會被刪掉。
   所以要送該 issue 在窗內的完整分配。另外改起訖日會觸發 allocator 重攤非手動的日子，
   所以流程是「先改起訖、再送整包分配」，封在 core 的 `applyPlan`（`src/core/gantt.ts`）：起訖改失敗的那張不寫分配，其他張照寫。

建出來的 issue 刪不掉：再建測試單前先問使用者，建完改成已關閉類狀態並讀回確認。

## 實測過的唯讀端點（2026-09-23，一般使用者權限）

探索用 `pj-axi api get <path> [--query k=v]...`（只能 GET；Git Bash 下 path 別加開頭的 `/`，
會被 MSYS 改寫成 `C:/Program Files/Git/...`）。

| 端點 | 結果 |
|---|---|
| `/issues/:id.json?include=children` | 有，回子任務清單 |
| `include=relations` | 沒有關聯時整個鍵不出現；`/issues/:id/relations.json` 可讀（空陣列） |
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

