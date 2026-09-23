// 更新既有 issue（原 redmine_issue_tree.py 的 update）。
// 一次 PUT＝一筆變更紀錄：討論與欄位變更落在同一筆，所以「回覆」和「改狀態」是同一個動作。

import { type Client, LawpjError } from "./client.ts";
import { isDate } from "./dates.ts";
import { getIssue } from "./issues.ts";
import { listMembers, listStatuses } from "./ref.ts";

export const UPDATE_FIELDS = [
  "notes",
  "status_id",
  "assigned_to_id",
  "done_ratio",
  "start_date",
  "due_date",
  "estimated_hours",
] as const;

export type UpdateFields = {
  notes?: string;
  status_id?: number;
  assigned_to_id?: number;
  done_ratio?: number;
  start_date?: string;
  due_date?: string;
  estimated_hours?: number;
};

export type ValidUpdate = { key: number; fields: UpdateFields };

/** 驗證更新用 plan（純函式）：每筆要有 key 且至少一個可改欄位；白名單外的欄位列進 warnings 並略過。 */
export function validateUpdatePlan(plan: unknown): { targets: ValidUpdate[]; warnings: string[] } {
  const p = (plan ?? {}) as Record<string, unknown>;
  if (!Array.isArray(p.targets) || p.targets.length === 0) {
    throw new LawpjError("invalid_input", "plan.targets 為空，沒有要更新的 issue");
  }
  const warnings: string[] = [];
  const targets = p.targets.map((raw) => {
    const t = (raw ?? {}) as Record<string, unknown>;
    const key = Number(String(t.key ?? "").replace("#", ""));
    if (!Number.isInteger(key) || key <= 0) throw new LawpjError("invalid_input", `target.key 要是 issue 編號：${String(t.key)}`);
    const fields: UpdateFields = {};
    const notes = String(t.notes ?? "").trim();
    if (notes) fields.notes = notes;
    for (const k of ["status_id", "assigned_to_id", "done_ratio"] as const) {
      if (t[k] === undefined || t[k] === null) continue;
      const v = Number(t[k]);
      if (Number.isInteger(v)) fields[k] = v;
      else warnings.push(`#${key} 的 ${k} 不是整數，已略過：${String(t[k])}`);
    }
    if (fields.done_ratio !== undefined && (fields.done_ratio < 0 || fields.done_ratio > 100)) {
      throw new LawpjError("invalid_input", `#${key} 的 done_ratio 要介於 0～100`);
    }
    for (const k of ["start_date", "due_date"] as const) {
      const v = String(t[k] ?? "").trim();
      if (!v) continue;
      if (isDate(v)) fields[k] = v;
      else warnings.push(`#${key} 的 ${k} 要 YYYY-MM-DD，已略過：${v}`);
    }
    if (t.estimated_hours !== undefined && t.estimated_hours !== null) {
      const h = Number(t.estimated_hours);
      if (Number.isFinite(h) && h > 0) fields.estimated_hours = h;
      else warnings.push(`#${key} 的 estimated_hours 不是正數，已略過`);
    }
    const unknown = Object.keys(t).filter((k) => k !== "key" && !(UPDATE_FIELDS as readonly string[]).includes(k));
    if (unknown.length) warnings.push(`#${key} 有不支援的欄位，已略過：${unknown.join(", ")}`);
    if (Object.keys(fields).length === 0) {
      throw new LawpjError("invalid_input", `#${key} 沒有任何可更新的欄位（可用：${UPDATE_FIELDS.join(", ")}）`);
    }
    return { key, fields };
  });
  return { targets, warnings };
}

export type UpdatePreview = {
  key: number;
  url: string;
  subject: string;
  projectName: string;
  trackerName: string;
  before: { status: string; assignedTo?: string; startDate?: string; dueDate?: string; estimatedHours?: number };
  after: { status?: string; assignedTo?: string; startDate?: string; dueDate?: string; estimatedHours?: number };
  notes?: string;
  fields: UpdateFields;
};

/**
 * 逐筆取現況、把 id 換成名稱給人核對（不發任何 PUT）。
 * 指派對象不是該專案成員時直接擋下——送出去會被 422，而錯誤訊息看不出原因。
 */
export async function previewUpdates(client: Client, targets: ValidUpdate[]): Promise<UpdatePreview[]> {
  const statuses = await listStatuses(client);
  const memberCache = new Map<number, Map<number, string>>();
  const out: UpdatePreview[] = [];
  for (const t of targets) {
    const issue = await getIssue(client, t.key);
    const after: UpdatePreview["after"] = {};
    if (t.fields.status_id !== undefined) {
      const s = statuses.find((x) => x.id === t.fields.status_id);
      if (!s) throw new LawpjError("invalid_input", `status_id ${t.fields.status_id} 不存在；用 ref statuses 查`);
      after.status = s.name;
    }
    if (t.fields.assigned_to_id !== undefined) {
      const pid = issue.project.id;
      if (!memberCache.has(pid)) {
        memberCache.set(pid, new Map((await listMembers(client, pid)).map((m) => [m.userId, m.name])));
      }
      const name = memberCache.get(pid)!.get(t.fields.assigned_to_id);
      if (!name) {
        throw new LawpjError("invalid_input", `#${t.key}：user ${t.fields.assigned_to_id} 不是專案「${issue.project.name}」的成員，指派會被拒`, {
          hint: `用 pj-axi ref members --issue ${t.key} 查可指派的人`,
        });
      }
      after.assignedTo = name;
    }
    if (t.fields.start_date) after.startDate = t.fields.start_date;
    if (t.fields.due_date) after.dueDate = t.fields.due_date;
    if (t.fields.estimated_hours !== undefined) after.estimatedHours = t.fields.estimated_hours;
    out.push({
      key: t.key,
      url: issue.url,
      subject: issue.subject,
      projectName: issue.project.name,
      trackerName: issue.tracker.name,
      before: {
        status: issue.status.name,
        assignedTo: issue.assignedTo?.name,
        startDate: issue.startDate,
        dueDate: issue.dueDate,
        estimatedHours: issue.estimatedHours,
      },
      after,
      notes: t.fields.notes,
      fields: t.fields,
    });
  }
  return out;
}

export type UpdateResult = { key: number; ok: boolean; changed?: string[]; error?: string };

/** 逐筆 PUT，單筆失敗續跑。被 workflow 拒（422）時原樣回報，**不要**自己換一個狀態重試。 */
export async function applyUpdates(
  client: Client,
  targets: ValidUpdate[],
): Promise<{ results: UpdateResult[]; summary: { ok: number; fail: number; total: number } }> {
  const results: UpdateResult[] = [];
  for (const t of targets) {
    try {
      await client.send("PUT", `/issues/${t.key}.json`, { issue: t.fields });
      results.push({ key: t.key, ok: true, changed: Object.keys(t.fields).sort() });
    } catch (e) {
      results.push({ key: t.key, ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }
  const ok = results.filter((r) => r.ok).length;
  return { results, summary: { ok, fail: results.length - ok, total: results.length } };
}
