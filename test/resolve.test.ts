import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { main } from "../src/cli/main.ts";
import {
  applyBatch,
  applyResolve,
  batchStatusOptions,
  classifyBatch,
  classifyResolve,
  createClient,
  currentUser,
  findResolvedStatus,
  type Issue,
  loadBatch,
  orderChildrenFirst,
  type ResolveCandidate,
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
  assigned_to: { id: 7, name: "Test User" },
  ...extra,
});

/** 目前使用者就是 `raw` 預設的指派對象。 */
const ME: Route = { body: { user: { id: 7, login: "tester" } } };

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
    expect(by.get(21)).toEqual({ issue: mine[2], fields: { status_id: 3 }, warnings: [] });
    expect(by.get(30)!.optIn).toContain("臭蟲");
    expect([by.get(20)!.blocked, by.get(30)!.blocked]).toEqual([undefined, undefined]);
    expect(by.get(40)!.blocked).toContain("可轉：新建立、實作中");
    expect(by.get(40)!.fields).toEqual({});
  });
});

describe("classifyBatch", () => {
  const FIXED = { id: 6, name: "已修正", isClosed: false };
  const me = { id: 1, name: "我" };
  const bug = issue(30, { tracker: { id: 1, name: "臭蟲" }, author: { id: 9, name: "開立人" }, assignedTo: me });
  const task = issue(20, { author: { id: 9, name: "開立人" }, assignedTo: me });
  const loaded = {
    issues: [task, bug],
    allowed: new Map([
      [20, [{ id: 1, name: "新建立" }, { id: 3, name: "已解決" }]],
      [30, [{ id: 1, name: "新建立" }, { id: 6, name: "已修正" }]],
    ]),
    othersOpenChildren: new Map([[20, 2]]),
  };
  const by = (cs: ResolveCandidate[]) => new Map(cs.map((c) => [c.issue.id, c]));

  it("改成非關閉狀態＋轉回開立人：臭蟲不設門檻、不提醒子單；不允許的整張擋、連指派也不送", () => {
    const out = by(classifyBatch(loaded, { status: FIXED, assignee: { kind: "author" } }));
    expect(out.get(30)).toEqual({ issue: bug, fields: { status_id: 6, assigned_to_id: 9 }, warnings: [] });
    expect(out.get(20)!.blocked).toContain("可轉：新建立、已解決");
    expect(out.get(20)!.fields).toEqual({});
  });

  it("只換指派：已是那個人的擋下（沒有要改的）、讀不到開立人的擋下", () => {
    const noAuthor = issue(40, { assignedTo: me });
    const out = by(
      classifyBatch({ ...loaded, issues: [task, noAuthor] }, { assignee: { kind: "user", id: 1, name: "我" } }),
    );
    expect(out.get(20)!.blocked).toContain("沒有要改的");
    const toAuthor = by(classifyBatch({ ...loaded, issues: [task, noAuthor] }, { assignee: { kind: "author" } }));
    expect(toAuthor.get(20)!.fields).toEqual({ assigned_to_id: 9 });
    expect(toAuthor.get(20)!.warnings).toEqual([]);
    expect(toAuthor.get(40)!.blocked).toContain("讀不到開立人");
  });

  it("狀態和現在一樣就只送指派；什麼都沒選 → 全擋", () => {
    const out = by(classifyBatch(loaded, { status: { id: 1, name: "新建立", isClosed: false }, assignee: { kind: "author" } }));
    expect(out.get(20)!.fields).toEqual({ assigned_to_id: 9 });
    expect(classifyBatch(loaded, {}).every((c) => c.blocked === "還沒選要改什麼")).toBe(true);
  });
});

describe("batchStatusOptions", () => {
  const statuses = [
    { id: 1, name: "新建立", isClosed: false },
    { id: 3, name: "已解決", isClosed: true },
    { id: 6, name: "已修正", isClosed: false },
  ];
  it("取各張允許狀態的聯集、照全域順序；都不知道就給全部", () => {
    const issues = [issue(1), issue(2)];
    const allowed = new Map([
      [1, [{ id: 6, name: "已修正" }]],
      [2, [{ id: 3, name: "已解決" }]],
    ]);
    expect(batchStatusOptions({ statuses, issues, allowed }).map((s) => s.id)).toEqual([3, 6]);
    expect(batchStatusOptions({ statuses, issues, allowed: new Map() })).toEqual(statuses);
  });
});

describe("loadBatch", () => {
  it("可指派名單只問第一張候選；assignable: false 不問", async () => {
    const routes: Record<string, Route> = {
      "GET /users/current.json": ME,
      "GET /issue_statuses.json": STATUSES,
      "GET /issues.json": { body: { issues: [raw(1), raw(2)], total_count: 2 } },
      "GET /easy_autocompletes/allowed_issue_statuses.json": { body: [{ text: "已解決", value: 3 }] },
      "GET /easy_autocompletes/assignable_users.json": { body: [["", ""], { text: "用戶：", children: [{ "9": "開立人" }] }] },
    };
    const { fetch, calls } = fakeFetch(routes);
    const loaded = await loadBatch(createClient({ apiKey: "x", fetch }), 7);
    expect(loaded.assignable).toEqual({ users: [{ id: 9, name: "開立人" }], groups: [] });
    expect(calls.filter((c) => c.path.includes("assignable")).map((c) => c.query.get("issue_id"))).toEqual(["1"]);

    const again = fakeFetch(routes);
    const noAssign = await loadBatch(createClient({ apiKey: "x", fetch: again.fetch }), 7, { assignable: false });
    expect(noAssign.assignable).toBeUndefined();
    expect(again.calls.some((c) => c.path.includes("assignable"))).toBe(false);
  });
});

describe("previewResolve", () => {
  it("只取這個專案裡指派給我的；里程碑不問允許清單", async () => {
    const { fetch, calls } = fakeFetch({
      "GET /users/current.json": ME,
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

describe("applyBatch", () => {
  it("每張送各自的欄位（狀態＋指派）；有一張沒欄位就整批不送", async () => {
    const { fetch, calls } = fakeFetch(writableRoutes());
    const client = createClient({ apiKey: "x", fetch });
    await expect(applyBatch(client, [{ id: 1, fields: { status_id: 6 } }, { id: 2, fields: {} }])).rejects.toThrow(/#2 沒有要改/);
    expect(calls).toHaveLength(0);

    await applyBatch(client, [
      { id: 1, fields: { status_id: 6, assigned_to_id: 9 } },
      { id: 2, parentId: 1, fields: { assigned_to_id: 8 } },
    ]);
    const puts = calls.filter((c) => c.method === "PUT");
    expect(puts.map((c) => [c.path, JSON.parse(String(c.init.body))])).toEqual([
      ["/issues/2.json", { issue: { assigned_to_id: 8 } }],
      ["/issues/1.json", { issue: { status_id: 6, assigned_to_id: 9 } }],
    ]);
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
    "GET /users/current.json": ME,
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

  // 意圖（PJA-52 核准的第 5 項）：issue resolve 加 --apply 時，不送出預覽沒列過的單
  const listed = (...issues: ReturnType<typeof raw>[]): Record<string, Route> => ({
    ...base,
    "GET /issues.json": { body: { issues, total_count: issues.length } },
    "GET /easy_autocompletes/allowed_issue_statuses.json": { body: [{ text: "已解決", value: 3 }] },
  });
  const bug = raw(3, { tracker: { id: 1, name: "臭蟲" } });
  const puts = (calls: Call[]) => calls.filter((c) => c.method === "PUT").map((c) => c.path);
  /** help 裡印出的 --apply 指令，照 shell 的雙引號規則切成 argv。 */
  const printedCommand = (out: string) => {
    const line = /pj-axi (issue resolve .*--apply)/.exec(out)?.[1] ?? "";
    return [...line.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]!);
  };

  it("照預覽印出的指令 --apply：預覽後才指派進來的單不送，列在 skipped", async () => {
    const preview = await run(["issue", "resolve", "7"], listed(raw(1), raw(2)));
    expect(printedCommand(preview.out)).toEqual(["issue", "resolve", "7", "--only", "1,2", "--apply"]);

    const { code, out, calls } = await run(printedCommand(preview.out), writableRoutes(listed(raw(1), raw(2), raw(4))));
    expect(code).toBe(0);
    expect(puts(calls)).toEqual(["/issues/1.json", "/issues/2.json"]);
    expect(out).toMatch(/skipped\[1\]\{id,subject,reason\}:\n\s+4,s4,沒列在 --only/);
  });

  it("印出的指令保留 --include-bugs 與含空白的 --notes-file 路徑，--except 排除的不在 --only", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pj axi "));
    const note = join(dir, "結案 說明.txt");
    writeFileSync(note, "需求單結案");
    const preview = await run(["issue", "resolve", "7", "--include-bugs", "--except", "1", "--notes-file", note], listed(raw(1), bug));
    const argv = printedCommand(preview.out);
    expect(argv).toEqual(["issue", "resolve", "7", "--include-bugs", "--notes-file", note, "--only", "3", "--apply"]);

    const { calls } = await run(argv, writableRoutes(listed(raw(1), bug)));
    rmSync(dir, { recursive: true });
    expect(puts(calls)).toEqual(["/issues/3.json"]);
    expect(JSON.parse(String(calls.find((c) => c.method === "PUT")!.init.body))).toEqual({ issue: { status_id: 3, notes: "需求單結案" } });
  });

  it("--apply 的結果表有標題，並印出送出那幾張的提醒", async () => {
    const child = raw(9, { parent: { id: 1 }, assigned_to: { id: 8, name: "別人" } });
    const routes = listed(raw(1));
    routes["GET /issues.json"] = (c) => ({ body: { issues: c.query.get("assigned_to_id") === "me" ? [raw(1)] : [raw(1), child] } });
    const { out } = await run(["issue", "resolve", "7", "--apply"], writableRoutes(routes));
    expect(out).toMatch(/results\[1\]\{id,subject,ok,changed\}:\n\s+1,s1,true,status_id/);
    expect(out).toMatch(/warnings\[1\]:.*#1：底下還有 1 張不是你的未結案子單/);
  });

  it.each([
    ["--except 打錯編號", ["--except", "20"], "#20"],
    ["--only 列了不在候選內的單", ["--only", "1,20"], "#20：不在候選內"],
    ["--only 列了不能送的單", ["--only", "1,3"], "#3：臭蟲"],
  ])("%s → --apply 整批不送並說明原因", async (_name, flags, reason) => {
    const { code, out, calls } = await run(["issue", "resolve", "7", ...flags, "--apply"], writableRoutes(listed(raw(1), bug)));
    expect(code).toBe(2);
    expect(out).toContain(reason);
    expect(puts(calls)).toEqual([]);
  });

  it("預覽後全部結案了：帶 --only 的 --apply 擋下，不當成沒事", async () => {
    const { code, out } = await run(["issue", "resolve", "7", "--only", "1", "--apply"], listed());
    expect(code).toBe(2);
    expect(out).toContain("#1：不在候選內");
    expect(out).toContain("預覽後已結案");
  });

  it("--only 沒給任何編號 → 不退回全部送出", async () => {
    const { code, out, calls } = await run(["issue", "resolve", "7", "--only", "", "--apply"], writableRoutes(listed(raw(1))));
    expect(code).toBe(2);
    expect(out).toContain("--only 沒有給任何 issue 編號");
    expect(puts(calls)).toEqual([]);
  });
});
