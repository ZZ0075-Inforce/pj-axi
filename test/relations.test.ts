// 來源：PJA-68 核准的方案「pj-axi 看、新增、移除 issue 的相關任務」。
// 假伺服器照實測的 LawPJ 回應：POST 回 201、`id` 是 null；「相關」存成編號小的在前；DELETE 回 200 空內容。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { main } from "../src/cli/main.ts";
import { createClient, currentUser } from "../src/core/index.ts";
import { type Call, fakeFetch, type Route } from "./fake-fetch.ts";

let out = "";
beforeEach(() => {
  out = "";
  vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
    out += String(chunk);
    return true;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

type Rel = { id: number; issue_id: number; issue_to_id: number; relation_type: string };

const issueBody = (id: number, extra: Record<string, unknown> = {}) => ({
  id,
  subject: `測試單 ${id}`,
  project: { id: 12961, name: "測試專案" },
  status: { id: 10, name: "已撤銷" },
  ...extra,
});

const rel = (id: number, issue_id: number, issue_to_id: number, relation_type = "relates"): Rel => ({ id, issue_id, issue_to_id, relation_type });

/** #214866 與可對它建關聯的幾張單；POST／DELETE 會改動 `relations`，和真站一樣讀回看得到。 */
function server(initial: Rel[] = [], opts: { journals?: unknown[]; overrides?: Record<string, Route>; others?: Record<number, Record<string, unknown>> } = {}) {
  let relations = [...initial];
  const others = { 214859: {}, 214870: {}, 214871: {}, ...opts.others };
  const routes: Record<string, Route> = {
    "GET /users/current.json": { body: { user: { id: 651, login: "me" } } },
    "GET /issues/214866.json": () => ({
      body: { issue: issueBody(214866, { ...(relations.length ? { relations } : {}), journals: opts.journals ?? [] }) },
    }),
    "GET /issues.json": (call: Call) => {
      const ids = (call.query.get("issue_id") ?? "").split(",").map(Number);
      const issues = ids.filter((id) => id in others).map((id) => issueBody(id));
      return { body: { issues, total_count: issues.length } };
    },
    "POST /issues/214866/relations.json": (call: Call) => {
      const sent = (JSON.parse(String(call.init.body)) as { relation: { issue_to_id: number; relation_type: string } }).relation;
      const [from, to] = [214866, sent.issue_to_id].sort((a, b) => a - b);
      relations.push(rel(9000 + sent.issue_to_id, from!, to!, sent.relation_type));
      return { status: 201, body: { relation: { id: null, issue_id: 214866, ...sent } } };
    },
  };
  for (const [id, extra] of Object.entries(others)) routes[`GET /issues/${id}.json`] = { body: { issue: issueBody(Number(id), extra) } };
  for (const r of initial) {
    routes[`DELETE /relations/${r.id}.json`] = () => {
      relations = relations.filter((x) => x.id !== r.id);
      return { status: 200, text: "" };
    };
  }
  const { fetch, calls } = fakeFetch({ ...routes, ...opts.overrides });
  const client = createClient({ apiKey: "fake-key", fetch });
  const run = (...argv: string[]) => main(argv, () => ({ client, me: () => currentUser(client) }));
  const writes = () => calls.filter((c) => c.method !== "GET").map((c) => `${c.method} ${c.path}`);
  return { run, calls, writes };
}

const added = (user: { id: number; name: string }, otherId: number) => ({
  id: 1,
  user,
  created_on: "2026-09-23T08:00:00Z",
  details: [{ property: "relation", name: "relates", old_value: null, new_value: String(otherId) }],
});

describe("issue get 列出關聯", () => {
  it("一律帶 include=relations；列類型（這張單的角度）與對方的標題、狀態、專案", async () => {
    const s = server([rel(8847, 214859, 214866), rel(8848, 214870, 214866, "blocks")]);
    expect(await s.run("issue", "get", "214866")).toBe(0);
    expect(s.calls[0]!.query.get("include")).toBe("relations");
    expect(out).toContain("relations[2]{id,type,issue,subject,status,project}:");
    expect(out).toContain("8847,相關,214859,測試單 214859,已撤銷,測試專案");
    expect(out).toContain("8848,被阻擋,214870,測試單 214870,已撤銷,測試專案");
  });

  it("沒有關聯：不多查，明講沒有", async () => {
    const s = server();
    await s.run("issue", "get", "214866");
    expect(s.calls).toHaveLength(1);
    expect(out).toContain("relations_message: 沒有相關任務");
  });
});

describe("issue relate", () => {
  it("預覽不發 POST；已有任何關聯的那筆標不送", async () => {
    const s = server([rel(8848, 214859, 214866, "precedes")]);
    expect(await s.run("issue", "relate", "214866", "214859", "214870")).toBe(0);
    expect(s.writes()).toEqual([]);
    expect(out).toContain("willSend: 1");
    expect(out).toContain("214859,測試單 214859,已撤銷,相關,不送：已有關聯（後於 #8848）");
    expect(out).toContain("214870,測試單 214870,已撤銷,相關,送");
  });

  it("--apply 只送沒有關聯的那筆，送 relates，讀回核對後回關聯編號", async () => {
    const s = server([rel(8847, 214859, 214866)]);
    expect(await s.run("issue", "relate", "214866", "214859", "214870", "--apply")).toBe(0);
    expect(s.writes()).toEqual(["POST /issues/214866/relations.json"]);
    const post = s.calls.find((c) => c.method === "POST")!;
    expect(JSON.parse(String(post.init.body))).toEqual({ relation: { issue_to_id: 214870, relation_type: "relates" } });
    expect(out).toContain("214870,true,223870");
    expect(out).toContain("不送：已有關聯（相關 #8847）");
  });

  it("伺服器回成功但讀回沒有那筆：ok false、exit 1", async () => {
    const s = server([], { overrides: { "POST /issues/214866/relations.json": { status: 201, body: { relation: { id: null } } } } });
    expect(await s.run("issue", "relate", "214866", "214859", "--apply")).toBe(1);
    expect(out).toContain("214859,false,伺服器回成功，但讀回沒有這筆「相關」");
  });

  it("結果不明：停在那筆，之後的不送", async () => {
    const s = server([], { overrides: { "POST /issues/214866/relations.json": { status: 502 } } });
    expect(await s.run("issue", "relate", "214866", "214859", "214870", "--apply")).toBe(1);
    expect(s.writes()).toEqual(["POST /issues/214866/relations.json"]);
    expect(out).toContain("結果不明，可能已寫入");
    expect(out).toContain("前面有一筆結果不明，未送出");
    expect(out).toContain("隔幾分鐘再查一次");
  });

  it("送出成功但讀回失敗：說明已寫入，不當成沒寫", async () => {
    let posted = false;
    const s = server([], {
      overrides: {
        "GET /issues/214866.json": () => (posted ? { status: 500 } : { body: { issue: issueBody(214866) } }),
        "POST /issues/214866/relations.json": () => {
          posted = true;
          return { status: 201, body: {} };
        },
      },
    });
    expect(await s.run("issue", "relate", "214866", "214859", "--apply")).toBe(1);
    expect(out).toContain("寫入成功但讀回失敗");
  });

  it.each([
    ["同一張", ["214866", "214866"], {}, "不能和自己"],
    ["對方是子單", ["214866", "214859"], { 214859: { parent: { id: 214866 } } }, "父子單"],
    ["查不到", ["214866", "999999"], {}, "not_found"],
  ])("%s：報錯且一筆都不送", async (_name, ids, others, message) => {
    const s = server([], { others: others as Record<number, Record<string, unknown>> });
    expect(await s.run("issue", "relate", ...ids, "214870", "--apply")).not.toBe(0);
    expect(s.writes()).toEqual([]);
    expect(out).toContain(message);
  });
});

describe("issue unrelate", () => {
  const two = [rel(8847, 214859, 214866), rel(8850, 214866, 214870)];
  const journals = [added({ id: 651, name: "本人" }, 214859), added({ id: 7, name: "demo-user" }, 214870)];

  it("預覽不發 DELETE；列類型與加的人，不是本人加的給 warning", async () => {
    const s = server(two, { journals });
    expect(await s.run("issue", "unrelate", "214866", "214859", "214870")).toBe(0);
    expect(s.writes()).toEqual([]);
    expect(out).toContain("214859,測試單 214859,已撤銷,相關,8847,本人,送");
    expect(out).toContain("214870,測試單 214870,已撤銷,相關,8850,demo-user,送");
    expect(out).toContain("warnings[1]: \"#214870 的關聯是 demo-user 加的，不是本人\"");
  });

  it("--apply 刪指定對象的那個關聯編號，讀回確認不在", async () => {
    const s = server(two, { journals });
    expect(await s.run("issue", "unrelate", "214866", "214870", "--apply")).toBe(0);
    expect(s.writes()).toEqual(["DELETE /relations/8850.json"]);
    expect(out).toContain("214870,true,8850");
  });

  it("伺服器回成功但關聯還在：ok false", async () => {
    const s = server(two, { overrides: { "DELETE /relations/8847.json": { status: 200, text: "" } } });
    expect(await s.run("issue", "unrelate", "214866", "214859", "--apply")).toBe(1);
    expect(out).toContain("伺服器回成功，但讀回這筆關聯還在");
  });

  it("結果不明：之後的不送", async () => {
    const s = server(two, { overrides: { "DELETE /relations/8847.json": { status: 504 } } });
    expect(await s.run("issue", "unrelate", "214866", "214859", "214870", "--apply")).toBe(1);
    expect(s.writes()).toEqual(["DELETE /relations/8847.json"]);
    expect(out).toContain("前面有一筆結果不明，未送出");
  });

  it("「相關」以外的類型與沒有關聯的不刪，預覽寫明原因", async () => {
    const s = server([rel(8848, 214859, 214866, "precedes")]);
    expect(await s.run("issue", "unrelate", "214866", "214859", "214870")).toBe(0);
    expect(out).toContain("不送：類型是「後於」，到 LawPJ 網頁移除");
    expect(out).toContain("不送：兩張之間沒有關聯");
    expect(await s.run("issue", "unrelate", "214866", "214859", "214870", "--apply")).toBe(2);
    expect(s.writes()).toEqual([]);
  });
});
