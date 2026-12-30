# 範本 — [PG]上線 checklist

（名詞、`pj-axi` 用法與**確認閘**見 `SKILL.md`，本檔直接沿用、不重述。）

需求單要上正式機時，上線步驟一律寫成一張 LawPJ issue，不放本機檔、不只寫在對話裡。
這份範本取自 ITG026-140 的 #216911（`pj-axi issue get 216911 --full` 可看填好的樣子）。

## 建立（走 `mode-create.md`）

- **位置**：需求單的「正式上線」里程碑底下（`pj-axi project milestones <需求單號>`，例：「里程碑08：正式上線(預計X/X上線)」）。
  issue 模式，`key` 是里程碑的 issue id，**一定要帶 `tracker_id: 5`**（任務）。找不到這個里程碑就問使用者要建在哪。
- **subject**：`[PG]上線 checklist`；指派自己；`description` 用下面的範本填好。
- 建之前先 `pj-axi issue list --project <需求單號> --keyword "上線 checklist" --status all --anyone` 看有沒有同名 issue，有就改它，不要再建一張。`totalCount` 大於 `shown` 時加 `--limit` 看完再判斷。
- **建的時機與誰建**（使用者決定，2026-12-07）：merge 進 `ot` 時（「需求單開發流程」第 4 步）由**開發 session** 建骨架，只填第 2～5 段
  （「2. DB」「3. 上線時機」「4. 上線後驗證」「5. 異常處理」）；「現況」、hash 表、「1. 程式」三段還沒有資料，各段只寫一行
  「上線時由 /inforce:release 填」（有安裝 inforce plugin 才用，沒有就由發版的人自己填），由 `/inforce:release` 回填。`/inforce:release` 找不到 checklist 時才照範本新建（後備）。
- 骨架階段同樣要遵守下面的「送出前確認沒有殘留 `【`」：留給 release 的三段不放範本裡的 `【】` 佔位，只放那一行。

## 範本（Textile）

`【…】` 是要填的地方。**送出前確認沒有殘留 `【`**（建骨架時也一樣：留給 release 的三段改寫成「上線時由 /inforce:release 填」（有安裝 inforce plugin 才用，沒有就由發版的人自己填）；
不要改用 `<…>` 當佔位，Redmine 會把它當 HTML 吞掉。沒有的段落寫「無」，不刪段落。

```
h4. 現況（【YYYY-MM-DD】）

* ☐ ot 驗證完成：【repo】的【需求單號】已 merge 進 ot 並 push（【repo】【ot merge sha】），【在 ot 測過哪些項目】
* ☐ 已模擬把【N】個 commit cherry-pick 到 origin/pre_prod（【repo】【當時的 origin/pre_prod sha】），【有沒有衝突】；【被改的檔在 pre_prod 與 ot 改動前是否相同】；【新程式呼叫的既有方法在 pre_prod 是否已存在】
* ☐ 選路：【repo】【ot 直接 merge／hotfix】，因為【模擬結果等於 ot＝ot 與 pre_prod 只差這張單／ot 上還有別張單的改動沒上 pre_prod】
* ☐ 【hotfix 路才有】已開 hotfix_【需求單號】並 cherry-pick 成 CP commit，與 ot 上的來源 commit 比對 patch-id【相同／不同】
* ☐ prod commit 與 pre_prod merge 的改動比對 patch-id【相同／不同】

|_. repo |_. CP commit |_. 基底（origin/pre_prod） |_. 包含的 ot commit |_. merge 進 pre_prod |_. prod commit |
| 【repo】 | ☐ | ☐ | 【ot sha】、【ot sha】 | ☐ | ☐ |
| 【殼 repo】 | — | — | — | — | ☐ |

h4. 1. 程式（只重上【要重新打包的系統】）

* ☐ 需求單「SE上版程式」issue 改名 [系統上線 / 【主機】 / 【repo 全小寫】 / V【版號】 ]、開始／完成日期填上線日、確認指派開發上線群組 → #【issue id】
* ☐ 先 git fetch origin、git fetch prod，本機 pre_prod、prod 快轉到遠端
* ☐ 【repo】：【ot 直接 merge --no-ff 進 pre_prod／從 pre_prod 開 hotfix_【需求單號】，cherry-pick 【ot sha】、【ot sha】 → CP 【CP sha】，merge --no-ff 回 pre_prod】（merge 後把 sha 補進上表）
** 【ot sha】：【這個 commit 改了什麼】
* ☐ 【repo】：本機 prod cherry-pick pre_prod 的 merge → 【repo】(【系統】.V【版號】) 【prod sha】
* ☐ 【殼 repo】：本機 prod 補版號 commit 【系統】.V【版號】（只改 pom version）→ 【prod sha】
* ☐ 開發、hotfix 的 commit 帶公司表頭（hotfix 分支是 CP）；prod commit 照 prod 格式
* ☐ 從本機 prod 打包【系統】war 上線
** 打包前確認【系統】的本機測試專用設定檔沒有改動（git status 乾淨）
* ☐ SpotBugs 掃描上線的【系統】war（version 【版號】）：全量【N】筆、CORRECTNESS 【N】；改到的類別落在本次改動範圍的：【無／類別:行 說明】
* ☐ push：PG 審核後自己 push 各 repo 的 pre_prod、prod；push 完檢查 ot／pre_prod／prod 都沒有沒推的 commit
* 影響範圍：【改了哪些共用模組、呼叫端在哪、哪些系統不用跟著重上】

h4. 2. DB（【DB】，【schema】）→ 上線資料庫異動申請單

（沒有 DB 異動時整段寫「無」，「DBA上線」issue 不動。）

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

**欄位怎麼填、各 issue 的規則都不寫在這裡**：hash 表的欄位規則、「SE上版程式」「DBA上線」兩張 issue 的改法（挑哪張、標題、指派、日期、概述），
以 inforce 知識庫 `conventions.md`「上線」為準（§1、§2；有安裝 inforce plugin 才有這份知識庫）；整條上線尾段由 `/inforce:release`（有安裝 inforce plugin 才用）照順序執行，寫入一樣走 `mode-update.md` 的確認閘。
「DBA上線」issue 寫入 DML 時用 `description` 整段取代（`mode-update.md` 的例外，同下面的進度回填）。

## 進度回填（走 `mode-update.md`）

上線 checklist 是會一直改的文件：勾選 `☐`→`☑`、補 hash 表、更新「現況」日期，**用 `description` 整段取代**，不用 `description_append`
（這是 `mode-update.md`「明說才整段取代」的例外，只限這類 issue）。

1. `pj-axi issue get <id> --full` 取回全文與 `description_base`，在上面改，不要從範本重來（會蓋掉使用者手改的內容）。plan 同一筆帶上 `description_base`；被擋代表取文後有人改過，重新取回再改，不要只換值。
2. 預覽時把改了哪幾行列給使用者看，照**確認閘**確認後才 `--apply`。
