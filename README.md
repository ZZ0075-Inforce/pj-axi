# pj-axi

LawPJ（公司的 Easy Redmine 4.0.3，`lawpj.lawbroker.com.tw`）的**共用核心＋給 AI 代理用的 CLI**。
CLI 遵循 [axi.md](https://axi.md/)：TOON 輸出、預設少欄位、明確空狀態、錯誤結構化寫 stdout、
寫入預設只預覽（`--apply` 才寫）。決策見 `docs/adr/0001-shared-core-and-axi-cli.md`，詞彙見 `CONTEXT.md`。

兩個消費者：

- **CLI**（`src/cli/`）：Claude Code 的 `/inforce:pj-query`、`/inforce:pj-write` 呼叫它。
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

## 開發

```
pnpm test        # vitest
pnpm typecheck   # core（無 node/DOM）＋ cli 兩份 tsconfig
```

只能用可剝除的 TS 語法（`erasableSyntaxOnly`：不用 enum、namespace、參數屬性），相對 import 一律帶 `.ts`。
TypeScript 版本與 SlimeKit 對齊（~5.8）——core 會被 SlimeKit 的 tsc 當成自家原始碼檢查。

## 實測過的寫入行為（2026-09-23，在範例 issue #214808）

| 動作 | 結果 |
|---|---|
| `issue update`（notes＋estimated_hours） | 同一筆 journal；換行保留 |
| `upload`（POST `/uploads.json` → PUT issue 帶 `uploads[]`＋notes） | 附件與 `!檔名!` 嵌圖討論都在；下載回來位元組相同 |
| `time create` → `time delete` | 自己的工時**可以刪**（issue 不行） |
| `gantt set`（PUT `/easy_gantt_resources/bulk_update_or_create.json`） | 見下 |

甘特寫入的兩個坑（都已封進 core，改之前先讀 `src/core/planner.ts` 的 `allocationWrites`）：

1. **欄位是 `issue_id`，不是 `id`**。送錯鍵名伺服器照樣回 200、靜默忽略。
2. **每張有送到的 issue 是整包取代**：只送改過的日子，其他日子（包括 allocator 自動攤的）會被刪掉。
   所以要送該 issue 在窗內的完整分配。另外改起訖日會觸發 allocator 重攤非手動的日子，
   所以流程是「先改起訖、再送整包分配」。

| `issue create --apply` | 在 #214808 底下建出子任務 #214859 一次成功；子任務起訖與父相同時，父 issue 的起訖／預估／概述讀回都沒變。測完改「已撤銷」 |
| `issue update` 改概述（`description`） | 整段取代；一筆只有 `details`（attr description，含新舊值）、無 notes 的 journal。**送 LF 存成 CRLF**，讀回比對要先正規化換行 |
| `issue update` 改狀態 | **workflow 不允許的 `status_id` 回 2xx 但靜默忽略**，同一次的 notes 照寫（「任務」新建立→已結束被忽略；→已解決、→已撤銷可以）。所以 `applyUpdates` 一律讀回比對，沒生效的欄位列在 `notApplied`、`ok: false` |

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
| `include=allowed_statuses` | 不支援（Redmine 5 才有）——**無法預先得知 workflow 允許哪些狀態**，只能送出後讀回 |
| issue 的 `custom_fields` | 預設就回（範例 issue 只有「實際完成日期」cf 32） |
| `/queries.json` | 回 `easy_queries`（不是標準的 `queries`），預設一頁 25、有 `total_count`，可帶 `limit=100`；只列公開＋自己的 |
| `/issues.json?query_id=N` | 可用。**帶了 `query_id` 其他篩選一律被忽略**（`status_id=*` 無效），`set_filter` 帶不帶都一樣 |
| `query_id=992`（甘特頁用的） | 404——不是 issue 查詢，`/queries.json` 裡也沒有 |
| `/projects/:id.json?include=enabled_modules,trackers` | 可讀；範例專案啟用 issue_tracking、time_tracking、documents、repository、easy_baselines、easy_checklists、easy_gantt |
| `/projects/:id/versions.json`、`/news.json` | 可讀（範例專案皆空） |
| `/enumerations/issue_priorities.json`、`/roles.json` | 可讀 |
| `/projects/:id/issue_categories.json`、`/custom_fields.json`、`/users.json`、`/groups.json`、`/easy_attendances.json` | 403 |
| `/easy_checklists.json`、`/projects/:id/easy_checklists.json`、`/easy_to_do_lists.json`、`/easy_money.json`、`/easy_calendar/feed.json`、`/my/account.json` | 401——這些 controller 不吃 API key（只認網頁登入），不是權限問題 |
| `/projects/:id/wiki/index.json`、`/journals.json`、`/issues/:id/journals.json`、`/easy_meetings.json`、`/easy_timesheets.json` | 404 |
| `/my/page.json` | 500 |

