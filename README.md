# pj-axi

LawPJ（Easy Redmine 4.0.3，預設連 `https://lawpj.lawbroker.com.tw`）的命令列工具。
輸出格式與互動方式遵循 [AXI](https://axi.md/)，主要給 AI 代理（如 Claude Code）呼叫，人也可以直接在終端機使用。

## 能做什麼

| 類別 | 功能 |
|---|---|
| 查詢 | 看 issue（描述、討論、附件、子任務、變更明細）、列我的 issue、全站搜尋、需求單正本、里程碑、下載附件 |
| 工時 | 查某天我動過的 issue、查／登／刪工時、統計我在某幾張需求單的總工時 |
| 建立 | 依大綱一次建出含父子結構的 issue tree（可建在需求單或里程碑底下） |
| 更新 | 改狀態、優先級、指派、日期、預估、概述、加討論、上傳截圖；整張需求單做完時批次改「已解決」 |
| 甘特 | 查逐日分配、調整起訖與分配 |

### 設計原則

- **寫入預設只預覽**：所有會改資料的指令不加 `--apply` 就只顯示「將會做什麼」，確認後加 `--apply` 才送出。
- **送出後讀回比對**：LawPJ 對 workflow 不允許的欄位會回成功卻靜默忽略，所以每次寫入都會讀回，沒生效的欄位列在 `notApplied`、結果 `ok: false`。
- **少欄位、明確空狀態、結構化錯誤**：輸出為 [TOON](https://github.com/toon-format/toon)（類似 YAML＋表格，省 token）；錯誤寫在 stdout 的 `error:` 區塊（含 `code`、`message`、`hint`），exit code 1，用法錯誤為 2。

> **注意**：LawPJ 上的 issue 建立後**無法刪除**，討論送出後**無法用 pj-axi 收回**（LawPJ 的 API 不給改、不給刪，要刪只能到網頁按該則討論設定選單的「刪除」，見 [docs/api-notes.md](docs/api-notes.md)）。請先看預覽。

### 名詞

- **需求單＝專案＝pj**，代號格式 `ITX###-###`（如 `ITG026-040`）。
- **issue**＝需求單底下的子任務，6 位數 id（如 `214808`）。

完整詞彙見 [CONTEXT.md](CONTEXT.md)。

## 安裝

### 需求

- Node.js **≥ 23.6**（原生支援剝除 TypeScript 型別，免 build）
- [pnpm](https://pnpm.io/)
- 一把個人的 LawPJ API key，且能連到 LawPJ（公司內網／VPN）

### 步驟

```
git clone https://github.com/ZZ0075-Inforce/pj-axi.git
cd pj-axi
pnpm install
pnpm add -g link:<clone 出來的目錄的絕對路徑>
```

最後一行會把 `pj-axi` 指令放上 PATH（以連結方式安裝，之後 `git pull` 就是更新）。
不想裝全域的話，也可以在 clone 目錄內用 `node src/cli/main.ts <指令>` 代替 `pj-axi <指令>`。

### 設定 API key

到 LawPJ 的「我的帳戶」頁，在右側取得 API key（40 字元），設成環境變數 `LAWPJ_API_KEY`：

```
# Windows（永久，設完要重開終端機）
setx LAWPJ_API_KEY "<你的 API key>"

# macOS / Linux（寫進 ~/.bashrc 或 ~/.zshrc）
export LAWPJ_API_KEY="<你的 API key>"
```

API key 是個人憑證，請勿分享、貼進對話或 commit。

選用：`LAWPJ_BASE_URL` 可改連其他 LawPJ／Redmine 網址（預設即公司的 LawPJ）。

### 驗證

```
pj-axi
```

會顯示你是誰、未結案數、今天已登的工時。若出現 `no_api_key` 代表環境變數沒設好（Windows 記得重開終端機），`unauthorized` 代表 key 不對。

### 更新與版本

```
pj-axi --version          # 目前的版號（讀 package.json）
git pull                  # 在 clone 目錄內更新到最新
git checkout v0.1.0       # 需要固定版本時切到某個 tag
```

每個版本是一個 git tag `v<版號>`，CLI 與 `skill/` 同版一起發；[Releases](https://github.com/ZZ0075-Inforce/pj-axi/releases) 只放版本說明，不附執行檔。回報問題時請附上 `pj-axi --version`。

## 使用方式

```
pj-axi --help             # 列出全部指令
pj-axi <指令> --help      # 單一指令的用法與 plan 格式
```

輸出尾端的 `help[]` 會建議下一步。

### 查詢

```
pj-axi issue list                     # 指派給我、未結案的 issue
pj-axi issue get 214808               # 看單張 issue（摘要＋描述）
pj-axi issue search 關鍵字            # 全站搜尋，只留 issue
pj-axi project resolve ITG026-040     # 需求單號 → project_id 與專案名
pj-axi project docs ITG026-040        # 需求單正本（受理檔／SRS／SA）
pj-axi project milestones ITG026-040  # 需求單的里程碑
pj-axi attachment get <附件id> --out ./下載資料夾
```

### 工時

```
pj-axi time touched                   # 今天我動過的 issue（登工時前先看這個）
pj-axi time list                      # 我今天已登的工時
pj-axi hours ITG026-040               # 我在這張需求單花了多少工時
pj-axi ref activities                 # 工時活動清單（登工時一定要指定活動）
```

### 寫入（plan → 預覽 → `--apply`）

`issue create`、`issue update`、`issue resolve`、`upload`、`time create`、`time delete`、`gantt set` 都是同一套流程：

1. 把要做的事寫成 plan JSON 檔。**中文與換行請走檔案（或 `--plan -` 讀 stdin）**，不要塞命令列，以免編碼與跳脫出問題。
2. 不加 `--apply` 先預覽。
3. 內容正確再加 `--apply`。

例：更新 issue（`plan.json`）

```json
{
  "targets": [
    { "key": 210459, "notes": "已修正，麻煩重測", "status_id": 6, "assigned_to_id": 123 }
  ]
}
```

```
pj-axi issue update --plan plan.json            # 預覽
pj-axi issue update --plan plan.json --apply    # 送出
```

例：登工時（`entries.json`）

```json
{ "entries": [ { "issue_id": 214808, "hours": 1.5, "activity_id": 9, "comments": "單元測試", "spent_on": "2026-09-23" } ] }
```

```
pj-axi time create --plan entries.json
pj-axi time create --plan entries.json --apply
```

其他指令的 plan 格式一律看 `pj-axi <指令> --help`。

**查代號對照**：狀態、優先級、成員、活動都用 id 指定，名稱換 id 用 `pj-axi ref`：

```
pj-axi ref statuses --issue 214808    # 這張 issue 目前能轉的狀態
pj-axi ref priorities
pj-axi ref members --issue 214808     # 可指派的使用者與群組
pj-axi ref activities
```

### 注意事項

- 狀態轉換受 workflow 限制，不允許的狀態在預覽階段就會被擋。
- 要補內容到 issue，預設用「概述補充段」（`description_append`）附加在概述最下方，不會蓋掉原文；`description` 是整段取代，要先取回原文再改。
- `issue resolve` 只會把狀態改成「已解決」；撤銷、已結束請用 `issue update`。
- 還沒包成指令的端點可用唯讀的 `pj-axi api get <path> [--query k=v]...` 探索（只能 GET）。在 Windows 的 Git Bash 下 path 不要加開頭的 `/`，否則會被改寫成 `C:/Program Files/Git/...`。

## 常見問題

| 現象 | 處理 |
|---|---|
| `no_api_key` | `LAWPJ_API_KEY` 沒設，或設完沒重開終端機 |
| `unauthorized` | API key 錯誤，或該帳號沒有 REST API 權限；到「我的帳戶」重新確認 |
| 連線逾時／連不上 | 確認在公司內網或 VPN |
| 中文亂碼 | 把 plan 寫成 UTF-8 檔案後用 `--plan` 傳入，不要直接在命令列帶中文 |
| `ok: false` 與 `notApplied` | 伺服器沒接受某些欄位（多半是 workflow 不允許的狀態）；先用 `ref statuses --issue <id>` 查可轉狀態 |
| 某端點回 401／403／404 | 見 [docs/api-notes.md](docs/api-notes.md)，記錄了一般使用者權限下哪些端點可用 |

## 搭配 AI 代理（Claude Code skill）

`skill/` 是給 Claude Code 用的 skill（`/inforce:pj-axi`）：代理依你的一句話判斷要查規格、查工時、建立或更新 issue，並遵守預覽 → 確認 → apply 的流程。

這個 skill 隸屬公司的 `inforce` plugin，安裝方式是把本 repo 的 `skill/` 目錄連結（symlink／junction）到該 plugin 的 skills 目錄下、命名為 `pj-axi`，重開 session 生效。Windows 範例（PowerShell）：

```
New-Item -ItemType Junction -Path <inforce plugin 的 skills 目錄>\pj-axi -Target <本 repo 的絕對路徑>\skill
```

沒有 skill 也能單獨使用 CLI。

## 被其他專案引用

公司內部專案 SlimeKit 以 `link:../pj-axi` 直接引用本 repo 的 `src/core/`（TypeScript 原始碼，不經 build），所以兩個 repo 需放在同一層目錄（對外使用者可忽略這段）。

因此 core（`src/core/`）**不可依賴 Node 或 DOM**，`tsconfig.json` 以 `types: []` 守住；CLI 專屬程式放在 `src/cli/`。

## 開發

```
pnpm install
pnpm test         # vitest
pnpm typecheck    # core（無 node/DOM）＋ cli 兩份 tsconfig
```

- **改 core 的 export 名稱或型別形狀前**，先查下游（如與本 repo 同層的 SlimeKit）實際用了哪些：`grep -rn "@inforce/pj-axi" <下游 repo>/src`。新增 export 不受影響。
- **改 CLI 行為（新指令、旗標、工作流程）時，同一個 commit 一起改 `skill/`**。skill 只寫 CLI 管不到的工作規則，用法以 `pj-axi <指令> --help` 為準，不要抄進 skill。
- 只能用可剝除的 TypeScript 語法（`erasableSyntaxOnly`：不用 enum、namespace、參數屬性），相對 import 一律帶 `.ts`。
- TypeScript 版本與 SlimeKit 對齊（~5.8），core 會被 SlimeKit 的 tsc 當成自家原始碼檢查。

### 發版

1. 改 `package.json` 的 `version`，commit 並併回 `main`。
2. 在該 commit 打 tag 並推上去：`git tag -a v<版號> -m "v<版號>"`、`git push origin v<版號>`。
3. 建 Release（只附說明、不附執行檔）：`gh release create v<版號> --title v<版號> --notes-file <說明檔>`。

### 專案結構

```
src/core/    共用核心（無 node/DOM 依賴）：API client、planner、gantt、worklog…
src/cli/     CLI：指令定義（commands/）、輸出（output.ts）、入口（main.ts）
skill/       Claude Code skill
test/        vitest
docs/        ADR 與 API 實測筆記
```

## 文件

- [CONTEXT.md](CONTEXT.md)：領域詞彙表
- [docs/adr/0001-shared-core-and-axi-cli.md](docs/adr/0001-shared-core-and-axi-cli.md)：架構決策
- [docs/api-notes.md](docs/api-notes.md)：LawPJ API 實測筆記（寫入行為、可讀／不可讀端點、甘特的坑）
