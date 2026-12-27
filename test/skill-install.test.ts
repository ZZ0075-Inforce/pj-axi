// README「安裝」第 7 步那一行指令，照原文在真的 PowerShell 裡跑，家目錄換成暫存資料夾。
// 需求出處：照 README 更新的人一定裝到剛下載的那一版、不留舊檔、看得出版號，
// 而且不能刪到原始碼安裝者用連結指過去的倉庫內容。

import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));
const windows = process.platform === "win32";

/** README 裡唯一一行把 skill 壓縮檔解到 skills 目錄的指令。 */
function documentedCommand(): string {
  const lines = readFileSync(join(root, "README.md"), "utf8")
    .split(/\r?\n/)
    .filter((l) => l.includes("pj-axi-skill") && l.includes("$HOME\\.claude\\skills"));
  expect(lines).toHaveLength(1);
  return lines[0]!.trim();
}

const has = (shell: string) => windows && spawnSync(shell, ["-NoProfile", "-Command", "exit 0"]).status === 0;

// 每個案例要啟動一到兩次 PowerShell，機器忙的時候一次可以超過預設的 5 秒
describe.each(["powershell", "pwsh"])("README 第 7 步（%s，執行原則 Restricted）", { timeout: 60_000 }, (shell) => {
  let dir: string;
  let home: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pj-axi-skill-"));
    // 中文使用者名稱的家目錄很常見，路徑一路要能用
    home = join(dir, "王小明 home");
    mkdirSync(join(home, "Downloads"), { recursive: true });
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  /** 和 scripts/build-exe.mjs 一樣：壓縮檔裡是 pj-axi/ 目錄。 */
  function download(name: string, when: string, files: Record<string, string>): void {
    const stage = mkdtempSync(join(dir, "stage-"));
    cpSync(join(root, "skill"), join(stage, "pj-axi"), { recursive: true });
    for (const [file, text] of Object.entries(files)) writeFileSync(join(stage, "pj-axi", file), text);
    const zip = join(home, "Downloads", name);
    // tar.exe 只認系統字碼頁：英文版 Windows 開不了含中文的路徑，所以先用英文相對路徑壓好再搬
    execFileSync(join(process.env.SystemRoot!, "System32", "tar.exe"), ["-a", "-cf", "out.zip", "pj-axi"], { cwd: stage });
    renameSync(join(stage, "out.zip"), zip);
    utimesSync(zip, new Date(when), new Date(when));
  }

  const oldZip = () => download("pj-axi-skill.zip", "2026-12-23T00:00:00Z", { VERSION: "v0.2.1", "mode-removed.md": "舊版才有的檔" });
  const newZip = () => download("pj-axi-skill (1).zip", "2026-12-27T00:00:00Z", { VERSION: "v0.3.0" });
  const released = () => [...readdirSync(join(root, "skill")), "VERSION"].sort();

  function run(command: string): { code: number | null; out: string } {
    // $HOME 沒換成功就停：指令會刪目錄，不能落在真的家目錄
    const script = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Set-Variable HOME '${home}' -Force
if ($HOME -ne '${home}') { exit 9 }
try { ${command} } catch { "ERR: $($_.Exception.Message)"; exit 1 }`;
    // 從 pwsh 啟動的行程帶著它的 PSModulePath，Windows PowerShell 照用會載不到內建模組
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toLowerCase() !== "psmodulepath"));
    const r = spawnSync(shell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Restricted", "-Command", script], { env, encoding: "utf8" });
    return { code: r.status, out: r.stdout + r.stderr };
  }

  const skip = !has(shell);

  it.skipIf(skip)("舊 zip 與 (1) 並存時裝到較新的那一個，舊版才有的檔不留，並印出版號", () => {
    const installed = join(home, ".claude", "skills", "pj-axi");
    oldZip();
    expect(run(documentedCommand())).toMatchObject({ code: 0 });

    newZip();
    const { code, out } = run(documentedCommand());

    expect(code).toBe(0);
    expect(readdirSync(installed).sort()).toEqual(released());
    expect(readFileSync(join(installed, "VERSION"), "utf8")).toBe("v0.3.0");
    expect(out).toContain("pj-axi-skill (1).zip");
    expect(out).toContain("v0.3.0");
  });

  it.skipIf(skip)("pj-axi 是連到倉庫的連結時停下來，倉庫的檔案一個沒少、內容沒被蓋掉", () => {
    const repoSkill = join(dir, "clone", "skill");
    cpSync(join(root, "skill"), repoSkill, { recursive: true });
    writeFileSync(join(repoSkill, "SKILL.md"), "倉庫裡正在改的內容");
    const skills = join(home, ".claude", "skills");
    mkdirSync(skills, { recursive: true });
    symlinkSync(repoSkill, join(skills, "pj-axi"), "junction");
    newZip();

    const { code, out } = run(documentedCommand());

    expect(code).toBe(1);
    expect(out).toContain("連結");
    expect(readdirSync(repoSkill).sort()).toEqual(readdirSync(join(root, "skill")).sort());
    expect(readFileSync(join(repoSkill, "SKILL.md"), "utf8")).toBe("倉庫裡正在改的內容");
    expect(lstatSync(join(skills, "pj-axi")).isSymbolicLink()).toBe(true);
  });

  it.skipIf(skip)("skills 目錄換成 plugin 的目錄也能裝與更新", () => {
    const plugin = join(home, "inforce", "skills");
    // README 教的做法：只換 skills 目錄那一個值
    const command = documentedCommand().replace("$HOME\\.claude\\skills", "$HOME\\inforce\\skills");
    oldZip();
    expect(run(command)).toMatchObject({ code: 0 });
    newZip();
    expect(run(command)).toMatchObject({ code: 0 });

    expect(readdirSync(join(plugin, "pj-axi")).sort()).toEqual(released());
    expect(existsSync(join(home, ".claude"))).toBe(false);
  });

  it.skipIf(skip)("下載資料夾沒有壓縮檔時報錯，已裝的那份留著", () => {
    const installed = join(home, ".claude", "skills", "pj-axi");
    mkdirSync(installed, { recursive: true });
    writeFileSync(join(installed, "SKILL.md"), "已裝的版本");

    const { code } = run(documentedCommand());

    expect(code).toBe(1);
    expect(readFileSync(join(installed, "SKILL.md"), "utf8")).toBe("已裝的版本");
  });
});