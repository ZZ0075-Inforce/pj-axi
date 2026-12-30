// 依大綱批次建立含父子結構的 issue tree（原 redmine_issue_tree.py 的 create）。
// 流程：validate（純函式）→ resolve（查目標，不寫）→ apply（深度優先建立；失敗續跑，結果不明就停下）。

import { type Client, HELD_BACK, isUnknownOutcome, LawpjError, unknownWriteError } from "./client.ts";
import { isDate } from "./dates.ts";
import { isMilestoneTracker } from "./milestones.ts";
import { currentUser, getIssue, type Issue, issueUrl, listIssues, normalizeIssue } from "./issues.ts";
import { badValue, rejectUnknownKeys, toNumber } from "./plan.ts";
import { isRequirementCode, resolveProject } from "./projects.ts";
import { assignableNames, findPriority, listAssignable, listPriorities, listTrackers, membershipNames } from "./ref.ts";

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
};

const PLAN_KEYS = ["mode", "key", "tracker_id", "tree"];
const NODE_KEYS = ["subject", "estimated_hours", "start_date", "due_date", "description", "assigned_to_id", "priority_id", "children"];

/** 選填欄位的空字串與 `null` 是沒填，不是填錯。 */
const given = (v: unknown) => v !== undefined && v !== null && !(typeof v === "string" && !v.trim());

function validateNode(node: unknown): ValidNode {
  const n = (node ?? {}) as Record<string, unknown>;
  const subject = typeof n.subject === "string" ? n.subject.trim() : "";
  // 先查鍵名：subject 打錯時，指出打錯的字比「缺少 subject」有用
  rejectUnknownKeys(subject ? `「${subject}」` : "有節點", n, NODE_KEYS, "tracker_id" in n ? "；tracker_id 只能寫在 plan 最外層，整批共用" : "");
  // 型別不對不能硬轉：物件會變成 "[object Object]" 建進 LawPJ
  if (given(n.subject) && typeof n.subject !== "string") throw badValue("有節點的 subject", "字串", n.subject);
  if (!subject) throw new LawpjError("invalid_input", "有節點缺少 subject");
  if (n.children !== undefined && n.children !== null && !Array.isArray(n.children)) {
    throw new LawpjError("invalid_input", `「${subject}」的 children 要是陣列`);
  }
  const fields: IssueFields = { subject };
  if (given(n.estimated_hours)) {
    const h = toNumber(n.estimated_hours);
    if (!Number.isFinite(h) || h <= 0) throw badValue(`「${subject}」的 estimated_hours`, "正數", n.estimated_hours);
    fields.estimated_hours = h;
  }
  for (const k of ["start_date", "due_date"] as const) {
    const v = n[k];
    if (!given(v)) continue;
    if (typeof v !== "string" || !isDate(v.trim())) throw badValue(`「${subject}」的 ${k}`, " YYYY-MM-DD", v);
    fields[k] = v.trim();
  }
  if (fields.start_date && fields.due_date && fields.start_date > fields.due_date) {
    throw new LawpjError("invalid_input", `「${subject}」起始日晚於結束日`);
  }
  if (given(n.description)) {
    if (typeof n.description !== "string") throw badValue(`「${subject}」的 description`, "字串", n.description);
    fields.description = n.description.trim();
  }
  for (const k of ["assigned_to_id", "priority_id"] as const) {
    if (!given(n[k])) continue;
    const id = toNumber(n[k]);
    if (!Number.isInteger(id) || id <= 0) throw badValue(`「${subject}」的 ${k}`, "正整數", n[k]);
    fields[k] = id;
  }
  const children = Array.isArray(n.children) ? n.children.map(validateNode) : [];
  return { fields, children };
}

const countNodes = (tree: ValidNode[]): number => tree.reduce((s, n) => s + 1 + countNodes(n.children), 0);

/** 驗證建立用 plan（純函式）。 */
export function validateCreatePlan(plan: unknown): ValidCreatePlan {
  const p = (plan ?? {}) as Record<string, unknown>;
  rejectUnknownKeys("plan ", p, PLAN_KEYS);
  const mode = p.mode;
  if (mode !== "requirement" && mode !== "issue") {
    throw new LawpjError("invalid_input", 'plan.mode 必須是 "requirement"（需求單下建頂層）或 "issue"（某 issue 下建子任務）');
  }
  const key = p.key;
  if (key === undefined || key === null || key === "") throw new LawpjError("invalid_input", "plan.key 缺少（需求單號或 issue 編號）");
  if (mode === "requirement" && !isRequirementCode(String(key)) && !/^\d+$/.test(String(key).trim())) {
    throw new LawpjError("invalid_input", `requirement 模式的 key 要是需求單號 ITX###-### 或純數字 project_id：${String(key)}`);
  }
  if (mode === "issue" && !/^#?\d+$/.test(String(key).trim())) {
    throw new LawpjError("invalid_input", `issue 模式的 key 要是 issue 編號：${String(key)}`);
  }
  if (!Array.isArray(p.tree) || p.tree.length === 0) throw new LawpjError("invalid_input", "plan.tree 為空，沒有要建立的 issue");
  const tree = p.tree.map(validateNode);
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
    key: mode === "issue" ? Number(String(key).replace("#", "")) : String(key).trim().toUpperCase(),
    trackerId,
    tree,
    nodeCount: countNodes(tree),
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
  defaultAssigneeName?: string;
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

/** 檢查 tree 用到的優先級都存在，回 `{ priorityNames }`；沒用到就回 `{}`、不查表。 */
async function resolvePriorityNames(client: Client, tree: ValidNode[]): Promise<Pick<CreateTarget, "priorityNames">> {
  const used = usedPriorities(tree);
  if (used.size === 0) return {};
  const all = await listPriorities(client);
  return { priorityNames: Object.fromEntries([...used].map((id) => [id, findPriority(all, id).name])) };
}

/** 純數字 project_id（沒有需求單號的專案）→ 專案名；查無就丟 not_found。 */
async function getProjectById(client: Client, id: number): Promise<{ id: number; name: string }> {
  try {
    const data = await client.get<{ project?: { id: number; name: string } }>(`/projects/${id}.json`, undefined, { setFilter: false });
    if (data.project) return { id: data.project.id, name: data.project.name };
  } catch (e) {
    if (e instanceof LawpjError && e.code !== "not_found") throw e;
  }
  throw new LawpjError("not_found", `查無專案 ${id}`, { hint: "id 打錯，或你沒有該專案的權限。" });
}

/** 解析目標（查專案／父 issue／追蹤類型），不建立任何東西。 */
export async function resolveCreateTarget(client: Client, plan: ValidCreatePlan): Promise<CreateTarget> {
  const me = await currentUser(client);
  const trackers = await listTrackers(client);
  const priority = await resolvePriorityNames(client, plan.tree);
  const trackerName = (id: number) => {
    const t = trackers.find((x) => x.id === id);
    if (!t) throw new LawpjError("invalid_input", `tracker_id ${id} 不存在；可用：${trackers.map((x) => `${x.id}=${x.name}`).join("、")}`);
    return t.name;
  };
  if (plan.mode === "requirement") {
    const k = String(plan.key);
    const p = /^\d+$/.test(k)
      ? await getProjectById(client, Number(k))
      : await resolveProject(client, k);
    const trackerId = plan.trackerId!;
    return { projectId: p.id, projectName: p.name, trackerId, trackerName: trackerName(trackerId), defaultAssigneeId: me.id, defaultAssigneeName: me.name, ...priority };
  }
  const parent = await getIssue(client, Number(plan.key));
  // 沒指定就沿用父 issue 的追蹤類型——但父是里程碑時，子任務會變成「里程碑」，不是使用者要的
  if (plan.trackerId === undefined && isMilestoneTracker(parent.tracker.name)) {
    throw new LawpjError("invalid_input", `#${parent.id} 是里程碑，底下的子任務要在 plan.tracker_id 指定追蹤類型（否則會沿用成「里程碑」）`, {
      hint: "任務通常是 5；用 pj-axi ref trackers 查",
    });
  }
  const trackerId = plan.trackerId ?? parent.tracker.id;
  return {
    projectId: parent.project.id,
    projectName: parent.project.name,
    trackerId,
    trackerName: plan.trackerId ? trackerName(trackerId) : parent.tracker.name,
    parentIssueId: parent.id,
    parentSubject: parent.subject,
    defaultAssigneeId: me.id,
    defaultAssigneeName: me.name,
    ...priority,
  };
}

/**
 * 目標底下（父單的直接子單；需求單模式是這個專案的頂層）任何狀態的 issue 中，標題和 plan 頂層節點完全相同的。
 * 抓完所有分頁：漏看一張就可能多建一套刪不掉的 issue。查詢失敗照樣丟錯，由呼叫端說明沒有檢查。
 */
export async function findSameSubjectIssues(client: Client, plan: ValidCreatePlan, target: CreateTarget): Promise<Issue[]> {
  const parentId = target.parentIssueId;
  const { issues } = await listIssues(client, {
    ...(parentId ? { parentId } : { projectId: target.projectId }),
    status: "all",
    limit: Number.POSITIVE_INFINITY,
  });
  const subjects = new Set(plan.tree.map((n) => n.fields.subject));
  // project_id 篩選會連子專案的一起回，頂層要在這裡挑
  return issues.filter(
    (i) => i.parentId === parentId && (parentId !== undefined || i.project.id === target.projectId) && subjects.has(i.subject.trim()),
  );
}

const explicitAssignees = (tree: ValidNode[]): { subject: string; id: number }[] =>
  tree.flatMap((n) => [
    ...(n.fields.assigned_to_id === undefined ? [] : [{ subject: n.fields.subject, id: n.fields.assigned_to_id }]),
    ...explicitAssignees(n.children),
  ]);

/** 端點不開放時回 undefined；父單回空清單也當作問不到，退回專案成員。 */
async function assigneeCandidates(client: Client, target: CreateTarget): Promise<Map<number, string> | undefined> {
  if (target.parentIssueId) {
    const assignable = await listAssignable(client, target.parentIssueId);
    if (assignable && assignable.users.length + assignable.groups.length > 0) return assignableNames(assignable);
  }
  try {
    const members = await membershipNames(client, target.projectId);
    return members.size ? members : undefined;
  } catch (e) {
    if (e instanceof LawpjError && ["not_found", "unauthorized", "forbidden"].includes(e.code)) return undefined;
    throw e;
  }
}

/**
 * 檢查 plan 寫明的指派對象能不能指派（不寫任何東西），回 id → 名稱。不能指派就丟 `invalid_input`：
 * 建到一半才被 422 的話，前面建好的 issue 刪不掉。查不到清單時不擋，`checked` 為 false。
 */
export async function resolveAssignees(
  client: Client,
  plan: ValidCreatePlan,
  target: CreateTarget,
): Promise<{ names: Map<number, string>; checked: boolean }> {
  const wanted = explicitAssignees(plan.tree);
  if (wanted.length === 0) return { names: new Map(), checked: true };
  const names = await assigneeCandidates(client, target);
  if (!names) return { names: new Map(), checked: false };
  const bad = wanted.find((w) => !names.has(w.id));
  if (bad) {
    const where = target.parentIssueId ? `--issue ${target.parentIssueId}` : `--project ${target.projectId}`;
    throw new LawpjError("invalid_input", `「${bad.subject}」的 assigned_to_id ${bad.id} 不能被指派（專案「${target.projectName}」），送出會被拒`, {
      hint: `用 pj-axi ref members ${where} 查可指派的人`,
    });
  }
  return { names, checked: true };
}

export type CreateResult = {
  subject: string;
  ok: boolean;
  id?: number;
  url?: string;
  /** 已建立、但回應的值和送出的不同的欄位。有值時 ok 為 false，而 id 照給（issue 已經存在）。 */
  notApplied?: string[];
  error?: string;
  skipped?: boolean;
  children?: CreateResult[];
};

/** POST 回應裡沒照送出值寫入的欄位：伺服器換掉或忽略某欄位時，照樣回建立成功。只比有送出的欄位。 */
function ignoredOnCreate(sent: Record<string, unknown>, raw: Parameters<typeof normalizeIssue>[0], baseUrl: string): string[] {
  const issue = normalizeIssue(raw, baseUrl);
  const got: Record<string, unknown> = {
    tracker_id: issue.tracker.id,
    parent_issue_id: issue.parentId,
    assigned_to_id: issue.assignedTo?.id,
    start_date: issue.startDate,
    due_date: issue.dueDate,
    estimated_hours: issue.estimatedHours,
  };
  return Object.keys(got).filter((k) => {
    if (sent[k] === undefined) return false;
    if (k !== "estimated_hours") return got[k] !== sent[k];
    return !(Math.abs(Number(got[k]) - Number(sent[k])) < 1e-6);
  });
}

function skipped(tree: ValidNode[], reason: string): CreateResult[] {
  return tree.map((n) => ({
    subject: n.fields.subject,
    ok: false,
    skipped: true,
    error: reason,
    children: n.children.length ? skipped(n.children, reason) : undefined,
  }));
}

/** 逐筆寫入的進度回呼；沒送出的節點不會呼叫。 */
export type CreateProgress = {
  onSend?(subject: string, parentId: number | undefined): void;
  onResult?(result: CreateResult): void;
};

/** 深度優先建立、自動串 parent_issue_id；單筆失敗續跑，父失敗則子標 skipped；結果不明就停下。 */
export async function applyCreatePlan(
  client: Client,
  plan: ValidCreatePlan,
  target: CreateTarget,
  progress: CreateProgress = {},
): Promise<{ results: CreateResult[]; summary: { ok: number; fail: number; total: number } }> {
  let held = false;
  async function walk(nodes: ValidNode[], parentId: number | undefined): Promise<CreateResult[]> {
    const out: CreateResult[] = [];
    for (const node of nodes) {
      if (held) {
        out.push(...skipped([node], HELD_BACK));
        continue;
      }
      const payload: Record<string, unknown> = {
        ...node.fields,
        project_id: target.projectId,
        tracker_id: target.trackerId,
        assigned_to_id: node.fields.assigned_to_id ?? target.defaultAssigneeId,
      };
      if (parentId) payload.parent_issue_id = parentId;
      const r: CreateResult = { subject: node.fields.subject, ok: false };
      progress.onSend?.(node.fields.subject, parentId);
      try {
        const res = await client.send<{ issue?: Parameters<typeof normalizeIssue>[0] }>("POST", "/issues.json", { issue: payload });
        const issue = res?.issue;
        const id = issue?.id;
        if (!issue || !id) throw unknownWriteError("POST", "/issues.json", "建立後沒有拿到 issue id");
        r.id = id;
        r.url = issueUrl(client.baseUrl, id);
        const notApplied = ignoredOnCreate(payload, issue, client.baseUrl);
        if (notApplied.length) {
          r.notApplied = notApplied;
          r.error = `已建立 #${id}，但伺服器回應的 ${notApplied.join(", ")} 和送出的不同；不要重建`;
        } else r.ok = true;
      } catch (e) {
        r.error = e instanceof Error ? e.message : String(e);
        held = isUnknownOutcome(r.error);
        if (node.children.length) r.children = skipped(node.children, held ? "父節點結果不明，略過" : "父節點建立失敗，略過");
      }
      progress.onResult?.(r);
      // 子樹在回報父節點之後才送，進度的順序才和實際寫入一致
      // 有 id 就代表父 issue 存在（含 notApplied），子節點照建
      if (r.id && node.children.length) r.children = await walk(node.children, r.id);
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
