// 批次預覽（PJA-52 第 10 項）：讀取同時查 6 張，順序、擋下的結果和逐張查時一樣。

import { describe, expect, it } from "vitest";
import { createClient, type FetchLike, loadBatch, previewUpdates } from "../src/core/index.ts";
import { fakeFetch, type Route } from "./fake-fetch.ts";

const IDS = Array.from({ length: 20 }, (_, i) => i + 1);

/** 回應晚 `ms(url)` 毫秒才到，並記下同時在途的最大請求數。 */
function delayed(routes: Record<string, Route>, ms: (url: URL) => number) {
  const { fetch, calls } = fakeFetch(routes);
  const stats = { inflight: 0, peak: 0 };
  const slow: FetchLike = async (url, init) => {
    stats.peak = Math.max(stats.peak, ++stats.inflight);
    await new Promise((r) => setTimeout(r, ms(new URL(url))));
    stats.inflight--;
    return fetch(url, init);
  };
  return { client: createClient({ apiKey: "x", fetch: slow }), calls, stats };
}

/** 單號小的回得晚：依到達順序收結果的話，順序會顛倒。 */
const laterFirst = (url: URL) => {
  const id = Number(/\/issues\/(\d+)\.json/.exec(url.pathname)?.[1] ?? url.searchParams.get("issue_id"));
  return id ? (IDS.length - id) * 2 : 0;
};

const raw = (id: number) => ({
  id,
  subject: `工項 ${id}`,
  project: { id: 7, name: "P" },
  tracker: { id: 5, name: "任務" },
  status: { id: 1, name: "新建立" },
  assigned_to: { id: 651, name: "我" },
});

const routes: Record<string, Route> = {
  "GET /users/current.json": { body: { user: { id: 651, login: "u" } } },
  "GET /issue_statuses.json": { body: { issue_statuses: [{ id: 1, name: "新建立" }, { id: 3, name: "已解決" }] } },
  "GET /issues.json": { body: { issues: IDS.map(raw), total_count: IDS.length } },
  "GET /projects/7/memberships.json": { body: { memberships: [{ user: { id: 9, name: "甲" } }], total_count: 1 } },
  ...Object.fromEntries(IDS.map((id) => [`GET /issues/${id}.json`, { body: { issue: raw(id) } }])),
};

/** 每張只准轉到以自己單號當 id 的狀態，對錯張就看得出來。 */
const ownStatus: Route = (c) => ({ body: [{ text: "狀態", value: Number(c.query.get("issue_id")) }] });

describe("previewUpdates", () => {
  const targets = IDS.map((key) => ({ key, fields: { assigned_to_id: 9 } }));

  it("同時查 6 張，預覽照 plan 順序；同一專案的成員名單只查一次", async () => {
    const { client, calls, stats } = delayed(routes, laterFirst);
    const out = await previewUpdates(client, targets);
    expect(stats.peak).toBe(6);
    expect(out.map((p) => [p.key, p.subject, p.after.assignedTo])).toEqual(IDS.map((id) => [id, `工項 ${id}`, "甲"]));
    expect(calls.filter((c) => c.path === "/projects/7/memberships.json")).toHaveLength(1);
    expect(calls.every((c) => c.method === "GET")).toBe(true);
  });

  it("多張不合格時報 plan 裡最前面那張，即使後面那張先回來", async () => {
    const closed = (id: number) => ({ body: { issue: { ...raw(id), description: "原文" } } });
    // #3、#5 的整段取代沒帶 description_base
    const { client } = delayed(
      { ...routes, "GET /issues/3.json": closed(3), "GET /issues/5.json": closed(5) },
      (url) => (url.pathname === "/issues/3.json" ? 50 : 0),
    );
    const plan = IDS.map((key) => ({ key, fields: { description: "新" } }));
    await expect(previewUpdates(client, plan)).rejects.toThrow(/^#3 整段取代/);
  });
});

describe("loadBatch", () => {
  it("允許狀態同時查 6 張，每張拿到自己的那份", async () => {
    const { client, stats } = delayed({ ...routes, "GET /easy_autocompletes/allowed_issue_statuses.json": ownStatus }, laterFirst);
    const loaded = await loadBatch(client, 7, { assignable: false });
    expect(stats.peak).toBe(6);
    expect([...loaded.allowed].map(([id, a]) => [id, a?.[0]?.id])).toEqual(IDS.map((id) => [id, id]));
  });

  it("多張查詢失敗時報清單裡最前面那張，即使後面那張先回來", async () => {
    const failing: Route = (c) => (["3", "5"].includes(c.query.get("issue_id")!) ? { status: 503 } : { body: [] });
    const { client, stats } = delayed({ ...routes, "GET /easy_autocompletes/allowed_issue_statuses.json": failing }, (url) =>
      url.searchParams.get("issue_id") === "3" ? 50 : 0,
    );
    await expect(loadBatch(client, 7)).rejects.toThrow(/issue_id=3 /);
    expect(stats.peak).toBe(6);
  });
});
