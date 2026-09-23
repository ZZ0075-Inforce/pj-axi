// 依大綱批次建立含父子結構的 issue tree（原 redmine_issue_tree.py 的 create）。
// 流程：validate（純函式）→ resolve（查目標，不寫）→ apply（深度優先建立、逐筆失敗續跑）。

import { type Client, LawpjError } from "./client.ts";
import { isDate } from "./dates.ts";
import { isMilestoneTracker } from "./milestones.ts";
import { currentUser, getIssue, issueUrl } from "./issues.ts";
import { isRequirementCode, resolveProject } from "./projects.ts";
import { listPriorities, listTrackers } from "./ref.ts";

export type IssueFields = {
  subject: string;
  estimated_hours?: number;
  start_date?: string;
  due_date?: string;
  description?: string;
  assigned_to_id?: number;
  /** 優先級；不給就用 LawPJ 預設（正常-七日內處理）。 */
  priority_id?: number;
};

export type ValidNode = { fields: IssueFields; children: ValidNode[] };

export type ValidCreatePlan = {
  mode: "requirement" | "issue";
  key: string | number;
  trackerId?: number;
  tree: ValidNode[];
  nodeCount: number;
  warnings: string[];
};

function validateNode(node: unknown, warnings: string[]): ValidNode {
  const n = (node ?? {}) as Record<string, unknown>;
  const subject = String(n.subject ?? "").trim();
  if (!subject) throw new LawpjError("invalid_input", "有節點缺少 subject");
  const fields: IssueFields = { subject };
  if (n.estimated_hours !== undefined && n.estimated_hours !== null && n.estimated_hours !== "") {
    const h = Number(n.estimated_hours);
    if (Number.isFinite(h) && h > 0) fields.estimated_hours = h;
    else warnings.push(`「${subject}」的 estimated_hours 不是正數，已略過：${String(n.estimated_hours)}`);
  }
  for (const k of ["start_date", "due_date"] as const) {
    const v = String(n[k] ?? "").trim();
    if (!v) continue;
    if (isDate(v)) fields[k] = v;
    else warnings.push(`「${subject}」的 ${k} 要 YYYY-MM-DD，已略過：${v}`);
  }
  if (fields.start_date && fields.due_date && fields.start_date > fields.due_date) {
    throw new LawpjError("invalid_input", `「${subject}」起始日晚於結束日`);
  }
  const desc = String(n.description ?? "").trim();
  if (desc) fields.description = desc;
  if (n.assigned_to_id !== undefined && n.assigned_to_id !== null) {
    const a = Number(n.assigned_to_id);
    if (Number.isInteger(a) && a > 0) fields.assigned_to_id = a;
    else warnings.push(`「${subject}」的 assigned_to_id 不是整數，已略過`);
  }
  if (n.priority_id !== undefined && n.priority_id !== null && n.priority_id !== "") {
    const pr = Number(n.priority_id);
    if (Number.isInteger(pr) && pr > 0) fields.priority_id = pr;
    else warnings.push(`「${subject}」的 priority_id 不是整數，已略過：${String(n.priority_id)}`);
  }
  const children = Array.isArray(n.children) ? n.children.map((c) => validateNode(c, warnings)) : [];
  return { fields, children };
}

const countNodes = (tree: ValidNode[]): number => tree.reduce((s, n) => s + 1 + countNodes(n.children), 0);

/** 驗證建立用 plan（純函式）。 */
export function validateCreatePlan(plan: unknown): ValidCreatePlan {
  const p = (plan ?? {}) as Record<string, unknown>;
  const mode = p.mode;
  if (mode !== "requirement" && mode !== "issue") {
    throw new LawpjError("invalid_input", 'plan.mode 必須是 "requirement"（需求單下建頂層）或 "issue"（某 issue 下建子任務）');
  }
  const key = p.key;
  if (key === undefined || key === null || key === "") throw new LawpjError("invalid_input", "plan.key 缺少（需求單號或 issue 編號）");
  if (mode === "requirement" && !isRequirementCode(String(key))) {
    throw new LawpjError("invalid_input", `requirement 模式的 key 要是需求單號 ITX###-###：${String(key)}`);
  }
  if (mode === "issue" && !/^#?\d+$/.test(String(key).trim())) {
    throw new LawpjError("invalid_input", `issue 模式的 key 要是 issue 編號：${String(key)}`);
  }
  if (!Array.isArray(p.tree) || p.tree.length === 0) throw new LawpjError("invalid_input", "plan.tree 為空，沒有要建立的 issue");
  const warnings: string[] = [];
  const tree = p.tree.map((n) => validateNode(n, warnings));
  let trackerId: number | undefined;
  if (p.tracker_id !== undefined && p.tracker_id !== null) {
    trackerId = Number(p.tracker_id);
    if (!Number.isInteger(trackerId)) throw new LawpjError("invalid_input", "plan.tracker_id 要是整數");
  }
  if (mode === "requirement" && trackerId === undefined) {
    throw new LawpjError("invalid_input", "requirement 模式要在 plan.tracker_id 指定追蹤類型（任務通常是 5；用 ref trackers 查）");
  }
  return {
    mode,
    key: mode === "issue" ? Number(String(key).replace("#", "")) : String(key).toUpperCase(),
    trackerId,
    tree,
    nodeCount: countNodes(tree),
    warnings,
  };
}

export type CreateTarget = {
  projectId: number;
  projectName: string;
  trackerId: number;
  trackerName: string;
  parentIssueId?: number;
  parentSubject?: string;
  /** 沒指定指派時預設本人（部分追蹤類型必填指派，不帶會 422）。 */
  defaultAssigneeId: number;
  /** tree 裡用到的優先級 id → 名稱（給預覽顯示）；沒用到就不查、不帶。 */
  priorityNames?: Record<number, string>;
};

const usedPriorities = (tree: ValidNode[], out = new Set<number>()): Set<number> => {
  for (const n of tree) {
    if (n.fields.priority_id !== undefined) out.add(n.fields.priority_id);
    usedPriorities(n.children, out);
  }
  return out;
};

/** 檢查 tree 用到的優先級都存在，回 id → 名稱。 */
async function resolvePriorityNames(client: Client, tree: ValidNode[]): Promise<Record<number, string> | undefined> {
  const used = usedPriorities(tree);
  if (used.size === 0) return undefined;
  const all = await listPriorities(client);
  const out: Record<number, string> = {};
  for (const id of used) {
    const p = all.find((x) => x.id === id);
    if (!p) {
      throw new LawpjError("invalid_input", `priority_id ${id} 不存在`, {
        hint: `可用：${all.map((x) => `${x.name}(${x.id})`).join("、")}；pj-axi ref priorities`,
      });
    }
    out[id] = p.name;
  }
  return out;
}

/** 解析目標（查專案／父 issue／追蹤類型），不建立任何東西。 */
export async function resolveCreateTarget(client: Client, plan: ValidCreatePlan): Promise<CreateTarget> {
  const me = await currentUser(client);
  const trackers = await listTrackers(client);
  const trackerName = (id: number) => {
    const t = trackers.find((x) => x.id === id);
    if (!t) throw new LawpjError("invalid_input", `tracker_id ${id} 不存在；可用：${trackers.map((x) => `${x.id}=${x.name}`).join("、")}`);
    return t.name;
  };
  if (plan.mode === "requirement") {
    const p = await resolveProject(client, String(plan.key));
    const trackerId = plan.trackerId!;
    const priorityNames = await resolvePriorityNames(client, plan.tree);
    return { projectId: p.id, projectName: p.name, trackerId, trackerName: trackerName(trackerId), defaultAssigneeId: me.id, ...(priorityNames ? { priorityNames } : {}) };
  }
  const parent = await getIssue(client, Number(plan.key));
  // 沒指定就沿用父 issue 的追蹤類型——但父是里程碑時，子任務會變成「里程碑」，不是使用者要的
  if (plan.trackerId === undefined && isMilestoneTracker(parent.tracker.name)) {
    throw new LawpjError("invalid_input", `#${parent.id} 是里程碑，底下的子任務要在 plan.tracker_id 指定追蹤類型（否則會沿用成「里程碑」）`, {
      hint: "任務通常是 5；用 pj-axi ref trackers 查",
    });
  }
  const trackerId = plan.trackerId ?? parent.tracker.id;
  const priorityNames = await resolvePriorityNames(client, plan.tree);
  return {
    projectId: parent.project.id,
    projectName: parent.project.name,
    trackerId,
    trackerName: plan.trackerId ? trackerName(trackerId) : parent.tracker.name,
    parentIssueId: parent.id,
    parentSubject: parent.subject,
    defaultAssigneeId: me.id,
    ...(priorityNames ? { priorityNames } : {}),
  };
}

export type CreateResult = {
  subject: string;
  ok: boolean;
  id?: number;
  url?: string;
  error?: string;
  skipped?: boolean;
  children?: CreateResult[];
};

function skipped(tree: ValidNode[]): CreateResult[] {
  return tree.map((n) => ({
    subject: n.fields.subject,
    ok: false,
    skipped: true,
    error: "父節點建立失敗，略過",
    children: n.children.length ? skipped(n.children) : undefined,
  }));
}

/** 深度優先建立、自動串 parent_issue_id；單筆失敗續跑，父失敗則子標 skipped。 */
export async function applyCreatePlan(
  client: Client,
  plan: ValidCreatePlan,
  target: CreateTarget,
): Promise<{ results: CreateResult[]; summary: { ok: number; fail: number; total: number } }> {
  async function walk(nodes: ValidNode[], parentId: number | undefined): Promise<CreateResult[]> {
    const out: CreateResult[] = [];
    for (const node of nodes) {
      const payload: Record<string, unknown> = {
        ...node.fields,
        project_id: target.projectId,
        tracker_id: target.trackerId,
        assigned_to_id: node.fields.assigned_to_id ?? target.defaultAssigneeId,
      };
      if (parentId) payload.parent_issue_id = parentId;
      const r: CreateResult = { subject: node.fields.subject, ok: false };
      try {
        const res = await client.send<{ issue?: { id: number } }>("POST", "/issues.json", { issue: payload });
        const id = res?.issue?.id;
        if (!id) throw new LawpjError("http_error", "建立後沒有拿到 issue id");
        r.ok = true;
        r.id = id;
        r.url = issueUrl(client.baseUrl, id);
        if (node.children.length) r.children = await walk(node.children, id);
      } catch (e) {
        r.error = e instanceof Error ? e.message : String(e);
        if (node.children.length) r.children = skipped(node.children);
      }
      out.push(r);
    }
    return out;
  }
  const results = await walk(plan.tree, target.parentIssueId);
  const count = (rs: CreateResult[]): [number, number] =>
    rs.reduce<[number, number]>(
      ([ok, fail], r) => {
        const [cOk, cFail] = count(r.children ?? []);
        return [ok + (r.ok ? 1 : 0) + cOk, fail + (r.ok ? 0 : 1) + cFail];
      },
      [0, 0],
    );
  const [ok, fail] = count(results);
  return { results, summary: { ok, fail, total: ok + fail } };
}
