// 四條寫入路徑的送出內容逐欄比對：登工時、討論模式上傳、建單、更新（含讀回比對）。
// 每個期望值都是寫死的字面值，整個 JSON body 用 toEqual 比，多欄或少欄都會失敗。
// 只看假伺服器收到的請求，不連 LawPJ。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyCreatePlan,
  applyUpdates,
  attachToIssue,
  createClient,
  createTimeEntry,
  planUpload,
  uploadBytes,
  uploadToIssue,
  validateCreatePlan,
  validateUpdatePlan,
} from "../src/core/index.ts";
import { createdIssue, fakeFetch } from "./fake-fetch.ts";

const bodyOf = (call: { init: { body?: unknown } } | undefined) => JSON.parse(String(call?.init.body));

describe("送出內容逐欄比對", () => {
  describe("登工時", () => {
    it("createTimeEntry：POST /time_entries.json 的 time_entry 五欄都照輸入送出", async () => {
      const { fetch, calls } = fakeFetch({
        "POST /time_entries.json": {
          status: 201,
          body: {
            time_entry: {
              id: 9001,
              project: { id: 1, name: "P" },
              issue: { id: 214402 },
              user: { id: 651, name: "我" },
              activity: { id: 33, name: "測試" },
              hours: 2.5,
              comments: "測試用備註",
              spent_on: "2026-09-24",
              created_on: "2026-09-24T01:00:00Z",
            },
          },
        },
      });
      await createTimeEntry(createClient({ apiKey: "k", fetch }), {
        issueId: 214402,
        hours: 2.5,
        activityId: 33,
        comments: "測試用備註",
        spentOn: "2026-09-24",
      });
      const post = calls.find((c) => c.method === "POST")!;
      expect(post.path).toBe("/time_entries.json");
      expect(bodyOf(post)).toEqual({
        time_entry: { issue_id: 214402, hours: 2.5, activity_id: 33, comments: "測試用備註", spent_on: "2026-09-24" },
      });
    });
  });

  describe("討論模式上傳", () => {
    it("圖片＋文字：上傳帶原檔名；PUT 只帶一筆 uploads 與末尾嵌圖的討論", async () => {
      const { fetch, calls } = fakeFetch({
        "POST /uploads.json": { status: 201, body: { upload: { token: "tok-screen-a" } } },
        "PUT /issues/5.json": { status: 204 },
      });
      await uploadToIssue(createClient({ apiKey: "k", fetch }), 5, new Uint8Array([1, 2]), planUpload("screen-a.png", "請看這張", { target: "notes" }));
      expect(calls.find((c) => c.path === "/uploads.json")!.query.get("filename")).toBe("screen-a.png");
      expect(bodyOf(calls.find((c) => c.method === "PUT"))).toEqual({
        issue: {
          uploads: [{ token: "tok-screen-a", filename: "screen-a.png", content_type: "image/png" }],
          notes: "請看這張\n\n!screen-a.png!",
        },
      });
    });

    it("非圖檔＋文字：討論只放原文，不嵌圖；content_type 依副檔名", async () => {
      const { fetch, calls } = fakeFetch({
        "POST /uploads.json": { status: 201, body: { upload: { token: "tok-spec" } } },
        "PUT /issues/5.json": { status: 204 },
      });
      await uploadToIssue(createClient({ apiKey: "k", fetch }), 5, new Uint8Array([1]), planUpload("spec.pdf", "請看這份", { target: "notes" }));
      expect(bodyOf(calls.find((c) => c.method === "PUT"))).toEqual({
        issue: { uploads: [{ token: "tok-spec", filename: "spec.pdf", content_type: "application/pdf" }], notes: "請看這份" },
      });
    });

    it("沒有文字：只掛附件，PUT 的 issue 不帶 notes 鍵", async () => {
      const { fetch, calls } = fakeFetch({
        "POST /uploads.json": { status: 201, body: { upload: { token: "tok-bare" } } },
        "PUT /issues/5.json": { status: 204 },
      });
      await uploadToIssue(createClient({ apiKey: "k", fetch }), 5, new Uint8Array([1]), planUpload("spec.pdf", "  ", { target: "notes" }));
      expect(bodyOf(calls.find((c) => c.method === "PUT"))).toEqual({
        issue: { uploads: [{ token: "tok-bare", filename: "spec.pdf", content_type: "application/pdf" }] },
      });
    });
  });

  describe("兩個檔的位元組與檔名", () => {
    it("uploadBytes 各自把原位元組與檔名送到 /uploads.json；attachToIssue 的 token 與檔名、content_type 逐一配對", async () => {
      const { fetch, calls } = fakeFetch({
        "POST /uploads.json": (call) => ({
          status: 201,
          body: { upload: { token: call.query.get("filename") === "a.png" ? "tok-a" : "tok-b" } },
        }),
        "PUT /issues/5.json": { status: 204 },
      });
      const client = createClient({ apiKey: "k", fetch });
      const a = await uploadBytes(client, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]), "a.png");
      const b = await uploadBytes(client, new TextEncoder().encode("會議紀錄 v2"), "b.pdf");
      const posts = calls.filter((c) => c.path === "/uploads.json");
      expect(posts.map((c) => c.query.get("filename"))).toEqual(["a.png", "b.pdf"]);
      expect(Array.from(posts[0].init.body as Uint8Array)).toEqual([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
      expect(Array.from(posts[1].init.body as Uint8Array)).toEqual([0xe6, 0x9c, 0x83, 0xe8, 0xad, 0xb0, 0xe7, 0xb4, 0x80, 0xe9, 0x8c, 0x84, 0x20, 0x76, 0x32]);
      await attachToIssue(client, 5, [a, b]);
      expect(bodyOf(calls.find((c) => c.method === "PUT"))).toEqual({
        issue: {
          uploads: [
            { token: "tok-a", filename: "a.png", content_type: "image/png" },
            { token: "tok-b", filename: "b.pdf", content_type: "application/pdf" },
          ],
        },
      });
    });
  });

  describe("建單", () => {
    it("概述與指派對象：plan 的 description 進 POST，指定的 assigned_to_id 蓋過預設指派 651", async () => {
      const { fetch, calls } = fakeFetch({
        "POST /issues.json": (call) => createdIssue(call, 200),
      });
      const plan = validateCreatePlan({
        mode: "issue",
        key: 50,
        tree: [{ subject: "新增檢核表", description: "依第三章填寫", assigned_to_id: 702 }],
      });
      const target = { projectId: 7, projectName: "P", trackerId: 5, trackerName: "任務", parentIssueId: 50, defaultAssigneeId: 651 };
      await applyCreatePlan(createClient({ apiKey: "k", fetch }), plan, target);
      expect(bodyOf(calls.find((c) => c.method === "POST"))).toEqual({
        issue: {
          subject: "新增檢核表",
          description: "依第三章填寫",
          project_id: 7,
          tracker_id: 5,
          assigned_to_id: 702,
          parent_issue_id: 50,
        },
      });
    });

    it("子任務：每張送出的欄位都照樹狀設定，parent_issue_id 串到上一層新建的 issue", async () => {
      let next = 100;
      const { fetch, calls } = fakeFetch({
        "POST /issues.json": (call) => createdIssue(call, next++),
      });
      const plan = validateCreatePlan({
        mode: "issue",
        key: 50,
        tree: [{ subject: "父任務", estimated_hours: 4, start_date: "2026-09-28", due_date: "2026-09-30", children: [{ subject: "子任務", estimated_hours: 1.5 }] }],
      });
      const target = { projectId: 7, projectName: "P", trackerId: 5, trackerName: "任務", parentIssueId: 50, defaultAssigneeId: 651 };
      await applyCreatePlan(createClient({ apiKey: "k", fetch }), plan, target);
      const posts = calls.filter((c) => c.method === "POST");
      expect(bodyOf(posts[0])).toEqual({
        issue: {
          subject: "父任務",
          estimated_hours: 4,
          start_date: "2026-09-28",
          due_date: "2026-09-30",
          project_id: 7,
          tracker_id: 5,
          assigned_to_id: 651,
          parent_issue_id: 50,
        },
      });
      expect(bodyOf(posts[1])).toEqual({
        issue: { subject: "子任務", estimated_hours: 1.5, project_id: 7, tracker_id: 5, assigned_to_id: 651, parent_issue_id: 100 },
      });
    });
  });

  describe("更新", () => {
    it("一般欄位：PUT 的 issue 逐欄等於 plan 給的值", async () => {
      const { fetch, calls } = fakeFetch({ "PUT /issues/7.json": { status: 204 }, "GET /issues/7.json": { body: { issue: { id: 7 } } } });
      await applyUpdates(createClient({ apiKey: "k", fetch }), [
        {
          key: 7,
          fields: {
            subject: "新標題",
            notes: "改了狀態",
            status_id: 3,
            priority_id: 5,
            assigned_to_id: 651,
            done_ratio: 40,
            estimated_hours: 6,
            start_date: "2026-09-28",
            due_date: "2026-10-02",
          },
        },
      ]);
      expect(bodyOf(calls.find((c) => c.method === "PUT"))).toEqual({
        issue: {
          subject: "新標題",
          notes: "改了狀態",
          status_id: 3,
          priority_id: 5,
          assigned_to_id: 651,
          done_ratio: 40,
          estimated_hours: 6,
          start_date: "2026-09-28",
          due_date: "2026-10-02",
        },
      });
    });

    it("日期先經 validateUpdatePlan 再送出：開始日與完成日各自送出，不互換", async () => {
      const { targets } = validateUpdatePlan({
        targets: [{ key: 7, start_date: "2026-10-01", due_date: "2026-10-05" }],
      });
      const { fetch, calls } = fakeFetch({
        "PUT /issues/7.json": { status: 204 },
        "GET /issues/7.json": { body: { issue: { id: 7, start_date: "2026-10-01", due_date: "2026-10-05" } } },
      });
      await applyUpdates(createClient({ apiKey: "k", fetch }), targets);
      expect(bodyOf(calls.find((c) => c.method === "PUT"))).toEqual({
        issue: { start_date: "2026-10-01", due_date: "2026-10-05" },
      });
    });

    describe("讀回不符", () => {
      it.each([
        { field: "assigned_to_id", fields: { assigned_to_id: 702 }, readback: { assigned_to: { id: 651, name: "示範" } } },
        { field: "done_ratio", fields: { done_ratio: 40 }, readback: { done_ratio: 30 } },
        { field: "estimated_hours", fields: { estimated_hours: 6 }, readback: { estimated_hours: 4 } },
        { field: "description", fields: { description: "新概述" }, readback: { description: "舊概述" } },
      ])("$field 讀回和送出不同：列進 notApplied，結果不是 ok", async ({ fields, readback }) => {
        const { fetch } = fakeFetch({
          "PUT /issues/7.json": { status: 204 },
          "GET /issues/7.json": { body: { issue: { id: 7, subject: "標題", ...readback } } },
        });
        const { results } = await applyUpdates(createClient({ apiKey: "k", fetch }), [{ key: 7, fields }]);
        expect(results[0]).toMatchObject({ ok: false, notApplied: [Object.keys(fields)[0]] });
      });
    });

    describe("附加到概述", () => {
      beforeEach(() => {
        // 固定「今天」為台灣 2026-09-24，補充段標題的日期才寫得死
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date("2026-09-24T10:00:00+08:00"));
      });
      afterEach(() => {
        vi.useRealTimers();
      });

      it("description_append：PUT 只帶 description（接上小標題與原文），不帶 notes 或 description_append 本身", async () => {
        const { fetch, calls } = fakeFetch({
          "GET /users/current.json": { body: { user: { id: 651, login: "demo-user", firstname: "示", lastname: "範例" } } },
          "GET /issues/7.json": { body: { issue: { id: 7, description: "原文" } } },
          "PUT /issues/7.json": { status: 204 },
        });
        await applyUpdates(createClient({ apiKey: "k", fetch }), [{ key: 7, fields: { description_append: "AI 補充" } }]);
        expect(bodyOf(calls.find((c) => c.method === "PUT"))).toEqual({
          issue: { description: "原文\r\n\r\nh4. ▼ 2026-09-24 demo-user\r\n\r\nAI 補充" },
        });
      });
    });
  });
});
