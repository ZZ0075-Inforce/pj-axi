// 打包出的 pj-axi.exe。需求出處：同事只下載這一個檔，電腦沒有 Node.js 也能用，--version 顯示發版的版號。
// 要先打包，所以只在給了 PJ_AXI_EXE（執行檔路徑）時跑：pnpm build:exe 後執行
// PJ_AXI_EXE=dist/pj-axi.exe pnpm vitest run test/exe.e2e.test.ts

import { execFile, execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const source = process.env.PJ_AXI_EXE;
const root = fileURLToPath(new URL("..", import.meta.url));

const routes: Record<string, unknown> = {
  "/users/current.json": { user: { id: 90003, login: "demo-user", firstname: "示範", lastname: "使用者" } },
  "/issues.json": {
    issues: [{ id: 214808, subject: "打包檢查", project: { id: 7, name: "範例專案" }, tracker: { id: 5, name: "任務" } }],
    total_count: 1,
  },
  "/time_entries.json": { time_entries: [], total_count: 0 },
  "/enumerations/time_entry_activities.json": { time_entry_activities: [{ id: 9, name: "開發" }] },
};

describe.skipIf(!source)("pj-axi.exe", () => {
  let server: Server;
  let dir: string;
  let exe: string;
  let env: NodeJS.ProcessEnv;
  const requests: string[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      const path = new URL(req.url ?? "/", "http://localhost").pathname;
      requests.push(`${req.method} ${path}`);
      const body = routes[path];
      res.writeHead(body ? 200 : 404, { "content-type": "application/json" });
      res.end(body ? JSON.stringify(body) : "");
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));

    // 搬到 repo 外面，讀不到任何原始碼或 package.json，和同事下載後一樣
    dir = mkdtempSync(join(tmpdir(), "pj-axi-exe-"));
    exe = join(dir, "pj-axi.exe");
    copyFileSync(resolve(root, source!), exe);
    const system = process.env.SystemRoot!;
    env = {
      SystemRoot: system,
      PATH: join(system, "System32"),
      TEMP: dir,
      USERPROFILE: dir,
      LAWPJ_API_KEY: "0".repeat(40),
      LAWPJ_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    };
  });

  afterAll(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  const run = (...args: string[]) =>
    new Promise<{ code: number; out: string }>((done) => {
      execFile(exe, args, { cwd: dir, env, encoding: "utf8" }, (error, stdout, stderr) => {
        done({ code: error ? Number(error.code) : 0, out: stdout + stderr });
      });
    });

  it("執行環境的 PATH 上沒有 Node.js", () => {
    // 這份環境沒有 PATHEXT，不寫副檔名的話 where 一律找不到
    expect(() => execFileSync("where.exe", ["node.exe"], { env, stdio: "ignore" })).toThrow();
  });

  it("--version 顯示打包時的版號與 commit", async () => {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string };
    const head = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
    const { code, out } = await run("--version");
    expect(code).toBe(0);
    expect(out).toContain(`version: ${pkg.version}`);
    // TOON 會替全是數字的短碼加引號
    expect(out).toMatch(new RegExp(`^commit: "?${head}"?$`, "m"));
  });

  // 需求出處：裝完 skill 看得出是哪一版
  it("同時打包的 skill 壓縮檔寫著同一個版號與 commit", () => {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string };
    const head = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
    const zip = join(dirname(resolve(root, source!)), "pj-axi-skill.zip");
    const text = execFileSync(join(process.env.SystemRoot!, "System32", "tar.exe"), ["-xOf", zip, "pj-axi/VERSION"], { encoding: "utf8" });
    expect(text).toBe(`pj-axi skill v${pkg.version} (${head})\n`);
  });

  it("doctor 全部 ok，Node 版本標示為執行檔內含", async () => {
    const { code, out } = await run("doctor");
    expect(out).toMatch(/^ {2}node,ok,\d+\.\d+\.\d+（執行檔內含）,/m);
    expect(out).toContain("ok: true");
    expect(code).toBe(0);
  });

  it("首頁顯示身分", async () => {
    const { code, out } = await run();
    expect(out).toContain("(id 90003)");
    expect(code).toBe(0);
  });

  it("登工時預覽讀得到中文 plan，不送出任何寫入", async () => {
    const plan = join(dir, "entries.json");
    writeFileSync(plan, JSON.stringify({ entries: [{ issue_id: 214808, hours: 1.5, activity_id: 9, comments: "單元測試", spent_on: "2026-12-23" }] }));
    const { code, out } = await run("time", "create", "--plan", plan);
    expect(out).toContain("mode: preview");
    expect(out).toContain("打包檢查");
    expect(out).toContain("單元測試");
    expect(code).toBe(0);
    expect(requests.filter((r) => !r.startsWith("GET "))).toEqual([]);
  });
});
