// 意圖來源（PJA-76）：issue update 用 description 整段取代時，不蓋掉取文之後別人改的內容，也不收下被截斷的文字。
// 走使用者的路：先 issue get 取文，再拿它印出的東西組 plan。只用假伺服器。
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { main } from "../src/cli/main.ts";
import { createClient, currentUser } from "../src/core/index.ts";
import { createdIssue, fakeFetch } from "./fake-fetch.ts";

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

const TEXT = "h4. 原因\r\n\r\n報表少一欄。\r\n\r\nh4. 處理\r\n\r\n補上欄位。";
/** 超過 issue get 的 600 字截斷長度 */
const LONG = `${TEXT}\r\n\r\n${"步驟說明。".repeat(130)}`;

function server(initial: string) {
  const stored = { description: initial };
  const { fetch, calls } = fakeFetch({
    "GET /users/current.json": { body: { user: { id: 651, login: "wang", firstname: "小明", lastname: "王" } } },
    "GET /trackers.json": { body: { trackers: [{ id: 5, name: "任務" }] } },
    "GET /issue_statuses.json": { body: { issue_statuses: [{ id: 3, name: "已解決" }] } },
    "GET /issues/214808.json": () => ({
      body: {
        issue: {
          id: 214808,
          subject: "示範單",
          project: { id: 7, name: "ITX999-001 示範專案" },
          tracker: { id: 5, name: "任務" },
          status: { id: 3, name: "已解決" },
          description: stored.description,
        },
      },
    }),
    "GET /issues/214809.json": { body: { issue: { id: 214809, subject: "另一張", project: { id: 7, name: "P" }, tracker: { id: 5, name: "任務" }, status: { id: 3, name: "已解決" } } } },
    "PUT /issues/214808.json": (call) => {
      stored.description = (JSON.parse(String(call.init.body)) as { issue: { description?: string } }).issue.description ?? stored.description;
      return { status: 204 };
    },
    "PUT /issues/214809.json": { status: 204 },
    "POST /issues.json": (call) => createdIssue(call, 214900),
  });
  const client = createClient({ apiKey: "x", fetch });
  const run = async (args: string[]) => {
    let out = "";
    const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
      out += String(chunk);
      return true;
    });
    const code = await main(args, () => ({ client, me: () => currentUser(client) }));
    spy.mockRestore();
    process.exitCode = undefined;
    return { code, out };
  };
  const planFile = (plan: unknown) => {
    const path = join(mkdtempSync(join(tmpdir(), "pj-axi-")), "plan.json");
    writeFileSync(path, JSON.stringify(plan));
    return path;
  };
  const update = (targets: unknown[], ...flags: string[]) => run(["issue", "update", "--plan", planFile({ targets }), ...flags]);
  const get = async (...flags: string[]) => (await run(["issue", "get", "214808", ...flags])).out;
  const writes = () => calls.filter((c) => c.method === "PUT" || c.method === "POST");
  return { stored, calls, run, planFile, update, get, writes };
}

const baseIn = (out: string) => /description_base: (\S+)/.exec(out)?.[1];

describe("整段取代概述", () => {
  const replace = (description_base: string | undefined) => ({ key: 214808, description: "改寫後的概述", description_base });
  const other = { key: 214809, notes: "已修正" };

  it.each([
    { mode: "預覽", flags: [] },
    { mode: "--apply", flags: ["--apply"] },
  ])("取文後別人改過：$mode 回 invalid_input、整批不送", async ({ flags }) => {
    const s = server(TEXT);
    const base = baseIn(await s.get("--full"));
    s.stored.description = `${TEXT}\r\n\r\n同事補充：匯出也少一欄。`;
    const r = await s.update([other, replace(base)], ...flags);
    expect(r.code).toBe(1);
    expect(r.out).toContain("invalid_input");
    expect(r.out).toContain("pj-axi issue get 214808 --full");
    expect(s.writes()).toEqual([]);
  });

  it("預覽讀過之後、送出之前被改：那一張不送", async () => {
    const s = server(TEXT);
    const base = baseIn(await s.get("--full"));
    const reads = () => s.calls.filter((c) => c.path === "/issues/214808.json").length;
    const readsBefore = reads();
    // --apply 會先讀一次做預覽檢查；第二次讀起才是別人改過的內容
    Object.defineProperty(s.stored, "description", { get: () => (reads() - readsBefore > 1 ? `${TEXT}\r\n同事剛改` : TEXT) });
    const r = await s.update([replace(base)], "--apply");
    expect(r.code).toBe(1);
    expect(r.out).toContain("取文之後被改過");
    expect(s.writes()).toEqual([]);
  });

  it("沒帶 description_base：說明怎麼取，且不代為給出目前的值", async () => {
    const s = server(TEXT);
    const r = await s.update([other, replace(undefined)], "--apply");
    expect(r.code).toBe(1);
    expect(r.out).toContain("invalid_input");
    expect(r.out).toContain("pj-axi issue get 214808 --full");
    expect(r.out).not.toMatch(/d-[0-9a-f]{8}/);
    expect(s.writes()).toEqual([]);
  });

  it("只差換行與行尾空白：照送", async () => {
    const s = server(TEXT);
    const base = baseIn(await s.get("--full"));
    s.stored.description = "h4. 原因  \n\n報表少一欄。\t\n\nh4. 處理\n\n補上欄位。\n\n";
    const r = await s.update([replace(base)], "--apply");
    expect(r.code).toBe(0);
    expect(s.stored.description).toBe("改寫後的概述");
  });

  it("概述原本空白：issue get 不給基準，不帶就能寫", async () => {
    const s = server("");
    expect(baseIn(await s.get("--full"))).toBeUndefined();
    const r = await s.update([replace(undefined)], "--apply");
    expect(r.code).toBe(0);
    expect(s.stored.description).toBe("改寫後的概述");
  });

  it("取文時有內容、之後被清空：帶著舊基準不送", async () => {
    const s = server(TEXT);
    const base = baseIn(await s.get("--full"));
    s.stored.description = "";
    const r = await s.update([replace(base)], "--apply");
    expect(r.code).toBe(1);
    expect(s.writes()).toEqual([]);
  });

  it("issue get 截斷概述時不給基準，看到全文才給", async () => {
    const s = server(LONG);
    expect(baseIn(await s.get())).toBeUndefined();
    expect(baseIn(await s.get("--full"))).toBeDefined();
  });

  it.each([
    { title: "description_base 沒配 description", target: { key: 214808, notes: "n", description_base: "d-00000000" } },
    { title: "description_base 配 description_append", target: { key: 214808, description_append: "補充", description_base: "d-00000000" } },
    { title: "description_base 不是字串", target: { key: 214808, description: "x", description_base: 12345678 } },
  ])("$title：plan 寫錯，不送", async ({ target }) => {
    const s = server(TEXT);
    const r = await s.update([target], "--apply");
    expect(r.code).toBe(1);
    expect(r.out).toContain("description_base");
    expect(s.writes()).toEqual([]);
  });
});

describe("plan 裡有 pj-axi 的截斷標記", () => {
  /** 從沒加 --full 的 issue get 輸出把概述照抄下來 */
  async function copied(s: ReturnType<typeof server>) {
    const line = /description: (".*")/.exec(await s.get())![1]!;
    return JSON.parse(line) as string;
  }

  it.each([
    { field: "description", extra: async (s: ReturnType<typeof server>) => ({ description_base: baseIn(await s.get("--full")) }) },
    { field: "description_append", extra: async () => ({}) },
    { field: "notes", extra: async () => ({}) },
  ])("issue update 的 $field：不送", async ({ field, extra }) => {
    const s = server(LONG);
    const r = await s.update([{ key: 214808, [field]: await copied(s), ...(await extra(s)) }], "--apply");
    expect(r.code).toBe(1);
    expect(r.out).toContain("invalid_input");
    expect(r.out).toContain("截斷");
    expect(s.writes()).toEqual([]);
  });

  it("issue create 的概述：不建", async () => {
    const s = server(LONG);
    const plan = { mode: "issue", key: 214808, tree: [{ subject: "子", description: await copied(s) }] };
    const r = await s.run(["issue", "create", "--plan", s.planFile(plan), "--apply"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("截斷");
    expect(s.writes()).toEqual([]);
  });
});
