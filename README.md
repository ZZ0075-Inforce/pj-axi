# pj-axi

LawPJ（公司的 Easy Redmine，`lawpj.lawbroker.com.tw`）的命令列工具，主要給 AI 代理（Claude Code）用，人也能直接下指令。

可以做的事：查 issue／需求單正本／附件、查個人工時並登工時、依大綱批次建 issue、改 issue（狀態、指派、日期、概述、上傳截圖）、整張需求單做完一次改「已解決」、查甘特並調整排程。

**安全預設**：所有會寫入的指令預設只**預覽**，加 `--apply` 才真的送出。LawPJ 的 issue 建了刪不掉、討論送出後收不回，請先看預覽。

名詞：**需求單＝專案＝pj**（`ITX###-###`）；**issue**＝需求單底下 6 位數 id 的子任務。完整詞彙見 [CONTEXT.md](CONTEXT.md)。

## 安裝

需要 node ≥ 23.6 與 pnpm。

```
git clone https://github.com/ZZ0075-Inforce/pj-axi.git D:\lawFile\sideProject\pj-axi
cd D:\lawFile\sideProject\pj-axi
pnpm install
pnpm add -g link:D:/lawFile/sideProject/pj-axi   # 把 pj-axi 放上 PATH
```

### 設定個人 API key

LawPJ 網頁 →「我的帳號」→ API 存取金鑰（40 字元），然後：

```
setx LAWPJ_API_KEY "<你的 API key>"
```

**設完要重開終端機**。key 是個人的，不要貼給別人或 commit。

### 驗證

```
pj-axi
```

會顯示你是誰、未結案數、今天已登工時。出現 `no_api_key`／`unauthorized` 就是 key 沒設好。

## 使用方式

`pj-axi --help` 列全部指令；`pj-axi <指令> --help` 看單一指令的用法與 plan 格式。輸出是 [TOON](https://axi.md/)（像 YAML＋表格），尾端 `help[]` 會建議下一步；錯誤也寫在 stdout 的 `error:` 區塊（含 `hint`）。

### 常用範例

```
pj-axi issue list                         # 指派給我、未結案的 issue
pj-axi issue get 214808                   # 看單張 issue（摘要＋描述）
pj-axi issue search 關鍵字                # 全站搜尋 issue
pj-axi project resolve ITG026-040         # 需求單號 → project_id
pj-axi project docs ITG026-040            # 需求單正本（受理檔／SRS／SA）
pj-axi time touched                       # 今天我動過的 issue（登工時用）
pj-axi time list                          # 我今天已登的工時
pj-axi hours ITG026-040                   # 我在這張需求單花了多少工時
pj-axi gantt get                          # 我未來 10 個工作日的甘特分配
pj-axi ref statuses --issue 214808        # 這張 issue 現在能轉的狀態
```

### 寫入類指令（plan＋預覽／apply）

`issue create`、`issue update`、`issue resolve`、`upload`、`time create`、`time delete`、`gantt set` 都是同一套流程：

1. 把要改的內容寫成 plan JSON 檔（中文與換行**一律走檔案**，不要塞命令列）。
2. 不加 `--apply` 先預覽，確認內容。
3. 確認無誤再加 `--apply`；送出後會讀回比對，沒生效的欄位會列在 `notApplied`、`ok: false`。

```
pj-axi issue update --plan plan.json            # 預覽
pj-axi issue update --plan plan.json --apply    # 送出
```

注意：

- 狀態轉換受 workflow 限制，不允許的狀態會在預覽就被擋（先 `ref statuses --issue <id>` 查）。
- 寫進 issue 內容預設用「概述補充段」附加在最下方，不會蓋掉原文。
- issue 建出來刪不掉，只能改成已關閉類狀態。
- Git Bash 下 `api get` 的 path 別加開頭的 `/`（會被改寫成 `C:/Program Files/Git/...`）。

## AI 代理 skill（Claude Code）

`skill/` 是 Claude Code 的 `/inforce:pj-axi` skill，讓代理依使用者一句話判斷要查規格、查工時、建立或更新 issue，並遵守預覽→確認→apply 的流程。以 junction 掛進 skills repo 的 inforce plugin（該路徑在 skills repo 已列入 `.gitignore`），重開 session 生效：

```
New-Item -ItemType Junction -Path D:\lawFile\sideProject\skills\inforce\skills\pj-axi -Target D:\lawFile\sideProject\pj-axi\skill
```

## 被其他專案引用

SlimeKit 以 `link:../pj-axi` 直接 import `src/core/` 的 TS 原始碼（目錄放置方式見 SlimeKit 的 README）。所以 core **不准依賴 node 或 DOM**（`tsconfig.json` 以 `types: []` 守住）。

## 開發

```
pnpm test        # vitest
pnpm typecheck   # core（無 node/DOM）＋ cli 兩份 tsconfig
```

- **改 core 的 export 名稱或型別形狀前**，先查 SlimeKit 實際用了哪些：`grep -rn "@inforce/pj-axi" ../SlimeKit/src`。新增 export 不受影響。
- **改 CLI 行為（新指令、旗標、工作流程）時，同一個 commit 一起改 `skill/`**。skill 只寫 CLI 管不到的工作規則，用法以 `pj-axi <指令> --help` 為準，不要抄進 skill。
- 只能用可剝除的 TS 語法（`erasableSyntaxOnly`：不用 enum、namespace、參數屬性），相對 import 一律帶 `.ts`。零 build。
- TypeScript 版本與 SlimeKit 對齊（~5.8）——core 會被 SlimeKit 的 tsc 當成自家原始碼檢查。

## 文件

- [CONTEXT.md](CONTEXT.md)：領域詞彙表
- [docs/adr/0001-shared-core-and-axi-cli.md](docs/adr/0001-shared-core-and-axi-cli.md)：架構決策
- [docs/api-notes.md](docs/api-notes.md)：LawPJ API 實測筆記（寫入行為、可讀／不可讀端點、甘特的坑）
