// 意圖來源：PJA-40 第 3 項——gantt set 的日期範圍比 issue 起訖短時，整包取代會移除範圍外的排定時數，
// 預覽與 --apply 要逐日講出來；伺服器行為沒實測過的情況不可講成肯定句。

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeCtx } from "../src/cli/context.ts";
import { main } from "../src/cli/main.ts";
import { fakeFetch, type Route } from "./fake-fetch.ts";

const dirs: string[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-27T12:00:00+08:00") });
});

afterEach(() => {
  process.exitCode = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

type Row = { id: number; start: string; due: string; hours: Record<string, number> };

const row214808: Row = {
  id: 214808,
  start: "2026-12-28",
  due: "2026-12-31",
  hours: { "2026-12-28": 2, "2026-12-29": 2, "2026-12-30": 2, "2026-12-31": 2 },
};

/** 甘特端點只回查詢區間內的分配，和 PJA-40 重現用的假伺服器一致。 */
function gantt(rows: Row[]): Route {
  return (call) => {
    const from = call.query.get("resources_start_date")!;
    const to = call.query.get("resources_end_date")!;
    const issues = rows.map((r) => ({
      id: r.id,
      name: `工作${r.id}`,
      project_id: 7,
      estimated_hours: 40,
      start_date: r.start,
      due_date: r.due,
      resources: Object.fromEntries(
        Object.entries(r.hours)
          .filter(([d]) => d >= from && d <= to)
          .map(([d, hours]) => [d, { hours, custom: true }]),
      ),
    }));
    return { body: { easy_resource_data: { issues } } };
  };
}

async function run(rows: Row[], plan: unknown, flags: string[] = [], extra: Record<string, Route> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "pj-axi-gantt-"));
  dirs.push(dir);
  const path = join(dir, "plan.json");
  writeFileSync(path, JSON.stringify(plan));
  let out = "";
  const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
    out += String(chunk);
    return true;
  });
  const { fetch, calls } = fakeFetch({
    "GET /users/current.json": { body: { user: { id: 1, login: "u" } } },
    "GET /easy_gantt_resources/data.json": gantt(rows),
    "PUT /easy_gantt_resources/bulk_update_or_create.json": { body: {} },
    ...extra,
  });
  await main(["gantt", "set", "--plan", path, ...flags], () => makeCtx({ LAWPJ_API_KEY: "x" }, fetch));
  spy.mockRestore();
  const sent = calls
    .filter((c) => c.method === "PUT")
    .map((c) => ({ path: c.path, body: JSON.parse(String(c.init.body)) as unknown }));
  return { out, sent };
}

const oneDay = (cells: unknown[]) => ({ from: "2026-12-28", to: "2026-12-28", cells });
const shorten = oneDay([{ issue: 214808, date: "2026-12-28", hours: 3 }]);
const readBack = (id: number, start: string, due: string): Record<string, Route> => ({
  [`PUT /issues/${id}.json`]: { status: 204 },
  [`GET /issues/${id}.json`]: {
    body: {
      issue: {
        id,
        subject: "工項",
        project: { id: 7, name: "ITG000-000 範例" },
        tracker: { id: 5, name: "任務" },
        status: { id: 1, name: "新建立" },
        start_date: start,
        due_date: due,
      },
    },
  },
});

describe("gantt set：範圍比 issue 起訖短", () => {
  it("預覽逐日列出會被移除的時數，不寫入", async () => {
    const r = await run([row214808], shorten);
    expect(r.out).toContain(
      "removed[3]{issue,date,hours}:\n  214808,2026-12-29,2\n  214808,2026-12-30,2\n  214808,2026-12-31,2\n",
    );
    expect(r.sent).toEqual([]);
  });

  it("--apply 一樣列出，送出的內容與順序不含範圍外的分配", async () => {
    const r = await run([row214808], shorten, ["--apply"], readBack(214808, "2026-12-28", "2026-12-28"));
    expect(r.out).toContain("mode: applied");
    expect(r.out).toContain("removed[3]{issue,date,hours}:\n  214808,2026-12-29,2");
    expect(r.sent).toEqual([
      { path: "/issues/214808.json", body: { issue: { due_date: "2026-12-28" } } },
      {
        path: "/easy_gantt_resources/bulk_update_or_create.json",
        body: { resources: [{ issue_id: 214808, user_id: 1, hours: 3, date: "2026-12-28", custom: true }], allocators: [] },
      },
    ]);
  });

  it("範圍涵蓋整張 issue 時不多印", async () => {
    const r = await run([row214808], { from: "2026-12-28", to: "2026-12-31", cells: shorten.cells });
    expect(r.out).toContain("214808,2026-12-28,2,3");
    expect(r.out).not.toMatch(/removed|unverified|warnings/);
  });

  it("範圍內的週末不寫回，週末的排定時數也列出", async () => {
    const weekend: Row = { id: 50, start: "2027-01-01", due: "2027-01-04", hours: { "2027-01-01": 1, "2027-01-02": 4, "2027-01-04": 1 } };
    const r = await run([weekend], { from: "2027-01-01", to: "2027-01-04", cells: [{ issue: 50, date: "2027-01-01", hours: 2 }] });
    expect(r.out).toContain("removed[1]{issue,date,hours}:\n  50,2027-01-02,4\n");
  });

  it("範圍內全清成 0、起訖不改：列為沒驗過，不說會移除", async () => {
    const r = await run([row214808], oneDay([{ issue: 214808, date: "2026-12-28", hours: 0 }]));
    expect(r.out).toContain("unverified[3]{issue,date,hours}:\n  214808,2026-12-29,2");
    expect(r.out).toContain("沒有實測過");
    expect(r.out).not.toContain("removed");
    expect(r.out).not.toContain("dates[1]");
  });

  it("起訖改失敗、分配沒寫的那張不列", async () => {
    const other: Row = { ...row214808, id: 50 };
    const plan = oneDay([...shorten.cells, { issue: 50, date: "2026-12-28", hours: 3 }]);
    const r = await run([row214808, other], plan, ["--apply"], {
      ...readBack(214808, "2026-12-28", "2026-12-28"),
      "PUT /issues/50.json": { status: 422, body: { errors: ["完成日期無效"] } },
    });
    expect(r.out).toContain("removed[3]{issue,date,hours}:\n  214808,2026-12-29,2");
    expect(r.out).not.toContain("50,2026-12-29");
  });

  it("起日早於今天：講明過去日子的分配沒列在清單上", async () => {
    const started: Row = { id: 50, start: "2026-12-21", due: "2026-12-29", hours: { "2026-12-28": 2, "2026-12-29": 2 } };
    const r = await run([started], oneDay([{ issue: 50, date: "2026-12-28", hours: 3 }]));
    expect(r.out).toContain("#50 起日早於今天");
    expect(r.out).toContain("50,2026-12-29,2");
  });

  it("時數沒改、只有截止日會縮短，一樣列出", async () => {
    const r = await run([row214808], oneDay([{ issue: 214808, date: "2026-12-28", hours: 2 }]));
    expect(r.out).toContain("removed[3]{issue,date,hours}:\n  214808,2026-12-29,2");
  });

  it("沒有任何變更時不寫入，也不列", async () => {
    const r = await run([row214808], { from: "2026-12-28", to: "2026-12-31", cells: [{ issue: 214808, date: "2026-12-28", hours: 2 }] });
    expect(r.out).toContain("沒有任何變更");
    expect(r.out).not.toContain("removed");
  });
});
