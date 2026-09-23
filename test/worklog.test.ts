import { describe, expect, it } from "vitest";
import {
  aggregateVisits,
  createClient,
  latestTimeEntryByIssue,
  listTimeEntries,
  meetingHours,
  predictWorklog,
  touchedIssues,
} from "../src/core/index.ts";
import { fakeFetch } from "./fake-fetch.ts";

const P = { id: 1, name: "P" };
const rawIssue = (id: number, extra: Record<string, unknown> = {}) => ({
  id,
  subject: `s${id}`,
  project: P,
  tracker: { id: 5, name: "任務" },
  status: { id: 1, name: "新建立" },
  ...extra,
});

describe("worklog：API", () => {
  it("touchedIssues：候選要再比對 journals，只留我在當天（台灣時間）寫過的；當天我建的也算", async () => {
    const { fetch, calls } = fakeFetch({
      "GET /issues.json": (call) =>
        call.query.get("author_id")
          ? { body: { issues: [rawIssue(3, { created_on: "2026-09-23T16:30:00Z" }), rawIssue(4, { created_on: "2026-09-23T15:59:00Z" })], total_count: 2 } }
          : { body: { issues: [rawIssue(1), rawIssue(2), rawIssue(3)], total_count: 3 } },
      "GET /issues/1.json": {
        body: {
          issue: rawIssue(1, {
            journals: [
              { id: 11, user: { id: 651, name: "我" }, created_on: "2026-09-24T01:00:00Z", notes: "a" },
              // 台灣 9/24 00:10＝UTC 9/23 16:10，算當天
              { id: 12, user: { id: 651, name: "我" }, created_on: "2026-09-23T16:10:00Z", notes: "" },
              { id: 13, user: { id: 9, name: "別人" }, created_on: "2026-09-24T02:00:00Z", notes: "b" },
            ],
          }),
        },
      },
      // 我很久以前改過、今天是別人改 → 不算
      "GET /issues/2.json": {
        body: { issue: rawIssue(2, { journals: [{ id: 21, user: { id: 651, name: "我" }, created_on: "2026-01-01T01:00:00Z" }, { id: 22, user: { id: 9, name: "別人" }, created_on: "2026-09-24T03:00:00Z" }] }) },
      },
      "GET /issues/3.json": { body: { issue: rawIssue(3, { journals: [] }) } },
    });
    const out = await touchedIssues(createClient({ apiKey: "k", fetch }), 651, "2026-09-24");
    expect(out.map((t) => [t.id, t.journalCount, t.created])).toEqual([
      [1, 2, false],
      [3, 0, true],
    ]);
    expect(out[0]).toMatchObject({ subject: "s1", project: P, lastAt: "2026-09-24T01:00:00Z" });
    const q = calls.find((c) => c.path === "/issues.json" && !c.query.get("author_id"))!.query;
    expect([q.get("updated_by"), q.get("updated_on"), q.get("status_id")]).toEqual(["651", ">=2026-09-24", "*"]);
    // 當天建的那張已在候選裡，不會重複讀；#4 是前一天（台灣時間）建的
    expect(calls.filter((c) => c.path === "/issues/3.json")).toHaveLength(1);
    expect(calls.some((c) => c.path === "/issues/4.json")).toBe(false);
  });

  it("latestTimeEntryByIssue：先用近期窗一次撈，窗內沒有的再逐張補查；沒有歷史就不回", async () => {
    const te = (id: number, issue: number, spent_on: string, created_on: string, activity = { id: 9, name: "系統開發" }) => ({
      id,
      project: P,
      issue: { id: issue },
      user: { id: 651, name: "我" },
      activity,
      hours: 1,
      comments: `c${id}`,
      spent_on,
      created_on,
    });
    const { fetch, calls } = fakeFetch({
      "GET /time_entries.json": (call) => {
        const issue = call.query.get("issue_id");
        if (!issue) {
          return {
            body: {
              time_entries: [
                te(1, 10, "2026-09-20", "2026-09-20T01:00:00Z"),
                te(2, 10, "2026-09-22", "2026-09-22T01:00:00Z", { id: 12, name: "會議" }),
                te(3, 10, "2026-09-22", "2026-09-22T05:00:00Z", { id: 33, name: "測試" }),
                te(4, 99, "2026-09-23", "2026-09-23T01:00:00Z"),
              ],
              total_count: 4,
            },
          };
        }
        if (issue === "20") return { body: { time_entries: [te(5, 20, "2025-01-02", "2025-01-02T01:00:00Z")], total_count: 1 } };
        if (issue === "40") return { status: 403, body: { errors: ["您未被授權存取此頁面"] } };
        return { body: { time_entries: [], total_count: 0 } };
      },
    });
    const out = await latestTimeEntryByIssue(createClient({ apiKey: "k", fetch }), 651, [10, 20, 30, 40], { today: "2026-09-24" });
    expect(out).toEqual([
      { issueId: 10, entryId: 3, activity: { id: 33, name: "測試" }, comments: "c3", hours: 1, spentOn: "2026-09-22" },
      { issueId: 20, entryId: 5, activity: { id: 9, name: "系統開發" }, comments: "c5", hours: 1, spentOn: "2025-01-02" },
    ]);
    const windowCall = calls.find((c) => !c.query.get("issue_id"))!;
    expect([windowCall.query.get("user_id"), windowCall.query.get("spent_on")]).toEqual(["651", "><2026-08-25|2026-09-24"]);
    const perIssue = calls.filter((c) => c.query.get("issue_id"));
    expect(perIssue.map((c) => c.query.get("issue_id"))).toEqual(["20", "30", "40"]);
    // 查過去日期時不能拿到那天之後的工時
    expect([perIssue[0]!.query.get("sort"), perIssue[0]!.query.get("spent_on")]).toEqual(["spent_on:desc,created_on:desc", "<=2026-09-24"]);
  });

  it("listTimeEntries 的日期一律轉成 spent_on（實測只帶 from 或 to 時會被靜默忽略）", async () => {
    const { fetch, calls } = fakeFetch({ "GET /time_entries.json": { body: { time_entries: [], total_count: 0 } } });
    const client = createClient({ apiKey: "k", fetch });
    await listTimeEntries(client, { from: "2026-09-01" });
    await listTimeEntries(client, { to: "2026-09-30" });
    await listTimeEntries(client, { from: "2026-09-01", to: "2026-09-30" });
    await listTimeEntries(client, {});
    expect(calls.map((c) => c.query.get("spent_on"))).toEqual([">=2026-09-01", "<=2026-09-30", "><2026-09-01|2026-09-30", null]);
    expect(calls.some((c) => c.query.has("from") || c.query.has("to"))).toBe(false);
  });
});

describe("worklog：純函式", () => {
  it("aggregateVisits：單次上限 60 分、依 issue 加總；0 秒的造訪保留 issue、秒數 0", () => {
    expect(
      aggregateVisits([
        { issueId: 1, durationSec: 600 },
        { issueId: 2, durationSec: 0 },
        { issueId: 1, durationSec: 5000 },
        { issueId: 3, durationSec: 30 },
        { issueId: 2, durationSec: 0 },
      ]),
    ).toEqual([
      { issueId: 1, seconds: 4200 },
      { issueId: 2, seconds: 0 },
      { issueId: 3, seconds: 30 },
    ]);
    expect(aggregateVisits([{ issueId: 1, durationSec: 100 }], 60)).toEqual([{ issueId: 1, seconds: 60 }]);
    expect(aggregateVisits([{ issueId: 1, durationSec: -5 }, { issueId: 1, durationSec: Number.NaN }])).toEqual([{ issueId: 1, seconds: 0 }]);
  });

  it("meetingHours：取到 0.5h、四捨五入、最少 0.5", () => {
    const at = (m: number) => new Date(Date.UTC(2026, 8, 24, 1, 0) + m * 60_000).toISOString();
    expect(meetingHours(at(0), at(5))).toBe(0.5);
    expect(meetingHours(at(0), at(44))).toBe(0.5);
    expect(meetingHours(at(0), at(45))).toBe(1);
    expect(meetingHours(at(0), at(90))).toBe(1.5);
    expect(meetingHours(at(0), at(0))).toBe(0.5);
    expect(() => meetingHours(at(10), at(0))).toThrow(/結束早於開始/);
    expect(() => meetingHours("x", at(0))).toThrow(/時間格式/);
  });

  describe("predictWorklog", () => {
    const base = { targetHours: 6.5, loggedHours: 0, fixed: [], meetings: [] };

    it("剩餘往下取到 0.5，依秒數比例、最大餘數法分配，總和剛好等於剩餘", () => {
      const r = predictWorklog({
        targetHours: 7,
        loggedHours: 0.3,
        fixed: [{ issueId: 100, hours: 1 }],
        meetings: [{ hours: 1 }],
        browse: [
          { issueId: 1, seconds: 100 },
          { issueId: 2, seconds: 100 },
          { issueId: 3, seconds: 100 },
          { issueId: 4, seconds: 0 },
        ],
      });
      // 7 − 0.3 − 1 − 1 = 4.7 → 4.5（9 格）；三張各 3 格
      expect(r.remaining).toBe(4.5);
      expect(r.rows).toEqual([
        { issueId: 100, hours: 1, source: "fixed" },
        { issueId: 1, hours: 1.5, source: "browse" },
        { issueId: 2, hours: 1.5, source: "browse" },
        { issueId: 3, hours: 1.5, source: "browse" },
        { issueId: 4, hours: 0, source: "browse" },
      ]);
      expect(r).toMatchObject({ fixedHours: 1, meetingHours: 1, browseHours: 4.5, total: 6.5 });
    });

    it("餘數：多出的格給餘數大的；同餘數給秒數多的，再同就照輸入順序", () => {
      // 剩 2h＝4 格；比例 5:3:2 → 2.0/1.2/0.8 格 → 先 2/1/0，剩 1 格給餘數最大的 #3（0.8）
      const r = predictWorklog({ ...base, targetHours: 2, browse: [{ issueId: 1, seconds: 500 }, { issueId: 2, seconds: 300 }, { issueId: 3, seconds: 200 }] });
      expect(r.rows.map((x) => x.hours)).toEqual([1, 0.5, 0.5]);
      // 剩 0.5h＝1 格、兩張同秒數 → 給先出現的
      const t = predictWorklog({ ...base, targetHours: 0.5, browse: [{ issueId: 1, seconds: 10 }, { issueId: 2, seconds: 10 }] });
      expect(t.rows.map((x) => x.hours)).toEqual([0.5, 0]);
    });

    it("邊界：全部秒數 0、剩餘 0、只有一張、已登超過目標", () => {
      const zero = predictWorklog({ ...base, browse: [{ issueId: 1, seconds: 0 }, { issueId: 2, seconds: 0 }] });
      expect(zero.rows.map((x) => x.hours)).toEqual([0, 0]);
      expect(zero).toMatchObject({ remaining: 6.5, browseHours: 0, total: 0 });

      const none = predictWorklog({ ...base, fixed: [{ issueId: 9, hours: 6.5 }], browse: [{ issueId: 1, seconds: 100 }] });
      expect(none).toMatchObject({ remaining: 0, browseHours: 0, total: 6.5 });

      const one = predictWorklog({ ...base, browse: [{ issueId: 1, seconds: 1 }] });
      expect(one.rows).toEqual([{ issueId: 1, hours: 6.5, source: "browse" }]);

      const over = predictWorklog({ ...base, loggedHours: 8, browse: [{ issueId: 1, seconds: 100 }] });
      expect(over).toMatchObject({ remaining: 0, browseHours: 0, total: 0 });
    });

    it("已在固定項的 issue 從 browse 剔除，不重複分配", () => {
      const r = predictWorklog({ ...base, targetHours: 3, fixed: [{ issueId: 1, hours: 1 }], browse: [{ issueId: 1, seconds: 900 }, { issueId: 2, seconds: 100 }] });
      expect(r.rows).toEqual([
        { issueId: 1, hours: 1, source: "fixed" },
        { issueId: 2, hours: 2, source: "browse" },
      ]);
      expect(r.total).toBe(3);
    });

    it("browse 同一張出現兩次就合併", () => {
      const r = predictWorklog({ ...base, targetHours: 1, browse: [{ issueId: 1, seconds: 10 }, { issueId: 1, seconds: 10 }] });
      expect(r.rows).toEqual([{ issueId: 1, hours: 1, source: "browse" }]);
    });
  });
});
