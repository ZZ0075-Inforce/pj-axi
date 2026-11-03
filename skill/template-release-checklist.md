# 範本 — [PG]上線 checklist

（名詞、`pj-axi` 用法與**確認閘**見 `SKILL.md`，本檔直接沿用、不重述。）

需求單要上正式機時，上線步驟一律寫成一張 LawPJ issue，不放本機檔、不只寫在對話裡。
這份範本取自 ITG026-140 的 #216911（`pj-axi issue get 216911 --full` 可看填好的樣子）。

## 建立（走 `mode-create.md`）

- **位置**：需求單的「正式上線」里程碑底下（`pj-axi project milestones <需求單號>`，例：「里程碑08：正式上線(預計X/X上線)」）。
  issue 模式，`key` 是里程碑的 issue id，**一定要帶 `tracker_id: 5`**（任務）。找不到這個里程碑就問使用者要建在哪。
- **subject**：`[PG]上線 checklist`；指派自己；`description` 用下面的範本填好。
- 建之前先 `pj-axi issue list --project <需求單號> --status all --anyone` 看有沒有同名 issue，有就改它，不要再建一張。

## 範本（Textile）

`【…】` 是要填的地方。**送出前確認沒有殘留 `【`**；不要改用 `<…>` 當佔位，Redmine 會把它當 HTML 吞掉。
沒有的段落寫「無」，不刪段落。

```
h4. 現況（【YYYY-MM-DD】）

* ☐ ot 驗證完成：【repo】的【需求單號】已 merge 進 ot 並 push（【repo】【ot merge sha】），【在 ot 測過哪些項目】
* ☐ 已模擬把【N】個 commit cherry-pick 到 origin/pre_prod（【repo】【當時的 origin/pre_prod sha】），【有沒有衝突】；【被改的檔在 pre_prod 與 ot 改動前是否相同】；【新程式呼叫的既有方法在 pre_prod 是否已存在】
* ☐ 已開 hotfix_【需求單號】並 cherry-pick（cherry-pick hash 見下表），CP commit 與 ot 上的來源 commit 比對 patch-id【相同／不同】

|_. repo |_. hotfix CP commit |_. 基底（origin/pre_prod） |_. 包含的 ot commit |_. merge 回 pre_prod |
| 【repo】 | ☐ | ☐ | 【ot sha】、【ot sha】 | ☐ |

h4. 1. 程式（只重上【要重新打包的系統】）

* ☐ 開 hotfix 前先 git fetch，把本機 pre_prod 快轉到 origin/pre_prod
* ☐ 【repo】：從 pre_prod 開 hotfix_【需求單號】，cherry-pick 【ot sha】、【ot sha】 → CP 【CP sha】
* ☐ 【repo】：hotfix_【需求單號】 merge --no-ff 回 pre_prod（merge 後把 sha 補進上表）
** 【ot sha】：【這個 commit 改了什麼】
* ☐ commit 一律帶公司表頭（hotfix 分支是 CP）；push 由 PG 自己做
* ☐ 打包【系統】war 上線
** 打包前確認【系統】的本機測試專用設定檔沒有改動（git status 乾淨）
* ☐ SpotBugs 掃描上線的【系統】war（version 【版號】）：全量【N】筆、CORRECTNESS 【N】；改到的類別落在本次改動範圍的：【無／類別:行 說明】
* ☐ 需求單「SE上版程式」issue 改名 [系統上線 / 【主機】 / 【repo 全小寫】 / V【版號】 ]、開始／完成日期填上線日、確認指派開發上線群組 → #【issue id】
* 影響範圍：【改了哪些共用模組、呼叫端在哪、哪些系統不用跟著重上】

h4. 2. DB（【DB】，【schema】）→ 上線資料庫異動申請單

* 檔案：【sql 資料夾】，只附 01、02、99；T 開頭的是 ot 測試用，不要附
* ☐ 01_check_before.sql：唯讀，(1) 查現況、(2) 逐列產生復原語法，兩份結果都要存檔
* ☐ 02_【異動】.sql：【改什麼】，預期更新列數 = 【怎麼算】
* 退版：照 99_rollback.sql 的步驟，執行 01 (2) 存檔的復原語法
* ☐ 需求單「DBA上線」issue 改名 資料庫異動申請_【系統】_V【版號】、概述寫入 02 的 DML、開始／完成日期填上線日、指派 DBA 上線群組 → #【issue id】

h4. 3. 上線時機

* ☐ 程式與 DB 同一天上，並在【相關排程】執行前完成
** 只上 DB：【使用者會看到什麼】
** 只上程式：【使用者會看到什麼】

h4. 4. 上線後驗證

* ☐ 【查什麼、預期結果】

<pre>
【可直接跑的查詢】
</pre>

* 行為改變（正常現象）：【這次有意改變的行為】

h4. 5. 異常處理

# 【例：排程記 F 時怎麼補發，逐步寫】
```

**cherry-pick hash 表是固定欄位**：每個開了 hotfix 的 repo 一列，五欄都要有；還沒做的格子填 `☐`，做完填 sha（CP commit、基底、merge commit 都寫 sha 前 7～8 碼）。

## 程式上版單（需求單的「SE上版程式」issue，走 `mode-update.md`）

ITG026-140 的 #214379 是改好的樣子：

- **挑哪張**：「正式上線」里程碑底下、標題「SE上版程式」的那張（查法同下一節）。
- **subject**：`[系統上線 / <主機> / <repo 全小寫> / V<版號> ]`，例 `[系統上線 / ws-file / law-remoting-qz / V19.01 ]`。
  主機是 war 部署的主機群；版號與下一節「資料庫異動申請」那張相同（`V` 後面沒有點）；`V<版號>` 後面留一個空格再接 `]`。
  不加上線時段（舊單有「中午」段、repo 大小寫混合，已改成這個格式）。主機或版號不確定就問使用者。
- **start_date、due_date 必填**，兩個都填上線日（同下一節；例 #214379 都是 2026-11-04）。上線日不確定就問使用者。
- **指派**：要是「IT資管處開發上線群組」（group id 265）。不是的話同一個 target 帶 `assigned_to_id: 265`（群組會收到通知，預覽時提醒使用者）。
- plan：`{"targets":[{"key":<id>,"subject":"…","start_date":"<上線日>","due_date":"<上線日>"}]}`（需要時加 `assigned_to_id`）。
  `--apply` 前再讀一次線上原文，送出後讀回逐項比對。做完把 issue id 補進 checklist「1. 程式」那行。

## DB 異動申請單（需求單的「DBA上線」issue，走 `mode-update.md`）

上線資料庫異動申請不另建 issue，改寫需求單原有的「DBA上線」issue（ITG026-140 的 #214381 是填好的樣子）：

- **挑哪張**：「正式上線」里程碑底下、標題「DBA上線」的 issue（「SE上版程式」也用同一個指令找）：
  `pj-axi issue list --project <需求單號> --anyone --status all --fields assignee,parent`。兩個條件都要符合：
  - 指派者：**沒有指派者，或已指派給「IT資管處DBA上線群組」**（group 885）。
  - 概述**沒有別人寫過**：空白可以用；有內容時用 `pj-axi issue get <id> --journals --details` 看概述是誰改的（改概述是欄位變更，只加 `--journals` 不會列出；建立時就寫好的概述不會出現在變更明細，看 issue 的 `author`），全部是自己寫的才能用。
  - 不符合的不要動；有別人寫過的、或一張都不符合時，回報使用者決定，不自己新建。
- **subject**：`資料庫異動申請_<系統>_V<版號>`，例 `資料庫異動申請_Law-Remoting-QZ_V19.01`（`V` 後面沒有點）。
  系統是重新打包上線的 webapp，不是改到的共用 jar；版號取該系統 `prod` 分支上這張單的版號 commit（只改 pom `<version>` 的那個），
  不要拿 prod log 最新的版號（不一定單調）。系統或版號不確定就問使用者。
- **description**（整段取代原本的空白或自己先前寫的內容）：
  ```
  資料庫: @【db】
  <pre>
  -- 關閉"&"替代變數
  SET DEFINE OFF
  【02 檔的 DML，與檔案一致】
  </pre>
  ```
  只放正式要跑的 02 檔；沒有 `&` 就不加前兩行。不另加單獨一行 `;`、不放 COMMIT、不放驗證查詢。
- **start_date、due_date 必填**，兩個都填上線日（`YYYY-MM-DD`；例 #214381 都是 2026-11-04）。上線日不確定就問使用者。
- **assigned_to_id 一定要一起送**：指派給「IT資管處DBA上線群組」（group id 885；已經是就照樣帶上）。沒有指派者的 issue，LawPJ 對它做任何更新都會回
  「指派給 不能為空字元」、整筆不寫入。指派後 DBA 群組會收到通知，預覽時要特別提醒使用者。
- 五項放在同一個 target 送：
  `{"targets":[{"key":<id>,"subject":"…","assigned_to_id":885,"start_date":"<上線日>","due_date":"<上線日>","description":"…"}]}`
  （description 用 `jq --rawfile` 組，避免手動跳脫）。`--apply` 前再讀一次線上原文確認沒被別人改，送出後讀回逐項比對。
- 做完把 issue id 補進 checklist「2. DB」那行。

## 進度回填（走 `mode-update.md`）

上線 checklist 是會一直改的文件：勾選 `☐`→`☑`、補 hash 表、更新「現況」日期，**用 `description` 整段取代**，不用 `description_append`
（這是 `mode-update.md`「明說才整段取代」的例外，只限這類 issue）。

1. `pj-axi issue get <id> --full` 取回全文，在上面改，不要從範本重來（會蓋掉使用者手改的內容）。
2. 預覽時把改了哪幾行列給使用者看，照**確認閘**確認後才 `--apply`。
