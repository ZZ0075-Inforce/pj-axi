// issue get｜list｜search｜create｜update

import {
  applyCreatePlan,
  applyUpdates,
  type CreateResult,
  getIssue,
  type Issue,
  type IssueInclude,
  listIssues,
  parseIssueId,
  previewUpdates,
  resolveCreateTarget,
  resolveProject,
  searchIssues,
  validateCreatePlan,
  validateUpdatePlan,
  type ValidNode,
} from "../../core/index.ts";
import {
  APPLY_OPTION,
  bool,
  type Command,
  dateArg,
  fieldsArg,
  FULL_OPTION,
  intArg,
  needPositional,
  str,
} from "../command.ts";
import { readJson } from "../context.ts";
import { compact, print, truncate, UsageError } from "../output.ts";

const LIST_EXTRA_FIELDS = ["tracker", "assignee", "start", "due", "estimated", "spent", "updated", "parent", "url"];

function issueRow(i: Issue, extra: Set<string>) {
  const row: Record<string, unknown> = {
    id: i.id,
    subject: i.subject,
    status: i.status.name,
    project: i.project.name,
  };
  if (extra.has("tracker")) row.tracker = i.tracker.name;
  if (extra.has("assignee")) row.assignee = i.assignedTo?.name ?? "";
  if (extra.has("start")) row.start = i.startDate ?? "";
  if (extra.has("due")) row.due = i.dueDate ?? "";
  if (extra.has("estimated")) row.estimated = i.estimatedHours ?? "";
  if (extra.has("spent")) row.spent = i.spentHours ?? "";
  if (extra.has("updated")) row.updated = i.updatedOn ?? "";
  if (extra.has("parent")) row.parent = i.parentId ?? "";
  if (extra.has("url")) row.url = i.url;
  return row;
}

export const issueGet: Command = {
  name: "issue get",
  summary: "看單張 issue：摘要＋描述，可加討論／附件／子任務／變更明細",
  usage: "pj-axi issue get <id|#id|網址> [--journals] [--details] [--attachments] [--children] [--full]",
  options: {
    journals: { type: "boolean" },
    details: { type: "boolean" },
    attachments: { type: "boolean" },
    children: { type: "boolean" },
    ...FULL_OPTION,
  },
  notes: [
    "描述空白是常態：需求主體在需求單正本（pj-axi project docs <需求單號>）。",
    "--journals 只列有文字的討論；--details 另列「只改欄位」的變更（old→new），看規格怎麼演變用它。",
    "討論已依時間正序排好（原始 API 不是正序）。",
  ],
  async run(ctx, v, pos) {
    const id = parseIssueId(needPositional(pos, 0, "issue 編號", this.usage));
    const full = bool(v.full);
    const include: IssueInclude[] = [];
    if (bool(v.journals) || bool(v.details)) include.push("journals");
    if (bool(v.attachments)) include.push("attachments");
    if (bool(v.children)) include.push("children", "relations");
    const i = await getIssue(ctx().client, id, include);
    const out: Record<string, unknown> = {
      issue: compact({
        id: i.id,
        subject: i.subject,
        project: `${i.project.name} (id ${i.project.id})`,
        tracker: i.tracker.name,
        status: i.status.name,
        priority: i.priority?.name,
        author: i.author?.name,
        assignee: i.assignedTo?.name,
        parent: i.parentId,
        start: i.startDate,
        due: i.dueDate,
        estimated: i.estimatedHours,
        spent: i.spentHours,
        done: i.doneRatio,
        updated: i.updatedOn,
        url: i.url,
        description: i.description ? truncate(i.description, 600, full) : "（空白——需求主體多半在需求單正本）",
      }),
    };
    if (i.journals) {
      const notes = i.journals.filter((j) => j.notes.trim());
      out.journals = notes.map((j) => ({ on: j.createdOn, user: j.user?.name ?? "", notes: truncate(j.notes, 400, full) }));
      if (notes.length === 0) out.journals_message = "沒有文字討論（可能只有欄位變更；加 --details 看）";
      if (bool(v.details)) {
        out.changes = i.journals.flatMap((j) =>
          j.details.map((d) => ({
            on: j.createdOn,
            user: j.user?.name ?? "",
            field: d.name,
            from: truncate(d.oldValue ?? "", 200, full),
            to: truncate(d.newValue ?? "", 200, full),
          })),
        );
      }
    }
    if (i.attachments) {
      out.attachments = i.attachments.map((a) => ({ id: a.id, filename: a.filename, size: a.filesize, type: a.contentType ?? "" }));
      if (i.attachments.length === 0) out.attachments_message = "沒有附件";
    }
    if (i.children) out.children = i.children.map((c) => ({ id: c.id, subject: c.subject }));
    const help = [
      ...(i.journals ? [] : [`pj-axi issue get ${id} --journals --attachments`]),
      ...(i.attachments?.length ? [`pj-axi attachment get ${i.attachments[0]!.id} --out <資料夾>`] : []),
      `pj-axi time list --issue ${id}`,
    ];
    print(out, help);
  },
};

export const issueList: Command = {
  name: "issue list",
  summary: "列 issue（預設：指派給我、未結案）",
  usage:
    "pj-axi issue list [--project <需求單號|id>] [--query <query_id>] [--status open|closed|all] [--anyone] [--updated-since <日期>] [--updated-by-me] [--limit N] [--fields a,b]",
  options: {
    project: { type: "string" },
    query: { type: "string" },
    status: { type: "string" },
    anyone: { type: "boolean" },
    "updated-since": { type: "string" },
    "updated-by-me": { type: "boolean" },
    parent: { type: "string" },
    limit: { type: "string" },
    fields: { type: "string" },
  },
  notes: [`--fields 可加：${LIST_EXTRA_FIELDS.join(", ")}`],
  async run(ctx, v) {
    const c = ctx();
    const status = str(v.status);
    if (status && !["open", "closed", "all"].includes(status)) throw new UsageError("--status 要是 open／closed／all");
    const projectArg = str(v.project);
    let projectId: number | undefined;
    if (projectArg) projectId = /^\d+$/.test(projectArg) ? Number(projectArg) : (await resolveProject(c.client, projectArg)).id;
    const limit = intArg(v.limit, "limit") ?? 50;
    const extra = fieldsArg(v.fields);
    const { issues, totalCount } = await listIssues(c.client, {
      assignedTo: bool(v.anyone) || str(v.query) ? undefined : "me",
      projectId,
      queryId: intArg(v.query, "query"),
      status: status as "open" | "closed" | "all" | undefined,
      parentId: intArg(v.parent, "parent"),
      updatedSince: dateArg(v["updated-since"], "updated-since"),
      updatedBy: bool(v["updated-by-me"]) ? "me" : undefined,
      sort: "updated_on:desc",
      limit,
    });
    const out: Record<string, unknown> = { totalCount, shown: issues.length, issues: issues.map((i) => issueRow(i, extra)) };
    if (issues.length === 0) out.message = "沒有符合條件的 issue";
    const help = issues.length
      ? [`pj-axi issue get ${issues[0]!.id} --journals --attachments`, ...(totalCount > issues.length ? [`加 --limit ${Math.min(totalCount, 200)} 看更多`] : [])]
      : ["pj-axi issue list --status all", "pj-axi issue search <關鍵字>"];
    print(out, help);
  },
};

export const issueSearch: Command = {
  name: "issue search",
  summary: "以關鍵字搜尋 issue（全站搜尋，只留 issue）",
  usage: "pj-axi issue search <關鍵字> [--limit N]",
  options: { limit: { type: "string" } },
  async run(ctx, v, pos) {
    const q = needPositional(pos, 0, "關鍵字", this.usage);
    const { hits, totalCount } = await searchIssues(ctx().client, q, intArg(v.limit, "limit") ?? 25);
    const out: Record<string, unknown> = {
      totalCount,
      issues: hits.map((h) => ({ id: h.id, title: h.title, type: h.type, on: h.datetime ?? "" })),
    };
    if (hits.length === 0) out.message = `找不到含「${q}」的 issue`;
    print(out, hits.length ? [`pj-axi issue get ${hits[0]!.id}`] : []);
  },
};

function treeRows(nodes: ValidNode[], depth = 0, out: Record<string, unknown>[] = []) {
  for (const n of nodes) {
    out.push(
      compact({
        level: depth,
        subject: `${"  ".repeat(depth)}${n.fields.subject}`,
        estimated: n.fields.estimated_hours,
        start: n.fields.start_date,
        due: n.fields.due_date,
        assignee: n.fields.assigned_to_id,
        description: n.fields.description ? truncate(n.fields.description, 60, false) : undefined,
      }),
    );
    treeRows(n.children, depth + 1, out);
  }
  return out;
}

function resultRows(rs: CreateResult[], depth = 0, out: Record<string, unknown>[] = []) {
  for (const r of rs) {
    out.push(compact({ level: depth, ok: r.ok, id: r.id, subject: `${"  ".repeat(depth)}${r.subject}`, url: r.url, error: r.error }));
    resultRows(r.children ?? [], depth + 1, out);
  }
  return out;
}

export const issueCreate: Command = {
  name: "issue create",
  summary: "依 plan 建立 issue tree（預設只預覽，--apply 才寫入；issue 刪不掉）",
  usage: "pj-axi issue create --plan <plan.json|-> [--apply]",
  options: { plan: { type: "string" }, ...APPLY_OPTION },
  notes: [
    'plan：{"mode":"requirement","key":"ITG025-139","tracker_id":5,"tree":[{"subject":"父","estimated_hours":4,"start_date":"2026-07-01","due_date":"2026-07-05","description":"…","children":[{"subject":"子"}]}]}',
    'issue 模式：{"mode":"issue","key":214808,"tree":[…]}——tree 頂層成為該 issue 的子任務，追蹤類型沿用父 issue。',
    "沒指定 assigned_to_id 時預設指派本人（部分追蹤類型必填指派）。",
  ],
  async run(ctx, v) {
    const planPath = str(v.plan);
    if (!planPath) throw new UsageError("缺少 --plan", [this.usage]);
    const plan = validateCreatePlan(readJson(planPath));
    const c = ctx();
    const target = await resolveCreateTarget(c.client, plan);
    const targetOut = compact({
      project: `${target.projectName} (id ${target.projectId})`,
      tracker: `${target.trackerName} (id ${target.trackerId})`,
      parent: target.parentIssueId ? `#${target.parentIssueId} ${target.parentSubject ?? ""}` : undefined,
    });
    if (!bool(v.apply)) {
      print(
        { mode: "preview", target: targetOut, nodeCount: plan.nodeCount, tree: treeRows(plan.tree), warnings: plan.warnings },
        ["確認無誤後同一指令加 --apply 才會建立（建了刪不掉）"],
      );
      return;
    }
    const { results, summary } = await applyCreatePlan(c.client, plan, target);
    const help = summary.fail ? ["把失敗的子樹重組成新 plan 再跑一次（成功的不要重建）"] : [];
    print({ mode: "applied", target: targetOut, summary, results: resultRows(results) }, help);
    if (summary.fail) process.exitCode = 1;
  },
};

export const issueUpdate: Command = {
  name: "issue update",
  summary: "依 plan 更新 issue：討論、狀態、指派、日期、預估（預設只預覽，--apply 才寫入）",
  usage: "pj-axi issue update --plan <plan.json|-> [--apply]",
  options: { plan: { type: "string" }, ...APPLY_OPTION },
  notes: [
    'plan：{"targets":[{"key":210459,"notes":"原因：…\\n處理：…"},{"key":210461,"notes":"已修正，麻煩重測","status_id":6,"assigned_to_id":123}]}',
    "可改欄位：notes, status_id, assigned_to_id, done_ratio, start_date, due_date, estimated_hours。",
    "討論送出後收不回；狀態轉換受 workflow 限制，被拒（422）就原樣回報，不要自己換狀態重試。",
    "名稱換 id：pj-axi ref statuses／pj-axi ref members --issue <id>。",
  ],
  async run(ctx, v) {
    const planPath = str(v.plan);
    if (!planPath) throw new UsageError("缺少 --plan", [this.usage]);
    const { targets, warnings } = validateUpdatePlan(readJson(planPath));
    const c = ctx();
    const previews = await previewUpdates(c.client, targets);
    const rows = previews.map((p) =>
      compact({
        id: p.key,
        subject: p.subject,
        tracker: p.trackerName,
        status: p.after.status ? `${p.before.status} → ${p.after.status}` : p.before.status,
        assignee: p.after.assignedTo ? `${p.before.assignedTo ?? "（無）"} → ${p.after.assignedTo}` : undefined,
        start: p.after.startDate ? `${p.before.startDate ?? "（無）"} → ${p.after.startDate}` : undefined,
        due: p.after.dueDate ? `${p.before.dueDate ?? "（無）"} → ${p.after.dueDate}` : undefined,
        estimated: p.after.estimatedHours !== undefined ? `${p.before.estimatedHours ?? "（無）"} → ${p.after.estimatedHours}` : undefined,
      }),
    );
    const notes = previews.filter((p) => p.notes).map((p) => ({ id: p.key, notes: p.notes }));
    if (!bool(v.apply)) {
      print({ mode: "preview", targets: rows, notes, warnings }, ["確認措辭與欄位後同一指令加 --apply 才會送出（討論收不回）"]);
      return;
    }
    const { results, summary } = await applyUpdates(c.client, targets);
    print(
      { mode: "applied", summary, results: results.map((r) => compact({ id: r.key, ok: r.ok, changed: r.changed?.join(" "), error: r.error })) },
      [`讀回確認：pj-axi issue get ${targets[0]!.key} --journals`],
    );
    if (summary.fail) process.exitCode = 1;
  },
};
