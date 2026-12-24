// 甘特資源（easy_gantt_resources）：讀每張 issue 的逐日分配、寫回手動調整分配。
//
// 端點由 LawPJ 甘特頁的 `ysy.settings.paths` 與 `easy_gantt_global_resources.js` 反查而來
// （2026-09-23）：讀 `globalResourceUrl`、寫 `updateResourceUrl`。

import { type Client, LawpjError, UNVERIFIED_WRITE } from "./client.ts";
import { isDate } from "./dates.ts";
import { getIssue } from "./issues.ts";
import {
  allocationWrites,
  type CellEdit,
  issuesMissingEstimate,
  missingEstimateMessage,
  type PlanDiff,
  planDiff,
} from "./planner.ts";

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

export type DateResult = { issueId: number; ok: boolean; error?: string };

export type ApplyPlanResult = {
  diff: PlanDiff;
  /** 每張要改起訖的 issue 一筆，順序同 `diff.dates`。 */
  dateResults: DateResult[];
  /** 起訖改失敗、讀回不符或沒核對到，所以分配也沒寫的 issue。 */
  skippedIssueIds: number[];
  /** 實際送出的分配筆數（整包取代，含沒改的原值）。 */
  allocationsWritten: number;
};

/**
 * 把兩週排程的編輯寫回 LawPJ：`planDiff` → 逐張改起訖 → `setAllocations(allocationWrites(...))`。
 * 先改起訖再寫分配：分配落在舊起訖之外可能被系統重攤或擋下，所以**起訖改失敗的那張不寫分配**，其他張照寫。
 * 起訖 PUT 回成功後讀回核對——伺服器可能照樣回成功而不改；讀回不符或讀不到，一樣算失敗。
 * 沒有任何變更時不打 API。`edits` 的 issue 必須都在 `issues`（通常是 `getGantt` 的結果）裡，否則丟 `invalid_input`。
 * 要排時數的 issue 沒填預估工時也丟 `invalid_input`、不打任何 API（見 `issuesMissingEstimate`）。
 * 分配那一個請求失敗時照常丟錯（起訖可能已改，重讀 `getGantt` 看現況）。
 */
export async function applyPlan(
  client: Client,
  input: { issues: GanttIssue[]; edits: CellEdit[]; window: string[]; userId: number },
): Promise<ApplyPlanResult> {
  const { issues, edits, window, userId } = input;
  const known = new Set(issues.map((i) => i.id));
  const unknown = [...new Set(edits.map((e) => e.issueId))].filter((id) => !known.has(id));
  if (unknown.length) throw new LawpjError("invalid_input", `這些 issue 不在甘特資源裡：${unknown.join(", ")}`);

  const diff = planDiff(issues, edits, window);
  if (diff.allocations.length === 0 && diff.dates.length === 0) {
    return { diff, dateResults: [], skippedIssueIds: [], allocationsWritten: 0 };
  }
  // 沒預估的單會讓整包分配被 422 擋下；要在改起訖之前擋，不然起訖改了、分配沒寫
  const noEstimate = issuesMissingEstimate(issues, edits, window);
  if (noEstimate.length) throw new LawpjError("invalid_input", missingEstimateMessage(noEstimate));
  const dateResults: DateResult[] = [];
  for (const d of diff.dates) {
    const issue: Record<string, string> = {};
    if (d.startAfter) issue.start_date = d.startAfter;
    if (d.dueAfter) issue.due_date = d.dueAfter;
    try {
      await client.send("PUT", `/issues/${d.issueId}.json`, { issue });
    } catch (e) {
      dateResults.push({ issueId: d.issueId, ok: false, error: (e as Error).message });
      continue;
    }
    try {
      const fresh = await getIssue(client, d.issueId);
      const got: Record<string, string | undefined> = { start_date: fresh.startDate, due_date: fresh.dueDate };
      const missed = Object.keys(issue).filter((k) => got[k] !== issue[k]);
      dateResults.push(
        missed.length
          ? {
              issueId: d.issueId,
              ok: false,
              error: `伺服器回成功，但讀回 ${missed.join(", ")} 不如預期（欄位唯讀，或父 issue 的起訖由子任務推導）`,
            }
          : { issueId: d.issueId, ok: true },
      );
    } catch (e) {
      dateResults.push({ issueId: d.issueId, ok: false, error: `${UNVERIFIED_WRITE}，無法確認起訖是否生效：${(e as Error).message}` });
    }
  }
  const skipped = new Set(dateResults.filter((r) => !r.ok).map((r) => r.issueId));
  const writes = allocationWrites(issues, edits, window, userId).filter((w) => !skipped.has(w.issueId));
  try {
    await setAllocations(client, writes);
  } catch (e) {
    if (!(e instanceof LawpjError) || dateResults.length === 0) throw e;
    // 起訖已經送過：逐筆結果要跟著錯誤出去，不然只剩分配那一句
    const sent = dateResults.map((d) => `#${d.issueId} ${d.ok ? "已改" : d.error}`).join("、");
    throw new LawpjError(e.code, `${e.message}；起訖已先送出：${sent}`, { status: e.status, hint: e.hint, details: e.details });
  }
  return { diff, dateResults, skippedIssueIds: [...skipped], allocationsWritten: writes.length };
}
