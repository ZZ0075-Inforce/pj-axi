import { describe, expect, it } from "vitest";
import {
  applyCreatePlan,
  appendToDescription,
  applyUpdates,
  buildDescriptionBlock,
  previewUpdates,
  buildUploadNotes,
  createClient,
  findProjects,
  getIssue,
  isMilestoneTracker,
  listMilestones,
  listPriorities,
  resolveCreateTarget,
  isDate,
  type LawpjError,
  parseActivityEvents,
  parseDocumentsFeed,
  parseIssueId,
  planUpload,
  planUploads,
  uploadManyToIssue,
  resolveProject,
  safeFilename,
  toLocal,
  uploadToIssue,
  validateCreatePlan,
  validateTimeEntry,
  validateUpdatePlan,
  workdays,
} from "../src/core/index.ts";
import { createdIssue, fakeFetch } from "./fake-fetch.ts";

describe("issues", () => {
  it("journals 依 created_on 排成正序（原始 API 不是）", async () => {
    const { fetch } = fakeFetch({
      "GET /issues/9.json": {
        body: {
          issue: {
            id: 9,
            subject: "s",
            journals: [
              { id: 2, created_on: "2026-09-20T00:00:00Z", notes: "新" },
              { id: 1, created_on: "2026-07-01T00:00:00Z", notes: "舊" },
            ],
          },
        },
      },
    });
    const i = await getIssue(createClient({ apiKey: "x", fetch }), 9, ["journals"]);
    expect(i.journals!.map((j) => j.notes)).toEqual(["舊", "新"]);
  });

  it("parseIssueId 吃編號、#編號、網址", () => {
    expect(parseIssueId("214808")).toBe(214808);
    expect(parseIssueId("#214808")).toBe(214808);
    expect(parseIssueId("https://lawpj.lawbroker.com.tw/issues/214808?tab=history")).toBe(214808);
    expect(() => parseIssueId("abc")).toThrow();
  });
});

describe("projects", () => {
  const project = { id: 90001, type: "project", title: "專案: ITX999-001 示範專案", url: "u3" };
  const searchBody = {
    results: [
      { id: 210703, type: "issue", title: "#210703: 任務: ITX999-001 相關", url: "u1" },
      { id: 16172, type: "document", title: "文件: ITX999-001", url: "u2" },
      project,
    ],
  };

  it("只留 type=project、去掉「專案: 」前綴", async () => {
    const { fetch } = fakeFetch({ "GET /search.json": { body: searchBody } });
    const found = await findProjects(createClient({ apiKey: "x", fetch }), "itx999-001");
    expect(found).toEqual([{ id: 90001, code: "ITX999-001", name: "ITX999-001 示範專案", url: "u3" }]);
  });

  it("多筆相符拋 ambiguous 並附候選，不猜", async () => {
    const { fetch } = fakeFetch({
      "GET /search.json": {
        body: { results: [project, { id: 1, type: "project", title: "專案: ITX999-001 副本", url: "x" }] },
      },
    });
    const err = (await resolveProject(createClient({ apiKey: "x", fetch }), "ITX999-001").catch((e: unknown) => e)) as LawpjError;
    expect(err.code).toBe("ambiguous");
    expect(err.details).toHaveLength(2);
  });

  it("文件 feed：同檔名只留最新版本、檔名解碼", () => {
    const entry = (id: number, name: string, updated: string) =>
      `<entry><title>${name}</title><link rel="alternate" href="https://h/attachments/${id}/${encodeURIComponent(name)}"/>` +
      `<updated>${updated}</updated><author><name>A</name></author></entry>`;
    const atom =
      "<feed>" +
      entry(1, "SRS v1.docx", "2026-07-01T00:00:00Z") +
      entry(2, "SRS v1.docx", "2026-07-05T00:00:00Z") +
      entry(3, "受理檔.pdf", "2026-06-01T00:00:00Z") +
      "</feed>";
    expect(parseDocumentsFeed(atom).map((d) => [d.attachmentId, d.filename])).toEqual([
      [2, "SRS v1.docx"],
      [3, "受理檔.pdf"],
    ]);
  });
});

describe("tree（建立 issue）", () => {
  it("驗證：requirement 模式要 tracker_id、key 轉大寫、節點含子層都計數", () => {
    expect(() => validateCreatePlan({ mode: "requirement", key: "ITG025-139", tree: [{ subject: "a" }] })).toThrow(/tracker_id/);
    const p = validateCreatePlan({
      mode: "requirement",
      key: "itg025-139",
      tracker_id: 5,
      tree: [{ subject: "a", children: [{ subject: "b" }] }],
    });
    expect(p.key).toBe("ITG025-139");
    expect(p.nodeCount).toBe(2);
  });

  it("requirement 模式也接受純數字 project_id，亂打的 key 仍擋", async () => {
    const p = validateCreatePlan({ mode: "requirement", key: 90002, tracker_id: 5, tree: [{ subject: "a" }] });
    expect(p.key).toBe("90002");
    expect(() => validateCreatePlan({ mode: "requirement", key: "abc", tracker_id: 5, tree: [{ subject: "a" }] })).toThrow(/project_id/);
    const { fetch, calls } = fakeFetch({
      "GET /users/current.json": { body: { user: { id: 90003, login: "u" } } },
      "GET /trackers.json": { body: { trackers: [{ id: 5, name: "任務" }] } },
      "GET /projects/90002.json": { body: { project: { id: 90002, name: "示範專案" } } },
    });
    const target = await resolveCreateTarget(createClient({ apiKey: "k", fetch }), p);
    expect(target.projectId).toBe(90002);
    expect(target.projectName).toBe("示範專案");
    expect(calls.some((c) => c.path.includes("/projects.json"))).toBe(false);
  });

  it("起始日晚於結束日直接擋", () => {
    expect(() =>
      validateCreatePlan({ mode: "issue", key: 1, tree: [{ subject: "a", start_date: "2026-07-05", due_date: "2026-07-01" }] }),
    ).toThrow(/起始日晚於結束日/);
  });

  it("深度優先建立、串 parent_issue_id、預設指派本人；父失敗子標 skipped", async () => {
    let next = 100;
    const { fetch, calls } = fakeFetch({
      "POST /issues.json": (call) => {
        const body = JSON.parse(String(call.init.body)) as { issue: { subject: string } };
        if (body.issue.subject === "壞") return { status: 422, body: { errors: ["不行"] } };
        return createdIssue(call, next++);
      },
    });
    const plan = validateCreatePlan({
      mode: "issue",
      key: 50,
      tree: [
        { subject: "父", children: [{ subject: "子" }] },
        { subject: "壞", children: [{ subject: "孫" }] },
      ],
    });
    const target = { projectId: 7, projectName: "P", trackerId: 5, trackerName: "任務", parentIssueId: 50, defaultAssigneeId: 651 };
    const { results, summary } = await applyCreatePlan(createClient({ apiKey: "x", fetch }), plan, target);
    const sent = calls.map((c) => (JSON.parse(String(c.init.body)) as { issue: Record<string, unknown> }).issue);
    expect(sent[0]).toMatchObject({ subject: "父", parent_issue_id: 50, assigned_to_id: 651, project_id: 7, tracker_id: 5 });
    expect(sent[1]).toMatchObject({ subject: "子", parent_issue_id: 100 });
    expect(results[1]!.children![0]).toMatchObject({ subject: "孫", skipped: true, ok: false });
    expect(summary).toEqual({ ok: 2, fail: 2, total: 4 });
  });
});

describe("里程碑", () => {
  const trackers = { body: { trackers: [{ id: 5, name: "任務" }, { id: 20, name: "里程碑 " }] } };

  it("isMilestoneTracker 容忍尾端空白", () => {
    expect(isMilestoneTracker("里程碑 ")).toBe(true);
    expect(isMilestoneTracker("任務")).toBe(false);
  });

  it("listMilestones 以里程碑 tracker 查全狀態、依標題排序", async () => {
    const issue = (id: number, subject: string) => ({ id, subject, project: { id: 7, name: "P" }, tracker: { id: 20, name: "里程碑 " }, status: { id: 9, name: "追蹤 " } });
    const { fetch, calls } = fakeFetch({
      "GET /trackers.json": trackers,
      "GET /issues.json": { body: { issues: [issue(3, "里程碑05：QC2"), issue(1, "里程碑01：SA")], total_count: 2 } },
    });
    const ms = await listMilestones(createClient({ apiKey: "x", fetch }), 7);
    expect(ms.map((m) => m.id)).toEqual([1, 3]);
    const q = calls.find((c) => c.path === "/issues.json")!.query;
    expect([q.get("tracker_id"), q.get("status_id"), q.get("project_id")]).toEqual(["20", "*", "7"]);
  });

  it("issue 模式父是里程碑、沒指定 tracker_id → 擋；有指定 → 放行", async () => {
    const { fetch } = fakeFetch({
      "GET /users/current.json": { body: { user: { id: 651, login: "u" } } },
      "GET /trackers.json": trackers,
      "GET /issues/182918.json": {
        body: { issue: { id: 182918, subject: "里程碑03", project: { id: 7, name: "P" }, tracker: { id: 20, name: "里程碑 " }, status: { id: 9, name: "追蹤 " } } },
      },
    });
    const client = createClient({ apiKey: "x", fetch });
    const plan = (extra: Record<string, unknown>) => validateCreatePlan({ mode: "issue", key: 182918, tree: [{ subject: "單元測試" }], ...extra });
    await expect(resolveCreateTarget(client, plan({}))).rejects.toThrow(/是里程碑/);
    await expect(resolveCreateTarget(client, plan({ tracker_id: 5 }))).resolves.toMatchObject({ trackerId: 5, trackerName: "任務", parentIssueId: 182918 });
  });
});

describe("update", () => {
  it("至少要一個可改欄位；# 開頭的 key 與數字字串照收", () => {
    expect(() => validateUpdatePlan({ targets: [{ key: 1 }] })).toThrow(/沒有任何可更新/);
    const { targets } = validateUpdatePlan({ targets: [{ key: "#210461", notes: " 已修正 ", status_id: "6" }] });
    expect(targets[0]).toEqual({ key: 210461, fields: { notes: "已修正", status_id: 6 } });
  });

  it("description 保留開頭縮排與換行、去尾端空白；空白直接擋", () => {
    const { targets } = validateUpdatePlan({ targets: [{ key: 1, description: "  縮排\n第二行  \n" }] });
    expect(targets[0]!.fields).toEqual({ description: "  縮排\n第二行" });
    expect(() => validateUpdatePlan({ targets: [{ key: 1, description: "  " }] })).toThrow(/不支援清空概述/);
  });

  it("subject 去頭尾空白、空白直接擋；讀回標題不同列進 notApplied", async () => {
    expect(validateUpdatePlan({ targets: [{ key: 1, subject: " 新標題 " }] }).targets[0]!.fields).toEqual({ subject: "新標題" });
    expect(() => validateUpdatePlan({ targets: [{ key: 1, subject: " " }] })).toThrow(/不支援清空標題/);
    const readBack = (subject: string) =>
      fakeFetch({
        "PUT /issues/7.json": { status: 204 },
        "GET /issues/7.json": {
          body: { issue: { id: 7, subject, project: { id: 1, name: "P" }, tracker: { id: 5, name: "任務" }, status: { id: 1, name: "新建立" } } },
        },
      });
    const ok = await applyUpdates(createClient({ apiKey: "k", fetch: readBack("新標題").fetch }), [{ key: 7, fields: { subject: "新標題" } }]);
    expect(ok.results[0]).toMatchObject({ ok: true, changed: ["subject"] });
    const ng = await applyUpdates(createClient({ apiKey: "k", fetch: readBack("舊標題").fetch }), [{ key: 7, fields: { subject: "新標題" } }]);
    expect(ng.results[0]).toMatchObject({ ok: false, notApplied: ["subject"] });
  });

  // 實測：workflow 不允許的 status_id 回 2xx、靜默忽略，notes 照寫
  it("PUT 成功但讀回沒變的欄位列進 notApplied、ok: false", async () => {
    // 原本概述空白（整段取代不用帶 description_base），寫入後伺服器存成 CRLF
    let stored = "";
    const { fetch, calls } = fakeFetch({
      "PUT /issues/7.json": () => {
        stored = "新概述\r\n第二行";
        return { status: 204 };
      },
      "GET /issues/7.json": () => ({
        body: {
          issue: {
            id: 7,
            subject: "s",
            project: { id: 1, name: "P" },
            tracker: { id: 5, name: "任務" },
            status: { id: 1, name: "新建立" },
            description: stored,
          },
        },
      }),
    });
    const client = createClient({ apiKey: "k", fetch });
    const { results, summary } = await applyUpdates(client, [
      { key: 7, fields: { notes: "n", status_id: 5, description: "新概述\n第二行" } },
    ]);
    expect(calls.find((c) => c.method === "PUT")?.init.body).toContain(JSON.stringify({ description: "新概述\n第二行" }).slice(1, -1));
    expect(results[0]).toMatchObject({ ok: false, changed: ["description", "notes"], notApplied: ["status_id"] });
    expect(results[0]!.error).toContain("notes 已寫入");
    expect(summary).toEqual({ ok: 0, fail: 1, total: 1 });
  });

  describe("預覽時查允許狀態", () => {
    const base = {
      "GET /issue_statuses.json": { body: { issue_statuses: [{ id: 1, name: "新建立" }, { id: 3, name: "已解決" }, { id: 5, name: "已結束", is_closed: true }] } },
      "GET /issues/7.json": {
        body: { issue: { id: 7, subject: "s", project: { id: 1, name: "P" }, tracker: { id: 5, name: "任務" }, status: { id: 1, name: "新建立" } } },
      },
    };
    const allowed = { body: [{ text: "新建立", value: 1 }, { text: "已解決", value: 3 }] };

    it("不在允許清單 → 擋下並列出可轉的狀態", async () => {
      const { fetch, calls } = fakeFetch({ ...base, "GET /easy_autocompletes/allowed_issue_statuses.json": allowed });
      const err = (await previewUpdates(createClient({ apiKey: "k", fetch }), [{ key: 7, fields: { status_id: 5 } }]).catch(
        (e: unknown) => e,
      )) as LawpjError;
      expect(err.message).toContain("workflow 不允許");
      expect(err.hint).toContain("已解決(3)");
      expect(calls.find((c) => c.path.includes("allowed"))?.query.get("issue_id")).toBe("7");
    });

    it("在允許清單 → 放行", async () => {
      const { fetch } = fakeFetch({ ...base, "GET /easy_autocompletes/allowed_issue_statuses.json": allowed });
      const [p] = await previewUpdates(createClient({ apiKey: "k", fetch }), [{ key: 7, fields: { status_id: 3 } }]);
      expect(p!.after.status).toBe("已解決");
    });

    it("端點不在（404）或回空陣列 → 不擋，交給讀回比對", async () => {
      const { fetch } = fakeFetch(base);
      const [p] = await previewUpdates(createClient({ apiKey: "k", fetch }), [{ key: 7, fields: { status_id: 5 } }]);
      expect(p!.after.status).toBe("已結束");
      const { fetch: f2 } = fakeFetch({ ...base, "GET /easy_autocompletes/allowed_issue_statuses.json": { body: [] } });
      await expect(previewUpdates(createClient({ apiKey: "k", fetch: f2 }), [{ key: 7, fields: { status_id: 5 } }])).resolves.toHaveLength(1);
    });
  });

  it("指派檢查用 assignable_users（含群組）；成員但不可指派 → 擋下", async () => {
    const { fetch } = fakeFetch({
      "GET /issues/7.json": {
        body: { issue: { id: 7, subject: "s", project: { id: 1, name: "P" }, tracker: { id: 5, name: "任務" }, status: { id: 1, name: "新建立" } } },
      },
      "GET /issue_statuses.json": { body: { issue_statuses: [] } },
      "GET /easy_autocompletes/assignable_users.json": {
        body: [["", ""], { text: "用戶：", children: [{ "651": "甲" }] }, { text: "群組：", children: [{ "80": "系統推展部" }] }],
      },
      "GET /projects/1/memberships.json": { body: { memberships: [{ user: { id: 999, name: "不可指派的成員" } }], total_count: 1 } },
    });
    const client = createClient({ apiKey: "k", fetch });
    const [p] = await previewUpdates(client, [{ key: 7, fields: { assigned_to_id: 80 } }]);
    expect(p!.after.assignedTo).toBe("系統推展部（群組）");
    await expect(previewUpdates(client, [{ key: 7, fields: { assigned_to_id: 999 } }])).rejects.toThrow(/不能被指派/);
  });

  describe("description_append", () => {
    it("驗證：空白擋、不能和 description 同時給", () => {
      expect(validateUpdatePlan({ targets: [{ key: 1, description_append: " 補充 " }] }).targets[0]!.fields).toEqual({ description_append: "補充" });
      expect(() => validateUpdatePlan({ targets: [{ key: 1, description_append: " " }] })).toThrow(/是空的/);
      expect(() => validateUpdatePlan({ targets: [{ key: 1, description: "x", description_append: "y" }] })).toThrow(/不能同時/);
    });

    const setup = (readBack?: (stored: string) => string) => {
      let stored = "原文\r\n";
      const { fetch, calls } = fakeFetch({
        "GET /users/current.json": { body: { user: { id: 651, login: "demo-user" } } },
        "GET /issue_statuses.json": { body: { issue_statuses: [] } },
        "GET /issues/7.json": () => ({
          body: { issue: { id: 7, subject: "s", project: { id: 1, name: "P" }, tracker: { id: 5, name: "任務" }, status: { id: 1, name: "新建立" }, description: readBack ? readBack(stored) : stored } },
        }),
        "PUT /issues/7.json": (call) => {
          stored = (JSON.parse(String(call.init.body)) as { issue: { description: string } }).issue.description;
          return { status: 204 };
        },
      });
      return { client: createClient({ apiKey: "k", fetch }), calls };
    };

    it("預覽顯示含統一小標題的整段；apply 送 description＝原文＋補充段、不送 description_append 鍵", async () => {
      const { client, calls } = setup();
      const targets = [{ key: 7, fields: { notes: "n", description_append: "AI 補充\n第二行" } }];
      const [p] = await previewUpdates(client, targets);
      expect(p!.after.descriptionAppend).toMatch(/^h4\. ▼ \d{4}-\d{2}-\d{2} demo-user\r\n\r\nAI 補充\r\n第二行$/);
      expect(calls.some((c) => c.method !== "GET")).toBe(false);
      const { results } = await applyUpdates(client, targets);
      const put = JSON.parse(String(calls.find((c) => c.method === "PUT")!.init.body)) as { issue: Record<string, unknown> };
      expect(Object.keys(put.issue).sort()).toEqual(["description", "notes"]);
      expect(String(put.issue.description)).toMatch(/^原文\r\n\r\nh4\. ▼ .+ demo-user\r\n\r\nAI 補充\r\n第二行$/);
      expect(results[0]).toEqual({ key: 7, ok: true, changed: ["description_append", "notes"] });
    });

    it("讀回原文被動到 → notApplied: description_append", async () => {
      const { client } = setup(() => "被別人改掉了");
      const { results } = await applyUpdates(client, [{ key: 7, fields: { description_append: "x" } }]);
      expect(results[0]).toMatchObject({ ok: false, notApplied: ["description_append"] });
    });
  });

  it("讀回全部生效 → ok: true", async () => {
    const { fetch } = fakeFetch({
      "PUT /issues/7.json": { status: 204 },
      "GET /issues/7.json": {
        body: {
          issue: {
            id: 7,
            project: { id: 1, name: "P" },
            tracker: { id: 5, name: "任務" },
            status: { id: 3, name: "已解決" },
            estimated_hours: 4,
          },
        },
      },
    });
    const client = createClient({ apiKey: "k", fetch });
    const { results } = await applyUpdates(client, [{ key: 7, fields: { status_id: 3, estimated_hours: 4 } }]);
    expect(results[0]).toEqual({ key: 7, ok: true, changed: ["estimated_hours", "status_id"] });
  });
});

describe("done_ratio", () => {
  it("預覽顯示前後完成百分比；超出 0～100 在驗證擋下", async () => {
    expect(validateUpdatePlan({ targets: [{ key: 7, done_ratio: "50" }] }).targets[0]!.fields).toEqual({ done_ratio: 50 });
    expect(() => validateUpdatePlan({ targets: [{ key: 7, done_ratio: 101 }] })).toThrow(/done_ratio/);
    const { fetch } = fakeFetch({
      "GET /issue_statuses.json": { body: { issue_statuses: [] } },
      "GET /issues/7.json": {
        body: {
          issue: { id: 7, subject: "s", project: { id: 1, name: "P" }, tracker: { id: 5, name: "任務" }, status: { id: 1, name: "新建立" }, done_ratio: 20 },
        },
      },
    });
    const [p] = await previewUpdates(createClient({ apiKey: "k", fetch }), [{ key: 7, fields: { done_ratio: 60 } }]);
    expect(p!.before.doneRatio).toBe(20);
    expect(p!.after.doneRatio).toBe(60);
  });
});

describe("優先級", () => {
  const priorities = {
    body: {
      issue_priorities: [
        { id: 5, name: "8hr應處理", is_default: false },
        { id: 2, name: "正常-七日內處理", is_default: true },
      ],
    },
  };
  const issue7 = {
    body: {
      issue: { id: 7, subject: "s", project: { id: 1, name: "P" }, tracker: { id: 5, name: "任務" }, status: { id: 1, name: "新建立" }, priority: { id: 2, name: "正常-七日內處理" } },
    },
  };

  it("listPriorities 讀標準 enumerations、帶 isDefault", async () => {
    const { fetch, calls } = fakeFetch({ "GET /enumerations/issue_priorities.json": priorities });
    const ps = await listPriorities(createClient({ apiKey: "k", fetch }));
    expect(ps).toEqual([
      { id: 5, name: "8hr應處理", isDefault: false },
      { id: 2, name: "正常-七日內處理", isDefault: true },
    ]);
    expect(calls[0]!.query.has("set_filter")).toBe(false);
  });

  it("update：驗證 priority_id、預覽顯示前後名稱、不存在的 id 擋下", async () => {
    expect(validateUpdatePlan({ targets: [{ key: 7, priority_id: "5" }] }).targets[0]!.fields).toEqual({ priority_id: 5 });
    const { fetch } = fakeFetch({
      "GET /issue_statuses.json": { body: { issue_statuses: [] } },
      "GET /enumerations/issue_priorities.json": priorities,
      "GET /issues/7.json": issue7,
    });
    const client = createClient({ apiKey: "k", fetch });
    const [p] = await previewUpdates(client, [{ key: 7, fields: { priority_id: 5 } }]);
    expect(p!.before.priority).toBe("正常-七日內處理");
    expect(p!.after.priority).toBe("8hr應處理");
    await expect(previewUpdates(client, [{ key: 7, fields: { priority_id: 99 } }])).rejects.toThrow(/priority_id 99 不存在/);
  });

  it("update：讀回優先級沒變 → notApplied: priority_id", async () => {
    const { fetch } = fakeFetch({ "PUT /issues/7.json": { status: 204 }, "GET /issues/7.json": issue7 });
    const { results } = await applyUpdates(createClient({ apiKey: "k", fetch }), [{ key: 7, fields: { priority_id: 5 } }]);
    expect(results[0]).toMatchObject({ ok: false, notApplied: ["priority_id"] });
  });

  it("create：節點可帶 priority_id；resolve 擋不存在的 id、帶回名稱；apply 照送", async () => {
    const plan = (priority_id: unknown) =>
      validateCreatePlan({ mode: "issue", key: 7, tree: [{ subject: "a", priority_id, children: [{ subject: "b" }] }] });
    expect(plan(5).tree[0]!.fields.priority_id).toBe(5);
    const { fetch, calls } = fakeFetch({
      "GET /users/current.json": { body: { user: { id: 651, login: "u" } } },
      "GET /trackers.json": { body: { trackers: [{ id: 5, name: "任務" }] } },
      "GET /enumerations/issue_priorities.json": priorities,
      "GET /issues/7.json": issue7,
      "POST /issues.json": { status: 201, body: { issue: { id: 100 } } },
    });
    const client = createClient({ apiKey: "k", fetch });
    await expect(resolveCreateTarget(client, plan(99))).rejects.toThrow(/priority_id 99 不存在/);
    const target = await resolveCreateTarget(client, plan(5));
    expect(target.priorityNames).toEqual({ 5: "8hr應處理" });
    await applyCreatePlan(client, plan(5), target);
    const sent = calls.filter((c) => c.method === "POST").map((c) => (JSON.parse(String(c.init.body)) as { issue: Record<string, unknown> }).issue);
    expect(sent[0]!.priority_id).toBe(5);
    expect(sent[1]!.priority_id).toBeUndefined();
  });

  it("create：沒用到優先級就不查表", async () => {
    const { fetch, calls } = fakeFetch({
      "GET /users/current.json": { body: { user: { id: 651, login: "u" } } },
      "GET /trackers.json": { body: { trackers: [{ id: 5, name: "任務" }] } },
      "GET /issues/7.json": issue7,
    });
    const target = await resolveCreateTarget(createClient({ apiKey: "k", fetch }), validateCreatePlan({ mode: "issue", key: 7, tree: [{ subject: "a" }] }));
    expect(target.priorityNames).toBeUndefined();
    expect(calls.some((c) => c.path.includes("priorities"))).toBe(false);
  });
});

describe("time", () => {
  it("activity_id 與備註必填", () => {
    expect(() => validateTimeEntry({ issue_id: 1, hours: 1, comments: "x", spent_on: "2026-09-23" })).toThrow(/activity_id/);
    expect(() => validateTimeEntry({ issue_id: 1, hours: 1, activity_id: 9, spent_on: "2026-09-23" })).toThrow(/comments/);
    expect(validateTimeEntry({ issue_id: 1, hours: "1.25", activity_id: 9, comments: "a", spent_on: "2026-09-23" }).hours).toBe(1.25);
  });
});

describe("uploads", () => {
  it("有討論才嵌圖；沒討論不送空討論", () => {
    expect(buildUploadNotes("看這裡", "a.png", "image/png")).toBe("看這裡\n\n!a.png!");
    expect(buildUploadNotes("  ", "a.png", "image/png")).toBeUndefined();
    expect(buildUploadNotes("附檔", "a.pdf", "application/pdf")).toBe("附檔");
  });

  it("檔名去空白與非法字元（行內嵌圖語法不吃空白）", () => {
    expect(safeFilename("my shot:1.png")).toBe("my_shot_1.png");
  });

  describe("附加到概述", () => {
    const block = buildDescriptionBlock({ date: "2026-09-23", login: "demo-user", text: "錯誤畫面\n第二行", filename: "a.png" });

    it("補充段：h4 標題、空行、文字（換成 CRLF）、嵌圖；沒文字就省略文字行；非圖片用 attachment:\"檔名\"", () => {
      expect(block).toBe("h4. ▼ 2026-09-23 demo-user\r\n\r\n錯誤畫面\r\n第二行\r\n!a.png!");
      expect(buildDescriptionBlock({ date: "2026-09-23", login: "u", text: "  ", filename: "a.png" })).toBe(
        "h4. ▼ 2026-09-23 u\r\n\r\n!a.png!",
      );
      expect(buildDescriptionBlock({ date: "d", login: "u", filename: "a.pdf" })).toMatch(/attachment:"a\.pdf"$/);
    });

    it("接在原文下方空一行；去原文尾端空白；空概述不留前導空行", () => {
      expect(appendToDescription("12345\r\n\r\n舊內容\r\n  \r\n", "B")).toBe("12345\r\n\r\n舊內容\r\n\r\nB");
      expect(appendToDescription("", "B")).toBe("B");
      expect(appendToDescription(" \r\n", "B")).toBe("B");
    });

    it("planUpload：預設 notes 模式不變；description 模式不送 notes、要 login", () => {
      expect(planUpload("a.png", "看這裡")).toEqual({ filename: "a.png", contentType: "image/png", target: "notes", notes: "看這裡\n\n!a.png!" });
      const p = planUpload("a.png", "看這裡", { target: "description", login: "demo-user", date: "2026-09-23" });
      expect(p.target).toBe("description");
      expect(p.notes).toBeUndefined();
      expect(p.descriptionBlock).toContain("看這裡\r\n!a.png!");
      expect(() => planUpload("a.png", "x", { target: "description" })).toThrow(/login/);
    });

    const issueBody = (description: string) => ({
      body: { issue: { id: 5, subject: "s", project: { id: 1, name: "P" }, tracker: { id: 5, name: "任務" }, status: { id: 1, name: "新建立" }, description } },
    });
    const original = "12345\r\n\r\n（原文）";

    it("流程：讀最新→PUT 只帶 uploads＋description（無 notes）→讀回一致", async () => {
      let stored = original;
      const { fetch, calls } = fakeFetch({
        "POST /uploads.json": { status: 201, body: { upload: { token: "t1" } } },
        "GET /issues/5.json": () => issueBody(stored),
        "PUT /issues/5.json": (call) => {
          stored = (JSON.parse(String(call.init.body)) as { issue: { description: string } }).issue.description;
          return { status: 204 };
        },
      });
      const plan = planUpload("a.png", undefined, { target: "description", login: "u", date: "2026-09-23" });
      await uploadToIssue(createClient({ apiKey: "k", fetch }), 5, new Uint8Array([1]), plan);
      const put = JSON.parse(String(calls.find((c) => c.method === "PUT")!.init.body)) as { issue: Record<string, unknown> };
      expect(Object.keys(put.issue).sort()).toEqual(["description", "uploads"]);
      expect(String(put.issue.description).startsWith(original + "\r\n\r\nh4. ▼ 2026-09-23 u\r\n\r\n!a.png!")).toBe(true);
      expect(calls.filter((c) => c.method === "GET").length).toBe(2);
    });

    it("多檔：共用一個小標、一次 PUT 帶全部 uploads；notes 模式同理；檔名重複擋下", async () => {
      expect(() => planUploads(["a.png", "a.png"], undefined, { target: "description", login: "u" })).toThrow(/檔名重複/);
      const n = planUploads(["a.png", "b.pdf", "c.png"], "看這裡");
      expect(n.notes).toBe("看這裡\n\n!a.png!\n!c.png!");
      const plan = planUploads(["a.png", "b.png"], undefined, { target: "description", login: "u", date: "2026-09-23" });
      expect(plan.descriptionBlock).toBe("h4. ▼ 2026-09-23 u\r\n\r\n!a.png!\r\n!b.png!");
      let stored = original;
      let tok = 0;
      const { fetch, calls } = fakeFetch({
        "POST /uploads.json": () => ({ status: 201, body: { upload: { token: `t${++tok}` } } }),
        "GET /issues/5.json": () => issueBody(stored),
        "PUT /issues/5.json": (call) => {
          stored = (JSON.parse(String(call.init.body)) as { issue: { description: string } }).issue.description;
          return { status: 204 };
        },
      });
      await uploadManyToIssue(createClient({ apiKey: "k", fetch }), 5, [new Uint8Array([1]), new Uint8Array([2])], plan);
      const puts = calls.filter((c) => c.method === "PUT");
      expect(puts.length).toBe(1);
      const put = JSON.parse(String(puts[0]!.init.body)) as { issue: { uploads: { token: string }[]; description: string } };
      expect(put.issue.uploads.map((u) => u.token)).toEqual(["t1", "t2"]);
      expect(stored.match(/h4\. ▼/g)?.length).toBe(1);
    });

    // 船長選定：概述裡的 HTML 附件只放下載連結，因為 attachment: 只開 LawPJ 的檢視頁
    it("HTML 附件寫成下載連結（附件編號取自上傳 token）；其他檔與說明文字不動", async () => {
      let stored = original;
      const tokens = ["501.0f3a", "502.9bc1", "503.77de"];
      const { fetch } = fakeFetch({
        "POST /uploads.json": () => ({ status: 201, body: { upload: { token: tokens.shift() } } }),
        "GET /issues/5.json": () => issueBody(stored),
        "PUT /issues/5.json": (call) => {
          stored = (JSON.parse(String(call.init.body)) as { issue: { description: string } }).issue.description;
          return { status: 204 };
        },
      });
      const plan = planUploads(["除錯 報告(1).html", "a.png", "舊版.HTM"], 'attachment:"a.png"', { target: "description", login: "u", date: "2026-09-23" });
      const done = await uploadManyToIssue(createClient({ apiKey: "k", fetch }), 5, [new Uint8Array([1]), new Uint8Array([2]), new Uint8Array([3])], plan);
      const block = [
        "h4. ▼ 2026-09-23 u",
        "",
        'attachment:"a.png"',
        '"除錯_報告(1).html":https://lawpj.lawbroker.com.tw/attachments/download/501/%E9%99%A4%E9%8C%AF_%E5%A0%B1%E5%91%8A%281%29.html',
        "!a.png!",
        '"舊版.HTM":https://lawpj.lawbroker.com.tw/attachments/download/503/%E8%88%8A%E7%89%88.HTM',
      ].join("\r\n");
      expect(stored).toBe(`${original}\r\n\r\n${block}`);
      expect(done.descriptionBlock).toBe(block);
    });

    it("單檔 uploadToIssue 也寫下載連結；token 看不出附件編號時不掛附件也不改概述", async () => {
      let stored = original;
      let token = "77.ab";
      const { fetch, calls } = fakeFetch({
        "POST /uploads.json": () => ({ status: 201, body: { upload: { token } } }),
        "GET /issues/5.json": () => issueBody(stored),
        "PUT /issues/5.json": (call) => {
          stored = (JSON.parse(String(call.init.body)) as { issue: { description: string } }).issue.description;
          return { status: 204 };
        },
      });
      const client = createClient({ apiKey: "k", fetch });
      const plan = planUpload("r.html", undefined, { target: "description", login: "u", date: "2026-09-23" });
      await uploadToIssue(client, 5, new Uint8Array([1]), plan);
      expect(stored).toContain('"r.html":https://lawpj.lawbroker.com.tw/attachments/download/77/r.html');
      token = "opaque";
      await expect(uploadToIssue(client, 5, new Uint8Array([1]), plan)).rejects.toThrow(/附件編號/);
      expect(calls.filter((c) => c.method === "PUT").length).toBe(1);
    });

    it("讀回與預期不符 → 丟 http_error 並附原文／預期／實際", async () => {
      let n = 0;
      const { fetch } = fakeFetch({
        "POST /uploads.json": { status: 201, body: { upload: { token: "t1" } } },
        "GET /issues/5.json": () => issueBody(n++ === 0 ? original : "被別人改掉了"),
        "PUT /issues/5.json": { status: 204 },
      });
      const plan = planUpload("a.png", undefined, { target: "description", login: "u", date: "2026-09-23" });
      const err = (await uploadToIssue(createClient({ apiKey: "k", fetch }), 5, new Uint8Array([1]), plan).catch((e: unknown) => e)) as LawpjError;
      expect(err.code).toBe("http_error");
      expect(err.details).toMatchObject({ original, actual: "被別人改掉了" });
    });
  });
});

describe("activity／dates", () => {
  it("UTC → 台灣時間，並從標題解析 issue 編號", () => {
    const [e] = parseActivityEvents([
      { id: 1, type: "time-entry", title: "1.00 小時 (#210326: 任務: x)", datetime: "2026-09-22T17:27:52Z" },
    ]);
    expect(e).toMatchObject({ issueId: 210326, localDate: "2026-09-23", localTime: "01:27" });
    expect(toLocal("2026-09-22T15:59:00Z").date).toBe("2026-09-22");
  });

  it("isDate 擋不存在的日期、workdays 跳週末", () => {
    expect(isDate("2026-02-30")).toBe(false);
    expect(workdays("2026-09-25", 3)).toEqual(["2026-09-25", "2026-09-28", "2026-09-29"]);
  });
});
