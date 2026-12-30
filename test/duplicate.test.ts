// 意圖來源（PJA-52 第 6 項）：issue create 重跑同一份 plan 時先擋下，不再多建一套刪不掉的 issue。
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { main } from "../src/cli/main.ts";
import { createClient, currentUser } from "../src/core/index.ts";
import { type Call, createdIssue, fakeFetch, type Route } from "./fake-fetch.ts";

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

const PROJECT = { id: 7, name: "ITX999-001 示範專案" };
const NEW = { id: 1, name: "新建立" };
const CLOSED = { id: 5, name: "已結束", is_closed: true };

type Existing = { id: number; subject: string; project?: typeof PROJECT; status?: typeof NEW | typeof CLOSED; parent?: { id: number } };

const row = (i: Existing) => ({ project: PROJECT, tracker: { id: 5, name: "任務" }, status: NEW, ...i });

/** 照 Redmine 的清單行為回：不給 status_id 只回未結案、每頁最多 100 筆。 */
function issueList(all: Existing[]): Route {
  return ({ query }: Call) => {
    const parent = query.get("parent_id");
    const project = query.get("project_id");
    const rows = all
      .map(row)
      .filter((i) => query.get("status_id") === "*" || i.status !== CLOSED)
      .filter((i) => !parent || i.parent?.id === Number(parent))
      // project_id 連子專案的單一起回
      .filter((i) => !project || [Number(project), 70].includes(i.project.id));
    const offset = Number(query.get("offset") ?? 0);
    const limit = Math.min(Number(query.get("limit") ?? 25), 100);
    return { body: { issues: rows.slice(offset, offset + limit), total_count: rows.length } };
  };
}

async function create(plan: unknown, list: Route, ...flags: string[]) {
  const path = join(mkdtempSync(join(tmpdir(), "pj-axi-")), "plan.json");
  writeFileSync(path, JSON.stringify(plan));
  const { fetch, calls } = fakeFetch({
    "GET /users/current.json": { body: { user: { id: 651, login: "wang", firstname: "小明", lastname: "王" } } },
    "GET /trackers.json": { body: { trackers: [{ id: 5, name: "任務" }] } },
    "GET /issues/214808.json": { body: { issue: row({ id: 214808, subject: "示範父單" }) } },
    "GET /projects/7.json": { body: { project: PROJECT } },
    "GET /issues.json": list,
    "POST /issues.json": (call) => createdIssue(call, 214900),
  });
  const client = createClient({ apiKey: "x", fetch });
  let out = "";
  const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
    out += String(chunk);
    return true;
  });
  const code = await main(["issue", "create", "--plan", path, ...flags], () => ({ client, me: () => currentUser(client) }));
  spy.mockRestore();
  return { code, out, posts: calls.filter((c) => c.method === "POST").length };
}

const PLAN = { mode: "issue", key: 214808, tree: [{ subject: "[PG]上線 checklist" }, { subject: "撰寫測試" }] };
const under = { id: 214808 };
const DONE: Existing = { id: 214850, subject: "撰寫測試", status: CLOSED, parent: under };
const URL_DONE = "https://lawpj.lawbroker.com.tw/issues/214850";

describe("issue create 遇到同名的單", () => {
  it("預覽列出已關閉的同名單：編號、狀態、網址", async () => {
    const r = await create(PLAN, issueList([DONE]));
    expect(r.code).toBe(0);
    expect(r.out).toContain("duplicates[1]");
    for (const s of ["214850", "撰寫測試", "已結束", URL_DONE, "--allow-duplicate"]) expect(r.out).toContain(s);
    expect(r.posts).toBe(0);
  });

  it("--apply 回 invalid_input、一張都不建，錯誤裡看得到已有的單", async () => {
    const r = await create(PLAN, issueList([DONE]), "--apply");
    expect(r.code).toBe(1);
    expect(r.out).toContain("invalid_input");
    for (const s of ["#214850", "已結束", URL_DONE]) expect(r.out).toContain(s);
    expect(r.posts).toBe(0);
  });

  it("加 --allow-duplicate 照建，仍列出同名的單", async () => {
    const r = await create(PLAN, issueList([DONE]), "--apply", "--allow-duplicate");
    expect(r.code).toBe(0);
    expect(r.posts).toBe(2);
    expect(r.out).toContain("duplicates[1]");
  });

  it("標題只是包含該字、或掛在別的父單下，不算同名", async () => {
    const r = await create(
      PLAN,
      issueList([
        { id: 214851, subject: "撰寫測試報告", parent: under },
        { id: 214852, subject: "撰寫測試", parent: { id: 111 } },
      ]),
      "--apply",
    );
    expect(r.code).toBe(0);
    expect(r.posts).toBe(2);
    expect(r.out).not.toContain("duplicates");
  });

  it("同名單排在第二頁也擋得到", async () => {
    const filler = Array.from({ length: 130 }, (_, i) => ({ id: 214000 + i, subject: `工項 ${i}`, parent: under }));
    const r = await create(PLAN, issueList([...filler, DONE]), "--apply");
    expect(r.code).toBe(1);
    expect(r.out).toContain("#214850");
    expect(r.posts).toBe(0);
  });

  const requirement = { mode: "requirement", key: "7", tracker_id: 5, tree: [{ subject: "撰寫測試" }] };

  it("requirement 模式：擋頂層的同名單", async () => {
    const r = await create(requirement, issueList([{ ...DONE, parent: undefined }]), "--apply");
    expect(r.code).toBe(1);
    expect(r.out).toContain("#214850");
    expect(r.posts).toBe(0);
  });

  it("requirement 模式：子單與子專案的同名單不算", async () => {
    const r = await create(
      requirement,
      issueList([DONE, { id: 214853, subject: "撰寫測試", project: { id: 70, name: "子專案" } }]),
      "--apply",
    );
    expect(r.code).toBe(0);
    expect(r.posts).toBe(1);
  });

  it.each([
    { flags: [], posts: 0 },
    { flags: ["--apply"], posts: 2 },
  ])("清單查詢失敗時寫明沒有檢查同名 $flags", async ({ flags, posts }) => {
    const r = await create(PLAN, { status: 403 }, ...flags);
    expect(r.code).toBe(0);
    expect(r.out).toContain("沒有檢查同名");
    expect(r.posts).toBe(posts);
  });
});
