// pj-axi doctor 與 bin 入口。需求出處：新同事跑一個指令就知道哪一步沒設好、貼輸出就能回報，
// 任何輸出都不含金鑰，Node 太舊時看到中文說明。

import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { main } from "../src/cli/main.ts";
import type { FetchLike } from "../src/core/index.ts";
import { fakeFetch, type Route } from "./fake-fetch.ts";

// doctor 每次都啟動 git 查 commit，機器忙時會超過測試逾時；這裡不驗 commit（bin 入口的測試另起行程驗）
vi.mock("../src/cli/version.ts", async (original) => ({
  ...(await original<typeof import("../src/cli/version.ts")>()),
  commit: () => undefined,
}));

const KEY = "0123456789abcdef0123456789abcdef01234567";

const me: Route = { body: { user: { id: 90003, login: "demo-user", firstname: "示範", lastname: "使用者" } } };

const refused: FetchLike = async () => {
  throw new TypeError("fetch failed", {
    cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:9"), { code: "ECONNREFUSED" }),
  });
};

async function doctor(env: { key?: string; url?: string; timeout?: string }, fetch: FetchLike) {
  vi.stubEnv("LAWPJ_API_KEY", env.key);
  vi.stubEnv("LAWPJ_BASE_URL", env.url);
  vi.stubEnv("LAWPJ_TIMEOUT_MS", env.timeout);
  vi.stubGlobal("fetch", fetch);
  let out = "";
  const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
    out += String(chunk);
    return true;
  });
  const code = await main(["doctor"]);
  spy.mockRestore();
  return { code, out };
}

/** 表格裡某一項檢查的那一列：`item,status,detail,fix`。 */
const item = (out: string, name: string) => out.split("\n").find((l) => l.startsWith(`  ${name},`)) ?? "";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  process.exitCode = undefined;
});

describe("doctor", () => {
  it("全部正常：每項 ok、顯示身分、exit 0", async () => {
    const { fetch, calls } = fakeFetch({ "GET /users/current.json": me });
    const { code, out } = await doctor({ key: KEY }, fetch);
    expect(code).toBe(0);
    expect(out).toContain("ok: true");
    expect(out).not.toContain(",fail,");
    expect(out).toContain("checks[6]{item,status,detail,fix}:");
    expect(item(out, "auth")).toContain("demo-user (id 90003)");
    expect(item(out, "url")).toContain("https://lawpj.lawbroker.com.tw（預設）");
    expect(calls).toHaveLength(1);
    expect(out).not.toContain(KEY);
  });

  it("沒有金鑰：api_key 與 auth fail，仍檢查連線", async () => {
    const { fetch, calls } = fakeFetch({ "GET /users/current.json": { status: 401 } });
    const { code, out } = await doctor({}, fetch);
    expect(code).toBe(1);
    expect(item(out, "api_key")).toContain(",fail,");
    expect(item(out, "api_key")).toContain("未設定 LAWPJ_API_KEY");
    expect(item(out, "connect")).toContain(",ok,");
    expect(item(out, "auth")).toContain("沒有金鑰，沒驗");
    expect(calls).toHaveLength(1);
  });

  it("金鑰錯：連得上但 auth fail，輸出不含金鑰", async () => {
    // 伺服器把收到的金鑰回吐在錯誤內容裡
    const { fetch } = fakeFetch({ "GET /users/current.json": { status: 401, text: `invalid key ${KEY}` } });
    const { code, out } = await doctor({ key: KEY }, fetch);
    expect(code).toBe(1);
    expect(item(out, "api_key")).toContain(",ok,");
    expect(item(out, "connect")).toContain(",ok,");
    expect(item(out, "auth")).toContain(",fail,");
    expect(item(out, "auth")).toContain("invalid key ***");
    expect(out).not.toContain(KEY);
  });

  it("連不上：connect fail 附原因與處理方式，其他項目照跑", async () => {
    const { code, out } = await doctor({ key: KEY }, refused);
    expect(code).toBe(1);
    expect(item(out, "connect")).toContain(",fail,");
    expect(item(out, "connect")).toContain("連線被拒");
    expect(item(out, "connect")).toContain("確認在公司內網或 VPN");
    expect(item(out, "auth")).toContain("沒驗到金鑰");
    expect(item(out, "node")).toContain(",ok,");
    expect(item(out, "api_key")).toContain(",ok,");
    expect(out).not.toContain(KEY);
  });

  it("伺服器回的是別的頁面時算連不上，不報成金鑰錯", async () => {
    const { fetch } = fakeFetch({ "GET /users/current.json": { text: "<!DOCTYPE html><html></html>" } });
    const { out } = await doctor({ key: KEY }, fetch);
    expect(item(out, "connect")).toContain(",fail,");
    expect(item(out, "connect")).toContain("可能是公司代理或登入頁");
  });

  it("金鑰長度不對：指出長度，不印出內容", async () => {
    const short = KEY.slice(0, 39);
    const { fetch } = fakeFetch({ "GET /users/current.json": { status: 401, text: short } });
    const { out } = await doctor({ key: short }, fetch);
    expect(item(out, "api_key")).toContain("長度是 39（應為 40）");
    expect(out).not.toContain(short);
  });

  it.each([
    ["http://lawpj.example", "http://lawpj.example（注意：不是 https，金鑰會以明文送到這裡）"],
    ["https://lawpj.example/", "https://lawpj.example（注意：不是預設網址，金鑰會送到這裡）"],
    ["https://someone:secret@lawpj.example", "LAWPJ_BASE_URL 夾帶帳號或密碼"],
  ])("網址 %s 會提醒金鑰送到哪裡", async (url, shown) => {
    const { out } = await doctor({ key: KEY, url }, fakeFetch({ "GET /users/current.json": me }).fetch);
    expect(item(out, "url")).toContain(shown);
    expect(out).not.toContain("secret");
  });

  it("金鑰貼錯到網址變數也不印出", async () => {
    const { out } = await doctor({ key: KEY, url: KEY }, refused);
    expect(item(out, "url")).toContain("不是有效的網址");
    expect(out).not.toContain(KEY);
  });

  it("金鑰貼錯到逾時變數：指出逾時設定錯、不印出，仍驗完連線", async () => {
    const { fetch } = fakeFetch({ "GET /users/current.json": me });
    const { code, out } = await doctor({ key: KEY, timeout: KEY }, fetch);
    expect(code).toBe(1);
    expect(item(out, "timeout")).toContain("LAWPJ_TIMEOUT_MS");
    expect(item(out, "auth")).toContain(",ok,");
    expect(out).not.toContain(KEY);
  });
});

const root = fileURLToPath(new URL("..", import.meta.url));
const bin = fileURLToPath(new URL("../bin/pj-axi.js", import.meta.url));
const head = () => execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8" }).trim();

describe("bin 入口", () => {
  it("版本夠新就照常執行，--version 帶 commit", () => {
    const run = spawnSync(process.execPath, [bin, "--version"], { encoding: "utf8" });
    expect(run.status).toBe(0);
    // TOON 會替全是數字的短碼加引號
    expect(run.stdout).toMatch(new RegExp(`^commit: "?${head()}"?$`, "m"));
  });

  it("Node 低於 23.6 時用中文說明要升級", () => {
    const fake = "data:text/javascript,Object.defineProperty(process.versions,'node',{value:'20.11.1'})";
    const run = spawnSync(process.execPath, ["--import", fake, bin, "--version"], { encoding: "utf8" });
    expect(run.status).toBe(1);
    expect(run.stdout).toContain("code: node_too_old");
    expect(run.stdout).toContain("目前 20.11.1），pj-axi 需要 23.6 以上");
  });
});
