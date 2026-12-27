# 0001：LawPJ 邏輯收斂成一份共用核心＋AXI 風格 CLI

狀態：已採納（2026-09-23）。背景與整體分工見 SlimeKit 的 `docs/adr/0051-inforce-lawpj-integration.md`。

## 背景

LawPJ 的 API 有一串「不知道就會錯」的坑，散在兩個 Claude Code skill（`/inforce:pj-query`、
`/inforce:pj-write`）的說明文字與兩支 Python 腳本裡，而且兩支腳本各用一套方法把需求單號換成
project_id。AI 每次照說明手刻 curl，就有機會重犯。SlimeKit（桌面 app）也要用同一套邏輯。

## 決策

1. **一份 TypeScript 核心（`src/core/`），兩個消費者**：CLI（`src/cli/`，給 AI 用）與 SlimeKit
   （以 `link:../pj-axi` 直接 import 原始碼）。核心是純函式＋注入的 `FetchLike`，**不依賴 node 也不依賴
   DOM**（`tsconfig.json` 只編 core 且 `types: []` 來守住）；CLI 另用 `tsconfig.cli.json`。
2. **兩邊都零 build**：node ≥ 23.6 原生剝除型別，`bin` 直接指向 `src/cli/main.ts`；SlimeKit 由
   自己的 vite／tsc 編。代價：只能用可剝除的語法（`erasableSyntaxOnly`：不用 enum、namespace、
   參數屬性），相對 import 一律帶 `.ts` 副檔名。TypeScript 版本與 SlimeKit 對齊（~5.8），
   因為 core 會被 SlimeKit 的 tsc 當成自家原始碼、在它那組 strict 旗標下檢查。
3. **CLI 遵循 [axi.md](https://axi.md/) 十原則**：TOON 輸出（官方 `@toon-format/toon`）、預設少欄位＋
   `--fields`、長文字截斷附提示與 `--full`、附 `totalCount`、查無時明確說 0 筆、錯誤結構化寫
   **stdout**（exit 1；未知旗標 exit 2）、絕不互動、無參數時直接給內容（我是誰、未結案數、今天已登）、
   輸出尾附 `help[]` 下一步、每個子命令有 `--help`。
4. **寫入預設只 preview，`--apply` 才寫**：取代 skill 裡「先跑 preview 腳本、再跑 create 腳本」
   的兩段式流程——同一個指令、同一份輸入，差一個旗標。寫入在 LawPJ 大多不可逆（issue 刪不掉、
   討論收不回），所以預設值必須是安全的那一邊。
5. **需求單號 → project_id 只走 `/search.json?scope=projects`**，標題去掉「專案: 」前綴後以
   `contains` 比對；多筆相符時回清單讓呼叫端挑、不猜。舊 `redmine_issue_tree.py` 的
   `projects.csv` 路線不沿用：它的第二層 fallback 只比對「-」之前的代碼（如 `ITG025`），
   會誤配同年同類的任何一張單。
6. **金鑰只讀環境變數 `LAWPJ_API_KEY`**，一律走 `X-Redmine-API-Key` header（不放 URL，
   免得出現在錯誤訊息或紀錄裡）。
7. **工作規則留在 skill，不進 CLI**：例如「臭蟲修完改『已修正』並轉回開立人、任務只轉回」
   是團隊慣例，CLI 只提供能力（改狀態、改指派），怎麼用由 skill 說明。

## 後記（2026-12-28）

v0.3.0 已有以下變化：

1. `bin` 改由 `bin/pj-axi.js` 先檢查 Node.js 版本，再載入 CLI 原始碼。
2. 另有 `scripts/build-exe.mjs` 可打包免安裝 Node.js 的 `pj-axi.exe`；從原始碼執行仍是零 build。
3. 需求單搜尋中，伺服器會忽略 `scope=projects`，程式另送 `projects=1` 並依 `type` 過濾（`src/core/issues.ts`）；專案名稱必須以代號開頭才採用（`src/core/projects.ts`）。
