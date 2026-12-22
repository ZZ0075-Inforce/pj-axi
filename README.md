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

兩種裝法。**只是要用 pj-axi 就下載執行檔**；要改程式，或用 macOS／Linux，才從原始碼安裝。

### 下載執行檔（Windows）

需要：Windows 10／11（64 位元）、一把個人的 LawPJ API key、能連到 LawPJ（公司內網／VPN）。**不用**裝 Node.js、pnpm 與 git。

1. 到[最新版 Release](https://github.com/ZZ0075-Inforce/pj-axi/releases/latest) 下載 `pj-axi.exe`（約 96 MB；不用登入 GitHub）。
2. 在檔案總管的網址列輸入 `%LOCALAPPDATA%\Programs` 按 Enter，新增資料夾 `pj-axi`，把 `pj-axi.exe` 移進去。
3. 執行檔沒有程式碼簽章：在 `pj-axi.exe` 按右鍵 →「內容」，下方有「解除封鎖」就勾起來按「確定」。Windows 或防毒仍然擋下時，不要自行關掉防毒，照「回報問題」開 issue。
4. 把資料夾加進 PATH：開始功能表搜尋「編輯您的帳戶的環境變數」→ 選 `Path` →「編輯」→「新增」，填 `%LOCALAPPDATA%\Programs\pj-axi`，按確定。
5. 照下面的「設定 API key」設好金鑰，**重開終端機**後執行 `pj-axi doctor`（見「驗證」）。

原本從原始碼裝過的人，先執行 `pnpm remove -g @inforce/pj-axi`，否則打 `pj-axi` 可能還是跑到舊的那一份。

### 從原始碼安裝

#### 需求

- **Node.js ≥ 23.6**，建議裝 LTS 版（目前是 24.x）。檢查方式：開新的終端機，執行 `node --version`，顯示的版號低於 23.6、或出現「找不到 node」，就到 https://nodejs.org 下載 LTS 安裝，裝完重開終端機再看一次。
- [pnpm](https://pnpm.io/)：還沒有的話先執行 `npm install -g pnpm`（npm 隨 Node.js 一起安裝）。
- 一把個人的 LawPJ API key，且能連到 LawPJ（公司內網／VPN）

#### 步驟

1. **設定 pnpm 的全域目錄（只需做一次）**：

   ```
   pnpm setup
   ```

   執行後**關掉終端機、重新開啟**，讓 PATH 生效。沒做這步，第 3 步會出現 `ERR_PNPM_GLOBAL_BIN_DIR_NOT_IN_PATH`。

2. **取得程式並安裝相依套件**（這個 repo 是公開的，clone 不需要登入 GitHub）：

   ```
   git clone https://github.com/ZZ0075-Inforce/pj-axi.git
   cd pj-axi
   pnpm install
   ```

3. **把 `pj-axi` 指令放上 PATH**（在 clone 目錄內執行）：

   ```
   pnpm add -g link:<clone 出來的目錄的絕對路徑>
   ```

   以連結方式安裝，之後更新程式就不用重裝（見「更新與版本」）。若出現 `ERR_PNPM_GLOBAL_BIN_DIR_NOT_IN_PATH`，回到第 1 步，做完、重開終端機後再執行這一行。

4. **驗證**：重開終端機後執行 `pj-axi doctor`（見下方「驗證」）。

這種裝法的 `pj-axi` 指令是 pnpm 在第 3 步產生的啟動檔（`pj-axi.cmd` 與 `pj-axi.ps1`）。它只做一件事：呼叫 `node` 去執行 clone 目錄裡的 TypeScript 原始碼，所以電腦上一定要有 Node.js。

不想裝全域的話，也可以在 clone 目錄內用 `node src/cli/main.ts <指令>` 代替 `pj-axi <指令>`（同樣需要 Node.js）。

### 設定 API key

到 LawPJ 的「我的帳戶」頁，在右側取得 API key（40 字元），設成環境變數 `LAWPJ_API_KEY`：

```
# Windows（永久，設完要重開終端機）
setx LAWPJ_API_KEY "<你的 API key>"

# macOS / Linux（寫進 ~/.bashrc 或 ~/.zshrc）
export LAWPJ_API_KEY="<你的 API key>"
```

API key 是個人憑證，請勿分享、貼進對話或 commit。環境變數是明文，設定後同一個帳號下的程式都讀得到，所以不要把它寫進檔案、repo 或對話。

**金鑰外洩或換人時**（貼進對話、commit、截圖，或交接給別人）：到 LawPJ「我的帳戶」頁重設 API key，把環境變數 `LAWPJ_API_KEY` 換成新值並重開終端機，舊金鑰不要再用。

選用：

- `LAWPJ_BASE_URL`：改連其他 LawPJ／Redmine 網址（預設即公司的 LawPJ）。
- `LAWPJ_TIMEOUT_MS`：每個請求最多等多久（毫秒）。不設時是 30 秒，上傳與下載附件 120 秒；設了就全部用這個值。

### 驗證

```
pj-axi doctor
```

逐項列出 Node 版本（執行檔顯示它內含的版本）、pj-axi 版本、金鑰、網址、連線與身分是 `ok` 還是 `fail`，`fail` 的那一列附處理方式。全部 `ok` 之後，不帶參數的 `pj-axi` 會顯示你是誰、未結案數、今天已登的工時。

### 更新與版本

`pj-axi --version` 顯示目前的版號與 git commit。同事一律跟**發版標籤**更新：只會拿到已發版的改動，main 上還沒發版的修正要等下一版。

**執行檔**：到[最新版 Release](https://github.com/ZZ0075-Inforce/pj-axi/releases/latest) 下載新的 `pj-axi.exe` 蓋掉舊檔，再照「下載執行檔」步驟 3 解除封鎖，跑 `pj-axi doctor`。有裝 skill 的一併更新（見下方 skill 一節）。

**原始碼**（在 clone 目錄內）：

```
git fetch --tags                  # 在 clone 目錄內取得最新的版本標籤
git tag --sort=-v:refname         # 列出所有版本，第一行是最新的
git checkout <最新的版本標籤>      # 例如 v0.2.0，以上一行列出的為準
pnpm install --frozen-lockfile    # 相依套件可能跟著版本變，每次換版都跑一次
pj-axi doctor                     # 確認更新後仍然全部 ok
```

切到標籤後 `git` 會顯示 detached HEAD，這是正常的。
每個版本是一個 git tag `v<版號>`，CLI 與 `skill/` 同版一起發；每版改了什麼見 [CHANGELOG.md](CHANGELOG.md)。[Releases](https://github.com/ZZ0075-Inforce/pj-axi/releases) 放版本說明；v0.2.1 起附 `pj-axi.exe` 與 `pj-axi-skill.zip`。

## 回報問題

請到 [GitHub issues](https://github.com/ZZ0075-Inforce/pj-axi/issues/new/choose) 開新 issue，選「回報問題」範本，並附上：

1. `pj-axi --version` 與 `pj-axi doctor` 的整段輸出。**貼出前先遮掉登入帳號與內部網址**（doctor 輸出裡的 LawPJ 網址、`LAWPJ_BASE_URL` 的值，以及你的登入帳號），例如改成 `<帳號>`、`<LawPJ 網址>`。這個 repo 是公開的，任何人都看得到貼上的內容。
2. 重現步驟：照順序列出你執行的指令與看到的結果，預期的結果是什麼。plan 內容請把案件與個人資料遮掉。
3. 錯誤訊息的整段輸出（同樣遮掉上述資訊）。

**不要貼 `LAWPJ_API_KEY`**，任何地方都一樣。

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

1. 把要做的事寫成 plan JSON 檔（UTF-8）。**中文與換行請走檔案**，不要塞命令列，以免編碼與跳脫出問題。
2. 不加 `--apply` 先預覽。
3. 內容正確再加 `--apply`。

**PowerShell 一律用檔案傳 plan**（`--plan <檔案路徑>`）。用管線傳給 `--plan -` 時，Windows PowerShell 會在 pj-axi 收到前把中文換成問號；疑似發生時 pj-axi 回 `invalid_input`，但這個檢查抓不到所有情況（例如整份 plan 只有零星的單一中文字）。

要在 PowerShell 把 pj-axi 的輸出接到變數或管線（`$r = pj-axi …`、`pj-axi … | Select-String …`），先執行下面這行，否則中文是亂碼（只影響目前的視窗）：

```
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
```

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
| 不知道哪裡沒設好 | 跑 `pj-axi doctor`，照 `fail` 那幾列的 `fix` 處理 |
| `node_too_old` | 從原始碼安裝的才會出現：Node.js 低於 23.6，升級後重開終端機 |
| `ERR_PNPM_GLOBAL_BIN_DIR_NOT_IN_PATH` | 還沒做「從原始碼安裝」步驟 1 的 `pnpm setup`。執行它、重開終端機，再重跑該節的步驟 3 |
| 找不到 `pj-axi` 指令 | 終端機是在安裝前開的，重開一個。仍找不到：執行檔確認資料夾有加進 PATH（「下載執行檔」步驟 4）；原始碼安裝確認全域安裝有成功 |
| Windows 或防毒擋下 `pj-axi.exe`，或執行後沒有任何輸出 | 執行檔沒有簽章。先照「下載執行檔」步驟 3 解除封鎖；仍被擋就開 issue 回報，不要自行關掉防毒 |
| `no_api_key` | `LAWPJ_API_KEY` 沒設，或設完沒重開終端機 |
| `unauthorized` | API key 錯誤，或該帳號沒有 REST API 權限；到「我的帳戶」重新確認 |
| `code: network`（逾時、連線被拒、找不到網域） | 訊息後半是實際原因。確認在公司內網或 VPN，並檢查 `LAWPJ_BASE_URL`；伺服器只是慢就調大 `LAWPJ_TIMEOUT_MS` |
| `結果不明，可能已寫入` | 寫入送出後才斷線或逾時。**不要直接重跑**（issue 刪不掉，工時會重複登）：先照 `help[]` 的指令查，確認沒寫進去才重送那幾筆 |
| `PUT 成功但讀回失敗` | 已經寫進去、只是沒核對到；先看該 issue，不要直接重送 |
| 回應是 HTML 頁面 | 可能被公司代理或登入頁攔下；檢查網路與 `LAWPJ_BASE_URL` |
| 寫入的中文變問號或亂碼 | 把 plan 寫成 UTF-8 檔案後用 `--plan <檔案路徑>` 傳入，不要用管線，也不要直接在命令列帶中文 |
| `--plan -` 回 `invalid_input`「變成問號或亂碼」 | 傳入途中文字已經壞掉（常見於 Windows PowerShell 管線）；改用 UTF-8 檔案。內容本來就是純英文又有 `??` 時，同樣改用檔案 |
| PowerShell 把輸出接到變數或管線後中文是亂碼 | 先執行 `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8` |
| `ok: false` 與 `notApplied` | 伺服器沒接受某些欄位（多半是 workflow 不允許的狀態）；先用 `ref statuses --issue <id>` 查可轉狀態 |
| 某端點回 401／403／404 | 見 [docs/api-notes.md](docs/api-notes.md)，記錄了一般使用者權限下哪些端點可用 |

## 搭配 AI 代理（Claude Code skill）

`skill/` 是給 Claude Code 用的 skill（`/inforce:pj-axi`）：代理依你的一句話判斷要查規格、查工時、建立或更新 issue，並遵守預覽 → 確認 → apply 的流程。

**用執行檔安裝的人**：從同一版 Release 下載 `pj-axi-skill.zip`，解壓到個人的 Claude Code skills 目錄（PowerShell），然後重開 Claude Code：

```
Expand-Archive -Force "$HOME\Downloads\pj-axi-skill.zip" -DestinationPath "$HOME\.claude\skills"
```

更新時下載新版再執行同一行。有公司的 `inforce` plugin 時，把 `-DestinationPath` 換成該 plugin 的 skills 目錄。原本用下面的連結方式裝過的，先在檔案總管刪掉 `pj-axi` 這個連結，否則解壓會寫進原本的 clone。

**從原始碼安裝的人**：二選一，都是把本 repo 的 `skill/` 目錄用 junction 連結成名為 `pj-axi` 的目錄，然後重開 Claude Code 生效。`<clone 的絕對路徑>` 換成你 clone 的資料夾（PowerShell，不需要系統管理員權限）：

**A. 沒有公司的 `inforce` plugin**：連結到個人的 Claude Code skills 目錄 `~/.claude/skills/`（Windows 是 `%USERPROFILE%\.claude\skills\`）。依 [Claude Code 的 skills 文件](https://code.claude.com/docs/en/skills)，個人 skill 放在 `~/.claude/skills/<skill-name>/SKILL.md`，目錄名稱要與 skill 的名稱相同。

```
New-Item -ItemType Directory -Force -Path "$HOME\.claude\skills" | Out-Null
New-Item -ItemType Junction -Path "$HOME\.claude\skills\pj-axi" -Target "<clone 的絕對路徑>\skill"
```

**B. 有公司的 `inforce` plugin**：連結到該 plugin 的 skills 目錄下，照 plugin 的安裝說明找到那個目錄：

```
New-Item -ItemType Junction -Path "<inforce plugin 的 skills 目錄>\pj-axi" -Target "<clone 的絕對路徑>\skill"
```

裝好後在 Claude Code 輸入 `/pj-axi`（B 是 `/inforce:pj-axi`）。如果 `~/.claude/skills` 是剛建立的、Claude Code 已經開著，要重開 Claude Code 才會看到。

skill 內提到的 `/inforce:debug`、`/inforce:release` 與公司知識庫 `conventions.md` 只在有安裝 `inforce` plugin 時才有，沒有的話 skill 會略過那一段。

沒有 skill 也能單獨使用 CLI。

## 被其他專案引用

公司內部專案 SlimeKit 以 `link:../pj-axi` 直接引用本 repo 的 `src/core/`（TypeScript 原始碼，不經 build），所以兩個 repo 需放在同一層目錄（對外使用者可忽略這段）。

因此 core（`src/core/`）**不可依賴 Node 或 DOM**，`tsconfig.json` 以 `types: []` 守住；CLI 專屬程式放在 `src/cli/`。

## 開發

開發者與 AI 代理請先看 [AGENTS.md](AGENTS.md)：檢查門檻（`pnpm test`、`pnpm typecheck`，PR 必須通過才能合併）、開發規則與發版步驟都寫在那裡。

## 文件

- [CONTEXT.md](CONTEXT.md)：領域詞彙表
- [docs/adr/0001-shared-core-and-axi-cli.md](docs/adr/0001-shared-core-and-axi-cli.md)：架構決策
- [docs/api-notes.md](docs/api-notes.md)：LawPJ API 實測筆記（寫入行為、可讀／不可讀端點、甘特的坑）
