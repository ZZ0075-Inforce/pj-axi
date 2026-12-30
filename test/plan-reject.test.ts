// 意圖來源（PJA-72）：issue update 與 issue create 的 plan 寫錯欄位或格式時，整批不送，不再略過後照寫。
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

const ISSUE = {
  id: 214808,
  subject: "示範單",
  project: { id: 7, name: "ITX999-001 示範專案" },
  tracker: { id: 5, name: "任務" },
  status: { id: 3, name: "已解決" },
};

/** 整套寫入路由都接得起來：plan 沒被擋下時，寫入一定會出現在 `writes`。 */
async function apply(command: "create" | "update", plan: unknown) {
  const path = join(mkdtempSync(join(tmpdir(), "pj-axi-")), "plan.json");
  writeFileSync(path, JSON.stringify(plan));
  const { fetch, calls } = fakeFetch({
    "GET /users/current.json": { body: { user: { id: 651, login: "wang", firstname: "小明", lastname: "王" } } },
    "GET /trackers.json": { body: { trackers: [{ id: 5, name: "任務" }] } },
    "GET /issue_statuses.json": { body: { issue_statuses: [{ id: 3, name: "已解決" }] } },
    "GET /issues/214808.json": { body: { issue: ISSUE } },
    "PUT /issues/214808.json": {},
    "POST /issues.json": (call) => createdIssue(call, 214900),
  });
  const client = createClient({ apiKey: "x", fetch });
  let out = "";
  const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
    out += String(chunk);
    return true;
  });
  const code = await main(["issue", command, "--plan", path, "--apply"], () => ({ client, me: () => currentUser(client) }));
  spy.mockRestore();
  return { code, out, writes: calls.filter((c) => c.method === "PUT" || c.method === "POST") };
}

describe("issue update 的 plan 寫錯就整批不送", () => {
  const good = { key: 214808, notes: "已修正" };

  it.each([
    { title: "欄位名寫錯（status）", plan: { targets: [good, { ...good, status: 6 }] }, says: ["#214808", "status", "status_id"] },
    { title: "欄位寫在最外層", plan: { status_id: 3, targets: [good] }, says: ["status_id", "targets"] },
    { title: "notes 給物件", plan: { targets: [{ key: 214808, notes: { text: "已修正" } }] }, says: ["#214808", "notes", "text"] },
    { title: "status_id 給狀態名稱", plan: { targets: [{ ...good, status_id: "已解決" }] }, says: ["#214808", "status_id", "已解決"] },
    { title: "日期用斜線", plan: { targets: [{ ...good, due_date: "2026/12/31" }] }, says: ["#214808", "due_date", "2026/12/31"] },
    { title: "預估工時是 0", plan: { targets: [{ ...good, estimated_hours: 0 }] }, says: ["#214808", "estimated_hours", "0"] },
    { title: "key 不是整數", plan: { targets: [good, { key: "214808a", notes: "n" }] }, says: ["targets[1]", "214808a"] },
  ])("$title", async ({ plan, says }) => {
    const r = await apply("update", plan);
    expect(r.code).toBe(1);
    expect(r.out).toContain("invalid_input");
    for (const s of says) expect(r.out).toContain(s);
    expect(r.writes).toEqual([]);
  });
});

describe("issue create 的 plan 格式錯就整批不送", () => {
  const plan = (node: Record<string, unknown>) => ({ mode: "issue", key: 214808, tree: [{ subject: "好的" }, { subject: "子", ...node }] });

  it.each([
    { field: "estimated_hours", value: "4h" },
    { field: "due_date", value: "2026/12/31" },
    { field: "assigned_to_id", value: "李小華" },
    { field: "priority_id", value: "高" },
  ])("$field 寫成 $value", async ({ field, value }) => {
    const r = await apply("create", plan({ [field]: value }));
    expect(r.code).toBe(1);
    expect(r.out).toContain("invalid_input");
    for (const s of ["「子」", field, value]) expect(r.out).toContain(s);
    expect(r.writes).toEqual([]);
  });

  // 意圖來源：物件硬轉成字串會以 "[object Object]" 建進 LawPJ，而 issue 刪不掉
  it.each([
    { title: "subject 給物件", node: { subject: { text: "子任務" } }, says: ["subject", "字串", "子任務"] },
    { title: "subject 給數字", node: { subject: 20261230 }, says: ["subject", "字串", "20261230"] },
    { title: "description 給物件", node: { description: { text: "內文" } }, says: ["「子」", "description", "字串", "內文"] },
    { title: "description 給陣列", node: { description: ["第一行", "第二行"] }, says: ["「子」", "description", "字串", "第二行"] },
  ])("$title", async ({ node, says }) => {
    const r = await apply("create", plan(node));
    expect(r.code).toBe(1);
    expect(r.out).toContain("invalid_input");
    for (const s of says) expect(r.out).toContain(s);
    expect(r.writes).toEqual([]);
  });

  it.each(["", null])("subject 給 %j 是沒填，回缺少 subject", async (empty) => {
    const r = await apply("create", plan({ subject: empty }));
    expect(r.code).toBe(1);
    expect(r.out).toContain("有節點缺少 subject");
    expect(r.writes).toEqual([]);
  });

  it.each(["", null])("選填欄位給 %j 當沒填，照樣建立", async (empty) => {
    const r = await apply("create", {
      mode: "issue",
      key: 214808,
      tree: [
        { subject: "子", description: empty, estimated_hours: empty, start_date: empty, due_date: empty, assigned_to_id: empty, priority_id: empty },
      ],
    });
    expect(r.code).toBe(0);
    expect(r.writes).toHaveLength(1);
    const sent = (JSON.parse(String(r.writes[0]!.init.body)) as { issue: Record<string, unknown> }).issue;
    // 沒指定指派時預設本人
    expect(sent).toEqual({ subject: "子", project_id: 7, tracker_id: 5, parent_issue_id: 214808, assigned_to_id: 651 });
  });
});
