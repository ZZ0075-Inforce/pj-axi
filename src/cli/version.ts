// pj-axi 自己是哪一版、哪個 commit、需要哪版 Node。

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** scripts/build-exe.mjs 打包時代入；直接跑原始碼時沒有這個識別字。 */
declare const PJ_AXI_BUILD: { version: string; commit: string } | undefined;

/** 有值表示正在打包出的執行檔裡：沒有 package.json 與 .git 可讀，Node 由執行檔內含。 */
export const build = typeof PJ_AXI_BUILD === "undefined" ? undefined : PJ_AXI_BUILD;

// 打包後沒有 import.meta.url，所以用到時才組路徑
const root = () => new URL("../../", import.meta.url);

function pkg(): { version: string; engines: { node: string } } {
  return JSON.parse(readFileSync(new URL("package.json", root()), "utf8"));
}

/** 版號以 package.json 為準（git tag v<版號> 與它對齊）。 */
export const version = (): string => build?.version ?? pkg().version;

/** 只有跑原始碼時讀得到；執行檔自帶 Node，沒有版本需求。 */
export const requiredNode = (): string => pkg().engines.node;

/** 執行檔回打包時的 commit；否則是 clone 的 HEAD，不是 clone（或找不到 git）回 undefined。 */
export function commit(): string | undefined {
  if (build) return build.commit;
  // 沒有這個檢查的話，解壓到別的 git repo 裡會報出外層 repo 的 commit
  if (!existsSync(new URL(".git", root()))) return undefined;
  try {
    const out = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: fileURLToPath(root()),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return out.trim();
  } catch {
    return undefined;
  }
}
