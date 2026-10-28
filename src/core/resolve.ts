// 批次「已解決」：需求單做完時，把指派給我的未結案工項一次改成「已解決」（不用在 LawPJ 網頁一張張關）。
//
// - 候選＝這張需求單裡指派給我的未結案 issue；**里程碑不動**（追蹤類型「里程碑」，留給 PM）。
// - 每張先問 `listAllowedStatuses`：workflow 不允許轉「已解決」的標成 blocked、不送——送了會被**靜默忽略**
//   （update.ts 檔頭的實測）。和 `previewUpdates` 不同：它遇到第一張不允許就丟例外，批次要逐張標記、其餘照送。
// - **臭蟲預設不送**：團隊慣例是修完改「已修正」並轉回開立人（skill mode-update.md），不是已解決；要送得明確選入。
// - 子單先送、父單後送（`orderChildrenFirst`）：Redmine 對「還有未結案子單」的父單可能不給關。
//   父單底下有**不是我的**未結案子單時只提醒、不擋——允許清單才是準的，讀回比對兜底。
// - 送出走 `applyUpdates`（逐筆 PUT＋讀回比對，沒生效的列 notApplied）。

import { type Client, LawpjError } from "./client.ts";
import { type Issue, listIssues, type Named } from "./issues.ts";
import { isMilestoneTracker } from "./milestones.ts";
import { listAllowedStatuses, listStatuses, type Status } from "./ref.ts";
import { applyUpdates, type UpdateResult } from "./update.ts";

export const RESOLVED_STATUS_NAME = "已解決";

/** 指派給我的未結案上限（一張需求單的工項不會到這麼多，只防萬一）。 */
const MINE_LIMIT = 500;
/** 整張需求單（含別人的）未結案上限：只拿來找「不是我的未結案子單」。 */
const PROJECT_OPEN_LIMIT = 1000;

export type ResolveCandidate = {
  issue: Issue;
  /** 不能改成已解決的原因（workflow 不允許）。有值就不送。 */
  blocked?: string;
  /** 預設不選的原因（臭蟲）。要送得明確選入。 */
  optIn?: string;
  /** 不擋、但送之前該知道的事。 */
  warnings: string[];
};

export type ResolveSkipped = { id: number; subject: string; reason: string };

export type ResolvePreview = {
  status: Status;
  /** 已排成子單在前、父單在後（送出的順序）。 */
  candidates: ResolveCandidate[];
  /** 不列為候選的（里程碑）。 */
  skipped: ResolveSkipped[];
};

/** 「已解決」狀態（名稱 trim 後比對；LawPJ 有些狀態名尾端帶空白）。查不到就丟——別猜 id。 */
export function findResolvedStatus(all: Status[]): Status {
  const s = all.find((x) => x.name.trim() === RESOLVED_STATUS_NAME);
  if (!s) {
    throw new LawpjError("not_found", `LawPJ 沒有「${RESOLVED_STATUS_NAME}」這個狀態`, {
      hint: `現有：${all.map((x) => `${x.name.trim()}(${x.id})`).join("、")}`,
    });
  }
  return s;
}

/**
 * 子單排在父單前面（純函式）：只看這批裡的父子關係，其餘維持原順序。
 * 父單不在這批的視為根；父子成環（不該發生）時照原順序收尾、不漏不重。
 */
export function orderChildrenFirst<T extends { id: number; parentId?: number }>(items: T[]): T[] {
  const byId = new Map(items.map((i) => [i.id, i]));
  const children = new Map<number, T[]>();
  for (const i of items) {
    if (i.parentId !== undefined && byId.has(i.parentId) && i.parentId !== i.id) {
      children.set(i.parentId, [...(children.get(i.parentId) ?? []), i]);
    }
  }
  const out: T[] = [];
  const seen = new Set<number>();
  const visit = (i: T) => {
    if (seen.has(i.id)) return;
    seen.add(i.id);
    for (const c of children.get(i.id) ?? []) visit(c);
    out.push(i);
  };
  for (const i of items) {
    if (i.parentId === undefined || !byId.has(i.parentId)) visit(i);
  }
  for (const i of items) visit(i);
  return out;
}

/**
 * 分類候選（純函式）。`mine`＝這張需求單裡指派給我的未結案；`projectOpen`＝同一張需求單所有人的未結案
 * （找父單底下不是我的子單）；`allowed`＝每張的允許狀態（`undefined`／空陣列＝不知道，不擋）。
 */
export function classifyResolve(input: {
  mine: Issue[];
  projectOpen: Issue[];
  allowed: ReadonlyMap<number, Named[] | undefined>;
  status: Status;
}): { candidates: ResolveCandidate[]; skipped: ResolveSkipped[] } {
  const skipped: ResolveSkipped[] = [];
  const pool: Issue[] = [];
  for (const i of input.mine) {
    if (isMilestoneTracker(i.tracker.name)) skipped.push({ id: i.id, subject: i.subject, reason: "里程碑（留給 PM）" });
    else pool.push(i);
  }
  const ids = new Set(pool.map((i) => i.id));
  const othersOpenChildren = new Map<number, number>();
  for (const o of input.projectOpen) {
    if (o.parentId === undefined || ids.has(o.id) || !ids.has(o.parentId)) continue;
    othersOpenChildren.set(o.parentId, (othersOpenChildren.get(o.parentId) ?? 0) + 1);
  }
  const candidates = orderChildrenFirst(pool).map((issue): ResolveCandidate => {
    const c: ResolveCandidate = { issue, warnings: [] };
    const allowed = input.allowed.get(issue.id);
    if (allowed && allowed.length > 0 && !allowed.some((a) => a.id === input.status.id)) {
      c.blocked = `workflow 不允許從「${issue.status.name.trim()}」轉到「${input.status.name.trim()}」（可轉：${allowed.map((a) => a.name.trim()).join("、")}）`;
    }
    if (issue.tracker.name.trim() === "臭蟲") c.optIn = "臭蟲：慣例是改「已修正」並轉回開立人，確定要直接已解決才選";
    const n = othersOpenChildren.get(issue.id);
    if (n) c.warnings.push(`底下還有 ${n} 張不是你的未結案子單，可能關不掉`);
    return c;
  });
  return { candidates, skipped };
}

/** 這張需求單裡我的未結案 → 分類好的候選（不發任何寫入）。只算這個專案本身的 issue，子專案的不算。 */
export async function previewResolve(client: Client, projectId: number): Promise<ResolvePreview> {
  const status = findResolvedStatus(await listStatuses(client));
  const inProject = (i: Issue) => i.project.id === projectId;
  const mine = (await listIssues(client, { projectId, assignedTo: "me", status: "open", limit: MINE_LIMIT })).issues.filter(inProject);
  if (mine.length === 0) return { status, candidates: [], skipped: [] };
  const projectOpen = (await listIssues(client, { projectId, status: "open", limit: PROJECT_OPEN_LIMIT })).issues.filter(inProject);
  const allowed = new Map<number, Named[] | undefined>();
  for (const i of mine) {
    if (!isMilestoneTracker(i.tracker.name)) allowed.set(i.id, await listAllowedStatuses(client, i.id));
  }
  return { status, ...classifyResolve({ mine, projectOpen, allowed, status }) };
}

/**
 * 把選定的 issue 改成已解決：先排成子單在前，再交給 `applyUpdates`（逐筆 PUT＋讀回，單筆失敗續跑）。
 * `notes` 選填——討論收不回，只有使用者明確要求才帶。
 */
export async function applyResolve(
  client: Client,
  issues: { id: number; parentId?: number }[],
  statusId: number,
  opts: { notes?: string } = {},
): Promise<{ results: UpdateResult[]; summary: { ok: number; fail: number; total: number } }> {
  if (issues.length === 0) throw new LawpjError("invalid_input", "沒有選任何 issue");
  const notes = opts.notes?.trim();
  return applyUpdates(
    client,
    orderChildrenFirst(issues).map((i) => ({ key: i.id, fields: { status_id: statusId, ...(notes ? { notes } : {}) } })),
  );
}
