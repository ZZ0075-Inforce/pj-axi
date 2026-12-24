// 意圖來源：PJA-36「不再靜默丟欄位，並核對建立與甘特的寫入結果」——使用者給錯的欄位要講出來，
// 伺服器沒照送出值寫入的欄位不可回報成功，查不到允許狀態不可當成可以轉。

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeCtx } from "../src/cli/context.ts";
import { main } from "../src/cli/main.ts";
import {
  applyCreatePlan,
  applyPlan,
  createClient,
  type GanttIssue,
  loadBatch,
  previewUpdates,
  UPDATE_FIELDS,
  validateCreatePlan,
  validateUpdatePlan,
  workdays,
} from "../src/core/index.ts";
import { createdIssue, fakeFetch, type Route } from "./fake-fetch.ts";

async function run(argv: string[], routes: Record<string, Route>) {
  let out = "";
  const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
    out += String(chunk);
    return true;
  });
  const { fetch, calls } = fakeFetch(routes);
  const code = await main(argv, () => makeCtx({ LAWPJ_API_KEY: "x" }, fetch));
  spy.mockRestore();
  return { code, out, calls };
}

function planFile(content: unknown): string {
  const path = join(mkdtempSync(join(tmpdir(), "pj-axi-check-")), "plan.json");
  writeFileSync(path, JSON.stringify(content));
  return path;
}

const rawIssue = (id: number, over: Record<string, unknown> = {}) => ({
  id,
  subject: `工項 ${id}`,
  project: { id: 7, name: "ITG000-000 範例" },
  tracker: { id: 5, name: "任務" },
  status: { id: 1, name: "新建立" },
  ...over,
});

afterEach(() => {
  process.exitCode = undefined;
  vi.restoreAllMocks();
});

describe("issue create：不認得的鍵", () => {
  const plan = (node: Record<string, unknown>, top: Record<string, unknown> = {}) => () =>
    validateCreatePlan({ mode: "issue", key: 50, ...top, tree: [{ subject: "父", ...node }] });

  it.each([
    ["把 children 寫成 subtasks", plan({ subtasks: [{ subject: "子" }] }), "subtasks"],
    ["tracker_id 放在節點上", plan({ tracker_id: 6 }), "tracker_id"],
    ["欄位名打錯", plan({ estimate_hours: 4 }), "estimate_hours"],
    ["子節點裡打錯", plan({ children: [{ subject: "子", due: "2026-12-31" }] }), "due"],
    ["plan 層打錯", plan({}, { trackerId: 6 }), "trackerId"],
    ["children 不是陣列", plan({ children: { subject: "子" } }), "children"],
  ])("%s → 報錯並指出是哪個鍵", (_name, validate, key) => {
    expect(validate).toThrow(expect.objectContaining({ code: "invalid_input", message: expect.stringContaining(key) }));
  });

  it("認得的鍵全部放行", () => {
    const node = {
      subject: "父",
      estimated_hours: 4,
      start_date: "2026-12-01",
      due_date: "2026-12-05",
      description: "d",
      assigned_to_id: 651,
      priority_id: 2,
      children: [{ subject: "子" }],
    };
    expect(validateCreatePlan({ mode: "issue", key: 50, tracker_id: 5, tree: [node] }).nodeCount).toBe(2);
  });
});

describe("issue update：清空欄位", () => {
  it.each(UPDATE_FIELDS.flatMap((f) => [[f, ""] as const, [f, "  "] as const, [f, null] as const]))(
    "%s 給 %j → 回不支援清空，即使同一筆還有別的欄位",
    (field, value) => {
      const other = field === "notes" ? { status_id: 3 } : { notes: "延後" };
      expect(() => validateUpdatePlan({ targets: [{ key: 214808, ...other, [field]: value }] })).toThrow(
        expect.objectContaining({ code: "invalid_input", message: expect.stringMatching(new RegExp(`不支援清空.*${field}`)) }),
      );
    },
  );

  it("done_ratio 0 是正常值", () => {
    expect(validateUpdatePlan({ targets: [{ key: 1, done_ratio: 0 }] }).targets[0]!.fields).toEqual({ done_ratio: 0 });
  });
});

describe("issue create：比對 POST 回應", () => {
  const target = { projectId: 7, projectName: "P", trackerId: 5, trackerName: "任務", parentIssueId: 50, defaultAssigneeId: 651 };
  const node = { subject: "工項", start_date: "2026-12-01", due_date: "2026-12-05", estimated_hours: 4 };

  it.each([
    ["tracker_id", { tracker: { id: 4, name: "臭蟲" } }],
    ["parent_issue_id", { parent: undefined }],
    ["assigned_to_id", { assigned_to: { id: 9, name: "別人" } }],
    ["start_date", { start_date: "2026-12-02" }],
    ["due_date", { due_date: null }],
    ["estimated_hours", { estimated_hours: null }],
  ])("回應的 %s 和送出的不同 → 列進 notApplied、ok false，保留 id", async (field, override) => {
    const { fetch } = fakeFetch({ "POST /issues.json": (c) => createdIssue(c, 100, override) });
    const plan = validateCreatePlan({ mode: "issue", key: 50, tree: [node] });
    const { results, summary } = await applyCreatePlan(createClient({ apiKey: "x", fetch }), plan, target);
    expect(results[0]).toMatchObject({ ok: false, id: 100, notApplied: [field] });
    expect(results[0]!.error).toContain("不要重建");
    expect(summary).toEqual({ ok: 0, fail: 1, total: 1 });
  });

  it("回應和送出值一致 → ok，沒有 notApplied", async () => {
    const { fetch } = fakeFetch({ "POST /issues.json": (c) => createdIssue(c, 100) });
    const plan = validateCreatePlan({ mode: "issue", key: 50, tree: [node] });
    const { results } = await applyCreatePlan(createClient({ apiKey: "x", fetch }), plan, target);
    expect(results[0]).toEqual({ subject: "工項", ok: true, id: 100, url: expect.stringContaining("/issues/100") });
  });

  it("CLI：已建立但欄位不符時講明不要重建、子節點照建", async () => {
    let next = 100;
    const r = await run(
      ["issue", "create", "--plan", planFile({ mode: "issue", key: 50, tree: [{ ...node, children: [{ subject: "子" }] }] }), "--apply"],
      {
        "GET /users/current.json": { body: { user: { id: 651, login: "u" } } },
        "GET /trackers.json": { body: { trackers: [{ id: 5, name: "任務" }] } },
        "GET /issues/50.json": { body: { issue: rawIssue(50) } },
        "POST /issues.json": (c) => createdIssue(c, next++, next === 101 ? { start_date: "2026-12-02" } : {}),
      },
    );
    expect(r.code).toBe(1);
    expect(r.out).toContain("start_date");
    expect(r.out).toContain("pj-axi issue get 100");
    expect(r.out).toContain("不要重建");
    expect(r.out).not.toContain("再跑一次");
    expect(r.calls.filter((c) => c.method === "POST")).toHaveLength(2);
  });
});

describe("gantt set：改完起訖後讀回", () => {
  const window = workdays("2026-12-21", 5);
  const issue = (id: number): GanttIssue => ({
    id,
    name: `工作${id}`,
    projectId: 7,
    estimatedHours: 8,
    spentHours: 0,
    closed: false,
    startDate: "2026-12-01",
    dueDate: "2026-12-05",
    resources: {},
  });
  const edits = [50, 51].map((issueId) => ({ issueId, date: "2026-12-22", hours: 2 }));
  const bulk = "PUT /easy_gantt_resources/bulk_update_or_create.json";
  const moved = { body: { issue: rawIssue(51, { start_date: "2026-12-22", due_date: "2026-12-22" }) } };

  async function apply(readBack50: Route) {
    const { fetch, calls } = fakeFetch({
      "PUT /issues/50.json": { status: 204 },
      "PUT /issues/51.json": { status: 204 },
      "GET /issues/50.json": readBack50,
      "GET /issues/51.json": moved,
      [bulk]: { body: {} },
    });
    const r = await applyPlan(createClient({ apiKey: "x", fetch }), { issues: [issue(50), issue(51)], edits, window, userId: 651 });
    const sent = JSON.parse(String(calls.find((c) => c.path.includes("bulk"))!.init.body)) as { resources: { issue_id: number }[] };
    return { r, written: sent.resources.map((x) => x.issue_id) };
  }

  it("起訖被靜默忽略 → 那張 ok false、分配不寫，其他張照寫", async () => {
    const { r, written } = await apply({ body: { issue: rawIssue(50, { start_date: "2026-12-01", due_date: "2026-12-05" }) } });
    expect(r.dateResults).toEqual([
      { issueId: 50, ok: false, error: expect.stringContaining("start_date, due_date") },
      { issueId: 51, ok: true },
    ]);
    expect(r.skippedIssueIds).toEqual([50]);
    expect(written).toEqual([51]);
  });

  it("讀回失敗 → 沒核對到，一樣不寫分配", async () => {
    const { r, written } = await apply({ status: 503 });
    expect(r.dateResults[0]).toEqual({ issueId: 50, ok: false, error: expect.stringContaining("PUT 成功但讀回失敗") });
    expect(written).toEqual([51]);
  });

  it("CLI：讀回失敗時說沒確認改成，並指向 gantt get", async () => {
    const plan = planFile({ from: "2026-12-21", to: "2026-12-25", cells: [{ issue: 50, date: "2026-12-22", hours: 2 }] });
    const r = await run(["gantt", "set", "--plan", plan, "--apply"], {
      "GET /users/current.json": { body: { user: { id: 1, login: "u" } } },
      "GET /easy_gantt_resources/data.json": {
        body: { easy_resource_data: { issues: [{ id: 50, name: "工作50", project_id: 7, estimated_hours: 8, resources: {} }] } },
      },
      "PUT /issues/50.json": { status: 204 },
      "GET /issues/50.json": { status: 503 },
    });
    expect(r.code).toBe(1);
    expect(r.out).toContain("起訖沒確認改成");
    expect(r.out).toContain("pj-axi gantt get --from 2026-12-21 --to 2026-12-25");
  });
});

describe("允許狀態／可指派清單查詢出錯", () => {
  const base: Record<string, Route> = {
    "GET /issue_statuses.json": { body: { issue_statuses: [{ id: 1, name: "新建立" }, { id: 3, name: "已解決" }, { id: 5, name: "已結束" }] } },
    "GET /issues/7.json": { body: { issue: rawIssue(7) } },
  };
  const broken: [string, Route][] = [
    ["503", { status: 503 }],
    ["500", { status: 500 }],
    ["維護頁（200 HTML）", { text: "<!DOCTYPE html><title>維護中</title>" }],
  ];

  it.each(broken)("issue update 預覽：允許狀態回 %s → 失敗，--apply 不寫入", async (_name, reply) => {
    const plan = planFile({ targets: [{ key: 7, status_id: 5, notes: "已結束，請確認" }] });
    const r = await run(["issue", "update", "--plan", plan, "--apply"], {
      ...base,
      "GET /easy_autocompletes/allowed_issue_statuses.json": reply,
    });
    expect(r.code).toBe(1);
    expect(r.out).toContain("allowed_issue_statuses");
    expect(r.calls.every((c) => c.method === "GET")).toBe(true);
  });

  it.each(broken)("可指派清單回 %s → 失敗，不退回專案成員", async (_name, reply) => {
    const { fetch, calls } = fakeFetch({ ...base, "GET /easy_autocompletes/assignable_users.json": reply });
    await expect(previewUpdates(createClient({ apiKey: "x", fetch }), [{ key: 7, fields: { assigned_to_id: 9 } }])).rejects.toThrow(/assignable_users/);
    expect(calls.some((c) => c.path.includes("memberships"))).toBe(false);
  });

  it("issue resolve 的候選清單：允許狀態回 503 → 失敗，不當成不知道", async () => {
    const { fetch } = fakeFetch({
      ...base,
      "GET /users/current.json": { body: { user: { id: 1, login: "u" } } },
      "GET /issues.json": { body: { issues: [rawIssue(7, { assigned_to: { id: 1, name: "U" } })], total_count: 1 } },
      "GET /easy_autocompletes/allowed_issue_statuses.json": { status: 503 },
    });
    await expect(loadBatch(createClient({ apiKey: "x", fetch }), 7)).rejects.toThrow(/allowed_issue_statuses/);
  });

  it.each([401, 403, 404])("端點回 %i（不開放或不存在）→ 照舊不擋", async (status) => {
    const { fetch } = fakeFetch({ ...base, "GET /easy_autocompletes/allowed_issue_statuses.json": { status } });
    const [p] = await previewUpdates(createClient({ apiKey: "x", fetch }), [{ key: 7, fields: { status_id: 5 } }]);
    expect(p!.after.status).toBe("已結束");
  });
});
