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

尚未實測：`issue create`（建了刪不掉，要實測前先問使用者）。
