// 批次修改：需求單做完（或要交回）時，把指派給我的未結案工項一次改狀態／換指派（不用在 LawPJ 網頁一張張改）。
// CLI 的 `issue resolve` 是其中一個預設：狀態固定「已解決」、不換指派。
//
// - 候選＝這張需求單裡指派給我的未結案 issue；**里程碑不動**（追蹤類型「里程碑」，留給 PM）。
//   指派對象用自己的 user id 再核對一次：伺服器的 `assigned_to_id=me` 可能連所屬群組的單也回
//   （Redmine 原生行為，這台沒確認過），不是本人的列在略過。
// - 讀取與分類分開：`loadBatch` 一次抓齊（每張的允許狀態、可指派名單），`classifyBatch` 是純函式，
//   使用者換目標（狀態／指派）只重算、不重抓。
// - 每張先問 `listAllowedStatuses`：workflow 不允許轉到目標狀態的標成 blocked、不送——送了會被**靜默忽略**
//   （update.ts 檔頭的實測）。和 `previewUpdates` 不同：它遇到第一張不允許就丟例外，批次要逐張標記、其餘照送。
// - 目標是**已關閉類**狀態時：臭蟲預設不送（團隊慣例是修完改「已修正」並轉回開立人，skill mode-update.md），
//   父單底下有**不是我的**未結案子單只提醒、不擋。改成「已修正＋開立人」時臭蟲正是要送的，不設門檻。
// - 可指派名單只問第一張的（同一張需求單的成員相同）；個別 issue 不收時 PUT 會 422，`applyUpdates` 逐筆回報兜底。
//   指派給「開立人」逐張取各自的 author，不比對名單——Redmine 一律讓開立人可被指派。
// - 子單先送、父單後送（`orderChildrenFirst`）：Redmine 對「還有未結案子單」的父單可能不給關。
// - 送出走 `applyUpdates`（逐筆 PUT＋讀回比對，沒生效的列 notApplied）。

import { type Client, LawpjError } from "./client.ts";
import { currentUser, type Issue, listIssues, type Named } from "./issues.ts";
import { CONCURRENCY, mapLimit } from "./map-limit.ts";
import { isMilestoneTracker } from "./milestones.ts";
import { type Assignable, listAllowedStatuses, listAssignable, listStatuses, type Status } from "./ref.ts";
import { applyUpdates, type UpdateFields, type UpdateProgress, type UpdateResult } from "./update.ts";

export const RESOLVED_STATUS_NAME = "已解決";

/** 指派給我的未結案上限（一張需求單的工項不會到這麼多，只防萬一）。 */
const MINE_LIMIT = 500;
/** 整張需求單（含別人的）未結案上限：只拿來找「不是我的未結案子單」。 */
const PROJECT_OPEN_LIMIT = 1000;

/** 換指派的目標：指定一個人（或群組），或各自的開立人。 */
export type BatchAssignee = { kind: "user"; id: number; name: string } | { kind: "author" };

/** 要改成什麼；兩個都沒給＝沒有要改的。 */
export type BatchTarget = { status?: Status; assignee?: BatchAssignee };

/** 批次只改狀態與指派兩欄。 */
export type BatchFields = Pick<UpdateFields, "status_id" | "assigned_to_id">;

export type ResolveCandidate = {
  issue: Issue;
  /** 這張要送的欄位（和現況相同的欄位不送）；blocked 時是空的。 */
  fields: BatchFields;
  /** 不能送的原因（workflow 不允許、沒有要改的、讀不到開立人）。有值就不送。 */
  blocked?: string;
  /** 預設不選的原因（關閉臭蟲）。要送得明確選入。 */
  optIn?: string;
  /** 不擋、但送之前該知道的事。 */
  warnings: string[];
};

export type ResolveSkipped = { id: number; subject: string; reason: string };

/** `loadBatch` 抓齊的資料：之後換目標只交給 `classifyBatch` 重算。 */
export type BatchLoaded = {
  statuses: Status[];
  /** 非里程碑的候選，已排成子單在前（送出的順序）。 */
  issues: Issue[];
  /** 不列為候選的（里程碑、指派對象不是本人）。 */
  skipped: ResolveSkipped[];
  /** 每張的允許狀態；`undefined`／空陣列＝不知道，不擋。 */
  allowed: ReadonlyMap<number, Named[] | undefined>;
  /** 父單 id → 底下不是我的未結案子單張數。 */
  othersOpenChildren: ReadonlyMap<number, number>;
  /** 可指派名單（第一張的）；查不到或沒問就沒有。 */
  assignable?: Assignable;
};

export type ResolvePreview = {
  status: Status;
  /** 已排成子單在前、父單在後（送出的順序）。 */
  candidates: ResolveCandidate[];
  /** 不列為候選的（里程碑、指派對象不是本人）。 */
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
 * 我的未結案 → 候選與略過（純函式）。`projectOpen`＝同一張需求單所有人的未結案，用來數父單底下不是我的子單。
 */
export function splitBatch(mine: Issue[], projectOpen: Issue[]): Pick<BatchLoaded, "issues" | "skipped" | "othersOpenChildren"> {
  const skipped: ResolveSkipped[] = [];
  const pool: Issue[] = [];
  for (const i of mine) {
    if (isMilestoneTracker(i.tracker.name)) skipped.push({ id: i.id, subject: i.subject, reason: "里程碑（留給 PM）" });
    else pool.push(i);
  }
  const ids = new Set(pool.map((i) => i.id));
  const othersOpenChildren = new Map<number, number>();
  for (const o of projectOpen) {
    if (o.parentId === undefined || ids.has(o.id) || !ids.has(o.parentId)) continue;
    othersOpenChildren.set(o.parentId, (othersOpenChildren.get(o.parentId) ?? 0) + 1);
  }
  return { issues: orderChildrenFirst(pool), skipped, othersOpenChildren };
}

/**
 * 依目標分類每張候選（純函式）：算出要送的欄位，標記不能送的（blocked）、要明確選入的（optIn）與提醒。
 * 狀態不允許時整張擋下、連指派也不送——只送一半比沒送更難察覺。
 */
export function classifyBatch(
  loaded: Pick<BatchLoaded, "issues" | "allowed" | "othersOpenChildren">,
  target: BatchTarget,
): ResolveCandidate[] {
  const { status, assignee } = target;
  const closing = status?.isClosed === true;
  return loaded.issues.map((issue): ResolveCandidate => {
    const c: ResolveCandidate = { issue, fields: {}, warnings: [] };
    if (status && status.id !== issue.status.id) {
      const allowed = loaded.allowed.get(issue.id);
      if (allowed && allowed.length > 0 && !allowed.some((a) => a.id === status.id)) {
        c.blocked = `workflow 不允許從「${issue.status.name.trim()}」轉到「${status.name.trim()}」（可轉：${allowed.map((a) => a.name.trim()).join("、")}）`;
      } else {
        c.fields.status_id = status.id;
      }
    }
    if (assignee) {
      const to = assignee.kind === "user" ? assignee : issue.author;
      if (!to) c.blocked ??= "讀不到開立人，不能轉回";
      else if (to.id !== issue.assignedTo?.id) c.fields.assigned_to_id = to.id;
    }
    if (!c.blocked && c.fields.status_id === undefined && c.fields.assigned_to_id === undefined) {
      c.blocked = status || assignee ? "狀態與指派都和現在一樣，沒有要改的" : "還沒選要改什麼";
    }
    if (c.blocked) c.fields = {};
    if (closing && issue.tracker.name.trim() === "臭蟲") {
      c.optIn = `臭蟲：慣例是改「已修正」並轉回開立人，確定要直接${status.name.trim()}才選`;
    }
    const n = closing ? loaded.othersOpenChildren.get(issue.id) : undefined;
    if (n) c.warnings.push(`底下還有 ${n} 張不是你的未結案子單，可能關不掉`);
    return c;
  });
}

/** 目標狀態的選項（純函式）：至少一張允許轉去的狀態，依全域順序；允許清單全都不知道就給全部。 */
export function batchStatusOptions(loaded: Pick<BatchLoaded, "statuses" | "issues" | "allowed">): Status[] {
  const ids = new Set<number>();
  for (const i of loaded.issues) {
    for (const a of loaded.allowed.get(i.id) ?? []) ids.add(a.id);
  }
  return ids.size > 0 ? loaded.statuses.filter((s) => ids.has(s.id)) : loaded.statuses;
}

/**
 * 分類候選（`issue resolve` 用，純函式）：`classifyBatch` 的「改成某狀態、不換指派」版。
 * `allowed`＝每張的允許狀態（`undefined`／空陣列＝不知道，不擋）。
 */
export function classifyResolve(input: {
  mine: Issue[];
  projectOpen: Issue[];
  allowed: ReadonlyMap<number, Named[] | undefined>;
  status: Status;
}): { candidates: ResolveCandidate[]; skipped: ResolveSkipped[] } {
  const split = splitBatch(input.mine, input.projectOpen);
  return { candidates: classifyBatch({ ...split, allowed: input.allowed }, { status: input.status }), skipped: split.skipped };
}

/**
 * 這張需求單裡我的未結案、每張的允許狀態、可指派名單（不發任何寫入）。只算這個專案本身的 issue，子專案的不算。
 * `assignable: false` 不問可指派名單（只改狀態時省一次呼叫）。
 */
export async function loadBatch(client: Client, projectId: number, opts: { assignable?: boolean } = {}): Promise<BatchLoaded> {
  const statuses = await listStatuses(client);
  const inProject = (i: Issue) => i.project.id === projectId;
  const listed = (await listIssues(client, { projectId, assignedTo: "me", status: "open", limit: MINE_LIMIT })).issues.filter(inProject);
  const me = listed.length > 0 ? (await currentUser(client)).id : undefined;
  const mine: Issue[] = [];
  const notMine: ResolveSkipped[] = [];
  for (const i of listed) {
    if (i.assignedTo?.id === me) mine.push(i);
    else notMine.push({ id: i.id, subject: i.subject, reason: i.assignedTo ? `指派給「${i.assignedTo.name}」，不是你本人` : "讀不到指派對象" });
  }
  if (mine.length === 0) return { statuses, issues: [], skipped: notMine, allowed: new Map(), othersOpenChildren: new Map() };
  const projectOpen = (await listIssues(client, { projectId, status: "open", limit: PROJECT_OPEN_LIMIT })).issues.filter(inProject);
  const split = splitBatch(mine, projectOpen);
  const allowed = new Map(
    await mapLimit(split.issues, CONCURRENCY, async (i) => [i.id, await listAllowedStatuses(client, i.id)] as const),
  );
  const first = split.issues[0];
  const assignable = opts.assignable !== false && first ? await listAssignable(client, first.id) : undefined;
  return { statuses, ...split, skipped: [...split.skipped, ...notMine], allowed, ...(assignable ? { assignable } : {}) };
}

/** 這張需求單裡我的未結案 → 改成「已解決」的候選（不發任何寫入）。 */
export async function previewResolve(client: Client, projectId: number): Promise<ResolvePreview> {
  const loaded = await loadBatch(client, projectId, { assignable: false });
  const status = findResolvedStatus(loaded.statuses);
  return { status, candidates: classifyBatch(loaded, { status }), skipped: loaded.skipped };
}

/**
 * 送出批次修改：先排成子單在前，再交給 `applyUpdates`（逐筆 PUT＋讀回，單筆失敗續跑，結果不明就停下）。
 * `notes` 選填——討論收不回，只有使用者明確要求才帶。
 */
export async function applyBatch(
  client: Client,
  rows: { id: number; parentId?: number; fields: BatchFields }[],
  opts: { notes?: string } & UpdateProgress = {},
): Promise<{ results: UpdateResult[]; summary: { ok: number; fail: number; total: number } }> {
  if (rows.length === 0) throw new LawpjError("invalid_input", "沒有選任何 issue");
  const empty = rows.find((r) => r.fields.status_id === undefined && r.fields.assigned_to_id === undefined);
  if (empty) throw new LawpjError("invalid_input", `#${empty.id} 沒有要改的欄位`);
  const notes = opts.notes?.trim();
  return applyUpdates(
    client,
    orderChildrenFirst(rows).map((r) => ({ key: r.id, fields: { ...r.fields, ...(notes ? { notes } : {}) } })),
    opts,
  );
}

/** 把選定的 issue 改成某個狀態（`issue resolve` 用）：`applyBatch` 的只改狀態版。 */
export async function applyResolve(
  client: Client,
  issues: { id: number; parentId?: number }[],
  statusId: number,
  opts: { notes?: string } & UpdateProgress = {},
): Promise<{ results: UpdateResult[]; summary: { ok: number; fail: number; total: number } }> {
  return applyBatch(client, issues.map((i) => ({ id: i.id, parentId: i.parentId, fields: { status_id: statusId } })), opts);
}
