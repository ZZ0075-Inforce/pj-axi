import { describe, expect, it, vi } from "vitest";
import { main } from "../src/cli/main.ts";
import {
  applyResolve,
  classifyResolve,
  createClient,
  currentUser,
  findResolvedStatus,
  type Issue,
  orderChildrenFirst,
  previewResolve,
} from "../src/core/index.ts";
import { type Call, fakeFetch, type Route } from "./fake-fetch.ts";

const RESOLVED = { id: 3, name: "已解決", isClosed: true };
const STATUSES = {
  body: {
    issue_statuses: [
      { id: 1, name: "新建立" },
      { id: 3, name: "已解決", is_closed: true },
      { id: 11, name: "追蹤 " },
    ],
  },
};

function issue(id: number, extra: Partial<Issue> = {}): Issue {
  return {
    id,
    subject: `s${id}`,
    project: { id: 7, name: "ITG025-190 P" },
    tracker: { id: 5, name: "任務" },
    status: { id: 1, name: "新建立" },
    description: "",
    url: `https://x/issues/${id}`,
    ...extra,
  };
}

/** API 形狀的 issue（給 fakeFetch 回）。 */
const raw = (id: number, extra: Record<string, unknown> = {}) => ({
  id,
  subject: `s${id}`,
  project: { id: 7, name: "ITG025-190 P" },
  tracker: { id: 5, name: "任務" },
  status: { id: 1, name: "新建立" },
  ...extra,
});

describe("orderChildrenFirst", () => {
  it("孫→子→父，不相干的維持原順序", () => {
    const out = orderChildrenFirst([{ id: 1 }, { id: 9 }, { id: 2, parentId: 1 }, { id: 3, parentId: 2 }, { id: 4, parentId: 99 }]);
    expect(out.map((i) => i.id)).toEqual([3, 2, 1, 9, 4]);
  });

  it("父子成環也不漏不重", () => {
    const out = orderChildrenFirst([{ id: 1, parentId: 2 }, { id: 2, parentId: 1 }, { id: 5, parentId: 5 }]);
    expect(out.map((i) => i.id).sort()).toEqual([1, 2, 5]);
  });
});

describe("findResolvedStatus", () => {
  it("名稱 trim 後比對；沒有就丟並列出現有的", () => {
    expect(findResolvedStatus([{ id: 3, name: "已解決 ", isClosed: true }]).id).toBe(3);
    expect(() => findResolvedStatus([{ id: 1, name: "新建立", isClosed: false }])).toThrow(/沒有「已解決」/);
  });
});

describe("classifyResolve", () => {
  it("里程碑略過、不允許的擋、臭蟲要選入、別人的未結案子單提醒、允許清單不明不擋", () => {
    const mine = [
      issue(10, { tracker: { id: 20, name: "里程碑 " } }),
      issue(20),
      issue(21, { parentId: 20 }),
      issue(30, { tracker: { id: 1, name: "臭蟲" } }),
      issue(40),
    ];
    const projectOpen = [...mine, issue(22, { parentId: 20 }), issue(23, { parentId: 20 }), issue(50, { parentId: 10 })];
    const allowed = new Map([
      [20, [{ id: 1, name: "新建立" }, { id: 3, name: "已解決" }]],
      [21, [{ id: 1, name: "新建立" }, { id: 3, name: "已解決" }]],
      [30, undefined],
      [40, [{ id: 1, name: "新建立" }, { id: 2, name: "實作中" }]],
    ]);
    const { candidates, skipped } = classifyResolve({ mine, projectOpen, allowed, status: RESOLVED });
    expect(skipped).toEqual([{ id: 10, subject: "s10", reason: expect.stringContaining("里程碑") }]);
    expect(candidates.map((c) => c.issue.id)).toEqual([21, 20, 30, 40]);
    const by = new Map(candidates.map((c) => [c.issue.id, c]));
    expect(by.get(20)!.warnings).toEqual([expect.stringContaining("2 張不是你的")]);
    expect(by.get(21)).toEqual({ issue: mine[2], warnings: [] });
    expect(by.get(30)!.optIn).toContain("臭蟲");
    expect([by.get(20)!.blocked, by.get(30)!.blocked]).toEqual([undefined, undefined]);
    expect(by.get(40)!.blocked).toContain("可轉：新建立、實作中");
  });
});

describe("previewResolve", () => {
  it("只取這個專案裡指派給我的；里程碑不問允許清單", async () => {
    const { fetch, calls } = fakeFetch({
      "GET /issue_statuses.json": STATUSES,
      "GET /issues.json": (c) =>
        c.query.get("assigned_to_id") === "me"
          ? { body: { issues: [raw(1), raw(2, { tracker: { id: 20, name: "里程碑 " } }), raw(3, { project: { id: 8, name: "子專案" } })], total_count: 3 } }
          : { body: { issues: [raw(1), raw(4, { parent: { id: 1 } })], total_count: 2 } },
      "GET /easy_autocompletes/allowed_issue_statuses.json": { body: [{ text: "已解決", value: 3 }] },
    });
    const p = await previewResolve(createClient({ apiKey: "x", fetch }), 7);
    expect(p.status.id).toBe(3);
    expect(p.candidates.map((c) => c.issue.id)).toEqual([1]);
    expect(p.candidates[0]!.warnings).toEqual([expect.stringContaining("1 張不是你的")]);
    expect(p.skipped.map((s) => s.id)).toEqual([2]);
    const mineQ = calls.find((c) => c.path === "/issues.json" && c.query.get("assigned_to_id") === "me")!.query;
    expect([mineQ.get("project_id"), mineQ.get("status_id")]).toEqual(["7", "o"]);
    expect(calls.filter((c) => c.path.includes("allowed")).map((c) => c.query.get("issue_id"))).toEqual(["1"]);
  });

  it("沒有我的未結案 → 空清單，不再多打 API", async () => {
    const { fetch, calls } = fakeFetch({ "GET /issue_statuses.json": STATUSES, "GET /issues.json": { body: { issues: [], total_count: 0 } } });
    const p = await previewResolve(createClient({ apiKey: "x", fetch }), 7);
    expect(p.candidates).toEqual([]);
    expect(calls.filter((c) => c.path === "/issues.json")).toHaveLength(1);
  });
});

/** PUT 後讀回：記下每張被改成的狀態。 */
function writableRoutes(extra: Record<string, Route> = {}) {
  const state = new Map<number, number>();
  const routes: Record<string, Route> = { ...extra };
  for (const id of [1, 2, 3]) {
    routes[`PUT /issues/${id}.json`] = (c: Call) => {
      const sid = (JSON.parse(String(c.init.body)) as { issue: { status_id: number } }).issue.status_id;
      if (id !== 3) state.set(id, sid); // #3 模擬 workflow 靜默忽略
      return { status: 204 };
    };
    routes[`GET /issues/${id}.json`] = () => ({
      body: { issue: raw(id, { status: state.get(id) === 3 ? { id: 3, name: "已解決", is_closed: true } : { id: 1, name: "新建立" } }) },
    });
  }
  return routes;
}

describe("applyResolve", () => {
  it("子單先送、帶 status_id（與選填 notes），讀回沒變的列 notApplied", async () => {
    const { fetch, calls } = fakeFetch(writableRoutes());
    const { results, summary } = await applyResolve(
      createClient({ apiKey: "x", fetch }),
      [{ id: 1 }, { id: 2, parentId: 1 }, { id: 3 }],
      3,
      { notes: "  需求單結案  " },
    );
    const puts = calls.filter((c) => c.method === "PUT");
    expect(puts.map((c) => c.path)).toEqual(["/issues/2.json", "/issues/1.json", "/issues/3.json"]);
    expect(JSON.parse(String(puts[0]!.init.body))).toEqual({ issue: { status_id: 3, notes: "需求單結案" } });
    expect(results.find((r) => r.key === 3)).toMatchObject({ ok: false, notApplied: ["status_id"] });
    expect(summary).toEqual({ ok: 2, fail: 1, total: 3 });
  });

  it("沒選任何 issue → 丟", async () => {
    const { fetch } = fakeFetch({});
    await expect(applyResolve(createClient({ apiKey: "x", fetch }), [], 3)).rejects.toThrow(/沒有選/);
  });
});

describe("cli issue resolve", () => {
  function run(argv: string[], routes: Record<string, Route>) {
    const { fetch, calls } = fakeFetch(routes);
    const client = createClient({ apiKey: "x", fetch });
    let out = "";
    const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
      out += String(chunk);
      return true;
    });
    return main(argv, () => ({ client, me: () => currentUser(client) })).then((code) => {
      spy.mockRestore();
      process.exitCode = undefined;
      return { code, out, calls };
    });
  }
  const base: Record<string, Route> = {
    "GET /issue_statuses.json": STATUSES,
    "GET /issues.json": { body: { issues: [raw(1), raw(2), raw(3, { tracker: { id: 1, name: "臭蟲" } })], total_count: 3 } },
    "GET /easy_autocompletes/allowed_issue_statuses.json": (c) =>
      c.query.get("issue_id") === "2" ? { body: [{ text: "新建立", value: 1 }] } : { body: [{ text: "已解決", value: 3 }] },
  };

  it("預覽不寫入，send 欄寫出不送的原因", async () => {
    const { code, out, calls } = await run(["issue", "resolve", "7"], base);
    expect(code).toBe(0);
    expect(out).toContain("mode: preview");
    expect(out).toContain("willSend: 1");
    expect(out).toContain("不送：workflow 不允許");
    expect(out).toContain("--include-bugs");
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
  });

  it("--apply 只送可送的；--include-bugs 選入臭蟲、--except 排除", async () => {
    const { out, calls } = await run(["issue", "resolve", "7", "--include-bugs", "--except", "#1", "--apply"], writableRoutes(base));
    expect(out).toContain("mode: applied");
    expect(calls.filter((c) => c.method === "PUT").map((c) => c.path)).toEqual(["/issues/3.json"]);
  });
});
