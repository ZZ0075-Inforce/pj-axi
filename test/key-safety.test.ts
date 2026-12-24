// 金鑰不送到別的主機、不印進輸出。需求出處：金鑰不送到別的主機、不印進輸出；遮掉的文字不可寫回 LawPJ。
// 伺服器一律是 127.0.0.1 上的假伺服器，金鑰一律是假值。

import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { main } from "../src/cli/main.ts";
import { createClient } from "../src/core/index.ts";
import { fakeFetch } from "./fake-fetch.ts";

// doctor 每次都啟動 git 查 commit，機器忙時會超過測試逾時；這裡不驗 commit（bin 入口的測試另起行程驗）
vi.mock("../src/cli/version.ts", async (original) => ({
  ...(await original<typeof import("../src/cli/version.ts")>()),
  commit: () => undefined,
}));

const KEY = "0123456789abcdef0123456789abcdef01234567";

type Seen = { method: string; path: string; key: string | undefined };
type Answer = { status?: number; headers?: Record<string, string>; body?: string };

const servers: Server[] = [];

async function serve(answer: (method: string, path: string) => Answer): Promise<{ url: string; seen: Seen[] }> {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    seen.push({ method: req.method ?? "", path, key: req.headers["x-redmine-api-key"] as string | undefined });
    const a = answer(req.method ?? "", path);
    res.writeHead(a.status ?? 200, a.headers);
    res.end(a.body ?? "");
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

/** 真的 CLI 路徑：環境變數 → makeCtx → node 的 fetch。 */
async function cli(argv: string[], baseUrl: string) {
  vi.stubEnv("LAWPJ_API_KEY", KEY);
  vi.stubEnv("LAWPJ_BASE_URL", baseUrl);
  vi.stubEnv("LAWPJ_TIMEOUT_MS", undefined);
  let out = "";
  const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
    out += String(chunk);
    return true;
  });
  const code = await main(argv);
  spy.mockRestore();
  return { code, out };
}

const json = (body: unknown): Answer => ({ headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

const attachment = (contentUrl: string) =>
  json({ attachment: { id: 3, filename: "a.txt", filesize: 10, content_url: contentUrl } });

afterEach(async () => {
  vi.unstubAllEnvs();
  process.exitCode = undefined;
  await Promise.all(
    servers.splice(0).map((s) => {
      s.closeAllConnections();
      return new Promise((done) => s.close(done));
    }),
  );
});

describe("轉址", () => {
  it.each([302, 307])("讀取收到 %i：不跟過去，回報被轉到哪裡", async (status) => {
    const other = await serve(() => json({ issue: { id: 1 } }));
    const lawpj = await serve(() => ({ status, headers: { Location: `${other.url}/login?token=abc` } }));
    const { code, out } = await cli(["api", "get", "issues/1.json"], lawpj.url);
    expect(other.seen).toEqual([]);
    expect(code).toBe(1);
    expect(out).toContain(`HTTP ${status} 被轉到 ${other.url}`);
    expect(out).not.toContain("token=abc");
  });

  it("寫入收到 307：內容不重送到別處，回報結果不明", async () => {
    const other = await serve(() => ({ status: 204 }));
    const lawpj = await serve((method, path) =>
      method === "DELETE"
        ? { status: 307, headers: { Location: `${other.url}/time_entries/9.json` } }
        : path === "/users/current.json"
          ? json({ user: { id: 1, login: "u" } })
          : json({ time_entry: { id: 9, hours: 1, spent_on: "2026-12-24", user: { id: 1 }, issue: { id: 2 }, project: { id: 7, name: "P" }, activity: { id: 9, name: "開發" } } }),
    );
    const { code, out } = await cli(["time", "delete", "9", "--apply"], lawpj.url);
    expect(other.seen).toEqual([]);
    expect(code).toBe(1);
    expect(out).toContain("結果不明，可能已寫入");
    expect(out).toContain(`被轉到 ${other.url}`);
  });
});

describe("附件網址", () => {
  const download = (url: string) => {
    const dir = mkdtempSync(join(tmpdir(), "pj-axi-key-"));
    return { dir, run: cli(["attachment", "get", "3", "--out", dir], url) };
  };

  it("content_url 指向另一個埠：拒絕，對方收不到任何請求", async () => {
    const other = await serve(() => ({ body: "file-bytes" }));
    const lawpj = await serve(() => attachment(`${other.url}/attachments/download/3/a.txt`));
    const { code, out } = await download(lawpj.url).run;
    expect(other.seen).toEqual([]);
    expect(code).toBe(1);
    expect(out).toContain(`附件網址指向 ${other.url}`);
  });

  it("content_url 不是以 / 開頭的相對值：不接成別的主機，請求不送出", async () => {
    const { fetch, calls } = fakeFetch({});
    const client = createClient({ apiKey: KEY, fetch });
    await expect(client.getBytes(".other.invalid/a.txt")).rejects.toThrow("不是同一個來源");
    expect(calls).toEqual([]);
  });

  it("content_url 和 LAWPJ_BASE_URL 同一個來源：帶金鑰下載", async () => {
    let base = "";
    const lawpj = await serve((_m, path) =>
      path === "/attachments/3.json" ? attachment(`${base}/attachments/download/3/a.txt`) : { body: "file-bytes" },
    );
    base = lawpj.url;
    const { dir, run } = download(lawpj.url);
    expect((await run).code).toBe(0);
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("file-bytes");
    expect(lawpj.seen.at(-1)).toEqual({ method: "GET", path: "/attachments/download/3/a.txt", key: KEY });
  });
});

describe("輸出遮蔽", () => {
  it("api get：api_key 欄位、金鑰字串、網址帳密都換成 ***", async () => {
    const lawpj = await serve(() =>
      json({
        user: {
          login: "tester",
          api_key: "ffffffffffffffffffffffffffffffffffffffff",
          note: `my key is ${KEY}`,
          feed: "https://someone:s3cretpw@example.invalid/feed",
          [KEY]: 1,
        },
      }),
    );
    const { out } = await cli(["api", "get", "users/current.json"], lawpj.url);
    expect(out).toContain("api_key: ***");
    expect(out).toContain("my key is ***");
    expect(out).toContain("https://***@example.invalid/feed");
    expect(out).not.toContain(KEY);
    expect(out).not.toContain("ffffffff");
    expect(out).not.toContain("s3cretpw");
  });

  it("伺服器在錯誤內容回吐金鑰：任何指令都遮掉，跨過截斷位置也不留半截", async () => {
    const lawpj = await serve(() => ({ status: 401, body: `${"x".repeat(180)}${KEY}` }));
    const { out } = await cli(["issue", "get", "1"], lawpj.url);
    expect(out).toContain("code: unauthorized");
    expect(out).not.toContain(KEY.slice(0, 12));
  });
});

describe("網址帳密", () => {
  it.each([
    ["http 密碼含 @", "https://someone:s3c@retpw@example.invalid/f", "https://***@example.invalid/f"],
    ["其他協定的密碼含 @", "ftp://someone@corp:s3c@retpw@example.invalid/f", "ftp://***@example.invalid/f"],
  ])("%s：整段遮掉", async (_name, url, shown) => {
    const lawpj = await serve(() => json({ feed: url }));
    const { out } = await cli(["api", "get", "feed.json"], lawpj.url);
    expect(out).toContain(shown);
    expect(out).not.toContain("retpw");
  });

  it("plan 裡帶遮蔽後的網址：拒收，不發任何請求", async () => {
    const lawpj = await serve(() => json({}));
    const plan = join(mkdtempSync(join(tmpdir(), "pj-axi-key-")), "plan.json");
    writeFileSync(plan, JSON.stringify({ targets: [{ key: 1, description: "看 https://***@example.invalid/f" }] }));
    const { code, out } = await cli(["issue", "update", "--plan", plan, "--apply"], lawpj.url);
    expect(code).toBe(1);
    expect(out).toContain("code: invalid_input");
    expect(lawpj.seen).toEqual([]);
  });
});

describe("LAWPJ_BASE_URL 夾帳密", () => {
  it.each([
    ["完整網址", "http://someone:s3cretpw@127.0.0.1:9"],
    ["只有帳號", "http://s3cretpw@127.0.0.1:9"],
    ["少了 // 的寫法", "someone:s3cretpw@127.0.0.1:9"],
  ])("%s：回 invalid_input，訊息不含原值", async (_name, url) => {
    const { code, out } = await cli(["issue", "get", "1"], url);
    expect(code).toBe(1);
    expect(out).toContain("code: invalid_input");
    expect(out).not.toContain("s3cretpw");
  });

  it("doctor：url 列 fail、沒有連線，整份輸出不含帳密", async () => {
    const lawpj = await serve(() => json({ user: { id: 1, login: "tester" } }));
    const { code, out } = await cli(["doctor"], lawpj.url.replace("//", "//someone:s3cretpw@"));
    expect(code).toBe(1);
    expect(out).toContain("url,fail,");
    expect(out).not.toContain("s3cretpw");
    expect(out).not.toContain("someone");
    expect(lawpj.seen).toEqual([]);
  });
});

describe("金鑰設定提示", () => {
  it.each([[["issue", "get", "1"]], [["doctor"]]])("%j 沒有金鑰時指向環境變數視窗，不教 setx", async (argv) => {
    const lawpj = await serve(() => ({ status: 401 }));
    vi.stubEnv("LAWPJ_API_KEY", "");
    vi.stubEnv("LAWPJ_BASE_URL", lawpj.url);
    let out = "";
    const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
      out += String(chunk);
      return true;
    });
    await main(argv);
    spy.mockRestore();
    expect(out).toContain("編輯您的帳戶的環境變數");
    expect(out).not.toContain("setx");
  });
});
