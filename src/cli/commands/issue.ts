// issue get｜list｜search｜create｜update｜resolve｜relate｜unrelate

import {
  appendToDescription,
  applyCreatePlan,
  applyRelate,
  applyResolve,
  applyUnrelate,
  applyUpdates,
  assignableNames,
  type Client,
  descriptionBase,
  formatLocal,
  type CreateResult,
  findSameSubjectIssues,
  getIssue,
  HELD_BACK,
  type Issue,
  type IssueDetail,
  type IssueInclude,
  issuesById,
  isUnknownOutcome,
  LawpjError,
  listAssignable,
  listIssues,
  listIssuesByKeyword,
  listStatuses,
  membershipNames,
  type Named,
  needsCheck,
  parseIssueId,
  previewRelate,
  previewResolve,
  previewUnrelate,
  previewUpdates,
  type Relation,
  type RelationResult,
  relationsOf,
  RELATES,
  type ResolveCandidate,
  resolveAssignees,
  resolveCreateTarget,
  resolveProject,
  RESOLVED_STATUS_NAME,
  searchIssues,
  UNKNOWN_WAIT,
  type UpdatePreview,
  type UpdateResult,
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
import { readJson, readText } from "../context.ts";
import { compact, maskText, print, truncate, UsageError, writeProgress } from "../output.ts";
import { headingText, HTML_NOTE, HTML_OPTION, type PreviewItem, writePreviewPage } from "../preview-page.ts";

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
  if (extra.has("updated")) row.updated = formatLocal(i.updatedOn) ?? "";
  if (extra.has("parent")) row.parent = i.parentId ?? "";
  if (extra.has("url")) row.url = i.url;
  return row;
}

/**
 * 變更明細的狀態與指派只有編號；回一個把它換成「名稱 (編號)」的函式。
 * 名稱只是輔助：查不到或查詢失敗都只印編號，不讓 `issue get` 失敗。
 */
async function detailLabeler(client: Client, issue: IssueDetail): Promise<(field: string, value: string) => string> {
  const details = (issue.journals ?? []).flatMap((j) => j.details);
  const idsOf = (field: string) => details.filter((d) => d.name === field).flatMap((d) => [d.oldValue, d.newValue]).filter(Boolean).map(Number);
  const names: Record<string, Map<number, string>> = { status_id: new Map(), assigned_to_id: new Map() };
  if (idsOf("status_id").length) {
    for (const s of await listStatuses(client).catch(() => [])) names.status_id!.set(s.id, s.name);
  }
  const people = names.assigned_to_id!;
  for (const u of [issue.assignedTo, issue.author, ...(issue.journals ?? []).map((j) => j.user)]) if (u?.name) people.set(u.id, u.name);
  // 可指派清單沒有已離開或角色不可指派的人，再問一次專案成員
  const lookups = [
    async () => {
      const a = await listAssignable(client, issue.id);
      return a ? assignableNames(a) : new Map<number, string>();
    },
    () => membershipNames(client, issue.project.id),
  ];
  for (const lookup of lookups) {
    if (idsOf("assigned_to_id").every((id) => people.has(id))) break;
    for (const [id, name] of await lookup().catch(() => new Map<number, string>())) people.set(id, name);
  }
  return (field, value) => {
    const name = names[field]?.get(Number(value));
    return name ? `${name} (${value})` : value;
  };
}

const UNREADABLE = "（查不到）";

// plan 只收編號；同名的人只看名字分不出要填哪一個
const person = (p: Named | undefined) => p && `${p.name} (${p.id})`;
const newAssignee = (p: UpdatePreview) => p.after.assignedTo && person({ id: p.fields.assigned_to_id!, name: p.after.assignedTo });

export const issueGet: Command = {
  name: "issue get",
  summary: "看單張 issue：摘要＋描述＋相關任務，可加討論／附件／子任務／變更明細",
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
    "description_base 是概述的指紋，issue update 整段取代概述時要帶；概述被截斷時不印（加 --full），空白時也不印。",
    "有關聯時列在 relations：id 是關聯編號，type 是從這張單看出去的類型，issue 是對方。",
  ],
  async run(ctx, v, pos) {
    const id = parseIssueId(needPositional(pos, 0, "issue 編號", this.usage));
    const full = bool(v.full);
    const include: IssueInclude[] = ["relations"];
    if (bool(v.journals) || bool(v.details)) include.push("journals");
    if (bool(v.attachments)) include.push("attachments");
    if (bool(v.children)) include.push("children");
    const i = await getIssue(ctx().client, id, include);
    const description = truncate(i.description, 600, full);
    // 只看到一部分就拿得到指紋的話，整段取代會蓋掉沒看過的後半段
    const shownWhole = description === maskText(i.description);
    const out: Record<string, unknown> = {
      issue: compact({
        id: i.id,
        subject: i.subject,
        project: `${i.project.name} (id ${i.project.id})`,
        tracker: i.tracker.name,
        status: i.status.name,
        priority: i.priority?.name,
        author: person(i.author),
        assignee: person(i.assignedTo),
        parent: i.parentId,
        start: i.startDate,
        due: i.dueDate,
        estimated: i.estimatedHours,
        spent: i.spentHours,
        done: i.doneRatio,
        updated: formatLocal(i.updatedOn),
        url: i.url,
        description: i.description ? description : "（空白——需求主體多半在需求單正本）",
        description_base: i.description.trim() && shownWhole ? descriptionBase(i.description) : undefined,
      }),
    };
    const relations = relationsOf(i);
    if (relations.length) {
      // 標題與狀態只是輔助：查不到或查詢失敗都不讓 `issue get` 失敗
      const others = await issuesById(ctx().client, relations.map((r) => r.otherId)).catch(() => new Map<number, Issue>());
      out.relations = relations.map((r) => {
        const other = others.get(r.otherId);
        return {
          id: r.id,
          type: r.label,
          issue: r.otherId,
          subject: other?.subject ?? UNREADABLE,
          status: other?.status.name ?? "",
          project: other?.project.name ?? "",
        };
      });
    } else {
      out.relations_message = "沒有相關任務";
    }
    if (i.journals) {
      const notes = i.journals.filter((j) => j.notes.trim());
      out.journals = notes.map((j) => ({ on: formatLocal(j.createdOn), user: j.user?.name ?? "", notes: truncate(j.notes, 400, full) }));
      if (notes.length === 0) out.journals_message = "沒有文字討論（可能只有欄位變更；加 --details 看）";
      if (bool(v.details)) {
        const label = await detailLabeler(ctx().client, i);
        out.changes = i.journals.flatMap((j) =>
          j.details.map((d) => ({
            on: formatLocal(j.createdOn),
            user: j.user?.name ?? "",
            field: d.name,
            from: truncate(label(d.name, d.oldValue ?? ""), 200, full),
            to: truncate(label(d.name, d.newValue ?? ""), 200, full),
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
    "pj-axi issue list [--project <需求單號|id>] [--main-project <id>] [--keyword <字>] [--query <query_id>] [--status open|closed|all] [--anyone] [--updated-since <日期>] [--updated-by-me] [--parent <id>] [--limit N] [--fields a,b]",
  options: {
    project: { type: "string" },
    "main-project": { type: "string" },
    keyword: { type: "string" },
    query: { type: "string" },
    status: { type: "string" },
    anyone: { type: "boolean" },
    "updated-since": { type: "string" },
    "updated-by-me": { type: "boolean" },
    parent: { type: "string" },
    limit: { type: "string" },
    fields: { type: "string" },
  },
  notes: [
    `--fields 可加：${LIST_EXTRA_FIELDS.join(", ")}`,
    "預設最多 50 筆（--limit 改）；shown 小於 totalCount 代表沒列完。",
    "--parent <id> 列這張 issue 的直接子單（不含孫單）。",
    "--main-project 查這個專案與底下所有子專案；母專案本身不能讀（--project 回 403）時用它。",
    "--keyword 查標題或概述含這段文字的，不分大小寫；空格也算在內，要查多個關鍵字就分次查。",
    "預設只列指派給我、未結案的；要查所有人的舊單，加 --anyone --status all。",
    "--query 吃存檔查詢：條件完全照存檔走，LawPJ 會忽略其他篩選，所以不能和 --project／--status 等並用。",
  ],
  async run(ctx, v) {
    if (str(v.query)) {
      const clash = ["project", "main-project", "keyword", "status", "anyone", "updated-since", "updated-by-me", "parent"].filter((k) => v[k] !== undefined);
      if (clash.length) {
        throw new UsageError(`--query 不能和 ${clash.map((k) => `--${k}`).join("、")} 並用：帶了存檔查詢，LawPJ 會忽略其他篩選`);
      }
    }
    const c = ctx();
    const status = str(v.status);
    if (status && !["open", "closed", "all"].includes(status)) throw new UsageError("--status 要是 open／closed／all");
    const projectArg = str(v.project);
    let projectId: number | undefined;
    if (projectArg) projectId = /^\d+$/.test(projectArg) ? Number(projectArg) : (await resolveProject(c.client, projectArg)).id;
    const limit = intArg(v.limit, "limit") ?? 50;
    const extra = fieldsArg(v.fields);
    const keyword = str(v.keyword);
    const filter = {
      assignedTo: bool(v.anyone) || str(v.query) ? undefined : ("me" as const),
      projectId,
      mainProjectId: intArg(v["main-project"], "main-project"),
      queryId: intArg(v.query, "query"),
      status: status as "open" | "closed" | "all" | undefined,
      parentId: intArg(v.parent, "parent"),
      updatedSince: dateArg(v["updated-since"], "updated-since"),
      updatedBy: bool(v["updated-by-me"]) ? ("me" as const) : undefined,
      limit,
    };
    const { issues, totalCount } =
      keyword === undefined
        ? await listIssues(c.client, { ...filter, sort: "updated_on:desc" })
        : await listIssuesByKeyword(c.client, keyword, filter);
    const out: Record<string, unknown> = { totalCount, shown: issues.length, issues: issues.map((i) => issueRow(i, extra)) };
    if (issues.length === 0) out.message = "沒有符合條件的 issue";
    const help = issues.length
      ? [`pj-axi issue get ${issues[0]!.id} --journals --attachments`, ...(totalCount > issues.length ? [`加 --limit ${limit < 200 ? Math.min(totalCount, 200) : totalCount} 看更多`] : [])]
      : keyword !== undefined
        ? ["換短一點或別的說法的關鍵字再查一次"]
        : ["pj-axi issue list --status all", "pj-axi issue list --keyword <關鍵字> --anyone --status all"];
    // 查舊單時漏加這兩個旗標，會把「只在我的未結案裡找」的結果當成全部
    if (keyword !== undefined || v["main-project"] !== undefined) {
      const narrowed = [
        ...(bool(v.anyone) ? [] : ["只列指派給我的（全部的人加 --anyone）"]),
        ...(status === undefined || status === "open" ? ["只列未結案（含已結案加 --status all）"] : []),
      ];
      if (narrowed.length) help.unshift(`這次${narrowed.join("、")}`);
    }
    print(out, help);
  },
};

export const issueSearch: Command = {
  name: "issue search",
  summary: "以關鍵字搜尋 issue（LawPJ 內建的全站搜尋，會漏單）",
  usage: "pj-axi issue search <關鍵字> [--limit N]",
  options: { limit: { type: "string" } },
  notes: [
    "預設最多 25 筆（--limit 改）。",
    "LawPJ 的內建搜尋會漏掉很多符合的單。要查齊標題與概述，用 pj-axi issue list --keyword <關鍵字> --anyone --status all。",
  ],
  async run(ctx, v, pos) {
    const q = needPositional(pos, 0, "關鍵字", this.usage);
    const { hits, totalCount } = await searchIssues(ctx().client, q, intArg(v.limit, "limit") ?? 25);
    const out: Record<string, unknown> = {
      totalCount,
      issues: hits.map((h) => ({ id: h.id, title: h.title, type: h.type, on: formatLocal(h.datetime) ?? "" })),
    };
    if (hits.length === 0) out.message = `內建搜尋找不到含「${q}」的 issue`;
    print(out, [
      ...(hits.length ? [`pj-axi issue get ${hits[0]!.id}`] : []),
      "這是 LawPJ 內建搜尋，會漏；要查齊用 pj-axi issue list --keyword <關鍵字> --anyone --status all",
    ]);
  },
};

type TreeNames = { priority: Record<number, string>; assignee: (id: number | undefined) => string };

function treeRows(nodes: ValidNode[], names: TreeNames, full: boolean, depth = 0, out: Record<string, unknown>[] = []) {
  for (const n of nodes) {
    out.push(
      compact({
        level: depth,
        subject: `${"  ".repeat(depth)}${n.fields.subject}`,
        estimated: n.fields.estimated_hours,
        start: n.fields.start_date,
        due: n.fields.due_date,
        assignee: names.assignee(n.fields.assigned_to_id),
        priority: n.fields.priority_id !== undefined ? `${names.priority[n.fields.priority_id] ?? ""} (${n.fields.priority_id})` : undefined,
        description: n.fields.description ? truncate(n.fields.description, 60, full) : undefined,
      }),
    );
    treeRows(n.children, names, full, depth + 1, out);
  }
  return out;
}

function resultRows(rs: CreateResult[], depth = 0, out: Record<string, unknown>[] = []) {
  for (const r of rs) {
    out.push(
      compact({ level: depth, ok: r.ok, id: r.id, subject: `${"  ".repeat(depth)}${r.subject}`, url: r.url, notApplied: r.notApplied?.join(" "), error: r.error }),
    );
    resultRows(r.children ?? [], depth + 1, out);
  }
  return out;
}

/** 有給 `--html` 才產生預覽檔；回要併進輸出的欄位。 */
async function previewPage(client: Client, file: string | undefined, items: () => PreviewItem[]): Promise<Record<string, unknown>> {
  if (!file) return {};
  const page = await writePreviewPage(client, file, items());
  return { html: page.path, displayWarnings: page.warnings };
}

function createItems(nodes: ValidNode[], context: string): PreviewItem[] {
  return nodes.flatMap((n) => [
    { title: n.fields.subject, context, description: n.fields.description ? { after: n.fields.description } : undefined },
    ...createItems(n.children, `${context}・父單「${n.fields.subject}」`),
  ]);
}

function updateItem(p: UpdatePreview): PreviewItem {
  const { before, after } = p;
  const pairs: [string, string | number | undefined, string | number | undefined][] = [
    ["標題", p.subject, after.subject],
    ["狀態", before.status, after.status],
    ["優先級", before.priority, after.priority],
    ["指派", before.assignedTo, newAssignee(p)],
    ["開始", before.startDate, after.startDate],
    ["截止", before.dueDate, after.dueDate],
    ["預估工時", before.estimatedHours, after.estimatedHours],
    ["完成百分比", before.doneRatio, after.doneRatio],
  ];
  const changes = pairs.flatMap(([name, from, to]): [string, string, string][] => (to === undefined ? [] : [[name, String(from ?? "（無）"), String(to)]]));
  let description: PreviewItem["description"];
  if (after.description !== undefined) description = { after: after.description, replaced: before.description };
  else if (after.descriptionAppend !== undefined) {
    description = { after: appendToDescription(before.description, after.descriptionAppend), addedHeading: headingText(after.descriptionAppend) };
  }
  return { issueId: p.key, title: p.subject, context: `${p.projectName}・${p.trackerName}`, changes, description, notes: p.notes };
}

const flatResults = (rs: CreateResult[]): CreateResult[] => rs.flatMap((r) => [r, ...flatResults(r.children ?? [])]);

/** 結果不明的節點掛在哪些父 issue 下（undefined＝需求單頂層）。 */
function unknownParents(rs: CreateResult[], parent: number | undefined, out = new Set<number | undefined>()) {
  for (const r of rs) {
    if (isUnknownOutcome(r.error)) out.add(parent);
    unknownParents(r.children ?? [], r.id, out);
  }
  return out;
}

const WORKFLOW_HELP = "notApplied 的欄位沒生效：狀態被 workflow 擋就原樣回報使用者，不要自己換狀態重試";

const hasHeld = (rs: { error?: string; children?: CreateResult[] }[]): boolean =>
  rs.some((r) => r.error === HELD_BACK || hasHeld(r.children ?? []));

/** `issue update`／`resolve` 的逐筆進度。 */
function updateProgress(total: number) {
  const progress = writeProgress(total, "pj-axi issue get <id> --journals --details");
  return {
    onSend: (key: number) => progress.send(`#${key}`),
    onResult: (r: UpdateResult) => progress.done(r.error ?? "ok"),
  };
}

/** 有結果不明或沒核對到的筆時的 help；沒有就回 undefined，照一般的給。 */
function checkHelp(results: { key: number; error?: string; notApplied?: string[] }[]): string[] | undefined {
  const check = results.filter((r) => needsCheck(r.error));
  if (check.length === 0) return undefined;
  return [
    ...check.map((r) => `看變更紀錄確認有沒有寫進去：pj-axi issue get ${r.key} --journals --details`),
    ...(results.some((r) => isUnknownOutcome(r.error)) ? [UNKNOWN_WAIT] : []),
    ...(results.some((r) => r.error === HELD_BACK) ? ["標「未送出」的沒有送到伺服器：查清楚結果不明那筆後，只把沒寫成的組成新 plan 重送"] : []),
    ...(results.some((r) => r.notApplied) ? [WORKFLOW_HELP] : []),
  ];
}

export const issueCreate: Command = {
  name: "issue create",
  summary: "依 plan 建立 issue tree（預設只預覽，--apply 才寫入；issue 刪不掉）",
  usage: "pj-axi issue create --plan <plan.json|-> [--html <檔>] [--apply] [--allow-duplicate] [--full]",
  options: { plan: { type: "string" }, ...HTML_OPTION, ...APPLY_OPTION, "allow-duplicate": { type: "boolean" }, ...FULL_OPTION },
  notes: [
    HTML_NOTE,
    'plan：{"mode":"requirement","key":"ITG025-139","tracker_id":5,"tree":[{"subject":"父","estimated_hours":4,"start_date":"2026-07-01","due_date":"2026-07-05","description":"…","children":[{"subject":"子"}]}]}',
    "建在里程碑底下：mode issue、key 用里程碑 id（pj-axi project milestones <需求單號> 查），並指定 tracker_id（不指定會沿用父 issue 的，里程碑底下會擋）。",
    'issue 模式：{"mode":"issue","key":214808,"tree":[…]}——tree 頂層成為該 issue 的子任務，追蹤類型沿用父 issue。',
    "沒指定 assigned_to_id 時預設指派本人（部分追蹤類型必填指派）。",
    "預覽與 --apply 都先檢查指定的指派對象（issue 模式問父單的可指派清單，requirement 模式用專案成員與群組），不能指派就擋下、一張都不建。",
    "預覽與 --apply 都先查目標底下（issue 模式：父單的直接子單；requirement 模式：該專案的頂層）任何狀態的單，標題和 plan 頂層節點完全相同就列在 duplicates，--apply 整批不建；確定要再建同名的單才加 --allow-duplicate。warnings 寫「沒有檢查同名」代表查詢失敗，不是沒有同名。",
    "節點可帶 priority_id（優先級，pj-axi ref priorities 查）；不給就用 LawPJ 預設，子節點不會繼承父節點的。",
    "plan 與節點只收上面這些欄位（tracker_id 只能寫在 plan 最外層），打錯或多的鍵直接報錯。",
    "--apply 會比對建立回應的追蹤類型、父單、指派、起訖、預估；不同的列在 notApplied、ok: false——issue 已經建立，不要重建。",
  ],
  async run(ctx, v) {
    const planPath = str(v.plan);
    if (!planPath) throw new UsageError("缺少 --plan", [this.usage]);
    const plan = validateCreatePlan(readJson(planPath));
    const c = ctx();
    const target = await resolveCreateTarget(c.client, plan);
    const assignees = await resolveAssignees(c.client, plan, target);
    const warnings = assignees.checked ? [] : ["查不到可指派清單，指派對象沒有檢查"];
    let duplicates: Issue[] = [];
    try {
      duplicates = await findSameSubjectIssues(c.client, plan, target);
    } catch (e) {
      if (!(e instanceof LawpjError)) throw e;
      warnings.push(`沒有檢查同名（查詢失敗：${e.message}）`);
    }
    const duplicateRows = duplicates.map((i) => ({ id: i.id, subject: i.subject, status: i.status.name.trim(), url: i.url }));
    const duplicatesOut = duplicateRows.length ? { duplicates: duplicateRows } : {};
    const allowDuplicate = bool(v["allow-duplicate"]);
    if (bool(v.apply) && duplicateRows.length && !allowDuplicate) {
      const found = duplicateRows.map((d) => `#${d.id}「${d.subject}」（${d.status}）${d.url}`).join("；");
      throw new LawpjError("invalid_input", `目標底下已有同名的單，整批沒有建立：${found}`, {
        hint: "先給使用者看已有的單；使用者確認要再建同名的單，才加 --allow-duplicate",
      });
    }
    const targetOut = compact({
      project: `${target.projectName} (id ${target.projectId})`,
      tracker: `${target.trackerName} (id ${target.trackerId})`,
      parent: target.parentIssueId ? `#${target.parentIssueId} ${target.parentSubject ?? ""}` : undefined,
    });
    if (!bool(v.apply)) {
      const assignee = (id: number | undefined) => {
        if (id === undefined) return `${target.defaultAssigneeName} (${target.defaultAssigneeId})（沒指定，指派給自己）`;
        const name = assignees.names.get(id);
        return name ? `${name} (${id})` : String(id);
      };
      const tree = treeRows(plan.tree, { priority: target.priorityNames ?? {}, assignee }, bool(v.full));
      const html = await previewPage(c.client, str(v.html), () => createItems(plan.tree, `${target.projectName}・${target.trackerName}`));
      print(
        { mode: "preview", target: targetOut, nodeCount: plan.nodeCount, tree, ...duplicatesOut, warnings, ...html },
        duplicateRows.length && !allowDuplicate
          ? ["目標底下已有同名的單（duplicates）：先給使用者看。直接 --apply 會被擋下；使用者確認要再建同名的單，才加 --allow-duplicate"]
          : ["確認無誤後同一指令加 --apply 才會建立（建了刪不掉）"],
      );
      return;
    }
    // issue list --parent 只列直接子單，所以子節點要查「送出」那行標的父單
    const byParent = "pj-axi issue list --parent <那行標的父 id> --anyone --status all";
    const progress = writeProgress(
      plan.nodeCount,
      target.parentIssueId ? byParent : `pj-axi issue list --project ${target.projectId} --anyone --status all；那行標了父 id 的改查 ${byParent}`,
    );
    const { results, summary } = await applyCreatePlan(c.client, plan, target, {
      onSend: (subject, parentId) => progress.send(`「${subject}」${parentId ? `（父 #${parentId}）` : ""}`),
      onResult: (r) => progress.done(r.ok ? `ok #${r.id}` : (r.error ?? "失敗")),
    });
    const unknown = [...unknownParents(results, target.parentIssueId)];
    const all = flatResults(results);
    const mismatched = all.filter((r) => r.notApplied);
    const help = mismatched.length
      ? [
          ...mismatched.map((r) => `核對已建立的欄位：pj-axi issue get ${r.id}`),
          "有 notApplied 的 issue 已經建立（刪不掉），不要重建；指派、起訖、預估用 issue update 補，追蹤類型與父單到網頁改",
        ]
      : [];
    if (unknown.length) {
      help.push(
        ...unknown.map(
          (parent) => `先查有沒有建出來：pj-axi issue list ${parent ? `--parent ${parent}` : `--project ${target.projectId}`} --anyone --status all`,
        ),
        "結果不明的筆可能已經建立（issue 刪不掉）；查過確認沒建出來之前，不要再送",
        UNKNOWN_WAIT,
        ...(hasHeld(results) ? ["標「未送出」的沒有送到伺服器：查清楚後，只把沒建出來的併成新 plan（成功與已建立的不要重建）"] : []),
      );
    } else if (all.some((r) => !r.ok && !r.notApplied)) {
      help.push("把失敗的子樹重組成新 plan 再跑一次（成功與已建立的不要重建）");
    }
    print({ mode: "applied", target: targetOut, summary, results: resultRows(results), ...duplicatesOut, ...(warnings.length ? { warnings } : {}) }, help);
    if (summary.fail) process.exitCode = 1;
  },
};

export const issueUpdate: Command = {
  name: "issue update",
  summary: "依 plan 更新 issue：標題、討論、狀態、優先級、指派、日期、預估、概述（預設只預覽，--apply 才寫入）",
  usage: "pj-axi issue update --plan <plan.json|-> [--html <檔>] [--apply]",
  options: { plan: { type: "string" }, ...HTML_OPTION, ...APPLY_OPTION },
  notes: [
    HTML_NOTE,
    'plan：{"targets":[{"key":210459,"notes":"原因：…\\n處理：…"},{"key":210461,"notes":"已修正，麻煩重測","status_id":6,"assigned_to_id":123}]}',
    "可改欄位：subject（標題）, notes, status_id, priority_id, assigned_to_id, done_ratio, start_date, due_date, estimated_hours, description, description_append。",
    "description_append（附加到概述）：自動加統一小標題「h4. ▼ 日期 login」接在概述最下方，原文不動；送出前才讀最新概述、寫完讀回核對。",
    "description（概述）是整段取代、不是追加；要保留原文就先 issue get --full 取回再改。兩者不能同時給。",
    "整段取代要在同一筆帶 description_base（取文時 issue get 印的值）；預覽與 --apply 都和剛讀到的概述比對，改過或沒帶就整批不送。概述原本空白時不用帶。重讀到送出之間仍有很短的空窗。",
    "任何 plan 的文字含 pj-axi 的截斷標記（…（已截斷，共 N 字…））都直接報錯。",
    "任何欄位都不支援清空：給空字串或 null 直接報錯，不改的欄位整個拿掉。",
    "--apply 後會讀回比對：伺服器回成功但欄位沒變（workflow 不允許的狀態會被靜默忽略）列在 notApplied、ok: false。",
    "討論送出後收不回（LawPJ 的 API 不給改、不給刪討論，要刪只能由本人到網頁操作）；狀態轉換受 workflow 限制，被拒（422）就原樣回報，不要自己換狀態重試。",
    "名稱換 id：pj-axi ref statuses --issue <id>（這張能轉的狀態）／pj-axi ref priorities／pj-axi ref members --issue <id>。不允許的狀態在預覽就會被擋。",
  ],
  async run(ctx, v) {
    const planPath = str(v.plan);
    if (!planPath) throw new UsageError("缺少 --plan", [this.usage]);
    const { targets } = validateUpdatePlan(readJson(planPath));
    const c = ctx();
    const previews = await previewUpdates(c.client, targets);
    const rows = previews.map((p) =>
      compact({
        id: p.key,
        subject: p.after.subject !== undefined ? `${p.subject} → ${p.after.subject}` : p.subject,
        tracker: p.trackerName,
        status: p.after.status ? `${p.before.status} → ${p.after.status}` : p.before.status,
        priority: p.after.priority ? `${p.before.priority ?? "（無）"} → ${p.after.priority}` : undefined,
        assignee: p.after.assignedTo ? `${p.before.assignedTo ?? "（無）"} → ${newAssignee(p)}` : undefined,
        start: p.after.startDate ? `${p.before.startDate ?? "（無）"} → ${p.after.startDate}` : undefined,
        due: p.after.dueDate ? `${p.before.dueDate ?? "（無）"} → ${p.after.dueDate}` : undefined,
        estimated: p.after.estimatedHours !== undefined ? `${p.before.estimatedHours ?? "（無）"} → ${p.after.estimatedHours}` : undefined,
        done: p.after.doneRatio !== undefined ? `${p.before.doneRatio ?? "（無）"} → ${p.after.doneRatio}` : undefined,
      }),
    );
    // 概述：整段取代列前後全文；附加列原文與要接上的那段（表格欄位放不下多行文字）
    const descriptions = previews.flatMap((p) => {
      const before = p.before.description || "（空白）";
      if (p.after.description !== undefined) return [{ id: p.key, mode: "整段取代", before, after: p.after.description }];
      if (p.after.descriptionAppend !== undefined) return [{ id: p.key, mode: "附加到最下方", before, after: p.after.descriptionAppend }];
      return [];
    });
    const notes = previews.filter((p) => p.notes).map((p) => ({ id: p.key, notes: p.notes }));
    if (!bool(v.apply)) {
      const html = await previewPage(c.client, str(v.html), () => previews.map(updateItem));
      print({ mode: "preview", targets: rows, notes, descriptions, ...html }, ["確認措辭與欄位後同一指令加 --apply 才會送出（討論收不回）"]);
      return;
    }
    const { results, summary } = await applyUpdates(c.client, targets, updateProgress(targets.length));
    print(
      {
        mode: "applied",
        summary,
        results: results.map((r) =>
          compact({ id: r.key, ok: r.ok, changed: r.changed?.join(" "), notApplied: r.notApplied?.join(" "), error: r.error }),
        ),
      },
      checkHelp(results) ??
        (summary.fail
          ? [WORKFLOW_HELP, `看變更紀錄：pj-axi issue get ${targets[0]!.key} --journals`]
          : [`看變更紀錄：pj-axi issue get ${targets[0]!.key} --journals`]),
    );
    if (summary.fail) process.exitCode = 1;
  },
};

/** 這張會不會送（純判斷，CLI 預覽與 --apply 用同一條）。 */
function resolveSkipReason(c: ResolveCandidate, includeBugs: boolean, except: Set<number>, only: Set<number> | undefined): string | undefined {
  if (c.blocked) return c.blocked;
  if (except.has(c.issue.id)) return "--except 排除";
  if (c.optIn && !includeBugs) return `${c.optIn}（加 --include-bugs）`;
  if (only && !only.has(c.issue.id)) return "沒列在 --only";
  return undefined;
}

/** `--except`／`--only` 的 `<id,id>`。 */
function idList(value: string, name: string): Set<number> {
  return new Set(
    value
      .split(",")
      .map((s) => s.trim().replace("#", ""))
      .filter(Boolean)
      .map((s) => {
        const n = Number(s);
        if (!Number.isInteger(n) || n <= 0) throw new UsageError(`--${name} 要是逗號分隔的 issue 編號：${s}`);
        return n;
      }),
  );
}

// 路徑的反斜線與空白不加引號會被 shell 改掉
const shellArg = (s: string) => (/^[\w./-]+$/.test(s) ? s : `"${s}"`);

export const issueResolve: Command = {
  name: "issue resolve",
  summary: `需求單做完時，把指派給我的未結案 issue 一次改成「${RESOLVED_STATUS_NAME}」（預設只預覽，--apply 才寫入）`,
  usage: "pj-axi issue resolve <需求單號|project_id> [--except <id,id>] [--only <id,id>] [--include-bugs] [--notes-file <檔>] [--apply]",
  options: { except: { type: "string" }, only: { type: "string" }, "include-bugs": { type: "boolean" }, "notes-file": { type: "string" }, ...APPLY_OPTION },
  notes: [
    "只動這張需求單裡指派給你本人的未結案 issue；里程碑、指派給群組或別人的不動（列在 skipped）。子專案的 issue 不算。",
    "workflow 不允許轉已解決的那張不送（預覽 send 欄寫原因）；臭蟲預設不送（慣例是改已修正並轉回開立人），要送加 --include-bugs。",
    "子單先送、父單後送；--apply 會讀回比對，沒生效的列 notApplied。",
    "預覽的 help 會印出帶 --only 的 --apply 指令：只送列出的那幾張，其餘（含預覽後才指派進來的）列在 skipped。不帶 --only 的 --apply 送出當下所有可送的。",
    "--apply 時，--only 有不在候選內或不能送的編號、或 --except 有不在候選內的編號，整批不送。",
    "--notes-file 會在每張都貼同一則討論（收不回）——只有使用者明確要求才帶。",
  ],
  async run(ctx, v, pos) {
    const arg = needPositional(pos, 0, "需求單號或 project_id", this.usage);
    const except = idList(str(v.except) ?? "", "except");
    const onlyArg = str(v.only);
    const only = onlyArg === undefined ? undefined : idList(onlyArg, "only");
    // 空清單若當成沒帶，--apply 會把全部送出
    if (only?.size === 0) throw new UsageError("--only 沒有給任何 issue 編號", [this.usage]);
    const notesFile = str(v["notes-file"]);
    const notes = notesFile ? readText(notesFile, " --notes-file 指定的檔案").trim() : undefined;
    const c = ctx();
    const project = /^\d+$/.test(arg) ? { id: Number(arg), name: "" } : await resolveProject(c.client, arg);
    const preview = await previewResolve(c.client, project.id);
    const projectName = project.name || preview.candidates[0]?.issue.project.name || "";
    const projectOut = `${projectName} (id ${project.id})`.trim();
    const includeBugs = bool(v["include-bugs"]);
    const rows = preview.candidates.map((x) => {
      const skip = resolveSkipReason(x, includeBugs, except, only);
      return compact({
        id: x.issue.id,
        subject: x.issue.subject,
        tracker: x.issue.tracker.name.trim(),
        assignee: x.issue.assignedTo?.name,
        status: skip ? x.issue.status.name.trim() : `${x.issue.status.name.trim()} → ${preview.status.name.trim()}`,
        parent: x.issue.parentId,
        send: skip ? `不送：${skip}` : "送",
        warning: x.warnings.join("；") || undefined,
      });
    });
    const sendable = preview.candidates.filter((x) => !resolveSkipReason(x, includeBugs, except, only));
    const toSend = sendable.map((x) => x.issue);
    const byId = new Map(preview.candidates.map((x) => [x.issue.id, x]));
    const notCandidate = (id: number) => {
      const skipped = preview.skipped.find((s) => s.id === id);
      return `#${id}：不在候選內（${skipped?.reason ?? "可能打錯編號，也可能預覽後已結案或改派"}）`;
    };
    const mismatched = [
      ...[...except].filter((id) => !byId.has(id)).map((id) => `--except ${notCandidate(id)}`),
      ...[...(only ?? [])].flatMap((id) => {
        const x = byId.get(id);
        if (!x) return [`--only ${notCandidate(id)}`];
        const skip = resolveSkipReason(x, includeBugs, except, only);
        return skip ? [`--only #${id}：${skip}`] : [];
      }),
    ];
    // 要在「沒有候選」的回覆之前擋：列出的單全結案時也得說明
    if (bool(v.apply) && mismatched.length) {
      throw new UsageError(`清單對不上，整批沒有送出。${mismatched.join("；")}`, ["先不帶 --apply 重新預覽，確認後照預覽印出的指令執行"]);
    }
    if (preview.candidates.length === 0) {
      print({ project: projectOut, message: "這張需求單沒有指派給你、可改成已解決的未結案 issue", skipped: preview.skipped }, [
        `pj-axi issue list --project ${arg} --status all`,
      ]);
      return;
    }
    if (!bool(v.apply)) {
      const command = [
        "pj-axi issue resolve",
        shellArg(arg),
        ...(includeBugs ? ["--include-bugs"] : []),
        ...(notesFile ? ["--notes-file", shellArg(notesFile)] : []),
        "--only",
        toSend.map((i) => i.id).join(","),
        "--apply",
      ].join(" ");
      print(
        { mode: "preview", project: projectOut, toStatus: `${preview.status.name.trim()} (id ${preview.status.id})`, willSend: toSend.length, targets: rows, notes: notes ?? "", skipped: preview.skipped, warnings: mismatched },
        toSend.length
          ? [`確認清單後執行這行才會送出（只送列出的這幾張）：${command}`, "要排除某幾張：加 --except <id,id> 重新預覽"]
          : ["沒有可送的 issue：看 send 欄的原因"],
      );
      return;
    }
    if (toSend.length === 0) throw new UsageError("沒有可送的 issue（先不帶 --apply 看 send 欄的原因）");
    const { results, summary } = await applyResolve(c.client, toSend, preview.status.id, { notes, ...updateProgress(toSend.length) });
    const warnings = sendable.flatMap((x) => x.warnings.map((w) => `#${x.issue.id}：${w}`));
    const unlisted = only
      ? [
          ...preview.candidates
            .filter((x) => !only.has(x.issue.id))
            .map((x) => ({ id: x.issue.id, subject: x.issue.subject, reason: resolveSkipReason(x, includeBugs, except, only)! })),
          ...preview.skipped,
        ]
      : [];
    print(
      {
        mode: "applied",
        project: projectOut,
        summary,
        results: results.map((r) =>
          compact({ id: r.key, subject: byId.get(r.key)!.issue.subject, ok: r.ok, changed: r.changed?.join(" "), notApplied: r.notApplied?.join(" "), error: r.error }),
        ),
        ...(unlisted.length ? { skipped: unlisted } : {}),
        ...(warnings.length ? { warnings } : {}),
      },
      checkHelp(results) ??
        (summary.fail
          ? [WORKFLOW_HELP, ...(notes && results.some((r) => r.notApplied) ? ["notApplied 那張重送時別再帶 --notes-file（第一次已寫入）"] : [])]
          : [`pj-axi issue list --project ${arg} --status closed --limit 10`]),
    );
    if (summary.fail) process.exitCode = 1;
  },
};

/** `issue relate`／`unrelate` 的 `<id> <相關 id>...`。 */
function relationArgs(positionals: string[], usage: string): { id: number; others: number[] } {
  const id = parseIssueId(needPositional(positionals, 0, "issue 編號", usage));
  needPositional(positionals, 1, "相關 issue 編號", usage);
  const others = [...new Set(positionals.slice(1).map(parseIssueId))];
  if (others.includes(id)) throw new UsageError(`#${id} 不能和自己建立關聯`, [usage]);
  return { id, others };
}

const NOTHING_TO_SEND = "沒有可送的關聯（先不帶 --apply 看 send 欄的原因）";

async function applyRelations(
  id: number,
  total: number,
  skipped: { id: number; send: string }[],
  apply: (progress: { onSend(key: number): void; onResult(r: RelationResult): void }) => ReturnType<typeof applyRelate>,
): Promise<void> {
  const progress = writeProgress(total, `pj-axi issue get ${id}`);
  const { results, summary } = await apply({
    onSend: (key) => progress.send(`#${id} ↔ #${key}`),
    onResult: (r) => progress.done(r.error ?? "ok"),
  });
  const unsure = results.some((r) => isUnknownOutcome(r.error));
  print(
    {
      mode: "applied",
      issue: id,
      summary,
      results: results.map((r) => compact({ id: r.key, ok: r.ok, relation: r.relationId, error: r.error })),
      ...(skipped.length ? { skipped } : {}),
    },
    [
      summary.fail ? `查現況再決定要不要重送：pj-axi issue get ${id}` : `pj-axi issue get ${id}`,
      ...(unsure ? [UNKNOWN_WAIT] : []),
      ...(results.some((r) => r.error === HELD_BACK) ? ["標「未送出」的沒有送到伺服器：查清楚結果不明那筆後再送"] : []),
    ],
  );
  if (summary.fail) process.exitCode = 1;
}

export const issueRelate: Command = {
  name: "issue relate",
  summary: "把 issue 加成相關任務（預設只預覽，--apply 才寫入）",
  usage: "pj-axi issue relate <id> <相關 id>... [--apply]",
  options: { ...APPLY_OPTION },
  notes: [
    "只加「相關」類型；重複、阻擋、先後到 LawPJ 網頁加。可跨專案。",
    "兩張之間已有任何關聯的那筆不送，其餘照送；同一張、父子單、查不到的單直接報錯。",
    "--apply 逐筆送出並讀回核對；遇到結果不明就停下，不重送。",
    "只加關聯不會改 issue 的更新時間，time touched 不會列出；兩邊各多一筆變更紀錄，刪不掉。",
  ],
  async run(ctx, v, pos) {
    const { id, others } = relationArgs(pos, this.usage);
    const c = ctx();
    const { issue, candidates } = await previewRelate(c.client, id, others);
    const reason = (x: Relation) => `不送：已有關聯（${x.label} #${x.id}）`;
    const toSend = candidates.filter((x) => !x.existing).map((x) => x.issue.id);
    if (!bool(v.apply)) {
      print(
        {
          mode: "preview",
          issue: `${issue.id}（${issue.subject}）`,
          willSend: toSend.length,
          relate: candidates.map((x) => ({
            id: x.issue.id,
            subject: x.issue.subject,
            status: x.issue.status.name,
            type: "相關",
            send: x.existing ? reason(x.existing) : "送",
          })),
        },
        [toSend.length ? "確認沒加錯單後同一指令加 --apply 才會新增" : "沒有可送的關聯：看 send 欄的原因"],
      );
      return;
    }
    if (toSend.length === 0) throw new UsageError(NOTHING_TO_SEND);
    const skipped = candidates.flatMap((x) => (x.existing ? [{ id: x.issue.id, send: reason(x.existing) }] : []));
    await applyRelations(id, toSend.length, skipped, (progress) => applyRelate(c.client, id, toSend, progress));
  },
};

export const issueUnrelate: Command = {
  name: "issue unrelate",
  summary: "移除 issue 的相關任務（預設只預覽，--apply 才寫入）",
  usage: "pj-axi issue unrelate <id> <相關 id>... [--apply]",
  options: { ...APPLY_OPTION },
  notes: [
    "只移除「相關」類型；重複、阻擋、先後、複製到 LawPJ 網頁移除。",
    "用 issue 編號指定，不用查關聯編號。預覽列出是誰加的，不是本人加的另列 warning。",
    "--apply 逐筆移除並讀回確認不在；遇到結果不明就停下，不重送。",
  ],
  async run(ctx, v, pos) {
    const { id, others } = relationArgs(pos, this.usage);
    const c = ctx();
    const { issue, candidates } = await previewUnrelate(c.client, id, others);
    const reason = (r: Relation | undefined) => {
      if (!r) return "不送：兩張之間沒有關聯";
      return r.type === RELATES ? undefined : `不送：類型是「${r.label}」，到 LawPJ 網頁移除`;
    };
    const targets = candidates.flatMap((x) => (x.relation && !reason(x.relation) ? [{ otherId: x.otherId, relationId: x.relation.id }] : []));
    if (!bool(v.apply)) {
      const me = await c.me();
      const warnings = candidates.flatMap((x) => {
        if (!x.relation || reason(x.relation) || x.addedBy?.id === me.id) return [];
        return [x.addedBy ? `#${x.otherId} 的關聯是 ${x.addedBy.name} 加的，不是本人` : `#${x.otherId} 的關聯查不到是誰加的`];
      });
      print(
        {
          mode: "preview",
          issue: `${issue.id}（${issue.subject}）`,
          willSend: targets.length,
          unrelate: candidates.map((x) => ({
            id: x.otherId,
            subject: x.issue?.subject ?? UNREADABLE,
            status: x.issue?.status.name ?? "",
            type: x.relation?.label ?? "",
            relation: x.relation?.id ?? "",
            addedBy: x.addedBy?.name ?? "",
            send: reason(x.relation) ?? "送",
          })),
          ...(warnings.length ? { warnings } : {}),
        },
        [targets.length ? "確認後同一指令加 --apply 才會移除" : "沒有可送的關聯：看 send 欄的原因"],
      );
      return;
    }
    if (targets.length === 0) throw new UsageError(NOTHING_TO_SEND);
    const skipped = candidates.flatMap((x) => {
      const send = reason(x.relation);
      return send ? [{ id: x.otherId, send }] : [];
    });
    await applyRelations(id, targets.length, skipped, (progress) => applyUnrelate(c.client, id, targets, progress));
  },
};
