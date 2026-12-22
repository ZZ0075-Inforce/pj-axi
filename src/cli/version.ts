// pj-axi 自己是哪一版、哪個 commit、需要哪版 Node。

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = new URL("../../", import.meta.url);

function pkg(): { version: string; engines: { node: string } } {
  return JSON.parse(readFileSync(new URL("package.json", ROOT), "utf8"));
}

/** 版號以 package.json 為準（git tag v<版號> 與它對齊）。 */
export const version = (): string => pkg().version;

export const requiredNode = (): string => pkg().engines.node;

/** 從 clone 執行時的 git commit；不是 clone（或找不到 git）回 undefined。 */
export function commit(): string | undefined {
  // 沒有這個檢查的話，解壓到別的 git repo 裡會報出外層 repo 的 commit
  if (!existsSync(new URL(".git", ROOT))) return undefined;
  try {
    const out = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: fileURLToPath(ROOT),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return out.trim();
  } catch {
    return undefined;
  }
}
