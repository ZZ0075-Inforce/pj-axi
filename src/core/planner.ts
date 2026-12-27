// 兩週排程的純函式：套用格子編輯、起訖貼齊、算出差異。

import type { GanttIssue } from "./gantt.ts";
import { roundHours } from "./dates.ts";

export type CellEdit = { issueId: number; date: string; hours: number };

export type AllocationChange = { issueId: number; date: string; before: number; after: number };
export type DateChange = {
  issueId: number;
  startBefore?: string;
  startAfter?: string;
  dueBefore?: string;
  dueAfter?: string;
};

export type PlanDiff = { allocations: AllocationChange[]; dates: DateChange[] };

/**
 * 算出儲存要送的差異。
 * - 只有真的改變的格子才算一筆分配變更（寫入時一律標為手動調整分配）。
 * - **起訖兩端都貼齊「窗內」第一個／最後一個有排時數的日子**，不看已登工時、不分是否已開工
 *   （使用者 2026-09-23：「已開工的 issue 別管他哪天記錄工時，我會依照兩周工時重新調整他的起迄時間」）。
 * - 只對「這次有編輯」的 issue 貼齊；編輯後窗內一格都沒排的 issue 不動起訖（沒有東西可貼）。
 */
export function planDiff(issues: GanttIssue[], edits: CellEdit[], window: string[]): PlanDiff {
  const inWindow = new Set(window);
  const byId = new Map(issues.map((i) => [i.id, i]));
  const editsBy = new Map<number, Map<string, number>>();
  for (const e of edits) {
    if (!inWindow.has(e.date)) continue;
    if (!editsBy.has(e.issueId)) editsBy.set(e.issueId, new Map());
    editsBy.get(e.issueId)!.set(e.date, roundHours(Math.max(0, e.hours)));
  }

  const allocations: AllocationChange[] = [];
  const dates: DateChange[] = [];
  for (const [issueId, cells] of editsBy) {
    const issue = byId.get(issueId);
    const current = (d: string) => issue?.resources[d]?.hours ?? 0;
    for (const [date, after] of cells) {
      const before = current(date);
      if (before !== after) allocations.push({ issueId, date, before, after });
    }
    const scheduled = window.filter((d) => (cells.has(d) ? cells.get(d)! : current(d)) > 0);
    if (scheduled.length === 0) continue;
    const startAfter = scheduled[0]!;
    const dueAfter = scheduled[scheduled.length - 1]!;
    const change: DateChange = { issueId };
    if (issue?.startDate !== startAfter) {
      change.startBefore = issue?.startDate;
      change.startAfter = startAfter;
    }
    if (issue?.dueDate !== dueAfter) {
      change.dueBefore = issue?.dueDate;
      change.dueAfter = dueAfter;
    }
    if (change.startAfter || change.dueAfter) dates.push(change);
  }
  allocations.sort((a, b) => a.issueId - b.issueId || a.date.localeCompare(b.date));
  dates.sort((a, b) => a.issueId - b.issueId);
  return { allocations, dates };
}

export type AllocationWriteRow = { issueId: number; userId: number; date: string; hours: number; custom: boolean };

/**
 * 產生要送給 `bulk_update_or_create` 的完整分配。
 *
 * 伺服器對每張有送到的 issue 是**整包取代**（2026-09-23 在 #214808 實測：只送改過的兩天，
 * 原本自動攤在第三天的 1.5h 就被刪掉）——所以甘特頁每次都送該 issue 的整包分配。
 * 這裡照做：有編輯的 issue 送出窗內每個有值的日子；改過的格子標手動調整分配，
 * 沒改的沿用原值與原旗標；改成 0 的格子也送（標手動，表示「這天刻意不排」）。
 * 窗外的舊分配不送——起訖已貼齊到窗內，它們本來就會落在起訖之外；會少掉哪些由 `unsentAllocations` 列出。
 */
export function allocationWrites(
  issues: GanttIssue[],
  edits: CellEdit[],
  window: string[],
  userId: number,
): AllocationWriteRow[] {
  const inWindow = new Set(window);
  const byId = new Map(issues.map((i) => [i.id, i]));
  const editsBy = new Map<number, Map<string, number>>();
  for (const e of edits) {
    if (!inWindow.has(e.date)) continue;
    if (!editsBy.has(e.issueId)) editsBy.set(e.issueId, new Map());
    editsBy.get(e.issueId)!.set(e.date, roundHours(Math.max(0, e.hours)));
  }
  const out: AllocationWriteRow[] = [];
  for (const [issueId, cells] of editsBy) {
    const issue = byId.get(issueId);
    for (const date of window) {
      if (cells.has(date)) {
        out.push({ issueId, userId, date, hours: cells.get(date)!, custom: true });
        continue;
      }
      const cur = issue?.resources[date];
      if (cur && cur.hours > 0) out.push({ issueId, userId, date, hours: cur.hours, custom: cur.custom });
    }
  }
  return out;
}

/**
 * `allocationWrites` 不會送出、但 `issues` 裡有排時數的日子（窗外與週末）。
 * `issues` 的分配只涵蓋讀取時給的日期區間，要列得全就得用涵蓋整張 issue 的區間讀。
 * `zeroOnly`：這張送出的全是 0——整包取代只實測過送非 0 的分配，這種情況會不會移除沒驗過。
 */
export function unsentAllocations(
  issues: GanttIssue[],
  edits: CellEdit[],
  window: string[],
): { issueId: number; date: string; hours: number; zeroOnly: boolean }[] {
  const writes = allocationWrites(issues, edits, window, 0);
  const sent = new Set(writes.map((w) => `${w.issueId}|${w.date}`));
  const edited = new Set(writes.map((w) => w.issueId));
  const nonZero = new Set(writes.filter((w) => w.hours > 0).map((w) => w.issueId));
  return issues
    .filter((i) => edited.has(i.id))
    .flatMap((i) =>
      Object.entries(i.resources)
        .filter(([date, a]) => a.hours > 0 && !sent.has(`${i.id}|${date}`))
        .map(([date, a]) => ({ issueId: i.id, date, hours: a.hours, zeroOnly: !nonZero.has(i.id) })),
    )
    .sort((a, b) => a.issueId - b.issueId || a.date.localeCompare(b.date));
}

/**
 * 這次寫回會排到時數（> 0）、但**沒填預估工時**的 issue（依 id 排序）。
 *
 * Easy Gantt 不讓沒預估的 issue 有分配：整包回 422，每筆的 reason 是「預估的小時數無效」
 * （2026-11-27 #219713 實測）。所以寫回前先擋。
 * 只看「有沒有填」，不檢查排的總時數有沒有超過預估——那條規則沒實測過，不猜。
 */
export function issuesMissingEstimate(issues: GanttIssue[], edits: CellEdit[], window: string[]): GanttIssue[] {
  const byId = new Map(issues.map((i) => [i.id, i]));
  const ids = new Set(allocationWrites(issues, edits, window, 0).filter((w) => w.hours > 0).map((w) => w.issueId));
  return [...ids]
    .map((id) => byId.get(id))
    .filter((i): i is GanttIssue => i !== undefined && !(i.estimatedHours !== undefined && i.estimatedHours > 0))
    .sort((a, b) => a.id - b.id);
}

/** 給畫面與錯誤訊息用：「#219713 標題、#… 沒填預估工時…」。 */
export function missingEstimateMessage(missing: GanttIssue[]): string {
  const list = missing.map((i) => `#${i.id} ${i.name}`).join("、");
  return `${list} 沒填預估工時，LawPJ 不讓沒預估的單排時數。請先到 LawPJ 填預估工時（至少涵蓋要排的時數），再重新整理後寫回`;
}

/** 每天的合計（含編輯），給容量檢查用。 */
export function dailyTotals(issues: GanttIssue[], edits: CellEdit[], window: string[]): Record<string, number> {
  const edited = new Map<string, number>();
  for (const e of edits) edited.set(`${e.issueId}|${e.date}`, e.hours);
  const totals: Record<string, number> = {};
  for (const d of window) {
    let sum = 0;
    for (const i of issues) sum += edited.get(`${i.id}|${d}`) ?? i.resources[d]?.hours ?? 0;
    for (const e of edits) if (e.date === d && !issues.some((i) => i.id === e.issueId)) sum += e.hours;
    totals[d] = roundHours(sum);
  }
  return totals;
}
