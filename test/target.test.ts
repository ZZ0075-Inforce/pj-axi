// 意圖（PJA-18 核准的修補）：結案與刪除前看得到對象是誰——issue resolve 只動指派給本人的、
// time delete／time list 看得出是誰的工時、需求單號只認以代號開頭的專案。

import { afterEach, describe, expect, it, vi } from "vitest";
import { main } from "../src/cli/main.ts";
import { createClient, currentUser } from "../src/core/index.ts";
import { fakeFetch, type Route } from "./fake-fetch.ts";

// 伺服器是否把群組算進 me、是否吃 projects=1 都沒有在真的 LawPJ 確認過，下面的回應依 Redmine 原生行為寫。
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

async function run(argv: string[], routes: Record<string, Route>) {
  const { fetch, calls } = fakeFetch(routes);
  const client = createClient({ apiKey: "x", fetch });
  let out = "";
  vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
    out += String(chunk);
    return true;
  });
  const code = await main(argv, () => ({ client, me: () => currentUser(client) }));
  return { code, out, calls };
}

const ME: Route = { body: { user: { id: 7, login: "tester", firstname: "Test", lastname: "User" } } };

describe("issue resolve 只結指派給本人的", () => {
  const raw = (id: number, assigned_to: { id: number; name: string }) => ({
    id,
    subject: `s${id}`,
    project: { id: 55, name: "ITG000-000 範例" },
    tracker: { id: 5, name: "任務" },
    status: { id: 1, name: "新建立" },
    assigned_to,
  });
  const mine = raw(300001, { id: 7, name: "Test User" });
  // 伺服器把所屬群組也算進 assigned_to_id=me 時的回應
  const routes: Record<string, Route> = {
    "GET /users/current.json": ME,
    "GET /issue_statuses.json": {
      body: { issue_statuses: [{ id: 1, name: "新建立" }, { id: 3, name: "已解決", is_closed: true }] },
    },
    "GET /issues.json": { body: { issues: [mine, raw(300002, { id: 90, name: "範例群組" })], total_count: 2 } },
    "GET /easy_autocompletes/allowed_issue_statuses.json": { body: [{ text: "已解決", value: 3 }] },
    "PUT /issues/300001.json": { status: 204 },
    "PUT /issues/300002.json": { status: 204 },
    "GET /issues/300001.json": { body: { issue: { ...mine, status: { id: 3, name: "已解決" } } } },
  };

  it("預覽列出指派對象；群組的單列在 skipped", async () => {
    const { code, out } = await run(["issue", "resolve", "55"], routes);
    expect(code).toBe(0);
    expect(out).toContain("willSend: 1");
    expect(out).toContain("targets[1]{id,subject,tracker,assignee,status,send}:");
    expect(out).toContain("300001,s300001,任務,Test User,");
    expect(out).toContain("指派給「範例群組」，不是你本人");
  });

  it("--apply 不對群組的單送寫入", async () => {
    const { calls } = await run(["issue", "resolve", "55", "--apply"], routes);
    expect(calls.filter((c) => c.method === "PUT").map((c) => c.path)).toEqual(["/issues/300001.json"]);
  });
});

describe("工時看得出是誰的", () => {
  const mine = { id: 7, name: "Test User" };
  const other = { id: 31, name: "Other Person" };
  const routes = (user: { id: number; name: string }): Record<string, Route> => {
    const entry = {
      id: 88001,
      project: { id: 55, name: "ITG000-000 範例" },
      issue: { id: 214808 },
      user,
      activity: { id: 9, name: "系統開發" },
      hours: 2,
      comments: "開發",
      spent_on: "2026-12-23",
    };
    return {
      "GET /users/current.json": ME,
      "GET /time_entries/88001.json": { body: { time_entry: entry } },
      "GET /issues.json": { body: { issues: [{ id: 214808, subject: "匯出報表" }], total_count: 1 } },
      "DELETE /time_entries/88001.json": { status: 204 },
      "GET /time_entries.json": { body: { time_entries: [entry], total_count: 1 } },
    };
  };

  it.each([{ flags: [] }, { flags: ["--apply"] }])("time delete $flags：別人的工時列出登記人、標題、專案並標示", async ({ flags }) => {
    const { code, out } = await run(["time", "delete", "88001", ...flags], routes(other));
    expect(code).toBe(0);
    expect(out).toContain("user: Other Person");
    expect(out).toContain("subject: 匯出報表");
    expect(out).toContain("project: ITG000-000 範例");
    expect(out).toContain("這筆工時不是你的");
  });

  it("time delete：自己的工時不標示", async () => {
    const { out } = await run(["time", "delete", "88001"], routes(mine));
    expect(out).toContain("user: Test User");
    expect(out).not.toContain("不是你的");
  });

  it("time list --anyone 有使用者欄", async () => {
    const { out } = await run(["time", "list", "--issue", "214808", "--anyone"], routes(other));
    expect(out).toContain("entries[1]{id,date,user,issue,");
    expect(out).toContain("88001,2026-12-23,Other Person,");
  });

  it("time list 不帶 --anyone 時沒有使用者欄", async () => {
    const { out } = await run(["time", "list", "--issue", "214808"], routes(mine));
    expect(out).toContain("entries[1]{id,date,issue,");
    expect(out).not.toContain("Test User");
  });
});

describe("需求單號只認以代號開頭的專案", () => {
  const later = { id: 77, type: "project", title: "專案: ITG027-011 二期（承接 ITG026-040）", url: "u77" };
  const real = { id: 13136, type: "project", title: "專案: ITG026-040 範例需求", url: "u13136" };
  const issues = Array.from({ length: 25 }, (_, i) => ({ id: i + 1, type: "issue", title: `#${i + 1}: ITG026-040`, url: "u" }));
  // Redmine 用類型名的參數（projects=1）選搜尋類型；沒帶就是所有類型混在一起取前 limit 筆
  const search = (...projects: object[]): Route => (c) => ({
    body: { results: (c.query.get("projects") === "1" ? projects : [...issues, ...projects]).slice(0, Number(c.query.get("limit"))) },
  });
  const warning = "標題不是以 ITG026-040 開頭，沒有採用：ITG027-011 二期（承接 ITG026-040）（project_id 77）";

  it("搜尋只取專案：issue 再多也找得到正本", async () => {
    const { code, out } = await run(["project", "resolve", "ITG026-040"], { "GET /search.json": search(real) });
    expect(code).toBe(0);
    expect(out).toContain("13136,ITG026-040 範例需求,ok");
  });

  it("只有標題提到代號的另一個專案：不採用，並警告", async () => {
    const { code, out, calls } = await run(["issue", "resolve", "ITG026-040"], { "GET /search.json": search(later) });
    expect(code).toBe(1);
    expect(out).toContain("code: not_found");
    expect(out).toContain(warning);
    expect(calls.map((c) => c.path)).toEqual(["/search.json"]);
  });

  it("project resolve 查到正本時也列出沒採用的", async () => {
    const { out } = await run(["project", "resolve", "ITG026-040"], { "GET /search.json": search(later, real) });
    expect(out).toContain("13136,ITG026-040 範例需求,ok");
    expect(out).not.toContain("77,ITG027-011");
    expect(out).toContain(warning);
  });

  it("hours：歸在無權限／查無並警告", async () => {
    const { out } = await run(["hours", "ITG026-040"], { "GET /users/current.json": ME, "GET /search.json": search(later) });
    expect(out).toContain("noAccess[1]: ITG026-040");
    expect(out).toContain(warning);
  });
});
