import { describe, expect, it } from "vitest";
import { buildQuery, createClient, extractErrorMessage, fetchAllPages, LawpjError } from "../src/core/index.ts";
import { fakeFetch } from "./fake-fetch.ts";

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
