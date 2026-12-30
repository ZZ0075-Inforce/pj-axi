// 意圖來源（PJA-48）：讓說明、預覽和實際行為一致——說明寫得出旗標與預設筆數、時間印台灣時間、
// 預覽檢查並印出指派對象、下載不覆蓋、變更明細看得出名稱、清單沒列完要講、--apply 不吞 warnings。
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { COMMANDS, main } from "../src/cli/main.ts";
import { createClient, currentUser } from "../src/core/index.ts";
import { createdIssue, fakeFetch, type Route } from "./fake-fetch.ts";

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

async function run(argv: string[], routes: Record<string, Route> = {}) {
  const { fetch, calls } = fakeFetch(routes);
  const client = createClient({ apiKey: "x", fetch });
  let out = "";
  const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
    out += String(chunk);
    return true;
  });
  const code = await main(argv, () => ({ client, me: () => currentUser(client) }));
  spy.mockRestore();
  return { code, out, calls };
}

const tempDir = () => mkdtempSync(join(tmpdir(), "pj-axi-"));
function planFile(plan: unknown): string {
  const path = join(tempDir(), "plan.json");
  writeFileSync(path, JSON.stringify(plan));
  return path;
}

// UTC 傍晚＝台灣隔天凌晨，日期和時分都分得出有沒有換算
const UTC = "2026-12-25T17:30:00Z";
const TAIPEI = "2026-12-26 01:30";

const ME = { body: { user: { id: 651, login: "wang", firstname: "小明", lastname: "王" } } };
const ISSUE = {
  id: 214808,
  subject: "示範單",
  project: { id: 7, name: "ITX999-001 示範專案" },
  tracker: { id: 5, name: "任務" },
  status: { id: 3, name: "已解決" },
  author: { id: 651, name: "王小明" },
  updated_on: UTC,
};
const STATUSES = { body: { issue_statuses: [{ id: 1, name: "新建立" }, { id: 3, name: "已解決" }] } };
const ASSIGNABLE = {
  body: [
    ["", ""],
    { text: "使用者：", children: [{ "651": "王小明" }, { "702": "李小華" }] },
    { text: "群組：", children: [{ "900": "開發上線群組" }] },
  ],
};
const MEMBERS = {
  body: {
    memberships: [{ user: { id: 651, name: "王小明" } }, { user: { id: 702, name: "李小華" } }, { group: { id: 900, name: "開發上線群組" } }],
    total_count: 3,
  },
};

describe("--help 寫得出旗標與預設筆數", () => {
  it("每個指令的每個旗標都在用法行", () => {
    const missing = COMMANDS.flatMap((c) =>
      Object.keys(c.options)
        .filter((k) => !new RegExp(`--${k}(?![\\w-])`).test(c.usage))
        .map((k) => `${c.name} --${k}`),
    );
    expect(missing).toEqual([]);
  });

  it("issue list 不給 --limit 時最多列 50 筆，--help 寫明", async () => {
    // list 的上限是抓回來後截斷（每頁固定要 100），所以看列出幾筆
    const issues = Array.from({ length: 60 }, (_, i) => ({ ...ISSUE, id: 214800 + i }));
    const r = await run(["issue", "list"], { "GET /issues.json": { body: { issues, total_count: 60 } } });
    expect(r.out).toContain("shown: 50");
    expect((await run(["issue", "list", "--help"])).out).toContain("預設最多 50 筆");
  });

  it("issue search 不給 --limit 時要 25 筆，--help 寫明", async () => {
    const r = await run(["issue", "search", "上線"], { "GET /search.json": { body: { results: [], total_count: 0 } } });
    expect(r.calls[0]!.query.get("limit")).toBe("25");
    expect((await run(["issue", "search", "--help"])).out).toContain("預設最多 25 筆");
  });
});

describe("時間印台灣時間", () => {
  it("issue get：更新時間、討論與變更明細", async () => {
    const r = await run(["issue", "get", "214808", "--journals", "--details"], {
      "GET /issues/214808.json": {
        body: {
          issue: {
            ...ISSUE,
            journals: [{ id: 1, user: { id: 651, name: "王小明" }, created_on: UTC, notes: "已修正", details: [{ property: "attr", name: "done_ratio", old_value: "0", new_value: "100" }] }],
          },
        },
      },
    });
    expect(r.out.split(TAIPEI)).toHaveLength(4);
    expect(r.out).not.toContain("17:30");
  });

  it.each<{ name: string; argv: string[]; routes: Record<string, Route> }>([
    {
      name: "issue list --fields updated",
      argv: ["issue", "list", "--fields", "updated"],
      routes: { "GET /issues.json": { body: { issues: [ISSUE], total_count: 1 } } },
    },
    {
      name: "attachment get",
      argv: ["attachment", "get", "501"],
      routes: { "GET /attachments/501.json": { body: { attachment: { id: 501, filename: "image.png", filesize: 3, content_url: "x", created_on: UTC } } } },
    },
    {
      name: "issue search",
      argv: ["issue", "search", "示範"],
      routes: { "GET /search.json": { body: { results: [{ id: 214808, type: "issue", title: "示範單", url: "u", datetime: UTC }], total_count: 1 } } },
    },
    {
      name: "project docs",
      argv: ["project", "docs", "7"],
      routes: {
        "GET /projects/7/activity.atom": {
          text: `<feed><entry><link rel="alternate" href="https://lawpj.example/attachments/501/SRS.docx"/><updated>${UTC}</updated></entry></feed>`,
        },
      },
    },
  ])("$name", async ({ argv, routes }) => {
    const r = await run(argv, routes);
    expect(r.code).toBe(0);
    expect(r.out).toContain(TAIPEI);
    expect(r.out).not.toContain("17:30");
  });
});

describe("issue create 預覽檢查指派對象", () => {
  const routes = (extra: Record<string, Route> = {}): Record<string, Route> => ({
    "GET /users/current.json": ME,
    "GET /trackers.json": { body: { trackers: [{ id: 5, name: "任務" }] } },
    "GET /issues/214808.json": { body: { issue: ISSUE } },
    "GET /easy_autocompletes/assignable_users.json": ASSIGNABLE,
    "GET /projects/7.json": { body: { project: { id: 7, name: "ITX999-001 示範專案" } } },
    "GET /projects/7/memberships.json": MEMBERS,
    "POST /issues.json": (call) => createdIssue(call, 214900),
    ...extra,
  });
  const modes = [
    { mode: "issue", plan: { mode: "issue", key: 214808 } },
    { mode: "requirement", plan: { mode: "requirement", key: "7", tracker_id: 5 } },
  ];

  it.each(modes)("$mode 模式：不能指派的人在預覽就擋下，--apply 也不送出", async ({ plan }) => {
    const path = planFile({ ...plan, tree: [{ subject: "可以" }, { subject: "不行", assigned_to_id: 99999 }] });
    for (const argv of [["issue", "create", "--plan", path], ["issue", "create", "--plan", path, "--apply"]]) {
      const r = await run(argv, routes());
      expect(r.code).toBe(1);
      expect(r.out).toContain("99999");
      expect(r.out).toContain("不能被指派");
      expect(r.calls.some((c) => c.method !== "GET")).toBe(false);
    }
  });

  it.each(modes)("$mode 模式：印出人名與群組名，沒給指派的寫明指派給自己", async ({ plan }) => {
    const path = planFile({ ...plan, tree: [{ subject: "甲", assigned_to_id: 702 }, { subject: "乙", assigned_to_id: 900 }, { subject: "丙" }] });
    const r = await run(["issue", "create", "--plan", path], routes());
    expect(r.code).toBe(0);
    expect(r.out).toContain("李小華 (702)");
    expect(r.out).toContain("開發上線群組（群組） (900)");
    // 本人姓名照 `/users/current.json` 的 firstname、lastname 組，和 `pj-axi` 首頁一致
    expect(r.out).toContain("小明 王 (651)（沒指定，指派給自己）");
  });

  it("可指派清單和成員都不開放：不擋，但寫明沒檢查", async () => {
    const path = planFile({ mode: "issue", key: 214808, tree: [{ subject: "甲", assigned_to_id: 702 }] });
    const forbidden = { status: 403 };
    const r = await run(
      ["issue", "create", "--plan", path],
      routes({ "GET /easy_autocompletes/assignable_users.json": forbidden, "GET /projects/7/memberships.json": forbidden }),
    );
    expect(r.code).toBe(0);
    expect(r.out).toContain("指派對象沒有檢查");
  });
});

describe("--apply 也印預覽有的 warnings", () => {
  const SKIPPED = "due_date 要 YYYY-MM-DD，已略過：2026/12/31";

  it("issue create", async () => {
    const path = planFile({ mode: "issue", key: 214808, tree: [{ subject: "子", due_date: "2026/12/31" }] });
    const r = await run(["issue", "create", "--plan", path, "--apply"], {
      "GET /users/current.json": ME,
      "GET /trackers.json": { body: { trackers: [{ id: 5, name: "任務" }] } },
      "GET /issues/214808.json": { body: { issue: ISSUE } },
      "POST /issues.json": (call) => createdIssue(call, 214900),
    });
    expect(r.code).toBe(0);
    expect(r.out).toContain("mode: applied");
    expect(r.out).toContain(SKIPPED);
  });

  it("issue update", async () => {
    const path = planFile({ targets: [{ key: 214808, notes: "已修正", due_date: "2026/12/31" }] });
    const r = await run(["issue", "update", "--plan", path, "--apply"], {
      "GET /issue_statuses.json": STATUSES,
      "GET /issues/214808.json": { body: { issue: ISSUE } },
      "PUT /issues/214808.json": {},
    });
    expect(r.code).toBe(0);
    expect(r.out).toContain("mode: applied");
    expect(r.out).toContain(SKIPPED);
  });
});

describe("attachment get --out", () => {
  const attachment = (id: number) => ({ body: { attachment: { id, filename: "image.png", filesize: 3, content_url: `https://lawpj.lawbroker.com.tw/attachments/download/${id}/image.png` } } });
  const routes = {
    "GET /attachments/501.json": attachment(501),
    "GET /attachments/502.json": attachment(502),
    "GET /attachments/download/501/image.png": { text: "one" },
    "GET /attachments/download/502/image.png": { text: "two" },
  };
  const savedPath = (out: string) => /path: "?([^"\n]+)"?/.exec(out)![1]!.replace(/\\\\/g, "\\");

  it("同名檔不覆蓋：改用帶附件編號的檔名並寫出來", async () => {
    const dir = tempDir();
    const get = (id: number) => run(["attachment", "get", String(id), "--out", dir], routes);
    const first = await get(501);
    const second = await get(502);
    const third = await get(502);
    expect(basename(savedPath(first.out))).toBe("image.png");
    expect(basename(savedPath(second.out))).toBe("image-502.png");
    expect(basename(savedPath(third.out))).toBe("image-502-2.png");
    expect(readFileSync(join(dir, "image.png"), "utf8")).toBe("one");
    expect(readFileSync(join(dir, "image-502.png"), "utf8")).toBe("two");
    expect(first.out).not.toContain("沒有覆蓋");
    expect(second.out).toContain("沒有覆蓋");
  });
});

// 意圖來源：plan 只收使用者編號，同名的人靠名字分不出來，看單與更新預覽要併列編號。
describe("同名的人看得出編號", () => {
  const assignable = {
    body: [
      ["", ""],
      { text: "使用者：", children: [{ "702": "李小華" }, { "703": "李小華" }] },
    ],
  };
  const get = (issue: Record<string, unknown>) => run(["issue", "get", "214808"], { "GET /issues/214808.json": { body: { issue } } });
  const preview = (issue: Record<string, unknown>, extra: string[] = []) =>
    run(["issue", "update", "--plan", planFile({ targets: [{ key: 214808, assigned_to_id: 703 }] }), ...extra], {
      "GET /issue_statuses.json": STATUSES,
      "GET /issues/214808.json": { body: { issue } },
      "GET /easy_autocompletes/assignable_users.json": assignable,
    });
  const assigned = { ...ISSUE, author: { id: 702, name: "李小華" }, assigned_to: { id: 703, name: "李小華" } };

  it("issue get：開立人員與指派對象併列編號", async () => {
    const r = await get(assigned);
    expect(r.out).toContain("author: 李小華 (702)");
    expect(r.out).toContain("assignee: 李小華 (703)");
  });

  it("issue update 預覽：新指派對象併列 plan 的編號", async () => {
    const r = await preview({ ...ISSUE, assigned_to: { id: 702, name: "李小華" } });
    expect(r.code).toBe(0);
    expect(r.out).toContain("李小華 → 李小華 (703)");
  });

  it("issue update --html 的網頁預覽：新指派對象併列編號", async () => {
    const file = join(tempDir(), "p.html");
    const r = await preview({ ...ISSUE, assigned_to: { id: 702, name: "李小華" } }, ["--html", file]);
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toContain('<td class="to">李小華 (703)</td>');
  });

  it("沒有指派對象：issue get 不印 assignee", async () => {
    const r = await get(ISSUE);
    expect(r.code).toBe(0);
    expect(r.out).not.toContain("assignee");
  });
});

describe("issue get --details 的狀態與指派", () => {
  const issue = {
    ...ISSUE,
    journals: [
      {
        id: 1,
        user: { id: 651, name: "王小明" },
        created_on: UTC,
        notes: "",
        details: [
          { property: "attr", name: "status_id", old_value: "1", new_value: "3" },
          { property: "attr", name: "assigned_to_id", old_value: "702", new_value: "99999" },
        ],
      },
    ],
  };
  const get = (extra: Record<string, Route>) => run(["issue", "get", "214808", "--details"], { "GET /issues/214808.json": { body: { issue } }, ...extra });

  it("名稱與編號併列；清單裡沒有的人只印編號", async () => {
    const r = await get({ "GET /issue_statuses.json": STATUSES, "GET /easy_autocompletes/assignable_users.json": ASSIGNABLE, "GET /projects/7/memberships.json": MEMBERS });
    expect(r.out).toContain("新建立 (1)");
    expect(r.out).toContain("已解決 (3)");
    expect(r.out).toContain("李小華 (702)");
    expect(r.out).toMatch(/99999/);
    expect(r.out).not.toContain("(99999)");
  });

  it("查名稱的端點出錯：照樣成功，只印編號", async () => {
    const down = { status: 500 };
    const r = await get({ "GET /issue_statuses.json": down, "GET /easy_autocompletes/assignable_users.json": down, "GET /projects/7/memberships.json": down });
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/status_id,"?1"?,"?3"?/);
    expect(r.out).toMatch(/assigned_to_id,"?702"?,"?99999"?/);
  });
});

describe("activity --all", () => {
  const events = (n: number) => Array.from({ length: n }, (_, i) => ({ id: i + 1, type: "issue-note", title: `#214808: 任務: 示範單 ${i + 1}`, datetime: UTC }));
  const get = (n: number) => run(["activity", "--all"], { "GET /users/current.json": ME, "GET /activity.json": { body: { events: events(n) } } });

  it("超過 200 筆寫明還有幾筆沒列", async () => {
    expect((await get(250)).out).toContain("還有 50 筆沒列");
  });

  it("200 筆以內不多話", async () => {
    expect((await get(200)).out).not.toContain("沒列");
  });
});
