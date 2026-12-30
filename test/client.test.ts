import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyCreatePlan,
  buildQuery,
  type Client,
  createClient,
  createTimeEntry,
  extractErrorMessage,
  type FetchLike,
  type FetchResponse,
  fetchAllPages,
  HELD_BACK,
  isUnknownOutcome,
  LawpjError,
  validateCreatePlan,
} from "../src/core/index.ts";
import { fakeFetch } from "./fake-fetch.ts";

// 斷線與逾時的測試來源：PJA-52 計畫第 3 項的驗收。

/** node 26 的 fetch 在內容中途斷線時，`text()`／`arrayBuffer()` 實際丟出的形狀。 */
const terminated = () =>
  Promise.reject(new TypeError("terminated", { cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }) }));

/** 收到狀態列了，內容怎麼讀由呼叫端決定。 */
const answered = (status: number, read: () => Promise<never>): FetchResponse => ({
  ok: status < 300,
  status,
  text: read,
  arrayBuffer: read,
});

const never = () => new Promise<never>(() => {});

/** 不轉傳 signal 的 fetch（SlimeKit 的 toFetchLike）不回應時，只能放棄等待。 */
const silent: FetchLike = never;
const stalledBody: FetchLike = async () => answered(200, never);

const rejection = (work: Promise<unknown>) => work.then(() => undefined, (e: unknown) => e as LawpjError);

const clientOf = (fetch: FetchLike, timeoutMs?: number) => createClient({ apiKey: "x", fetch, timeoutMs });

const reads: [string, (c: Client) => Promise<unknown>][] = [
  ["GET JSON", (c) => c.get("/issues/1.json")],
  ["GET 文字", (c) => c.getText("/projects/7/activity.atom")],
  ["下載", (c) => c.getBytes("/attachments/download/3/a.txt")],
  ["/uploads.json", (c) => c.postBytes("/uploads.json", new Uint8Array([1]))],
];

describe("client", () => {
  it("GET 一律帶 set_filter=1，金鑰走 header 不進 URL", async () => {
    const { fetch, calls } = fakeFetch({ "GET /issues.json": { body: { issues: [] } } });
    const c = createClient({ apiKey: "k".repeat(40), fetch });
    await c.get("/issues.json", { assigned_to_id: "me" });
    expect(calls[0]!.query.get("set_filter")).toBe("1");
    expect(calls[0]!.url).not.toContain("kkkk");
    expect(calls[0]!.init.headers?.["X-Redmine-API-Key"]).toBe("k".repeat(40));
  });

  it("setFilter:false 可關掉", async () => {
    const { fetch, calls } = fakeFetch({ "GET /users/current.json": { body: { user: { id: 1 } } } });
    await createClient({ apiKey: "x", fetch }).get("/users/current.json", undefined, { setFilter: false });
    expect(calls[0]!.query.has("set_filter")).toBe(false);
  });

  it("沒有金鑰直接拋 no_api_key", () => {
    const { fetch } = fakeFetch({});
    expect(() => createClient({ apiKey: "  ", fetch })).toThrowError(expect.objectContaining({ code: "no_api_key" }));
  });

  it("錯誤碼對應：401／403／404／422", async () => {
    const cases = [
      [401, "unauthorized"],
      [403, "forbidden"],
      [404, "not_found"],
      [422, "validation"],
    ] as const;
    for (const [status, code] of cases) {
      const { fetch } = fakeFetch({ "PUT /issues/1.json": { status, body: { errors: ["狀態不允許"] } } });
      const err = await createClient({ apiKey: "x", fetch })
        .send("PUT", "/issues/1.json", {})
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(LawpjError);
      expect((err as LawpjError).code).toBe(code);
    }
  });

  it("錯誤訊息：errors 陣列優先、HTML 不整頁倒出來", () => {
    expect(extractErrorMessage(422, JSON.stringify({ errors: ["a", "b"] }))).toBe("a；b");
    // Easy Gantt 的 errors 項目是物件：不可變成 [object Object]
    expect(extractErrorMessage(422, JSON.stringify({ errors: [{ issue_id: 1, msg: "x" }, "b"] }))).toBe(
      '{"issue_id":1,"msg":"x"}；b',
    );
    expect(extractErrorMessage(500, "<!DOCTYPE html><html>…")).toContain("HTML");
  });

  it("buildQuery：[] 結尾重複鍵、其餘逗號串接、略過空值", () => {
    expect(buildQuery({ issue_id: [1, 2], "v[]": ["a", "b"], x: undefined })).toBe("?issue_id=1%2C2&v%5B%5D=a&v%5B%5D=b");
  });

  it("fetchAllPages 翻到 total_count 為止", async () => {
    const { fetch, calls } = fakeFetch({
      "GET /time_entries.json": (call) => {
        const offset = Number(call.query.get("offset"));
        const n = Math.max(0, Math.min(100, 150 - offset));
        const rows = Array.from({ length: n }, (_, i) => ({ id: offset + i }));
        return { body: { time_entries: rows, total_count: 150 } };
      },
    });
    const { items, totalCount } = await fetchAllPages(
      createClient({ apiKey: "x", fetch }),
      "/time_entries.json",
      "time_entries",
    );
    expect(items).toHaveLength(150);
    expect(totalCount).toBe(150);
    expect(calls).toHaveLength(2);
  });
});

describe("讀回應內容時斷線", () => {
  it("寫入是結果不明", async () => {
    const c = clientOf(async () => answered(201, terminated));
    const err = await rejection(createTimeEntry(c, { issueId: 1, hours: 1, activityId: 9, comments: "開發", spentOn: "2026-12-29" }));
    expect(err?.code).toBe("network");
    expect(isUnknownOutcome(err?.message)).toBe(true);
    expect(err?.message).toContain("連線中斷（other side closed）");
  });

  it("批次建單停在第一張，第二張沒有送出", async () => {
    let posts = 0;
    const c = clientOf(async () => (posts++, answered(201, terminated)));
    const plan = validateCreatePlan({ mode: "issue", key: 50, tree: [{ subject: "第一張" }, { subject: "第二張" }] });
    const target = { projectId: 7, projectName: "ITG026-001", trackerId: 5, trackerName: "任務", parentIssueId: 50, defaultAssigneeId: 651 };
    const { results } = await applyCreatePlan(c, plan, target);
    expect(posts).toBe(1);
    expect(isUnknownOutcome(results[0]!.error)).toBe(true);
    expect(results[1]).toMatchObject({ skipped: true, error: HELD_BACK });
  });

  it.each(reads)("%s 是連線失敗", async (_name, request) => {
    const err = await rejection(request(clientOf(async () => answered(200, terminated))));
    expect(err?.code).toBe("network");
    expect(err?.message).toContain("連線失敗：連線中斷（other side closed）");
    expect(isUnknownOutcome(err?.message)).toBe(false);
  });
});

describe("逾時", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  describe.each([
    ["收下請求不回應", silent],
    ["回了狀態、內容不來", stalledBody],
  ])("%s", (_name, fetch) => {
    it("寫入是結果不明", async () => {
      const err = await rejection(clientOf(fetch, 50).send("PUT", "/issues/1.json", {}));
      expect(err?.code).toBe("network");
      expect(err?.message).toContain("結果不明，可能已寫入：逾時（超過 0.05 秒沒有回應）");
    });

    it.each(reads)("%s 是連線失敗", async (_read, request) => {
      const err = await rejection(request(clientOf(fetch, 50)));
      expect(err?.code).toBe("network");
      expect(err?.message).toContain("連線失敗：逾時（超過 0.05 秒沒有回應）");
    });
  });

  it.each([
    ["一般讀取", 30_000, (c: Client) => c.get("/issues/1.json")],
    ["一般寫入", 30_000, (c: Client) => c.send("PUT", "/issues/1.json", {})],
    ["上傳", 120_000, (c: Client) => c.postBytes("/uploads.json", new Uint8Array([1]))],
    ["下載", 120_000, (c: Client) => c.getBytes("/attachments/download/3/a.txt")],
  ])("沒給 timeoutMs 時，%s等 %i 毫秒", async (_name, ms, request) => {
    vi.useFakeTimers();
    let settled = false;
    const done = rejection(request(clientOf(silent))).finally(() => (settled = true));
    await vi.advanceTimersByTimeAsync(ms - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
    await done;
  });

  it("逾時會中止看得懂 signal 的 fetch", async () => {
    let signal: { aborted: boolean } | undefined;
    await rejection(clientOf((_url, init) => ((signal = init?.signal), never()), 50).get("/issues/1.json"));
    expect(signal?.aborted).toBe(true);
  });

  it("請求結束後不留計時器：成功、斷線、被拒", async () => {
    vi.useFakeTimers();
    const ok = fakeFetch({ "PUT /issues/1.json": {} }).fetch;
    await clientOf(ok).send("PUT", "/issues/1.json", {});
    await rejection(clientOf(async () => answered(200, terminated)).get("/issues/1.json"));
    await rejection(clientOf(ok).get("/issues/2.json"));
    expect(vi.getTimerCount()).toBe(0);
  });

  it("被拒的回應讀不到內文時，仍以狀態碼回報，不說結果不明", async () => {
    const c = clientOf(async () => answered(422, never), 50);
    const err = await rejection(c.send("PUT", "/issues/1.json", {}));
    expect(err?.code).toBe("validation");
    expect(isUnknownOutcome(err?.message)).toBe(false);
  });

  it("沒跟過去的轉址會中止請求：沒讀的內容不能讓 CLI 晚結束", async () => {
    let signal: { aborted: boolean } | undefined;
    const c = clientOf(async (_url, init) => ((signal = init?.signal), answered(302, never)));
    await rejection(c.get("/issues/1.json"));
    expect(signal?.aborted).toBe(true);
  });
});
