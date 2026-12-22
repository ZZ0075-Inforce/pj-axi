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

## 開發規則

- **改 CLI 行為（新指令、旗標、工作流程）時，同一個 commit 一起改 `skill/`**。skill 只寫 CLI 管不到的工作規則，用法以 `pj-axi <指令> --help` 為準，不要抄進 skill。
- **core（`src/core/`）不可依賴 Node 或 DOM**：`tsconfig.json` 以 `types: []` 守住；CLI 專屬程式放在 `src/cli/`。
- **改 core 的 export 名稱或型別形狀前**，先查下游（如與本 repo 同層的 SlimeKit）實際用了哪些：`grep -rn "@inforce/pj-axi" <下游 repo>/src`。新增 export 不受影響。
- SlimeKit 以 `link:../pj-axi` 直接引用 `src/core/`（TypeScript 原始碼，不經 build），所以兩個 repo 需放在同一層目錄。
- 只能用可剝除的 TypeScript 語法（`erasableSyntaxOnly`：不用 enum、namespace、參數屬性），相對 import 一律帶 `.ts`。
- TypeScript 版本與 SlimeKit 對齊（~5.8），core 會被 SlimeKit 的 tsc 當成自家原始碼檢查。

## 發版

1. 改 `package.json` 的 `version`，commit 並併回 `main`。
2. 在該 commit 打 tag 並推上去：`git tag -a v<版號> -m "v<版號>"`、`git push origin v<版號>`。
3. 建 Release（只附說明、不附執行檔）：`gh release create v<版號> --title v<版號> --notes-file <說明檔>`。

## 專案結構

```
src/core/    共用核心（無 node/DOM 依賴）：API client、planner、gantt、worklog…
bin/         `pj-axi` 指令的入口（純 JavaScript，先檢查 Node 版本）
src/cli/     CLI：指令定義（commands/）、輸出（output.ts）、入口（main.ts）
skill/       Claude Code skill
test/        vitest
docs/        ADR 與 API 實測筆記
```
