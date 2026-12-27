// 打包給同事的兩個檔：dist/pj-axi.exe（內含 Node.js）與 dist/pj-axi-skill.zip。
// 只在 Windows 上打包：執行檔內嵌的就是跑這支腳本的 node.exe。

import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { rolldown } from "rolldown";

const [major, minor] = process.versions.node.split(".").map(Number);
if (process.platform !== "win32" || major < 25 || (major === 25 && minor < 5)) {
  console.error(`打包需要 Windows 與 Node.js 25.5 以上（--build-sea），目前是 ${process.platform}、${process.versions.node}`);
  process.exit(1);
}

const root = fileURLToPath(new URL("..", import.meta.url));
const dist = join(root, "dist");
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8" }).trim();

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist);

const bundle = await rolldown({
  cwd: root,
  input: "src/cli/exe.ts",
  platform: "node",
  transform: {
    define: {
      PJ_AXI_BUILD: JSON.stringify({ version, commit }),
      // CommonJS 沒有 import.meta.url；用到它的地方在執行檔裡都走不到
      "import.meta.url": "undefined",
    },
  },
});
await bundle.write({ file: join(dist, "pj-axi.cjs"), format: "cjs" });
await bundle.close();

const exe = join(dist, "pj-axi.exe");
writeFileSync(
  join(dist, "sea-config.json"),
  JSON.stringify({
    main: join(dist, "pj-axi.cjs"),
    output: exe,
    disableExperimentalSEAWarning: true,
    useCodeCache: true,
  }),
);
execFileSync(process.execPath, ["--build-sea", join(dist, "sea-config.json")], { stdio: "inherit" });

// 壓縮檔裡是 pj-axi/ 目錄：目錄名要與 skill 名稱相同，解壓到 skills 目錄就能用
cpSync(join(root, "skill"), join(dist, "skill", "pj-axi"), { recursive: true });
// README 第 7 步裝完會印這一行。只用 ASCII：Windows PowerShell 5.1 的 Get-Content 讀沒有 BOM 的中文是亂碼
writeFileSync(join(dist, "skill", "pj-axi", "VERSION"), `pj-axi skill v${version} (${commit})\n`);
// 指名 Windows 內建的 bsdtar（能寫 zip）；PATH 上可能先找到 Git 的 GNU tar
execFileSync(join(process.env.SystemRoot, "System32", "tar.exe"), ["-a", "-cf", join(dist, "pj-axi-skill.zip"), "-C", join(dist, "skill"), "pj-axi"], { stdio: "inherit" });

console.log(`pj-axi ${version} (${commit})：${exe}，${(statSync(exe).size / 1024 / 1024).toFixed(1)} MB`);
