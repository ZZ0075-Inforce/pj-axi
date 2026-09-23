import { describe, expect, it } from "vitest";
import { allocationWrites, dailyTotals, type GanttIssue, planDiff, workdays } from "../src/core/index.ts";

const issue = (id: number, over: Partial<GanttIssue> = {}): GanttIssue => ({
  id,
  name: `i${id}`,
  projectId: 1,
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

describe("dailyTotals", () => {
  it("編輯覆蓋原分配後加總", () => {
    const a = issue(1, { resources: { "2026-09-24": { hours: 2, custom: false } } });
    const b = issue(2, { resources: { "2026-09-24": { hours: 1.5, custom: false } } });
    expect(dailyTotals([a, b], [{ issueId: 1, date: "2026-09-24", hours: 4 }], window)["2026-09-24"]).toBe(5.5);
  });
});
