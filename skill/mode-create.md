# 模式 create — 依大綱建立 issue tree

（名詞、`pj-axi` 用法與**確認閘**見 `SKILL.md`，本檔直接沿用、不重述。）

把使用者輸入轉成 plan → 預覽給使用者確認 → `--apply` → 回報。建立分兩種：

- **requirement 模式**：使用者給 `ITXXX-XXX` 需求單號 → 在對應專案下建頂層任務（每筆可含子任務）。
- **issue 模式**：使用者給 issue 編號（`#12345` 或純數字）→ 在該既有 issue 底下建子任務。
  - **建在里程碑底下**也走這個模式：使用者說「建在里程碑03 底下」時，先 `pj-axi project milestones <需求單號>` 查出里程碑的 issue id 當 `key`，並**一定要帶 `tracker_id`**（通常任務＝5）——不帶會沿用父 issue 的追蹤類型，里程碑底下會直接被擋。

- **上線 checklist**：要建的是 `[PG]上線 checklist` 時，位置、subject 與概述照 `template-release-checklist.md` 的範本，不要自己排版。

## Step 1 — Parse input → plan

從使用者輸入抽出兩件事：

- **目標**：符合 `IT[A-Z]\d{3}-\d{3}` → `mode: "requirement"`，`key` = 該單號；否則若是 issue 編號（去掉 `#`）→ `mode: "issue"`，`key` = 數字。兩者都沒有就反問。
- **任務大綱**：把縮排／條列轉成樹。較深縮排 = 上一層的 `children`。每筆只有 `subject` 是必要；使用者有寫才填 `estimated_hours`／`start_date`／`due_date`（皆 `YYYY-MM-DD`）／`description`／`priority_id`（使用者講「8hr」「高」之類時，用 `pj-axi ref priorities` 換成 id；不給就是預設「正常-七日內處理」，子節點不會繼承父節點的）。plan 與節點只收 `pj-axi issue create --help` 列的欄位，多的鍵會直接報錯；大綱裡有放不進這些欄位的內容就先問使用者，不要默默丟掉。

plan JSON 寫到 scratchpad（**中文與換行一律走檔案**，不要塞命令列）：

```json
{
  "mode": "requirement",
  "key": "ITG025-139",
  "tracker_id": 5,
  "tree": [
    { "subject": "父任務 A",
      "estimated_hours": 4, "start_date": "2026-07-01", "due_date": "2026-07-05",
      "description": "內文，可多行；\n 換行與 -/1. 清單會原樣保留",
      "children": [ { "subject": "子任務 A-1" }, { "subject": "子任務 A-2" } ] },
    { "subject": "父任務 B" }
  ]
}
```

requirement 模式一定要 `tracker_id`：跑 `pj-axi ref trackers`，把選項給使用者選一個，預設「任務」（id 5）。issue 模式不帶 `tracker_id` 時子任務沿用父 issue 的追蹤類型——**父是里程碑時一定要帶**（見上）。沒指定 `assigned_to_id` 時預設指派本人。

**完成準則**：plan JSON 已落地，含合法 `mode`／`key`／`tree`；requirement 模式與里程碑底下已填 `tracker_id`。

## Step 2 — Preview & confirm（硬性閘）

```
pj-axi issue create --plan "<plan.json>" --html "<scratchpad>/pj-preview.html"
```

指令會解析目標（requirement → 專案名＋id；issue → 父 issue 的專案／tracker／subject）並驗證整棵樹，**不建立任何 issue**。把輸出完整呈現給使用者：`target`（專案、tracker、父 issue）、`tree`（縮排顯示層級與各筆欄位，含指派對象的人名）、`duplicates`（目標底下已有的同名單）、`warnings`（指派對象沒有檢查、沒有檢查同名等）。plan 有不認得的鍵或值的格式不對時指令直接報錯、一張都不建，照訊息改 plan。

**有同名單時**（預覽出現 `duplicates`，或 `--apply` 回「已有同名的單」）：先把那幾張的編號、狀態與網址給使用者看，多半是前一次已經建過。**不要自己加 `--allow-duplicate`**；使用者看過後明確說要再建一張同名的，才加。只缺其中幾筆就把已有的從 plan 拿掉（要補子任務改用 `issue` 模式、`key` 用已有單的編號）。`warnings` 寫「沒有檢查同名」時是查詢失敗、不是沒有同名：告訴使用者，先用 `pj-axi issue list` 查過再建。

依 `SKILL.md` 的**確認閘**取得使用者明確確認後才進 Step 3。要改大綱／欄位／tracker 就回 Step 1。

## Step 3 — Create & report

```
pj-axi issue create --plan "<plan.json>" --apply
```

深度優先建立、自動串 `parent_issue_id`、逐筆失敗續跑（遇到 `結果不明` 就停下），回傳 `results`（每筆 `ok`／`id`／`url`／`notApplied`／`error`；父失敗的子節點不會建）與 `summary {ok, fail, total}`。據此回報：

- 依層級列出每筆 `#id subject`＋連結
- 失敗筆標出 `error`；因父失敗而沒建的子節點一併點出
- 有 `notApplied` 的筆（`ok: false` 但有 `id`）：**issue 已經建立（刪不掉），不要重建**。照 `help[]` 用 `issue get` 核對，告訴使用者哪個欄位和要求的不同；要補改走 `mode-update.md`（追蹤類型與父單只能到網頁改）
- 有失敗時：只把沒建出來的子樹重組成新 plan 再跑一次（**成功與已建立的不要重建**）
- `error` 含 `結果不明，可能已寫入` 的筆**不算確定失敗**（伺服器回 500、或回成功卻沒有 issue id 也算）：先照 `help[]` 列父單／需求單底下的 issue；伺服器可能還在處理，隔幾分鐘再查一次，兩次都沒有才可納入新 plan（建出來了就只補它底下的子樹，`key` 用它的 id）
- `前面有一筆結果不明，未送出` 的筆沒有送到伺服器：不明那筆查清楚後，和其他沒建出來的一起重組成新 plan

**完成準則**：`summary.total` 等於 plan 節點數，且每筆都被歸到成功或失敗，無遺漏。

## Reference

- **看懂目標 issue 再建樹**：要先讀目標 issue 的附件圖或變更歷史再決定大綱時，先照 `mode-spec.md` 的 A2／A3（`pj-axi issue get --details`、`pj-axi attachment get --out`），本檔不重複。
- **查表（唯讀、隨時可跑）**：`pj-axi ref trackers`、`pj-axi ref priorities`、`pj-axi ref statuses --issue 210461`、`pj-axi ref members --issue 210461`、`pj-axi project milestones <需求單號>`。
- **已驗證**：`description` 的換行與 Redmine wiki／Textile 清單（`-`、`1.`）會原樣保留。
