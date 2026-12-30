// 連不上、逾時、寫入後斷線時的訊息。每個測試註明它對應的需求（「需求 N」＝任務目標的做法要點 N）。

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeCtx } from "../src/cli/context.ts";
import { main } from "../src/cli/main.ts";
import { FILE_TIMEOUT_MS, type FetchLike, TIMEOUT_MS } from "../src/core/index.ts";
import { fakeFetch, type Route } from "./fake-fetch.ts";

const ENV = { LAWPJ_API_KEY: "x" };

/** node 26 的 fetch 實際丟出的形狀：訊息固定是 fetch failed，原因在 cause。 */
const fetchFailed = (code: string, message: string) => () => {
  throw new TypeError("fetch failed", { cause: Object.assign(new Error(message), { code }) });
};
const refused = fetchFailed("ECONNREFUSED", "connect ECONNREFUSED 127.0.0.1:9");
const dropped = fetchFailed("UND_ERR_SOCKET", "other side closed");

/** 收了請求但永遠不回應，只認逾時訊號。 */
const hang: FetchLike = (_url, init) =>
  new Promise((_resolve, reject) => {
    const { signal } = init as { signal: AbortSignal };
    signal.addEventListener("abort", () => reject(signal.reason));
  });

async function run(argv: string[], fetch: FetchLike, env: Record<string, string> = {}) {
  let out = "";
  const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
    out += String(chunk);
    return true;
  });
  const code = await main(argv, () => makeCtx({ ...ENV, ...env }, fetch));
  spy.mockRestore();
  return { code, out };
}

const routes = (r: Record<string, Route>) => fakeFetch(r).fetch;

/** 只看結尾的 help[]：批次的進度行也寫著查詢指令，比對整段輸出分不出 help 有沒有給。 */
const helpOf = (out: string) => (out.includes("\nhelp[") ? out.slice(out.indexOf("\nhelp[")) : "");

function file(name: string, content: unknown): string {
  const path = join(mkdtempSync(join(tmpdir(), "pj-axi-net-")), name);
  writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
  return path;
}

const issue = (id: number, subject: string) => ({
  issue: {
    id,
    subject,
    project: { id: 7, name: "P" },
    tracker: { id: 5, name: "任務" },
    status: { id: 1, name: "新建立" },
  },
});

const statuses: Route = { body: { issue_statuses: [{ id: 1, name: "新建立" }] } };

const createRoutes: Record<string, Route> = {
  "GET /users/current.json": { body: { user: { id: 651, login: "u" } } },
  "GET /trackers.json": { body: { trackers: [{ id: 5, name: "任務" }] } },
  "GET /issues/50.json": { body: issue(50, "父") },
};

afterEach(() => {
  process.exitCode = undefined;
  vi.restoreAllMocks();
});

describe("逾時與連不上", () => {
  it("需求 1：伺服器不回應時，到 LAWPJ_TIMEOUT_MS 就以 network 結束", async () => {
    const { code, out } = await run(["issue", "get", "1"], hang, { LAWPJ_TIMEOUT_MS: "50" });
    expect(code).toBe(1);
    expect(out).toContain("code: network");
    expect(out).toContain("逾時（超過 0.05 秒沒有回應）");
    expect(out).toContain("確認在公司內網或 VPN，並檢查 LAWPJ_BASE_URL");
  });

  it("需求 1：預設 30 秒，上傳與下載附件 120 秒", async () => {
    const spy = vi.spyOn(globalThis, "setTimeout");
    const limits = () => spy.mock.calls.map((c) => c[1]).filter((ms) => ms === TIMEOUT_MS || ms === FILE_TIMEOUT_MS);
    const attachment = { id: 3, filename: "a.txt", filesize: 1, content_url: "https://lawpj.lawbroker.com.tw/attachments/download/3/a.txt" };
    const fetch = routes({
      "GET /attachments/3.json": { body: { attachment } },
      "GET /attachments/download/3/a.txt": { text: "a" },
      "GET /issues/50.json": { body: issue(50, "父") },
      "POST /uploads.json": { status: 201, body: { upload: { token: "t" } } },
      "PUT /issues/50.json": {},
    });
    await run(["attachment", "get", "3", "--out", mkdtempSync(join(tmpdir(), "pj-axi-net-"))], fetch);
    expect(limits()).toEqual([TIMEOUT_MS, FILE_TIMEOUT_MS]);
    spy.mockClear();
    await run(["upload", "50", file("a.txt", "a"), "--apply"], fetch);
    expect(limits()).toEqual([TIMEOUT_MS, FILE_TIMEOUT_MS, TIMEOUT_MS]);
  });

  it("需求 1：LAWPJ_TIMEOUT_MS 不是正整數就直接說明，不送請求", async () => {
    const { fetch, calls } = fakeFetch({});
    const { code, out } = await run(["issue", "get", "1"], fetch, { LAWPJ_TIMEOUT_MS: "30s" });
    expect(code).toBe(1);
    expect(out).toContain("code: invalid_input");
    expect(out).toContain("LAWPJ_TIMEOUT_MS");
    expect(calls).toHaveLength(0);
  });

  it("需求 2：連線被拒時附上原因與處理方式", async () => {
    const { code, out } = await run(["issue", "get", "1"], routes({ "GET /issues/1.json": refused }));
    expect(code).toBe(1);
    expect(out).toContain("code: network");
    expect(out).toContain("連線失敗：連線被拒（connect ECONNREFUSED 127.0.0.1:9）");
    expect(out).toContain("確認在公司內網或 VPN，並檢查 LAWPJ_BASE_URL");
    expect(out).not.toContain("fetch failed");
  });

  it("需求 2：查工時盤點連不上時不能報成查無或無權限", async () => {
    const fetch = routes({ "GET /users/current.json": { body: { user: { id: 1, login: "u" } } }, "GET /search.json": refused });
    const { code, out } = await run(["hours", "ITG026-040"], fetch);
    expect(code).toBe(1);
    expect(out).toContain("code: network");
    expect(out).not.toContain("noAccess");
  });

  it("需求 3：查工時盤點拿到代理的 HTML 頁面時照實回報，不報成查無或無權限", async () => {
    const fetch = routes({
      "GET /users/current.json": { body: { user: { id: 1, login: "u" } } },
      "GET /search.json": { status: 502, text: "<html></html>" },
    });
    const { code, out } = await run(["hours", "ITG026-040"], fetch);
    expect(code).toBe(1);
    expect(out).toContain("可能是公司代理或登入頁");
    expect(out).not.toContain("noAccess");
  });

  it("需求 3、6：404 說查無或沒有權限，HTML 回應指向代理或登入頁", async () => {
    const missing = await run(["issue", "get", "1"], routes({ "GET /issues/1.json": { status: 404 } }));
    expect(missing.out).toContain("查無或沒有權限");
    const page = await run(["issue", "get", "1"], routes({ "GET /issues/1.json": { text: "<!DOCTYPE html><html></html>" } }));
    expect(page.out).toContain("可能是公司代理或登入頁");
  });
});

describe("寫入送出後才斷線：結果不明", () => {
  it("需求 4：issue create 指向父單清單查詢，不建議重跑", async () => {
    const plan = file("plan.json", { mode: "issue", key: 50, tree: [{ subject: "子", children: [{ subject: "孫" }] }] });
    const { code, out } = await run(["issue", "create", "--plan", plan, "--apply"], routes({ ...createRoutes, "POST /issues.json": dropped }));
    expect(code).toBe(1);
    expect(out).toContain("POST /issues.json 結果不明，可能已寫入：連線中斷（other side closed）");
    expect(out).toContain("父節點結果不明，略過");
    expect(helpOf(out)).toContain("pj-axi issue list --parent 50 --anyone --status all");
    expect(out).not.toContain("再跑一次");
  });

  it("需求 4：寫入逾時一樣標結果不明", async () => {
    const plan = file("plan.json", { mode: "issue", key: 50, tree: [{ subject: "子" }] });
    const get = routes(createRoutes);
    const fetch: FetchLike = (url, init) => (init?.method === "POST" ? hang(url, init) : get(url, init));
    const { out } = await run(["issue", "create", "--plan", plan, "--apply"], fetch, { LAWPJ_TIMEOUT_MS: "50" });
    expect(out).toContain("結果不明，可能已寫入：逾時");
    expect(helpOf(out)).toContain("pj-axi issue list --parent 50 --anyone --status all");
  });

  it("需求 4：連線被拒代表沒送出，仍是一般失敗、可以重跑", async () => {
    const plan = file("plan.json", { mode: "issue", key: 50, tree: [{ subject: "子" }] });
    const { out } = await run(["issue", "create", "--plan", plan, "--apply"], routes({ ...createRoutes, "POST /issues.json": refused }));
    expect(out).toContain("連線失敗：連線被拒");
    expect(out).toContain("再跑一次");
    expect(out).not.toContain("結果不明");
  });

  it("需求 4：time create 指向當天工時", async () => {
    const plan = file("entries.json", { entries: [{ issue_id: 50, hours: 1, activity_id: 9, comments: "測試", spent_on: "2026-12-22" }] });
    const fetch = routes({
      "GET /enumerations/time_entry_activities.json": { body: { time_entry_activities: [{ id: 9, name: "開發" }] } },
      "GET /issues.json": { body: { issues: [issue(50, "父").issue], total_count: 1 } },
      "POST /time_entries.json": dropped,
    });
    const { code, out } = await run(["time", "create", "--plan", plan, "--apply"], fetch);
    expect(code).toBe(1);
    expect(out).toContain("結果不明，可能已寫入");
    expect(helpOf(out)).toContain("pj-axi time list --date 2026-12-22");
  });

  it("需求 4：issue update 指向變更紀錄", async () => {
    const plan = file("plan.json", { targets: [{ key: 50, notes: "已修正" }] });
    const fetch = routes({ "GET /issues/50.json": { body: issue(50, "父") }, "GET /issue_statuses.json": statuses, "PUT /issues/50.json": dropped });
    const { code, out } = await run(["issue", "update", "--plan", plan, "--apply"], fetch);
    expect(code).toBe(1);
    expect(out).toContain("結果不明，可能已寫入");
    expect(out).toContain("pj-axi issue get 50 --journals --details");
  });

  it("需求 4：upload 掛附件時斷線指向 issue；只傳位元組時斷線還沒寫到任何地方", async () => {
    const base: Record<string, Route> = {
      "GET /issues/50.json": { body: issue(50, "父") },
      "POST /uploads.json": { status: 201, body: { upload: { token: "t" } } },
    };
    const args = ["upload", "50", file("a.txt", "a"), "--apply"];
    const attach = await run(args, routes({ ...base, "PUT /issues/50.json": dropped }));
    expect(attach.out).toContain("PUT /issues/50.json 結果不明，可能已寫入");
    expect(attach.out).toContain("pj-axi issue get 50 --journals --attachments --full");
    const bytes = await run(args, routes({ ...base, "POST /uploads.json": dropped }));
    expect(bytes.out).toContain("POST /uploads.json?filename=a.txt 連線失敗");
    expect(bytes.out).not.toContain("結果不明");
  });

  it("需求 4：time delete 指向那一天的工時", async () => {
    const fetch = routes({
      "GET /users/current.json": { body: { user: { id: 1, login: "u" } } },
      "GET /time_entries/8.json": {
        body: { time_entry: { id: 8, project: { id: 7, name: "P" }, activity: { id: 9, name: "開發" }, hours: 1, spent_on: "2026-12-21" } },
      },
      "DELETE /time_entries/8.json": dropped,
    });
    const { out } = await run(["time", "delete", "8", "--apply"], fetch);
    expect(out).toContain("DELETE /time_entries/8.json 結果不明，可能已寫入");
    expect(out).toContain("pj-axi time list --date 2026-12-21");
  });

  it("需求 4：閘道 504 也不知道寫入做完沒有", async () => {
    const plan = file("plan.json", { targets: [{ key: 50, notes: "已修正" }] });
    const fetch = routes({ "GET /issues/50.json": { body: issue(50, "父") }, "GET /issue_statuses.json": statuses, "PUT /issues/50.json": { status: 504 } });
    const { out } = await run(["issue", "update", "--plan", plan, "--apply"], fetch);
    expect(out).toContain("結果不明，可能已寫入：HTTP 504");
    expect(out).toContain("pj-axi issue get 50 --journals --details");
  });

  it("需求 4：概述已寫入但讀回斷線，提示先看概述", async () => {
    let written = false;
    const fetch = routes({
      "GET /users/current.json": { body: { user: { id: 1, login: "u" } } },
      "GET /issues/50.json": () => (written ? dropped() : { body: issue(50, "父") }),
      "POST /uploads.json": { status: 201, body: { upload: { token: "t" } } },
      "PUT /issues/50.json": () => {
        written = true;
        return {};
      },
    });
    const { out } = await run(["upload", "50", file("a.txt", "a"), "--to", "description", "--apply"], fetch);
    expect(out).toContain("PUT 成功但讀回失敗，內容多半已寫入");
    expect(out).toContain("pj-axi issue get 50 --journals --attachments --full");
  });
});

describe("分兩段寫入與讀回時斷線", () => {
  const ganttIssue = (id: number) => ({ id, name: `工作${id}`, project_id: 7, estimated_hours: 8, resources: {} });
  const ganttRoutes: Record<string, Route> = {
    "GET /users/current.json": { body: { user: { id: 1, login: "u" } } },
    "GET /easy_gantt_resources/data.json": { body: { easy_resource_data: { issues: [ganttIssue(50)] } } },
    // 起訖寫入後的讀回
    "GET /issues/50.json": { body: { issue: { ...issue(50, "甲").issue, start_date: "2026-12-22", due_date: "2026-12-22" } } },
    "GET /issues/51.json": { body: { issue: { ...issue(51, "乙").issue, start_date: "2026-12-22", due_date: "2026-12-22" } } },
  };
  const ganttSet = (...ids: number[]) => [
    "gantt",
    "set",
    "--plan",
    file("cells.json", {
      from: "2026-12-21",
      to: "2026-12-25",
      cells: (ids.length ? ids : [50]).map((issue) => ({ issue, date: "2026-12-22", hours: 2 })),
    }),
    "--apply",
  ];
  const ganttCheck = "pj-axi gantt get --from 2026-12-21 --to 2026-12-25";
  const bulk = "PUT /easy_gantt_resources/bulk_update_or_create.json";

  it("需求 4：gantt set 起訖結果不明、分配又被拒時，兩筆都說明並指向 gantt get", async () => {
    const fetch = routes({
      ...ganttRoutes,
      "GET /easy_gantt_resources/data.json": { body: { easy_resource_data: { issues: [ganttIssue(50), ganttIssue(51)] } } },
      "PUT /issues/50.json": dropped,
      "PUT /issues/51.json": {},
      [bulk]: refused,
    });
    const { code, out } = await run(ganttSet(50, 51), fetch);
    expect(code).toBe(1);
    expect(out).toContain("起訖已先送出：#50 PUT /issues/50.json 結果不明，可能已寫入");
    expect(out).toContain(ganttCheck);
  });

  it("重複寫入 2：gantt set 起訖結果不明的 help[] 要人隔幾分鐘再查", async () => {
    const { out } = await run(ganttSet(), routes({ ...ganttRoutes, "PUT /issues/50.json": dropped }));
    expect(helpOf(out)).toContain(WAIT);
  });

  it("需求 4：gantt set 起訖已改、分配被拒時，講明起訖已改並指向 gantt get", async () => {
    const fetch = routes({ ...ganttRoutes, "PUT /issues/50.json": {}, [bulk]: refused });
    const { out } = await run(ganttSet(), fetch);
    expect(out).toContain("起訖已先送出：#50 已改");
    expect(out).toContain(ganttCheck);
  });

  it("審查決定：gantt set 有起訖沒寫成或結果不明就回 exit 1", async () => {
    for (const reply of [dropped, { status: 422, body: { errors: ["x"] } }]) {
      const { code, out } = await run(ganttSet(), routes({ ...ganttRoutes, "PUT /issues/50.json": reply }));
      expect(code).toBe(1);
      expect(out).toContain("skippedAllocations");
      process.exitCode = undefined;
    }
    const done = await run(ganttSet(), routes({ ...ganttRoutes, "PUT /issues/50.json": {}, [bulk]: {} }));
    expect(done.code).toBe(0);
  });

  it("需求 4：gantt set 分配那一筆斷線", async () => {
    const fetch = routes({ ...ganttRoutes, "PUT /issues/50.json": {}, [bulk]: dropped });
    const { out } = await run(ganttSet(), fetch);
    expect(out).toContain("bulk_update_or_create.json 結果不明，可能已寫入");
    expect(out).toContain(ganttCheck);
  });

  it("需求 4：issue update 寫入成功、讀回斷線時指向出事的那張", async () => {
    let written = false;
    const fetch = routes({
      "GET /issues/50.json": { body: issue(50, "甲") },
      "GET /issues/51.json": () => (written ? dropped() : { body: issue(51, "乙") }),
      "GET /issue_statuses.json": statuses,
      "PUT /issues/50.json": { status: 422, body: { errors: ["x"] } },
      "PUT /issues/51.json": () => {
        written = true;
        return {};
      },
    });
    const plan = file("plan.json", { targets: [{ key: 50, notes: "a" }, { key: 51, notes: "b" }] });
    const { out } = await run(["issue", "update", "--plan", plan, "--apply"], fetch);
    expect(out).toContain("PUT 成功但讀回失敗");
    expect(out).toContain("pj-axi issue get 51 --journals --details");
    expect(out).not.toContain("pj-axi issue get 50");
  });

  it("需求 4：收到 2xx 後內容讀到一半斷線，一樣是結果不明", async () => {
    const plan = file("plan.json", { mode: "issue", key: 50, tree: [{ subject: "子" }] });
    const get = routes(createRoutes);
    /** node 26 的 fetch 在內容中途斷線時丟的是 terminated，不是 fetch failed。 */
    const terminated = async (): Promise<never> => {
      throw new TypeError("terminated", { cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }) });
    };
    const cut: FetchLike = async (url, init) =>
      init?.method === "POST" ? { ok: true, status: 201, text: terminated, arrayBuffer: terminated } : get(url, init);
    const { out } = await run(["issue", "create", "--plan", plan, "--apply"], cut);
    expect(out).toContain("POST /issues.json 結果不明，可能已寫入：連線中斷（other side closed）");
  });
});

describe("檔案不存在", () => {
  it.each([
    ["plan", ["issue", "update", "--plan", "no-such/plan.json"], "no-such/plan.json"],
    ["--notes-file", ["upload", "50", "no-such/a.png", "--notes-file", "no-such/notes.txt"], "no-such/notes.txt"],
    ["要上傳的檔案", ["upload", "50", "no-such/a.png"], "no-such/a.png"],
    ["resolve 的 --notes-file", ["issue", "resolve", "7", "--notes-file", "no-such/notes.txt"], "no-such/notes.txt"],
  ])("需求 5：%s → invalid_input 與路徑，不送請求", async (_name, argv, path) => {
    const { fetch, calls } = fakeFetch({});
    const { code, out } = await run(argv, fetch);
    expect(code).toBe(1);
    expect(out).toContain("code: invalid_input");
    expect(out).toContain("找不到");
    expect(out).toContain(path);
    expect(calls).toHaveLength(0);
  });
});

// 以下需求來自任務目標「防重複寫入」的六件事（「重複寫入 N」＝第 N 件）。

const WAIT = "伺服器可能還在處理，隔幾分鐘再查一次，兩次都沒有才重送";

const activities: Route = { body: { time_entry_activities: [{ id: 9, name: "開發" }] } };
const timeRoutes = (post: Route): Record<string, Route> => ({
  "GET /enumerations/time_entry_activities.json": activities,
  "GET /issues.json": { body: { issues: [issue(50, "父").issue], total_count: 1 } },
  "POST /time_entries.json": post,
});
const entriesPlan = (...dates: string[]) =>
  file("entries.json", { entries: dates.map((spent_on) => ({ issue_id: 50, hours: 1, activity_id: 9, comments: "測試", spent_on })) });
const created = (id: number): Route => ({
  status: 201,
  body: { time_entry: { id, project: { id: 7, name: "P" }, activity: { id: 9, name: "開發" }, hours: 1, spent_on: "2026-12-22" } },
});

/** 依序回應；超過就沿用最後一個。 */
const inTurn = (...replies: Route[]): Route => {
  let i = 0;
  return (call) => {
    const r = replies[Math.min(i++, replies.length - 1)]!;
    return typeof r === "function" ? r(call) : r;
  };
};

const writesOf = (calls: { method: string }[]) => calls.filter((c) => c.method !== "GET").length;

/** 回傳第 n 次寫入送出當下已經印出的內容：此時行程被中止的話，代理只看得到這些。 */
async function outputAtWrite(n: number, argv: string[], routeMap: Record<string, Route>): Promise<string> {
  let out = "";
  let seen: string | undefined;
  let writes = 0;
  const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
    out += String(chunk);
    return true;
  });
  const base = fakeFetch(routeMap).fetch;
  await main(argv, () =>
    makeCtx(ENV, (url, init) => {
      if ((init?.method ?? "GET") !== "GET" && ++writes === n) seen = out;
      return base(url, init);
    }),
  );
  spy.mockRestore();
  return seen ?? "（沒有第 n 次寫入）";
}

describe("部分失敗：不帶人整份重跑", () => {
  it("重複寫入 1：time create 有失敗時說明成功的已登入、只重送失敗的，查詢帶 plan 的日期", async () => {
    const fetch = routes(timeRoutes(inTurn(created(1), { status: 422, body: { errors: ["x"] } }, created(2))));
    const { code, out } = await run(["time", "create", "--plan", entriesPlan("2026-12-22", "2026-12-22", "2026-12-21"), "--apply"], fetch);
    expect(code).toBe(1);
    expect(out).toContain("成功的 2 筆已經登入");
    expect(out).toContain("只重送失敗的");
    expect(out).toContain("整份 plan 重跑會重複登工時");
    expect(helpOf(out)).toContain("pj-axi time list --date 2026-12-22");
    expect(helpOf(out)).toContain("pj-axi time list --date 2026-12-21");
    expect(out).not.toContain("--date today");
  });

  it("重複寫入 1：time create 全部成功時查詢也帶 plan 的日期", async () => {
    const { out } = await run(["time", "create", "--plan", entriesPlan("2026-12-21"), "--apply"], routes(timeRoutes(created(1))));
    expect(helpOf(out)).toContain("pj-axi time list --date 2026-12-21");
    expect(out).not.toContain("--date today");
  });
});

describe("逾時：伺服器可能還在處理", () => {
  it("重複寫入 2：單筆寫入逾時的 hint 要人隔幾分鐘再查", async () => {
    const get = routes({
      "GET /users/current.json": { body: { user: { id: 1, login: "u" } } },
      "GET /time_entries/8.json": {
        body: { time_entry: { id: 8, project: { id: 7, name: "P" }, activity: { id: 9, name: "開發" }, hours: 1, spent_on: "2026-12-21" } },
      },
    });
    const fetch: FetchLike = (url, init) => (init?.method === "DELETE" ? hang(url, init) : get(url, init));
    const { out } = await run(["time", "delete", "8", "--apply"], fetch, { LAWPJ_TIMEOUT_MS: "50" });
    expect(out).toContain(WAIT);
  });

  it.each([
    ["time create", () => ["time", "create", "--plan", entriesPlan("2026-12-22"), "--apply"], () => timeRoutes(dropped)],
    [
      "issue create",
      () => ["issue", "create", "--plan", file("plan.json", { mode: "issue", key: 50, tree: [{ subject: "子" }] }), "--apply"],
      () => ({ ...createRoutes, "POST /issues.json": dropped }),
    ],
    ["issue update", () => ["issue", "update", "--plan", twoNotes(), "--apply"], () => updateRoutes(dropped)],
  ] as const)("重複寫入 2：%s 結果不明的 help[] 要人隔幾分鐘再查", async (_name, argv, map) => {
    const { out } = await run(argv(), routes(map()));
    expect(helpOf(out)).toContain(WAIT);
  });
});

describe("500 與不合預期的 2xx：結果不明", () => {
  const replies: [string, Route][] = [
    ["HTTP 500", { status: 500 }],
    ["201 沒有內容", { status: 201 }],
    ["201 沒有 id", { status: 201, body: { issue: {}, time_entry: {} } }],
    ["200 HTML", { text: "<!DOCTYPE html><html></html>" }],
  ];

  it.each(replies)("重複寫入 3：time create 收到 %s 要人先查", async (_name, reply) => {
    const { out } = await run(["time", "create", "--plan", entriesPlan("2026-12-22"), "--apply"], routes(timeRoutes(reply)));
    expect(out).toContain("POST /time_entries.json 結果不明，可能已寫入");
    expect(helpOf(out)).toContain("先查當天工時：pj-axi time list --date 2026-12-22");
  });

  it.each(replies)("重複寫入 3：issue create 收到 %s 不叫人重跑", async (_name, reply) => {
    const plan = file("plan.json", { mode: "issue", key: 50, tree: [{ subject: "子" }] });
    const { out } = await run(["issue", "create", "--plan", plan, "--apply"], routes({ ...createRoutes, "POST /issues.json": reply }));
    expect(out).toContain("POST /issues.json 結果不明，可能已寫入");
    expect(helpOf(out)).toContain("pj-axi issue list --parent 50 --anyone --status all");
    expect(out).not.toContain("再跑一次");
  });

  it.each([422, 503])("重複寫入 3：HTTP %i 仍是失敗", async (status) => {
    const { out } = await run(["time", "create", "--plan", entriesPlan("2026-12-22"), "--apply"], routes(timeRoutes({ status })));
    expect(out).toContain("POST /time_entries.json 失敗");
    expect(out).not.toContain("結果不明");
  });
});

const updateRoutes = (put: Route): Record<string, Route> => ({
  "GET /issues/50.json": { body: issue(50, "父") },
  "GET /issues/51.json": { body: issue(51, "子") },
  "GET /issue_statuses.json": statuses,
  "PUT /issues/50.json": put,
  "PUT /issues/51.json": put,
});
const twoNotes = () => file("plan.json", { targets: [{ key: 50, notes: "a" }, { key: 51, notes: "b" }] });

const resolveRoutes = (put: Route): Record<string, Route> => ({
  "GET /issue_statuses.json": { body: { issue_statuses: [{ id: 1, name: "新建立" }, { id: 3, name: "已解決" }] } },
  "GET /users/current.json": { body: { user: { id: 1, login: "u" } } },
  "GET /issues.json": {
    body: { issues: [issue(50, "父").issue, issue(51, "子").issue].map((i) => ({ ...i, assigned_to: { id: 1, name: "U" } })), total_count: 2 },
  },
  "PUT /issues/50.json": put,
  "PUT /issues/51.json": put,
});

const twoRoots = () => file("plan.json", { mode: "issue", key: 50, tree: [{ subject: "甲" }, { subject: "乙" }] });

describe("第一筆結果不明就停下", () => {
  it("重複寫入 4：time create 其餘標成未送出", async () => {
    const { fetch, calls } = fakeFetch(timeRoutes({ status: 500 }));
    const { out } = await run(["time", "create", "--plan", entriesPlan("2026-12-22", "2026-12-23"), "--apply"], fetch);
    expect(writesOf(calls)).toBe(1);
    expect(out).toContain("前面有一筆結果不明，未送出");
  });

  it("重複寫入 4：issue create 子節點結果不明後，同層與上層的其餘節點都不送", async () => {
    const plan = file("plan.json", {
      mode: "issue",
      key: 50,
      tree: [{ subject: "父一", children: [{ subject: "子一" }, { subject: "子二" }] }, { subject: "父二" }],
    });
    const { fetch, calls } = fakeFetch({ ...createRoutes, "POST /issues.json": inTurn({ status: 201, body: { issue: { id: 90 } } }, { status: 500 }) });
    const { out } = await run(["issue", "create", "--plan", plan, "--apply"], fetch);
    expect(writesOf(calls)).toBe(2);
    expect(out).toContain("前面有一筆結果不明，未送出");
    expect(out).toContain("total: 4");
    expect(helpOf(out)).toContain("pj-axi issue list --parent 90 --anyone --status all");
    // 行程中途被中止就沒有 help[]，開頭那行得讓子節點查得到
    expect(out.split("\n")[0]).toContain("pj-axi issue list --parent <那行標的父 id> --anyone --status all");
  });

  it.each([
    ["issue update", () => ["issue", "update", "--plan", twoNotes(), "--apply"], updateRoutes],
    ["issue resolve", () => ["issue", "resolve", "7", "--apply"], resolveRoutes],
  ] as const)("重複寫入 4：%s 其餘標成未送出", async (_name, argv, map) => {
    const { fetch, calls } = fakeFetch(map({ status: 500 }));
    const { out } = await run(argv(), fetch);
    expect(writesOf(calls)).toBe(1);
    expect(out).toContain("前面有一筆結果不明，未送出");
  });

  it.each([
    ["time create", () => ["time", "create", "--plan", entriesPlan("2026-12-22", "2026-12-22"), "--apply"], () => timeRoutes(created(1))],
    [
      "issue create",
      () => ["issue", "create", "--plan", twoRoots(), "--apply"],
      () => ({ ...createRoutes, "POST /issues.json": { status: 201, body: { issue: { id: 1 } } } }),
    ],
    ["issue update", () => ["issue", "update", "--plan", twoNotes(), "--apply"], () => updateRoutes({})],
    ["issue resolve", () => ["issue", "resolve", "7", "--apply"], () => resolveRoutes({})],
  ] as const)("重複寫入 4：%s 做完一筆就印，中途被中止也看得到", async (_name, argv, map) => {
    const seen = await outputAtWrite(2, argv(), map());
    expect(seen).toContain("送出 1/2");
    expect(seen).toContain("結果 1/2：");
    expect(seen).toContain("送出 2/2");
    expect(seen).not.toContain("結果 2/2");
  });
});

describe("進度行與重送提示", () => {
  it("重複寫入 4：進度行一樣遮掉網址裡的帳密（main 的遮蔽規則）", async () => {
    const plan = file("plan.json", { mode: "issue", key: 50, tree: [{ subject: "看 https://u:pw@example.invalid/a" }] });
    const reply: Route = { status: 422, body: { errors: ["https://u:pw@example.invalid/b"] } };
    const { out } = await run(["issue", "create", "--plan", plan, "--apply"], routes({ ...createRoutes, "POST /issues.json": reply }));
    expect(out).not.toContain("u:pw@");
    expect(out).toMatch(/送出 1\/1：.*\*\*\*@example\.invalid\/a/);
    expect(out).toMatch(/結果 1\/1：.*\*\*\*@example\.invalid\/b/);
  });

  it("重複寫入 4：issue resolve 被拒的那幾張沒寫進討論，不叫人拿掉 --notes-file", async () => {
    const argv = ["issue", "resolve", "7", "--notes-file", file("n.txt", "已完成"), "--apply"];
    const { out } = await run(argv, routes(resolveRoutes({ status: 422, body: { errors: ["x"] } })));
    expect(helpOf(out)).not.toContain("--notes-file");
  });
});

describe("已寫入的部分要講清楚", () => {
  it("重複寫入 5：description_append 已寫入而其他欄位沒生效，提醒重送時拿掉", async () => {
    let description = "原文";
    const fetch = routes({
      "GET /users/current.json": { body: { user: { id: 1, login: "u" } } },
      "GET /issue_statuses.json": statuses,
      "GET /issues/50.json": () => ({ body: { issue: { ...issue(50, "父").issue, description } } }),
      "PUT /issues/50.json": (call) => {
        description = (JSON.parse(String(call.init.body)) as { issue: { description: string } }).issue.description;
        return {};
      },
    });
    const plan = file("plan.json", { targets: [{ key: 50, description_append: "原因", due_date: "2026-12-31" }] });
    const { out } = await run(["issue", "update", "--plan", plan, "--apply"], fetch);
    expect(out).toContain("description_append 已寫入，重送時要拿掉它");
  });

  it("重複寫入 6：upload --to description 讀回不符要說已送出，並給 CLI 查得到的方法", async () => {
    let written = false;
    const fetch = routes({
      "GET /users/current.json": { body: { user: { id: 1, login: "u" } } },
      "GET /issues/50.json": () => ({ body: { issue: { ...issue(50, "父").issue, description: written ? "別人改過" : "原文" } } }),
      "POST /uploads.json": { status: 201, body: { upload: { token: "t" } } },
      "PUT /issues/50.json": () => {
        written = true;
        return {};
      },
    });
    const { code, out } = await run(["upload", "50", file("a.txt", "a"), "--to", "description", "--apply"], fetch);
    expect(code).toBe(1);
    expect(out).toContain("附件與概述已送出");
    expect(out).toContain("pj-axi issue get 50 --journals --details --attachments --full");
    expect(out).not.toContain("details.original");
    // 同一段 hint 也顯示在沒有 CLI 的下游畫面
    expect(out).toContain("到網頁看變更紀錄");
  });
});
