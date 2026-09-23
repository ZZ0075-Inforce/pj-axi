// 甘特資源（easy_gantt_resources）：讀每張 issue 的逐日分配、寫回手動調整分配。
//
// 端點由 LawPJ 甘特頁的 `ysy.settings.paths` 與 `easy_gantt_global_resources.js` 反查而來
// （2026-09-23）：讀 `globalResourceUrl`、寫 `updateResourceUrl`。

import { type Client, LawpjError } from "./client.ts";
import { isDate } from "./dates.ts";

export type Allocation = { hours: number; custom: boolean };

export type GanttIssue = {
  id: number;
  name: string;
  projectId: number;
  parentIssueId?: number;
  assignedToId?: number;
  estimatedHours?: number;
  spentHours: number;
  startDate?: string;
  dueDate?: string;
  closed: boolean;
  /** 日期 → 分配。 */
  resources: Record<string, Allocation>;
};

export type GanttProject = { id: number; name: string };

type RawGanttIssue = {
  id: number;
  name: string;
  project_id: number;
  parent_issue_id?: number | null;
  assigned_to_id?: number | null;
  estimated_hours?: number | string | null;
  spent?: number | string | null;
  start_date?: string | null;
  due_date?: string | null;
  closed?: boolean;
  resources?: Record<string, { hours: string | number; custom?: boolean }> | unknown[];
};

const num = (v: unknown): number | undefined => {
  if (v === null || v === undefined || v === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};

export function normalizeGanttIssue(r: RawGanttIssue): GanttIssue {
  const resources: Record<string, Allocation> = {};
  if (r.resources && !Array.isArray(r.resources)) {
    for (const [date, a] of Object.entries(r.resources)) {
      resources[date] = { hours: num(a.hours) ?? 0, custom: Boolean(a.custom) };
    }
  }
  return {
    id: r.id,
    name: r.name,
    projectId: r.project_id,
    parentIssueId: r.parent_issue_id ?? undefined,
    assignedToId: r.assigned_to_id ?? undefined,
    estimatedHours: num(r.estimated_hours),
    spentHours: num(r.spent) ?? 0,
    startDate: r.start_date ?? undefined,
    dueDate: r.due_date ?? undefined,
    closed: Boolean(r.closed),
    resources,
  };
}

export async function getGantt(
  client: Client,
  opts: { assigneeId: number; from: string; to: string },
): Promise<{ issues: GanttIssue[]; projects: GanttProject[] }> {
  if (!isDate(opts.from) || !isDate(opts.to)) throw new LawpjError("invalid_input", "from／to 要 YYYY-MM-DD");
  type Raw = { easy_resource_data?: { issues?: RawGanttIssue[]; projects?: { id: number; name: string }[] } };
  const data = await client.get<Raw>("/easy_gantt_resources/data.json", {
    assigned_to_id: opts.assigneeId,
    resources_start_date: opts.from,
    resources_end_date: opts.to,
  });
  const d = data.easy_resource_data ?? {};
  return {
    issues: (d.issues ?? []).map(normalizeGanttIssue),
    projects: (d.projects ?? []).map((p) => ({ id: p.id, name: p.name })),
  };
}

export type AllocationWrite = { issueId: number; userId: number; date: string; hours: number; custom: boolean };

/** 寫回逐日分配（甘特頁「儲存」送的同一個請求）。 */
export async function setAllocations(client: Client, writes: AllocationWrite[]): Promise<void> {
  if (writes.length === 0) return;
  for (const w of writes) {
    if (!isDate(w.date)) throw new LawpjError("invalid_input", `日期要 YYYY-MM-DD：${w.date}`);
    if (!(w.hours >= 0) || w.hours > 24) throw new LawpjError("invalid_input", `時數要介於 0～24：${w.hours}`);
  }
  await client.send("PUT", "/easy_gantt_resources/bulk_update_or_create.json", {
    // 欄位是 issue_id（不是 id）：送錯鍵名伺服器會靜默忽略、回 200（2026-09-23 實測踩過）
    resources: writes.map((w) => ({ issue_id: w.issueId, user_id: w.userId, hours: w.hours, date: w.date, custom: w.custom })),
    allocators: [],
  });
}
