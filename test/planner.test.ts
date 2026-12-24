import { describe, expect, it } from "vitest";
import {
  allocationWrites,
  applyPlan,
  createClient,
  dailyTotals,
  type GanttIssue,
  issuesMissingEstimate,
  missingEstimateMessage,
  planDiff,
  workdays,
} from "../src/core/index.ts";
import { fakeFetch } from "./fake-fetch.ts";

const issue = (id: number, over: Partial<GanttIssue> = {}): GanttIssue => ({
  id,
  name: `i${id}`,
  projectId: 1,
  estimatedHours: 40,
  spentHours: 0,
  closed: false,
  resources: {},
  ...over,
});

const window = workdays("2026-09-24", 10); // 09-24 … 10-07

describe("planDiff", () => {
  it("只列真的有變的格子", () => {
    const i = issue(1, { resources: { "2026-09-24": { hours: 2, custom: true } }, startDate: "2026-09-24", dueDate: "2026-09-24" });
    const d = planDiff([i], [{ issueId: 1, date: "2026-09-24", hours: 2 }], window);
    expect(d.allocations).toEqual([]);
    expect(d.dates).toEqual([]);
  });

  it("起訖兩端都貼齊窗內第一／最後一個有排的日子（已開工也照貼）", () => {
    const i = issue(1, {
      startDate: "2026-09-01",
      dueDate: "2026-09-30",
      spentHours: 10,
      resources: { "2026-09-25": { hours: 3, custom: false } },
    });
    const d = planDiff([i], [{ issueId: 1, date: "2026-10-02", hours: 4 }], window);
    expect(d.allocations).toEqual([{ issueId: 1, date: "2026-10-02", before: 0, after: 4 }]);
    expect(d.dates).toEqual([
      { issueId: 1, startBefore: "2026-09-01", startAfter: "2026-09-25", dueBefore: "2026-09-30", dueAfter: "2026-10-02" },
    ]);
  });

  it("完成日也會縮短；清成全 0 的 issue 不動起訖", () => {
    const i = issue(1, { startDate: "2026-09-24", dueDate: "2026-10-07", resources: { "2026-09-24": { hours: 1, custom: true } } });
    const shrink = planDiff([i], [{ issueId: 1, date: "2026-09-29", hours: 2 }], window);
    expect(shrink.dates[0]).toMatchObject({ dueAfter: "2026-09-29" });
    const cleared = planDiff([i], [{ issueId: 1, date: "2026-09-24", hours: 0 }], window);
    expect(cleared.allocations).toHaveLength(1);
    expect(cleared.dates).toEqual([]);
  });

  it("窗外的編輯忽略", () => {
    expect(planDiff([issue(1)], [{ issueId: 1, date: "2026-12-01", hours: 3 }], window).allocations).toEqual([]);
  });
});

describe("allocationWrites（伺服器整包取代，所以要送整包）", () => {
  it("有編輯的 issue 送窗內完整分配：改過的標手動、沒改的沿用原值與旗標、改成 0 也送", () => {
    const i = issue(1, {
      resources: {
        "2026-09-24": { hours: 2, custom: true },
        "2026-09-25": { hours: 1.5, custom: false },
        "2026-12-01": { hours: 9, custom: true },
      },
    });
    const untouched = issue(2, { resources: { "2026-09-24": { hours: 3, custom: false } } });
    const w = allocationWrites([i, untouched], [{ issueId: 1, date: "2026-09-29", hours: 1 }, { issueId: 1, date: "2026-09-24", hours: 0 }], window, 651);
    expect(w).toEqual([
      { issueId: 1, userId: 651, date: "2026-09-24", hours: 0, custom: true },
      { issueId: 1, userId: 651, date: "2026-09-25", hours: 1.5, custom: false },
      { issueId: 1, userId: 651, date: "2026-09-29", hours: 1, custom: true },
    ]);
  });
});

describe("issuesMissingEstimate（Easy Gantt 不讓沒預估的單排時數）", () => {
  it("只挑會排到 > 0 時數、預估沒填或為 0 的 issue；清成全 0 的不算", () => {
    const noEst = issue(3, { estimatedHours: undefined });
    const zeroEst = issue(2, { estimatedHours: 0 });
    const ok = issue(1);
    const cleared = issue(4, { estimatedHours: undefined, resources: { "2026-09-24": { hours: 1, custom: true } } });
    const got = issuesMissingEstimate(
      [ok, zeroEst, noEst, cleared],
      [
        { issueId: 1, date: "2026-09-24", hours: 2 },
        { issueId: 3, date: "2026-09-24", hours: 1 },
        { issueId: 2, date: "2026-09-25", hours: 1 },
        { issueId: 4, date: "2026-09-24", hours: 0 },
      ],
      window,
    );
    expect(got.map((i) => i.id)).toEqual([2, 3]);
    expect(missingEstimateMessage(got)).toMatch(/^#2 i2、#3 i3 沒填預估工時/);
  });
});

describe("dailyTotals", () => {
  it("編輯覆蓋原分配後加總", () => {
    const a = issue(1, { resources: { "2026-09-24": { hours: 2, custom: false } } });
    const b = issue(2, { resources: { "2026-09-24": { hours: 1.5, custom: false } } });
    expect(dailyTotals([a, b], [{ issueId: 1, date: "2026-09-24", hours: 4 }], window)["2026-09-24"]).toBe(5.5);
  });
});

describe("applyPlan（先改起訖、再寫分配）", () => {
  const moved = issue(1, { startDate: "2026-09-01", dueDate: "2026-09-30" });
  const other = issue(2, { startDate: "2026-09-24", dueDate: "2026-09-24", resources: { "2026-09-24": { hours: 1, custom: false } } });
  const edits = [
    { issueId: 1, date: "2026-09-25", hours: 2 },
    { issueId: 2, date: "2026-09-24", hours: 3 },
  ];

  it("成功路徑：PUT issue 在 PUT bulk_update_or_create 之前，分配全寫", async () => {
    const { fetch, calls } = fakeFetch({
      "PUT /issues/1.json": { status: 204 },
      "GET /issues/1.json": { body: { issue: { id: 1, start_date: "2026-09-25", due_date: "2026-09-25" } } },
      "PUT /easy_gantt_resources/bulk_update_or_create.json": { status: 200, body: {} },
    });
    const r = await applyPlan(createClient({ apiKey: "x", fetch }), { issues: [moved, other], edits, window, userId: 651 });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "PUT /issues/1.json",
      "GET /issues/1.json",
      "PUT /easy_gantt_resources/bulk_update_or_create.json",
    ]);
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ issue: { start_date: "2026-09-25", due_date: "2026-09-25" } });
    const sent = JSON.parse(calls[2]!.init.body as string).resources as { issue_id: number }[];
    expect(new Set(sent.map((x) => x.issue_id))).toEqual(new Set([1, 2]));
    expect(r.dateResults).toEqual([{ issueId: 1, ok: true }]);
    expect(r.skippedIssueIds).toEqual([]);
    expect(r.allocationsWritten).toBe(sent.length);
    expect(r.diff.allocations).toHaveLength(2);
  });

  it("某張起訖改失敗 → 那張的分配略過、其他張照寫", async () => {
    const { fetch, calls } = fakeFetch({
      "PUT /issues/1.json": { status: 422, body: { errors: ["開始日期不能晚於完成日期"] } },
      "PUT /easy_gantt_resources/bulk_update_or_create.json": { status: 200, body: {} },
    });
    const r = await applyPlan(createClient({ apiKey: "x", fetch }), { issues: [moved, other], edits, window, userId: 651 });
    expect(r.dateResults).toHaveLength(1);
    expect(r.dateResults[0]).toMatchObject({ issueId: 1, ok: false });
    expect(r.dateResults[0]!.error).toBeTruthy();
    expect(r.skippedIssueIds).toEqual([1]);
    const sent = JSON.parse(calls.at(-1)!.init.body as string).resources as { issue_id: number }[];
    expect(sent.map((x) => x.issue_id)).toEqual([2]);
    expect(r.allocationsWritten).toBe(1);
  });

  it("全部起訖都失敗 → 不送 bulk_update_or_create", async () => {
    const { fetch, calls } = fakeFetch({ "PUT /issues/1.json": { status: 403 } });
    const r = await applyPlan(createClient({ apiKey: "x", fetch }), {
      issues: [moved],
      edits: [{ issueId: 1, date: "2026-09-25", hours: 2 }],
      window,
      userId: 651,
    });
    expect(calls.map((c) => c.path)).toEqual(["/issues/1.json"]);
    expect(r.skippedIssueIds).toEqual([1]);
    expect(r.allocationsWritten).toBe(0);
  });

  it("沒有任何變更 → 不打 API", async () => {
    const { fetch, calls } = fakeFetch({});
    const r = await applyPlan(createClient({ apiKey: "x", fetch }), {
      issues: [other],
      edits: [{ issueId: 2, date: "2026-09-24", hours: 1 }],
      window,
      userId: 651,
    });
    expect(calls).toEqual([]);
    expect(r).toEqual({ diff: { allocations: [], dates: [] }, dateResults: [], skippedIssueIds: [], allocationsWritten: 0 });
  });

  it("要排時數的 issue 沒填預估 → invalid_input、訊息叫人先填預估，連起訖都不改", async () => {
    const { fetch, calls } = fakeFetch({});
    const noEst = issue(219713, { name: "沒預估", estimatedHours: undefined, startDate: "2026-09-01", dueDate: "2026-09-30" });
    await expect(
      applyPlan(createClient({ apiKey: "x", fetch }), {
        issues: [noEst, other],
        edits: [{ issueId: 219713, date: "2026-09-25", hours: 6.5 }, ...edits.slice(1)],
        window,
        userId: 651,
      }),
    ).rejects.toMatchObject({ code: "invalid_input", message: expect.stringContaining("#219713 沒預估 沒填預估工時") });
    expect(calls).toEqual([]);
  });

  it("編輯到不在 issues 裡的 issue → invalid_input，不打 API", async () => {
    const { fetch, calls } = fakeFetch({});
    await expect(
      applyPlan(createClient({ apiKey: "x", fetch }), { issues: [other], edits: [{ issueId: 9, date: "2026-09-24", hours: 1 }], window, userId: 651 }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    expect(calls).toEqual([]);
  });
});
