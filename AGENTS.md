# AGENTS.md

pj-axi 的開發規則。使用者說明見 [README.md](README.md)，名詞見 [CONTEXT.md](CONTEXT.md)。

## 檢查門檻

每個 PR 與 `main` 的每次推送，GitHub Actions（`.github/workflows/ci.yml`）都會在 Windows 與 Ubuntu 上、以符合 `engines` 下限的 Node.js LTS 與最新版 Node.js 跑下列兩項；沒通過就不能合併到 `main`。

```
pnpm install --frozen-lockfile
pnpm test         # vitest
pnpm typecheck    # core（無 node/DOM）＋ cli 兩份 tsconfig
```

提交前請在本機先跑一次 `pnpm test` 與 `pnpm typecheck`。

`.github/workflows/release.yml` 在每個 PR 另外打包一次執行檔，並跑 `test/exe.e2e.test.ts`（沒給 `PJ_AXI_EXE` 時這個檔會略過）。本機要跑它，需要 Windows 與 Node.js 25.5 以上：

```
pnpm build:exe
PJ_AXI_EXE=dist/pj-axi.exe pnpm vitest run test/exe.e2e.test.ts   # bash 語法
```

## 開發規則

- **改 CLI 行為（新指令、旗標、工作流程）時，同一個 commit 一起改 `skill/`**。skill 只寫 CLI 管不到的工作規則，用法以 `pj-axi <指令> --help` 為準，不要抄進 skill。
- **core（`src/core/`）不可依賴 Node 或 DOM**：`tsconfig.json` 以 `types: []` 守住；CLI 專屬程式放在 `src/cli/`。
- **改 core 的 export 名稱或型別形狀前**，先查下游（如與本 repo 同層的 SlimeKit）實際用了哪些：`grep -rn "@inforce/pj-axi" <下游 repo>/src`。新增 export 不受影響。改 core 的行為時（多打或少打請求、改寫入內容、改 ok 或錯誤訊息的意思），合併前跑一次 SlimeKit 的 LawPJ 相關測試，並讓它的 ../pj-axi 指向這次的分支；沒有 SlimeKit 可跑時，在 PR 寫明沒有跑。
  - 做法：用 SlimeKit 的暫存工作副本（不動主 checkout），在它的上一層先建名為 `pj-axi` 的 junction 指向本分支（寫法見 SlimeKit 的 AGENTS.md，junction 要先建，再 `pnpm install --frozen-lockfile`），然後跑 `pnpm exec vitest run src/app/lawpj src/app/__tests__/acp-planner-tools src/app/__tests__/acp-draft-tools src/app/__tests__/planner-write-guard src/pages/__tests__/Lawpj src/pages/lawpj-board`。用完移除 junction（只移除連結本身，不刪到它指向的內容）與暫存副本。
- SlimeKit 以 `link:../pj-axi` 直接引用 `src/core/`（TypeScript 原始碼，不經 build），所以兩個 repo 需放在同一層目錄。
- 只能用可剝除的 TypeScript 語法（`erasableSyntaxOnly`：不用 enum、namespace、參數屬性），相對 import 一律帶 `.ts`。
- TypeScript 版本與 SlimeKit 對齊（~5.8），core 會被 SlimeKit 的 tsc 當成自家原始碼檢查。

## 發版

1. 改 `package.json` 的 `version`，在 `CHANGELOG.md` 加上 `## v<版號>（日期）` 段落，commit 並併回 `main`。
2. 在該 commit 打 tag 並推上去：`git tag -a v<版號> -m "v<版號>"`、`git push origin v<版號>`。
3. 標籤會觸發 `release.yml`：打包後建立 Release，說明取自 `CHANGELOG.md` 的該版段落，附上 `pj-axi.exe` 與 `pj-axi-skill.zip`。到 Actions 確認成功、Release 頁面有兩個附件；不用手動 `gh release create`。

## 專案結構

```
src/core/    共用核心（無 node/DOM 依賴）：API client、planner、gantt、worklog…
bin/         `pj-axi` 指令的入口（純 JavaScript，先檢查 Node 版本）
src/cli/     CLI：指令定義（commands/）、輸出（output.ts）、入口（main.ts）
scripts/     打包單一執行檔（build-exe.mjs，入口是 src/cli/exe.ts）
skill/       Claude Code skill
test/        vitest
docs/        ADR 與 API 實測筆記
```
