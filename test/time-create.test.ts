// time create 送出前讓人看到當天已登多少、有沒有同一筆已經登過；只提醒，不擋。

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { main } from "../src/cli/main.ts";
import { createClient, currentUser } from "../src/core/index.ts";
import { type Call, fakeFetch, type Route } from "./fake-fetch.ts";

afterEach(() => {
  process.exitCode = undefined;
});

const dir = mkdtempSync(join(tmpdir(), "pj-axi-time-"));
let n = 0;
type Planned = { hours: number; spent_on?: string; issue_id?: number };
function planFile(...entries: Planned[]): string {
  const path = join(dir, `${++n}.json`);
  const full = entries.map((e) => ({ issue_id: 214808, activity_id: 9, comments: "單元測試", spent_on: "2026-12-30", ...e }));
  writeFileSync(path, JSON.stringify({ entries: full }));
  return path;
}

const logged = (id: number, hours: number, over: { spent_on?: string; issue?: number; activity?: number } = {}) => ({
  id,
  project: { id: 9, name: "P" },
  issue: { id: over.issue ?? 214808 },
  activity: { id: over.activity ?? 9, name: "系統開發" },
  hours,
  comments: "既有",
  spent_on: over.spent_on ?? "2026-12-30",
});

/** 一頁一筆，逼出分頁。 */
const paged = (rows: unknown[]) => (call: Call) => {
  const offset = Number(call.query.get("offset"));
  return { body: { time_entries: rows.slice(offset, offset + 1), total_count: rows.length } };
};

const routes = (lookup: Route): Record<string, Route> => ({
  "GET /users/current.json": { body: { user: { id: 651, login: "u" } } },
  "GET /enumerations/time_entry_activities.json": { body: { time_entry_activities: [{ id: 9, name: "系統開發" }] } },
  "GET /issues.json": { body: { issues: [{ id: 214808, subject: "工項" }], total_count: 1 } },
  "GET /time_entries.json": lookup,
  "POST /time_entries.json": { status: 201, body: { time_entry: logged(9000, 7.5) } },
});

async function run(table: Record<string, Route>, plan: string, apply = false) {
  const { fetch, calls } = fakeFetch(table);
  const client = createClient({ apiKey: "x", fetch });
  let out = "";
  const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
    out += String(chunk);
    return true;
  });
  const code = await main(["time", "create", "--plan", plan, ...(apply ? ["--apply"] : [])], () => ({ client, me: () => currentUser(client) }));
  spy.mockRestore();
  return { code, out, calls };
}

/** `warnings` 區塊；沒有這個區塊回空字串。 */
const warningsOf = (out: string) => /^warnings\[[\s\S]*?(?=^\S|(?![\s\S]))/m.exec(out)?.[0] ?? "";

describe("time create：當天已登時數", () => {
  it("已登 7.5 再登 8，合計 15.5；分頁抓完，只查本人、plan 的最早到最晚日期", async () => {
    const rows = [logged(1, 3), logged(2, 4.5, { issue: 195451 }), logged(3, 2, { spent_on: "2026-12-29" })];
    const { code, out, calls } = await run(routes(paged(rows)), planFile({ hours: 8 }, { hours: 1, spent_on: "2026-12-28" }));
    expect(code).toBe(0);
    expect(out).toContain("days[2]{date,logged,adding,total}:\n  2026-12-28,0,1,1\n  2026-12-30,7.5,8,15.5\n");
    const q = calls.find((c) => c.path === "/time_entries.json")!.query;
    expect(q.get("user_id")).toBe("651");
    expect(q.get("spent_on")).toBe("><2026-12-28|2026-12-30");
    expect(warningsOf(out)).toBe("");
  });

  it("日期、issue、時數、活動都相同才提醒，並列出那筆的編號", async () => {
    const rows = [
      logged(5001, 7.5),
      logged(5002, 8, { issue: 195451 }),
      logged(5003, 8, { activity: 10 }),
      logged(5004, 8, { spent_on: "2026-12-29" }),
      logged(5005, 2),
    ];
    const { code, out } = await run(routes(paged(rows)), planFile({ hours: 7.5 }, { hours: 8 }));
    expect(code).toBe(0);
    expect(warningsOf(out)).toContain("第 1 筆");
    expect(warningsOf(out)).toContain("#5001");
    expect(warningsOf(out)).not.toMatch(/第 2 筆|#500[2-5]/);
  });

  it("查詢失敗時註明沒查到，已登與合計不當成 0，預覽照出", async () => {
    const { code, out } = await run(routes({ status: 503 }), planFile({ hours: 8 }));
    expect(code).toBe(0);
    expect(out).toContain("mode: preview");
    expect(out).toContain("2026-12-30,沒查到,8,沒查到");
    expect(warningsOf(out)).toContain("沒查到當天已登時數");
  });

  it("--apply 印和預覽一樣的 warnings，照樣寫入", async () => {
    const plan = planFile({ hours: 7.5 });
    const preview = await run(routes(paged([logged(5001, 7.5)])), plan);
    const applied = await run(routes(paged([logged(5001, 7.5)])), plan, true);
    expect(warningsOf(applied.out)).toContain("#5001");
    expect(warningsOf(applied.out).trimEnd()).toBe(warningsOf(preview.out).trimEnd());
    expect(applied.calls.filter((c) => c.method === "POST")).toHaveLength(1);
    expect(applied.code).toBe(0);
  });

  it("--apply 在寫入前查，剛登的這筆不會被當成重複", async () => {
    let posted = false;
    const table = routes(() => ({ body: { time_entries: posted ? [logged(9000, 7.5)] : [], total_count: posted ? 1 : 0 } }));
    table["POST /time_entries.json"] = () => {
      posted = true;
      return { status: 201, body: { time_entry: logged(9000, 7.5) } };
    };
    const { out } = await run(table, planFile({ hours: 7.5 }), true);
    expect(posted).toBe(true);
    expect(out).not.toContain("#9000");
    expect(out).not.toContain("沒查到");
  });

  it("--apply 查詢失敗時註明沒查到，不擋寫入", async () => {
    const { code, out, calls } = await run(routes({ status: 503 }), planFile({ hours: 8 }), true);
    expect(warningsOf(out)).toContain("沒查到當天已登時數");
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
    expect(code).toBe(0);
  });
});

// PJA-52 第 10 項：標題一次查完，仍要擋下不存在的 issue。
describe("time create：查標題", () => {
  const ids = Array.from({ length: 20 }, (_, i) => 214801 + i);
  /** 只回查詢裡列到、而且存在的單。 */
  const issueList =
    (existing: number[]): Route =>
    (call) => {
      const asked = call.query.get("issue_id")!.split(",").map(Number);
      const issues = existing.filter((id) => asked.includes(id)).map((id) => ({ id, subject: `工項 ${id}` }));
      return { body: { issues, total_count: issues.length } };
    };

  it("20 張只打一次 /issues.json，含已結案的單", async () => {
    const table = { ...routes(paged([])), "GET /issues.json": issueList(ids) };
    const { code, out, calls } = await run(table, planFile(...ids.map((issue_id) => ({ issue_id, hours: 0.5 }))));
    expect(code).toBe(0);
    const issueCalls = calls.filter((c) => c.path.startsWith("/issues"));
    expect(issueCalls.map((c) => [c.path, c.query.get("status_id")])).toEqual([["/issues.json", "*"]]);
    expect(out).toContain("2026-12-30,214801,工項 214801,0.5,系統開發,單元測試");
    expect(out).toContain("2026-12-30,214820,工項 214820,0.5,系統開發,單元測試");
  });

  it("清單少了單就回 not_found、列出全部缺的編號，--apply 不寫入", async () => {
    const table = { ...routes(paged([])), "GET /issues.json": issueList([214808]) };
    const plan = planFile({ hours: 1 }, { hours: 1, issue_id: 999999 }, { hours: 1, issue_id: 888888 });
    const { code, out, calls } = await run(table, plan, true);
    expect(code).toBe(1);
    expect(out).toContain("code: not_found");
    expect(out).toContain("999999, 888888");
    expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
  });
});
