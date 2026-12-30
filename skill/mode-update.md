# 模式 update — 改既有 issue

（名詞、`pj-axi` 用法與**確認閘**見 `SKILL.md`，本檔直接沿用、不重述。）

**核心概念：journal。** Redmine 把每次變更記成一筆 **journal**——`notes`（討論）與欄位變更（狀態、指派…）**同屬一筆**。所以「回覆」和「改狀態」是同一個動作、同一次送出，不要拆成兩次。這也是為什麼 update 可回溯：舊值留在 journal 裡（`pj-axi issue get <id> --details` 看得到）。

典型開場白：「回覆 #210461 說已修正」（→ 討論）「把問題原因寫在／補到／記在 #216078」「把這段補到 #214808 的概述」（→ 概述）「把這幾張改成待版更」「#204178 轉給 demo-user」「這張截圖附到 #214808」。

**概述 vs 討論的分界**：寫進 issue **預設寫概述**（`description_append`）；只有使用者明確說「回覆、留言、討論、回給測試人員」才寫討論（`notes`）。「寫在／補到／記在 #xxx」＝概述，「回覆 #xxx」＝討論。討論貼了收不回，拿不準就問。

## U1. 收目標與欄位 → plan

**目標**：6 位數 issue id，一次可多筆（實務上常一次回好幾張）。

**可改欄位**（白名單，其餘會被列進 `warnings` 並略過）：

| 欄位 | 說明 |
|---|---|
| `subject` | 標題（改名）。不支援清空；讀回時比對標題 |
| `notes` | 討論內容。**只在使用者明確要求「回覆、留言、討論、回給測試人員」時用**；單純「寫在／補到／記在 #xxx」不是討論 |
| `status_id` | 狀態，見 U2 |
| `priority_id` | 優先級（處理時限：8hr／16hr 應處理、高-五日內…），見 U2 |
| `assigned_to_id` | 指派給誰，見 U2 |
| `done_ratio` | 完成百分比（0–100） |
| `start_date` / `due_date` | `YYYY-MM-DD` |
| `estimated_hours` | 預估工時 |
| `description_append` | **寫進 issue 的預設做法（概述）**：把內文附加到概述最下方，pj-axi 自動加統一小標題 `h4. ▼ YYYY-MM-DD <login>`，原文不動；送出前才讀最新概述、寫完讀回核對。附加區塊標題是 h4，內文小標改用粗體或 h5，不要再用 h4 以上 |
| `description` | 概述**整段取代**，原文會被蓋掉。**只在使用者明確說「改寫／重寫／取代概述」時才用**；先 `pj-axi issue get <id> --full` 取回全文、在上面改好再整段送。與 `description_append` 不能同時給 |

例外：`[PG]上線 checklist` 的進度回填（勾選、補 hash 表）、需求單「DBA上線」issue 寫入 DML，用 `description` 整段取代，做法見 `template-release-checklist.md`。

**「寫進 issue」預設一律用 `description_append`（概述）。** 「寫在／補到／記在 #xxx」「補到概述」「寫進概述」「概述加上…」「把原因寫在…」都是附加；只有明說要改寫整段才用 `description`，拿不準就問。**只有使用者明確說「回覆、留言、討論、回給測試人員」才用 `notes`。** 說明處理經過、問題原因若沒要求回覆，也寫概述。

附加到概述的區塊標題是 h4（`h4. ▼ …`），內文小標改用粗體（`*小標*`）或 h5，不要用 h4 以上，以免跟統一標題混在一起。

每筆 target **至少要有一個**可改欄位，否則指令直接報錯。

**pj-axi 不能清空任何欄位**（空字串或 `null` 直接報錯）。使用者要拿掉截止日、指派之類時，告訴他們到網頁操作；不改的欄位整個不寫進 plan。

### 修完要交還時：先看 tracker

處理完一張回報、要讓對方重測時，把 `assigned_to_id` 設成該 issue 的**開立人員**（`pj-axi issue get <id>` 的 `author`，括號內的編號就是 user id；拿不到才用 `pj-axi ref members --issue <id>` 對名字查）。

**要不要一起改狀態，看 tracker：**

| tracker | 怎麼做 |
|---|---|
| `臭蟲` | `status_id` 改「已修正」（6）**並**轉回開立人員 |
| `任務` | **只轉回開立人員，不動狀態** |

`任務` 也有「已修正」這個狀態可選，但工項不走它——修完直接轉回就好。同一批 targets 混了兩種 tracker 時**逐筆分開處理**，別套同一組欄位：預覽輸出有 `tracker` 欄，核對時看那一欄。

plan JSON 寫到 scratchpad：

```json
{
  "targets": [
    { "key": 210459, "notes": "原因：…\n處理：…" },
    { "key": 210461, "notes": "已修正，麻煩重測", "status_id": 6 }
  ]
}
```

**中文與換行一律走檔案**，不要塞進命令列——跳脫地雷太多。

**完成準則**：plan JSON 已落地，每筆 target 都有 `key` 且至少一個可改欄位。

## U2. 名稱 → id

使用者講的是「已修正」「轉給測試員甲」，不是 id。查表換算，**不要猜**：

```
pj-axi ref statuses --issue 210461   # 這張 issue 現在（以你的身分）能轉去的狀態
pj-axi ref priorities                # 優先級（isDefault 是預設值）
pj-axi ref members --issue 210461
```

> **狀態要從 `ref statuses --issue <id>` 挑。** 不帶 `--issue` 的是全域清單，裡面的狀態不一定能轉——實際允許的轉換由 workflow（role × tracker × 目前狀態）決定。而且 LawPJ 對不允許的狀態常常**回成功但不改**（同一次送的 notes 照寫），所以預覽階段就會擋下不在允許清單的狀態（`error.code: invalid_input`，`hint` 列出可轉的）。被擋或送出被拒就**原樣回報並問使用者**，不要自行換一個狀態重試——那會把 issue 改成使用者沒要求的狀態。
>
> 允許清單端點不開放（401／403／404）或回空清單時預覽不擋，`--apply` 的讀回比對仍會把沒生效的欄位列進 `notApplied`（見 U4）。查詢出錯（5xx、非 JSON）時預覽直接失敗：原樣回報、稍後再跑，**不要**為了通過而拿掉 `status_id` 只送討論。

指派對象要從 `ref members --issue <id>` 挑：它列的是這張 issue **真正可指派**的人（比專案成員少——有些角色不能被指派），還有可指派的**群組**（`groups` 表）。不在清單裡的，預覽階段就會擋下並提示（送出去會是看不出原因的 422）。

## U3. Preview → 確認

```
pj-axi issue update --plan "<plan.json>" --html "<scratchpad>/pj-preview.html"
```

`--html` 產生照 LawPJ 網頁顯示的預覽檔，怎麼給使用者看見 `SKILL.md` 的**確認閘**。plan 只改狀態、指派這類欄位時不用加。

逐筆抓現況、驗證欄位，**不發任何寫入**。把輸出完整呈現給使用者：

- `targets` 表：每筆 `id`、`subject`、`tracker`，以及 `before → after`（狀態、優先級、指派、日期、預估）
- `notes` 表：完整討論內文（讓使用者看過措辭再送）
- `descriptions` 表：有動概述時列出原文與新內容。`mode: 附加到最下方` 的 `after` 是要接上的那一段（含統一小標題）；`mode: 整段取代` 的 `after` 是整段新概述——這種要特別提醒使用者原文會被蓋掉
- `warnings`（被略過的欄位等）

依 `SKILL.md` 的**確認閘**取得使用者明確確認後才進 U4。要改措辭或欄位就回 U1。

**完成準則**：預覽成功，且使用者明確說「送／確認」。

## U4. 執行與回報

```
pj-axi issue update --plan "<plan.json>" --apply
```

逐筆送出、單筆失敗續跑，回 `results`（每筆 `ok`／`changed`／`notApplied`／`error`）與 `summary {ok, fail, total}`。據此回報每筆 `#id` 改了哪些欄位、失敗筆標出 `error`。

**讀回驗證已內建**：`--apply` 送出後會逐筆讀回 issue、逐欄比對，所以 `changed` 是**讀回確認有生效**的欄位，不是送出清單的回聲。

- `ok: true`：送出的欄位全部生效，不必再手動讀回。
- `ok: false` 且有 `notApplied`：伺服器回成功、但這些欄位讀回沒變——`status_id` 多半是 workflow 不允許這個轉換，`priority_id` 可能是欄位對你的角色唯讀，或父 issue 的優先級由子任務推導。**原樣告訴使用者哪個欄位沒生效**，不要自己換狀態重試；要重送時 plan 裡**拿掉 `notes`**（第一次已經寫進去了，再送會重複貼）；`changed` 裡有 `description_append` 時也要**拿掉它**（已經附加到概述了，再送會多一段）。
- `ok: false` 只有 `error`：PUT 本身失敗（例如 422），這筆什麼都沒寫——**例外**是 `error` 含 `結果不明，可能已寫入` 或 `PUT 成功但讀回失敗`：可能（或確定）已寫入，先 `pj-axi issue get <id> --journals --details` 看變更紀錄，不要直接重送。`結果不明` 的伺服器可能還在處理：沒看到就隔幾分鐘再查一次，兩次都沒有才重送。伺服器回 500、或回成功卻是非預期內容，也算 `結果不明`。
- `error` 是 `前面有一筆結果不明，未送出`：這筆沒有送到伺服器；不明那筆查清楚後再送。

想看討論落在哪筆 journal、確認沒誤改其他欄位時，才用 `pj-axi issue get <id> --journals --details`（討論已排成時間正序，最後一筆就是剛送的）。

**完成準則**：`summary.total` 等於 plan 的 target 數，每筆都歸到成功或失敗。

## 上傳附件／截圖

```
pj-axi upload <issue> <檔案...> [--to notes|description] [--notes-file <文字檔>]
```

- `--to description`（**截圖的預設做法**，與「寫進概述」同一規則）：以統一小標題附加到概述最下方——標題、選填文字、`!檔名!` 嵌圖，原文不動、不送討論；寫完會讀回核對。讀回不符時附件與概述**已經送出**，不要重跑，照 `hint` 查。
- `--to notes`（CLI 預設）：有文字時另開一則討論、圖片嵌在討論末尾；沒文字就只掛附件。用在「回覆測試人員並附圖」這類對話。
- 使用者沒指定位置時，**預設 `description`**；只有明確說「回覆、留言、討論、回給測試人員」才用 `notes`。拿不準就問。
- 一樣先不帶 `--apply`、加 `--html` 預覽（這次要傳的圖也會顯示）→ 確認 → `--apply`。

## 相關任務（關聯）

用 `pj-axi issue relate <id> <相關 id>...`／`issue unrelate <id> <相關 id>...`，不用組 plan。一樣走**確認閘**：先預覽、把表格完整呈現、確認後同一指令加 `--apply`。

- 使用者給的若是關鍵字或標題而不是編號，查到後先讓使用者認過是哪一張，不要自己挑。
- **只處理「相關」**。使用者說的是「重複」「被阻擋」「先後／前置」時，告訴他們要到 LawPJ 網頁設定，不要改用「相關」代替。
- `send` 欄「不送」的照原因回報。已經有別的類型的關聯時，不要先移除再加「相關」。
- `unrelate` 的預覽有 `warnings`（不是使用者本人加的）時，先把是誰加的講清楚再問。
- 每加一筆或移除一筆，兩邊的單各多一筆變更紀錄，刪不掉。只加關聯不會讓這張出現在 `time touched`。

## 「關掉」issue 怎麼做

issue 刪不掉。要收掉一張 issue 就是**改成 `isClosed: true` 的狀態**——`pj-axi ref statuses --issue <id>` 的 `isClosed` 欄看得出這張能轉的哪些是已關閉類。

**整張需求單做完、要一次收掉自己的工項**（「ITG025-190 做完了，全部改已解決」）用 `pj-axi issue resolve <需求單號>`，不用自己組 plan：只動指派給使用者本人的未結案（指派給群組或別人的列在 `skipped`）、不動里程碑、子單先送；workflow 不允許的那張預覽就標「不送」。臭蟲預設不送（慣例見上方「修完要交還時」），使用者明確說臭蟲也要直接已解決才加 `--include-bugs`；要留幾張不關用 `--except <id,id>`。一樣照確認閘：先預覽、完整呈現 `targets`（含 `send` 與 `warning` 欄）與 `skipped`、確認後才 `--apply`。

- **回報結果**：`--apply` 一樣逐筆讀回，`results` 每筆 `ok`／`changed`／`notApplied`／`error`，判讀同 U4。回報時先講 `summary`（成功幾張、失敗幾張），再逐張列失敗的 `#id` 與原因；成功的不必逐張列，除非使用者要。確定失敗與未送出的那張還是未結案，**不要自己換狀態重試**；有帶 `--notes-file` 的話，只有 `notApplied` 那張重送時拿掉（第一次已寫入）；PUT 被拒與未送出的那張討論沒有寫進去，重送要帶。**例外**同 U4：`error` 含 `結果不明，可能已寫入` 或 `PUT 成功但讀回失敗` 的那張可能（或確定）已改成已解決，先看變更紀錄，不要直接重送。預覽的 `warning`「底下還有別人的未結案子單」那張若失敗，多半就是這個原因，一起講。
- **`issue resolve` 只會改成「已解決」**。使用者說的是「撤銷」「已結束」「作廢」就不是這個指令：先問清楚要改成哪個狀態、哪幾張，再用 `ref statuses --issue <id>` 確認能轉、照 U1–U4 組 plan 用 `issue update`。
