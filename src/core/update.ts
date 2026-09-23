// 更新既有 issue（原 redmine_issue_tree.py 的 update）。
// 一次 PUT＝一筆變更紀錄：討論與欄位變更落在同一筆，所以「回覆」和「改狀態」是同一個動作。
//
// 實測：workflow 不允許的 status_id，LawPJ 照樣回 2xx、靜默忽略該欄位，同一次送的 notes 照寫
// （「任務」新建立(1)→已結束(5) 被忽略；→已解決(3)、→已撤銷(10) 可以）。所以 PUT 成功不等於
// 欄位生效，applyUpdates 一律讀回比對，沒生效的列進 notApplied。

import { type Client, LawpjError } from "./client.ts";
import { isDate } from "./dates.ts";
import { getIssue, type Issue } from "./issues.ts";
import { listAllowedStatuses, listAssignable, listMembers, listStatuses } from "./ref.ts";

export const UPDATE_FIELDS = [
  "notes",
  "status_id",
  "assigned_to_id",
  "done_ratio",
  "start_date",
  "due_date",
  "estimated_hours",
  "description",
] as const;

export type UpdateFields = {
  notes?: string;
  status_id?: number;
  assigned_to_id?: number;
  done_ratio?: number;
  start_date?: string;
  due_date?: string;
  estimated_hours?: number;
  /** 概述。**整段取代**，不是追加。 */
  description?: string;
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
    if (t.description !== undefined && t.description !== null) {
      // 不 trim 開頭：多行 wiki 語法的縮排要保留；空白直接擋，免得手滑清光概述
      const d = String(t.description).trimEnd();
      if (!d.trim()) throw new LawpjError("invalid_input", `#${key} 的 description 是空的：不支援清空概述`);
      fields.description = d;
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
  before: {
    status: string;
    assignedTo?: string;
    startDate?: string;
    dueDate?: string;
    estimatedHours?: number;
    description: string;
  };
  after: {
    status?: string;
    assignedTo?: string;
    startDate?: string;
    dueDate?: string;
    estimatedHours?: number;
    description?: string;
  };
  notes?: string;
  fields: UpdateFields;
};

/**
 * 逐筆取現況、把 id 換成名稱給人核對（不發任何 PUT）。
 * 指派對象不在這張 issue 的可指派清單時直接擋下——送出去會被 422，而錯誤訊息看不出原因。
 * 可指派清單（含群組）優先用 Easy 的 assignable_users；查不到才退回專案成員。
 * 狀態不在這張 issue 的允許清單裡也直接擋下——送出去會被**靜默忽略**（見檔頭）。
 * 允許清單查不到或是空的（已關閉的 issue）就不擋，交給 apply 的讀回比對。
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
      const allowed = await listAllowedStatuses(client, t.key);
      if (allowed && allowed.length > 0 && !allowed.some((a) => a.id === t.fields.status_id)) {
        throw new LawpjError(
          "invalid_input",
          `#${t.key}：workflow 不允許從「${issue.status.name}」轉到「${s.name}」（送出會被靜默忽略）`,
          { hint: `這張現在可轉：${allowed.map((a) => `${a.name}(${a.id})`).join("、")}` },
        );
      }
      after.status = s.name;
    }
    if (t.fields.assigned_to_id !== undefined) {
      const assignable = await listAssignable(client, t.key);
      let names: Map<number, string>;
      if (assignable) {
        names = new Map([...assignable.users, ...assignable.groups.map((g) => ({ id: g.id, name: `${g.name}（群組）` }))].map((a) => [a.id, a.name]));
      } else {
        const pid = issue.project.id;
        if (!memberCache.has(pid)) {
          memberCache.set(pid, new Map((await listMembers(client, pid)).map((m) => [m.userId, m.name])));
        }
        names = memberCache.get(pid)!;
      }
      const name = names.get(t.fields.assigned_to_id);
      if (!name) {
        throw new LawpjError("invalid_input", `#${t.key}：${t.fields.assigned_to_id} 不能被指派到這張 issue（專案「${issue.project.name}」），送出會被拒`, {
          hint: `用 pj-axi ref members --issue ${t.key} 查可指派的人`,
        });
      }
      after.assignedTo = name;
    }
    if (t.fields.start_date) after.startDate = t.fields.start_date;
    if (t.fields.due_date) after.dueDate = t.fields.due_date;
    if (t.fields.estimated_hours !== undefined) after.estimatedHours = t.fields.estimated_hours;
    if (t.fields.description !== undefined) after.description = t.fields.description;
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
        description: issue.description,
      },
      after,
      notes: t.fields.notes,
      fields: t.fields,
    });
  }
  return out;
}

/** 換行統一成 LF、去掉尾端空白後比較（伺服器可能存成 CRLF）。 */
const lf = (s: string) => s.replace(/\r\n/g, "\n").trimEnd();
const sameText = (a: string, b: string) => lf(a) === lf(b);

/**
 * 讀回的 issue 裡**沒生效**的欄位（純函式）。notes 不在此列：它寫進 journal、不在 issue 欄位上，
 * 而且 PUT 成功時實測一定會寫入。
 */
export function unappliedFields(fields: UpdateFields, issue: Issue): string[] {
  const out: string[] = [];
  const miss = (k: keyof UpdateFields, ok: boolean) => {
    if (fields[k] !== undefined && !ok) out.push(k);
  };
  miss("status_id", issue.status.id === fields.status_id);
  miss("assigned_to_id", issue.assignedTo?.id === fields.assigned_to_id);
  miss("done_ratio", issue.doneRatio === fields.done_ratio);
  miss("start_date", issue.startDate === fields.start_date);
  miss("due_date", issue.dueDate === fields.due_date);
  miss("estimated_hours", Math.abs((issue.estimatedHours ?? Number.NaN) - (fields.estimated_hours ?? 0)) < 1e-6);
  miss("description", fields.description !== undefined && sameText(issue.description, fields.description));
  return out;
}

export type UpdateResult = {
  key: number;
  ok: boolean;
  /** 讀回確認有生效的欄位（notes 只要 PUT 成功就算）。 */
  changed?: string[];
  /** 伺服器回成功、讀回卻沒變的欄位（例：workflow 不允許的狀態）。有值時 ok 為 false。 */
  notApplied?: string[];
  error?: string;
};

/**
 * 逐筆 PUT 後讀回比對，單筆失敗續跑。被 workflow 拒（422 或靜默忽略）時原樣回報，
 * **不要**自己換一個狀態重試；重送時也別再帶 notes（第一次已寫入）。
 */
export async function applyUpdates(
  client: Client,
  targets: ValidUpdate[],
): Promise<{ results: UpdateResult[]; summary: { ok: number; fail: number; total: number } }> {
  const results: UpdateResult[] = [];
  for (const t of targets) {
    try {
      await client.send("PUT", `/issues/${t.key}.json`, { issue: t.fields });
    } catch (e) {
      results.push({ key: t.key, ok: false, error: e instanceof Error ? e.message : String(e) });
      continue;
    }
    const sent = Object.keys(t.fields).sort();
    try {
      const notApplied = unappliedFields(t.fields, await getIssue(client, t.key));
      const changed = sent.filter((k) => !notApplied.includes(k));
      if (notApplied.length === 0) {
        results.push({ key: t.key, ok: true, changed });
      } else {
        results.push({
          key: t.key,
          ok: false,
          changed,
          notApplied,
          error:
            `伺服器回成功，但讀回 ${notApplied.join(", ")} 沒變（status_id 多半是 workflow 不允許此轉換）` +
            (t.fields.notes ? "；notes 已寫入，重送時別再帶" : ""),
        });
      }
    } catch (e) {
      results.push({
        key: t.key,
        ok: false,
        changed: sent,
        error: `PUT 成功但讀回失敗，無法確認欄位是否生效：${e instanceof Error ? e.message : String(e)}`,
      });
    }
  }
  const ok = results.filter((r) => r.ok).length;
  return { results, summary: { ok, fail: results.length - ok, total: results.length } };
}
