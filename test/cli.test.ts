import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeCtx } from "../src/cli/context.ts";
import { main } from "../src/cli/main.ts";
import { createClient, currentUser } from "../src/core/index.ts";
import { fakeFetch, type Route } from "./fake-fetch.ts";

function capture() {
  let out = "";
  const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
    out += String(chunk);
    return true;
  });
  return { get: () => out, restore: () => spy.mockRestore() };
}

afterEach(() => {
  process.exitCode = undefined;
});

function ctxWith(routes: Record<string, Route>) {
  const { fetch, calls } = fakeFetch(routes);
  const client = createClient({ apiKey: "x", fetch });
  return { factory: () => ({ client, me: () => currentUser(client) }), calls };
}

describe("cli", () => {
  it("未知旗標 → exit 2，錯誤寫 stdout", async () => {
    const cap = capture();
    const code = await main(["issue", "get", "1", "--nope"], ctxWith({}).factory);
    cap.restore();
    expect(code).toBe(2);
    expect(cap.get()).toContain("code: usage");
  });

  it("--version 讀 package.json、不需要金鑰", async () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
    const cap = capture();
    const code = await main(["--version"], () => {
      throw new Error("不該建 client");
    });
    cap.restore();
    expect(code).toBe(0);
    expect(cap.get()).toContain(`version: ${pkg.version}`);
  });

  it("沒有金鑰 → exit 1 並附設定提示", async () => {
    const cap = capture();
    const code = await main(["issue", "get", "1"], () => makeCtx({}));
    cap.restore();
    expect(code).toBe(1);
    expect(cap.get()).toContain("no_api_key");
  });

  it("--help 不需要金鑰", async () => {
    const cap = capture();
    const code = await main(["issue", "create", "--help"], () => {
      throw new Error("不該建 client");
    });
    cap.restore();
    expect(code).toBe(0);
    expect(cap.get()).toContain("tracker_id");
  });

  it("查無結果時明確說 0 筆（AXI 原則 5）", async () => {
    const cap = capture();
    const code = await main(["issue", "list"], ctxWith({ "GET /issues.json": { body: { issues: [], total_count: 0 } } }).factory);
    cap.restore();
    expect(code).toBe(0);
    expect(cap.get()).toContain("totalCount: 0");
    expect(cap.get()).toContain("沒有符合條件的 issue");
  });

  it("寫入類預設只預覽：沒有 --apply 就不發任何非 GET 請求", async () => {
    const { factory, calls } = ctxWith({
      "GET /users/current.json": { body: { user: { id: 651, login: "u" } } },
      "GET /trackers.json": { body: { trackers: [{ id: 5, name: "任務" }] } },
      "GET /issues/50.json": {
        body: { issue: { id: 50, subject: "父", project: { id: 7, name: "P" }, tracker: { id: 5, name: "任務" } } },
      },
    });
    const planPath = join(mkdtempSync(join(tmpdir(), "pj-axi-")), "plan.json");
    writeFileSync(planPath, JSON.stringify({ mode: "issue", key: 50, tree: [{ subject: "子" }] }));
    const cap = capture();
    const code = await main(["issue", "create", "--plan", planPath], factory);
    cap.restore();
    expect(code).toBe(0);
    expect(cap.get()).toContain("mode: preview");
    expect(calls.some((c) => c.method !== "GET")).toBe(false);
  });

  it("api get：path 透傳、--query 只在第一個 = 切、預設帶 set_filter", async () => {
    const { factory, calls } = ctxWith({ "GET /issues/9.json": { body: { issue: { id: 9 } } } });
    const cap = capture();
    const code = await main(["api", "get", "issues/9.json", "--query", "include=children,relations", "--query", "a=b=c"], factory);
    cap.restore();
    expect(code).toBe(0);
    expect(cap.get()).toContain("mode: raw");
    const q = calls[0]!.query;
    expect(q.get("include")).toBe("children,relations");
    expect(q.get("a")).toBe("b=c");
    expect(q.get("set_filter")).toBe("1");
  });

  it("api get --no-set-filter 真的不帶 set_filter", async () => {
    const { factory, calls } = ctxWith({ "GET /news.json": { body: { news: [] } } });
    const cap = capture();
    await main(["api", "get", "/news.json", "--no-set-filter"], factory);
    cap.restore();
    expect(calls[0]!.query.has("set_filter")).toBe(false);
  });

  it("api get 拒絕完整網址與 path 內的 query（金鑰不能送到別的主機）", async () => {
    for (const path of ["https://evil.example/x.json", "//evil.example/x.json", "C:/Program Files/Git/issues.json", "/issues.json?a=1"]) {
      const { factory, calls } = ctxWith({});
      const cap = capture();
      const code = await main(["api", "get", path], factory);
      cap.restore();
      expect(code).toBe(2);
      expect(calls).toHaveLength(0);
    }
  });

  it("issue list --query 與其他篩選並用 → exit 2（LawPJ 會靜默忽略其他篩選）", async () => {
    const { factory, calls } = ctxWith({});
    const cap = capture();
    const code = await main(["issue", "list", "--query", "832", "--status", "closed"], factory);
    cap.restore();
    expect(code).toBe(2);
    expect(cap.get()).toContain("--status");
    expect(calls).toHaveLength(0);
  });

  // LawPJ 對不認得的篩選名靜默忽略、回全部，所以參數名稱與寫法要逐字驗
  const row = (id: number, updated: string) => ({
    id,
    subject: `示範單 ${id}`,
    project: { id: 90002, name: "示範子專案" },
    tracker: { id: 5, name: "任務" },
    status: { id: 1, name: "新建立" },
    updated_on: updated,
  });
  const A = row(1, "2026-01-01T00:00:00Z");
  const B = row(2, "2026-01-03T00:00:00Z");
  const C = row(3, "2026-01-02T00:00:00Z");
  const keywordRoute: Route = ({ query }) => {
    const hits = query.has("subject") && query.has("description") ? [B] : query.has("subject") ? [B, A] : [B, C];
    return { body: { issues: hits, total_count: hits.length } };
  };

  it("issue list --main-project 送 main_project，不送 project_id", async () => {
    const { factory, calls } = ctxWith({ "GET /issues.json": { body: { issues: [A], total_count: 1 } } });
    const cap = capture();
    const code = await main(["issue", "list", "--main-project", "90001", "--anyone", "--status", "all"], factory);
    cap.restore();
    expect(code).toBe(0);
    expect(calls).toHaveLength(1);
    const q = calls[0]!.query;
    expect(q.get("main_project")).toBe("90001");
    expect(q.get("status_id")).toBe("*");
    expect(q.has("project_id")).toBe(false);
    expect(q.has("assigned_to_id")).toBe(false);
    expect(cap.get()).not.toContain("只列");
  });

  it("issue list --keyword 合併標題與概述的結果：去重、最近更新在前、總數不重複計", async () => {
    const { factory, calls } = ctxWith({ "GET /issues.json": keywordRoute });
    const cap = capture();
    const code = await main(["issue", "list", "--main-project", "90001", "--keyword", " 示範 ", "--anyone", "--status", "all"], factory);
    cap.restore();
    expect(code).toBe(0);
    expect(calls.map((c) => [c.query.get("subject"), c.query.get("description")])).toEqual([
      ["~示範", null],
      [null, "~示範"],
      ["~示範", "~示範"],
    ]);
    expect(calls.every((c) => c.query.get("main_project") === "90001" && c.query.get("status_id") === "*")).toBe(true);
    const out = cap.get();
    expect(out).toContain("totalCount: 3");
    expect(out).toContain("shown: 3");
    const at = [2, 3, 1].map((id) => out.indexOf(`示範單 ${id}`));
    expect(at.every((n) => n >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((x, y) => x - y));
  });

  it("issue list --keyword 的 --limit 套在合併後的結果，總數不受影響", async () => {
    const { factory } = ctxWith({ "GET /issues.json": keywordRoute });
    const cap = capture();
    await main(["issue", "list", "--keyword", "示範", "--anyone", "--status", "all", "--limit", "2"], factory);
    cap.restore();
    expect(cap.get()).toContain("totalCount: 3");
    expect(cap.get()).toContain("shown: 2");
    expect(cap.get()).not.toContain("示範單 1");
    expect(cap.get()).toContain("加 --limit 3");
  });

  it("issue list --keyword 跳脫 LIKE 的特殊字元", async () => {
    const { factory, calls } = ctxWith({ "GET /issues.json": keywordRoute });
    const cap = capture();
    await main(["issue", "list", "--keyword", "PKG_A 5% D:\\x"], factory);
    cap.restore();
    expect(calls[0]!.query.get("subject")).toBe("~PKG\\_A 5\\% D:\\\\x");
  });

  it("issue list --keyword 空白或含 | → 不送出（LawPJ 會當成沒篩選／只查前半段）", async () => {
    for (const keyword of ["", "  ", "甲|乙"]) {
      const { factory, calls } = ctxWith({ "GET /issues.json": keywordRoute });
      const cap = capture();
      const code = await main(["issue", "list", "--keyword", keyword], factory);
      cap.restore();
      expect(code).toBe(1);
      expect(cap.get()).toContain("invalid_input");
      expect(calls).toHaveLength(0);
    }
  });

  it("issue list --keyword 沒加 --anyone／--status all 時提醒範圍", async () => {
    const { factory } = ctxWith({ "GET /issues.json": keywordRoute });
    const cap = capture();
    await main(["issue", "list", "--keyword", "示範"], factory);
    cap.restore();
    expect(cap.get()).toContain("加 --anyone");
    expect(cap.get()).toContain("加 --status all");
  });

  it("issue list --query 不能和 --main-project、--keyword 並用", async () => {
    const { factory, calls } = ctxWith({});
    const cap = capture();
    const code = await main(["issue", "list", "--query", "832", "--main-project", "90001", "--keyword", "示範"], factory);
    cap.restore();
    expect(code).toBe(2);
    expect(cap.get()).toContain("--main-project、--keyword");
    expect(calls).toHaveLength(0);
  });

  it("ref statuses --issue 列這張 issue 允許的狀態並標 isClosed", async () => {
    const { factory } = ctxWith({
      "GET /easy_autocompletes/allowed_issue_statuses.json": { body: [{ text: "新建立", value: 1 }, { text: "已撤銷", value: 10 }] },
      "GET /issue_statuses.json": { body: { issue_statuses: [{ id: 1, name: "新建立" }, { id: 10, name: "已撤銷", is_closed: true }] } },
    });
    const cap = capture();
    const code = await main(["ref", "statuses", "--issue", "214808"], factory);
    cap.restore();
    expect(code).toBe(0);
    expect(cap.get()).toContain("10,已撤銷,true");
  });

  it("issue create／update 預覽顯示優先級名稱", async () => {
    const issue = { id: 50, subject: "父", project: { id: 7, name: "P" }, tracker: { id: 5, name: "任務" }, status: { id: 1, name: "新建立" }, priority: { id: 2, name: "正常-七日內處理" } };
    const { factory } = ctxWith({
      "GET /users/current.json": { body: { user: { id: 651, login: "u" } } },
      "GET /trackers.json": { body: { trackers: [{ id: 5, name: "任務" }] } },
      "GET /issue_statuses.json": { body: { issue_statuses: [] } },
      "GET /enumerations/issue_priorities.json": { body: { issue_priorities: [{ id: 5, name: "8hr應處理" }, { id: 2, name: "正常-七日內處理", is_default: true }] } },
      "GET /issues/50.json": { body: { issue } },
    });
    const dir = mkdtempSync(join(tmpdir(), "pj-axi-"));
    const createPlan = join(dir, "create.json");
    writeFileSync(createPlan, JSON.stringify({ mode: "issue", key: 50, tree: [{ subject: "子", priority_id: 5 }] }));
    const updatePlan = join(dir, "update.json");
    writeFileSync(updatePlan, JSON.stringify({ targets: [{ key: 50, priority_id: 5 }] }));
    const cap = capture();
    const c1 = await main(["issue", "create", "--plan", createPlan], factory);
    const c2 = await main(["issue", "update", "--plan", updatePlan], factory);
    cap.restore();
    expect([c1, c2]).toEqual([0, 0]);
    expect(cap.get()).toContain("8hr應處理 (5)");
    expect(cap.get()).toContain("正常-七日內處理 → 8hr應處理");
  });

  it("time list 帶 issue 標題：多張一次批次查（含已結案），沒掛 issue 的留空", async () => {
    const entry = (id: number, issueId?: number) => ({
      id,
      project: { id: 9, name: "P" },
      ...(issueId ? { issue: { id: issueId } } : {}),
      activity: { id: 9, name: "系統開發" },
      hours: 1,
      comments: "c",
      spent_on: "2026-09-23",
    });
    const { factory, calls } = ctxWith({
      "GET /users/current.json": { body: { user: { id: 651, login: "u" } } },
      "GET /time_entries.json": { body: { time_entries: [entry(1, 214402), entry(2, 195451), entry(3, 214402), entry(4)], total_count: 4 } },
      "GET /issues.json": {
        body: {
          issues: [
            { id: 214402, subject: "交付單", project: { id: 9, name: "P" }, tracker: { id: 5, name: "任務" }, status: { id: 5, name: "已關閉" } },
            { id: 195451, subject: "工作日誌", project: { id: 9, name: "P" }, tracker: { id: 5, name: "任務" }, status: { id: 2, name: "進行中" } },
          ],
          total_count: 2,
        },
      },
    });
    const cap = capture();
    const code = await main(["time", "list", "--date", "2026-09-23"], factory);
    cap.restore();
    expect(code).toBe(0);
    expect(cap.get()).toContain("{id,date,issue,subject,hours,activity,comments}");
    expect(cap.get()).toContain("214402,交付單");
    expect(cap.get()).toContain("195451,工作日誌");
    const q = calls.filter((c) => c.path === "/issues.json");
    expect(q).toHaveLength(1);
    expect(q[0]!.query.get("issue_id")).toBe("214402,195451");
    expect(q[0]!.query.get("status_id")).toBe("*");
  });

  it("time list 沒有工時時不查 issue", async () => {
    const { factory, calls } = ctxWith({
      "GET /users/current.json": { body: { user: { id: 651, login: "u" } } },
      "GET /time_entries.json": { body: { time_entries: [], total_count: 0 } },
    });
    const cap = capture();
    const code = await main(["time", "list", "--date", "2026-09-23"], factory);
    cap.restore();
    expect(code).toBe(0);
    expect(cap.get()).toContain("這段期間沒有工時");
    expect(calls.some((c) => c.path === "/issues.json")).toBe(false);
  });

  it("time touched：沒動過任何 issue 時明確說，且只發 GET", async () => {
    const { factory, calls } = ctxWith({
      "GET /users/current.json": { body: { user: { id: 651, login: "u" } } },
      "GET /issues.json": { body: { issues: [], total_count: 0 } },
      "GET /time_entries.json": { body: { time_entries: [], total_count: 0 } },
    });
    const cap = capture();
    const code = await main(["time", "touched", "--date", "2026-09-24"], factory);
    cap.restore();
    expect(code).toBe(0);
    expect(cap.get()).toContain("這天沒有動過任何 issue");
    expect(calls.every((c) => c.method === "GET")).toBe(true);
  });
});
