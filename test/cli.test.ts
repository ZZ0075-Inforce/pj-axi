import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeCtx } from "../src/cli/context.ts";
import { main } from "../src/cli/main.ts";
import { createClient, currentUser } from "../src/core/index.ts";
import { fakeFetch, type Route } from "./fake-fetch.ts";

function capture() {
  let out = "";
  const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
    out += String(chunk);
    return true;
  });
  return { get: () => out, restore: () => spy.mockRestore() };
}

afterEach(() => {
  process.exitCode = undefined;
});

function ctxWith(routes: Record<string, Route>) {
  const { fetch, calls } = fakeFetch(routes);
  const client = createClient({ apiKey: "x", fetch });
  return { factory: () => ({ client, me: () => currentUser(client) }), calls };
}

describe("cli", () => {
  it("未知旗標 → exit 2，錯誤寫 stdout", async () => {
    const cap = capture();
    const code = await main(["issue", "get", "1", "--nope"], ctxWith({}).factory);
    cap.restore();
    expect(code).toBe(2);
    expect(cap.get()).toContain("code: usage");
  });

  it("沒有金鑰 → exit 1 並附設定提示", async () => {
    const cap = capture();
    const code = await main(["issue", "get", "1"], () => makeCtx({}));
    cap.restore();
    expect(code).toBe(1);
    expect(cap.get()).toContain("no_api_key");
  });

  it("--help 不需要金鑰", async () => {
    const cap = capture();
    const code = await main(["issue", "create", "--help"], () => {
      throw new Error("不該建 client");
    });
    cap.restore();
    expect(code).toBe(0);
    expect(cap.get()).toContain("tracker_id");
  });

  it("查無結果時明確說 0 筆（AXI 原則 5）", async () => {
    const cap = capture();
    const code = await main(["issue", "list"], ctxWith({ "GET /issues.json": { body: { issues: [], total_count: 0 } } }).factory);
    cap.restore();
    expect(code).toBe(0);
    expect(cap.get()).toContain("totalCount: 0");
    expect(cap.get()).toContain("沒有符合條件的 issue");
  });

  it("寫入類預設只預覽：沒有 --apply 就不發任何非 GET 請求", async () => {
    const { factory, calls } = ctxWith({
      "GET /users/current.json": { body: { user: { id: 651, login: "u" } } },
      "GET /trackers.json": { body: { trackers: [{ id: 5, name: "任務" }] } },
      "GET /issues/50.json": {
        body: { issue: { id: 50, subject: "父", project: { id: 7, name: "P" }, tracker: { id: 5, name: "任務" } } },
      },
    });
    const planPath = join(mkdtempSync(join(tmpdir(), "pj-axi-")), "plan.json");
    writeFileSync(planPath, JSON.stringify({ mode: "issue", key: 50, tree: [{ subject: "子" }] }));
    const cap = capture();
    const code = await main(["issue", "create", "--plan", planPath], factory);
    cap.restore();
    expect(code).toBe(0);
    expect(cap.get()).toContain("mode: preview");
    expect(calls.some((c) => c.method !== "GET")).toBe(false);
  });
});
