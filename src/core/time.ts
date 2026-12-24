// 工時（time entry）：列、建、刪，與「我在某些需求單的工時」盤點。

import { type Client, fetchAllPages, LawpjError, unknownWriteError } from "./client.ts";
import { isDate, roundHours } from "./dates.ts";
import { issueSubjects, type Named } from "./issues.ts";
import { ignoredProjectsWarning, matchProjects, type ProjectRef } from "./projects.ts";

export type TimeEntry = {
  id: number;
  issueId?: number;
  project: Named;
  user?: Named;
  activity: Named;
  hours: number;
  comments: string;
  spentOn: string;
  createdOn?: string;
};

type RawTimeEntry = {
  id: number;
  project: Named;
  issue?: { id: number };
  user?: Named;
  activity: Named;
  hours: number;
  comments?: string | null;
  spent_on: string;
  created_on?: string;
};

const normalizeTimeEntry = (t: RawTimeEntry): TimeEntry => ({
  id: t.id,
  issueId: t.issue?.id,
  project: t.project,
  user: t.user,
  activity: t.activity,
  hours: t.hours,
  comments: t.comments ?? "",
  spentOn: t.spent_on,
  createdOn: t.created_on,
});

export type TimeEntryFilter = {
  /** 一律用真實 user id（`me` 在各版本行為不一）。 */
  userId?: number;
  projectId?: number;
  issueId?: number;
  from?: string;
  to?: string;
  /** 例：`spent_on:desc,created_on:desc`（實測有效；`id:desc` 無效）。 */
  sort?: string;
  /** 最多取幾筆（預設全部）。有給時 `totalHours` 只加總取回的那幾筆。 */
  limit?: number;
};

/** 日期區間轉成 `spent_on` 篩選（純函式）。 */
export function spentOnFilter(from?: string, to?: string): string | undefined {
  if (from && to) return `><${from}|${to}`;
  if (from) return `>=${from}`;
  if (to) return `<=${to}`;
  return undefined;
}

/**
 * 列工時。`set_filter=1` 由 client 統一帶——不帶時 time_entries 會靜默套「近期」時間窗、漏掉舊工時。
 * 日期一律轉成 `spent_on` 運算子：實測帶 `set_filter=1` 時，只給 `from` 或只給 `to` 會被**靜默忽略**
 * （回全部工時），兩個都給才生效。
 * 不分 issue 狀態，所以掛在已關閉 issue 上的工時也在內。
 */
export async function listTimeEntries(
  client: Client,
  f: TimeEntryFilter,
): Promise<{ entries: TimeEntry[]; totalCount: number; totalHours: number }> {
  for (const d of [f.from, f.to]) {
    if (d !== undefined && !isDate(d)) throw new LawpjError("invalid_input", `日期要 YYYY-MM-DD：${d}`);
  }
  const { items, totalCount } = await fetchAllPages<RawTimeEntry>(client, "/time_entries.json", "time_entries", {
    user_id: f.userId,
    project_id: f.projectId,
    issue_id: f.issueId,
    spent_on: spentOnFilter(f.from, f.to),
    sort: f.sort,
  }, { max: f.limit });
  const entries = items.map(normalizeTimeEntry);
  return { entries, totalCount, totalHours: roundHours(entries.reduce((s, e) => s + e.hours, 0)) };
}

export type NewTimeEntry = {
  issueId: number;
  hours: number;
  activityId: number;
  comments: string;
  spentOn: string;
};

/** 驗證並正規化一筆要建立的工時（純函式）。 */
export function validateTimeEntry(input: Record<string, unknown>, index = 0): NewTimeEntry {
  const where = `第 ${index + 1} 筆`;
  const issueId = Number(input.issue_id ?? input.issueId);
  const hours = Number(input.hours);
  const activityId = Number(input.activity_id ?? input.activityId);
  const comments = String(input.comments ?? "").trim();
  const spentOn = String(input.spent_on ?? input.spentOn ?? "").trim();
  if (!Number.isInteger(issueId) || issueId <= 0) throw new LawpjError("invalid_input", `${where}缺 issue_id`);
  if (!(hours > 0) || hours > 24) throw new LawpjError("invalid_input", `${where}的 hours 要介於 0～24：${String(input.hours)}`);
  if (!Number.isInteger(activityId) || activityId <= 0) {
    throw new LawpjError("invalid_input", `${where}缺 activity_id（LawPJ 沒有預設活動；用 ref activities 查）`);
  }
  if (!comments) throw new LawpjError("invalid_input", `${where}缺 comments（備註）`);
  if (!isDate(spentOn)) throw new LawpjError("invalid_input", `${where}的 spent_on 要 YYYY-MM-DD：${spentOn}`);
  return { issueId, hours: roundHours(hours), activityId, comments, spentOn };
}

export async function createTimeEntry(client: Client, e: NewTimeEntry): Promise<TimeEntry> {
  const data = await client.send<{ time_entry: RawTimeEntry }>("POST", "/time_entries.json", {
    time_entry: {
      issue_id: e.issueId,
      hours: e.hours,
      activity_id: e.activityId,
      comments: e.comments,
      spent_on: e.spentOn,
    },
  });
  if (!data?.time_entry?.id) throw unknownWriteError("POST", "/time_entries.json", "建立工時後沒有拿到回應內容");
  return normalizeTimeEntry(data.time_entry);
}

export async function deleteTimeEntry(client: Client, id: number): Promise<void> {
  await client.send("DELETE", `/time_entries/${id}.json`);
}

export async function getTimeEntry(client: Client, id: number): Promise<TimeEntry> {
  const data = await client.get<{ time_entry: RawTimeEntry }>(`/time_entries/${id}.json`);
  return normalizeTimeEntry(data.time_entry);
}

// ---------------- 需求單工時盤點（原 pj_hours.py） ----------------

export type ProjectHours = { code: string; project?: ProjectRef; hours: number };

export type HoursReport = {
  haveHours: { code: string; projectId: number; name: string; hours: number }[];
  noHours: { code: string; projectId: number; name: string }[];
  noAccess: string[];
  ambiguous: { code: string; candidates: ProjectRef[] }[];
  /** 查無的代號裡，有專案標題提到它但沒採用時的警告。 */
  warnings?: string[];
};

/**
 * 「我在這些需求單花了多少工時」——產出永遠是**專案層級**，含已關閉 issue。
 * 查無→noAccess、對到多個→ambiguous（不猜）、hours>0→haveHours、==0→noHours。
 */
export async function projectHoursReport(
  client: Client,
  userId: number,
  codes: string[],
  range: { from?: string; to?: string } = {},
): Promise<HoursReport> {
  const report: HoursReport = { haveHours: [], noHours: [], noAccess: [], ambiguous: [] };
  for (const raw of codes) {
    const code = raw.trim().toUpperCase();
    if (!code) continue;
    const { found, ignored } = await matchProjects(client, code);
    if (found.length === 0) {
      report.noAccess.push(code);
      const warning = ignoredProjectsWarning(ignored);
      if (warning) (report.warnings ??= []).push(warning);
      continue;
    }
    if (found.length > 1) {
      report.ambiguous.push({ code, candidates: found });
      continue;
    }
    const p = found[0]!;
    const { totalHours } = await listTimeEntries(client, { userId, projectId: p.id, ...range });
    if (totalHours > 0) report.haveHours.push({ code, projectId: p.id, name: p.name, hours: totalHours });
    else report.noHours.push({ code, projectId: p.id, name: p.name });
  }
  report.haveHours.sort((a, b) => b.hours - a.hours);
  return report;
}

/** 某專案逐 issue 分解（只有使用者明確要明細時才用）。 */
export async function projectHoursByIssue(
  client: Client,
  userId: number,
  projectId: number,
  range: { from?: string; to?: string } = {},
): Promise<{ total: number; issues: { issueId: number; subject: string; hours: number }[] }> {
  const { entries, totalHours } = await listTimeEntries(client, { userId, projectId, ...range });
  const by = new Map<number, number>();
  for (const e of entries) if (e.issueId) by.set(e.issueId, (by.get(e.issueId) ?? 0) + e.hours);
  const ids = [...by.keys()];
  const subjects = await issueSubjects(client, ids);
  const issues = ids
    .map((id) => ({ issueId: id, subject: subjects.get(id) ?? "", hours: roundHours(by.get(id) ?? 0) }))
    .sort((a, b) => b.hours - a.hours);
  return { total: totalHours, issues };
}
