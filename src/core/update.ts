// 更新既有 issue（原 redmine_issue_tree.py 的 update）。
// 一次 PUT＝一筆變更紀錄：討論與欄位變更落在同一筆，所以「回覆」和「改狀態」是同一個動作。
//
// 實測：workflow 不允許的 status_id，LawPJ 照樣回 2xx、靜默忽略該欄位，同一次送的 notes 照寫
// （「任務」新建立(1)→已結束(5) 被忽略；→已解決(3)、→已撤銷(10) 可以）。所以 PUT 成功不等於
// 欄位生效，applyUpdates 一律讀回比對，沒生效的列進 notApplied。
//
// 概述有兩種寫法：description＝整段取代（要帶取文時的 description_base，和剛讀到的概述不同就不送；
// LawPJ 沒有 lock_version，重讀到送出之間仍有很短的空窗）；description_append＝以統一小標題（description.ts）
// 附加到最下方、不動原文——apply 時才讀最新概述接上，讀回核對原文開頭。

import { type Client, HELD_BACK, isUnknownOutcome, LawpjError, UNVERIFIED_WRITE } from "./client.ts";
import { isDate, todayLocal } from "./dates.ts";
import { appendLanded, appendToDescription, buildAppendBlock, descriptionBase } from "./description.ts";
import { currentUser, getIssue, type Issue } from "./issues.ts";
import { CONCURRENCY, mapLimit } from "./map-limit.ts";
import { badValue, rejectUnknownKeys, toNumber } from "./plan.ts";
import { assignableNames, findPriority, listAllowedStatuses, listAssignable, listMembers, listPriorities, listStatuses } from "./ref.ts";

export const UPDATE_FIELDS = [
  "subject",
  "notes",
  "status_id",
  "priority_id",
  "assigned_to_id",
  "done_ratio",
  "start_date",
  "due_date",
  "estimated_hours",
  "description",
  "description_append",
] as const;

export type UpdateFields = {
  /** 標題（改名）。不支援清空。 */
  subject?: string;
  notes?: string;
  status_id?: number;
  /** 優先級（處理時限）；用 `listPriorities` 查。 */
  priority_id?: number;
  assigned_to_id?: number;
  done_ratio?: number;
  start_date?: string;
  due_date?: string;
  estimated_hours?: number;
  /** 概述。**整段取代**，不是追加。 */
  description?: string;
  /** 附加到概述最下方的內文（自動加統一小標題 `h4. ▼ 日期 login`），不動原文。 */
  description_append?: string;
};

/** `descriptionBase` 只拿來核對，不送給 LawPJ，所以不在 `fields` 裡。 */
export type ValidUpdate = { key: number; fields: UpdateFields; descriptionBase?: string };

/** 驗證更新用 plan（純函式）：每筆要有 key 且至少一個可改欄位；不認得的鍵或格式錯就整份擋下。 */
export function validateUpdatePlan(plan: unknown): { targets: ValidUpdate[] } {
  const p = (plan ?? {}) as Record<string, unknown>;
  rejectUnknownKeys("plan ", p, ["targets"]);
  if (!Array.isArray(p.targets) || p.targets.length === 0) {
    throw new LawpjError("invalid_input", "plan.targets 為空，沒有要更新的 issue");
  }
  const targets = p.targets.map((raw, i) => {
    const t = (raw ?? {}) as Record<string, unknown>;
    const key = toNumber(typeof t.key === "string" ? t.key.replace("#", "") : t.key);
    const valid = Number.isInteger(key) && key > 0;
    // 先查鍵名：key 打錯時，指出打錯的字比「key 要是 issue 編號」有用
    rejectUnknownKeys(valid ? `#${key} ` : `targets[${i}] `, t, ["key", ...UPDATE_FIELDS, "description_base"]);
    if (!valid) throw badValue(`targets[${i}] 的 key`, " issue 編號", t.key);
    const fields: UpdateFields = {};
    // 明確給了空值＝想清空；略過它再回 ok，呼叫端會以為清掉了
    for (const k of UPDATE_FIELDS) {
      const v = t[k];
      if (v !== null && !(typeof v === "string" && !v.trim())) continue;
      const label = k === "subject" ? "標題" : k === "description" ? "概述" : "";
      throw new LawpjError("invalid_input", `#${key} 的 ${k} 是空的：不支援清空${label}欄位 ${k}；不改它就整個拿掉`);
    }
    // 型別不對不能硬轉：物件會變成 "[object Object]" 寫進 LawPJ
    const text = (k: "subject" | "notes" | "description" | "description_append") => {
      const v = t[k];
      if (v === undefined || typeof v === "string") return v;
      throw badValue(`#${key} 的 ${k}`, "字串", v);
    };
    const subject = text("subject");
    if (subject !== undefined) fields.subject = subject.trim();
    const notes = text("notes");
    if (notes !== undefined) fields.notes = notes.trim();
    for (const k of ["status_id", "priority_id", "assigned_to_id", "done_ratio"] as const) {
      if (t[k] === undefined) continue;
      const v = toNumber(t[k]);
      if (!Number.isInteger(v)) throw badValue(`#${key} 的 ${k}`, "整數", t[k]);
      fields[k] = v;
    }
    if (fields.done_ratio !== undefined && (fields.done_ratio < 0 || fields.done_ratio > 100)) {
      throw new LawpjError("invalid_input", `#${key} 的 done_ratio 要介於 0～100`);
    }
    for (const k of ["start_date", "due_date"] as const) {
      const v = t[k];
      if (v === undefined) continue;
      if (typeof v !== "string" || !isDate(v.trim())) throw badValue(`#${key} 的 ${k}`, " YYYY-MM-DD", v);
      fields[k] = v.trim();
    }
    if (t.estimated_hours !== undefined) {
      const h = toNumber(t.estimated_hours);
      if (!Number.isFinite(h) || h <= 0) throw badValue(`#${key} 的 estimated_hours`, "正數", t.estimated_hours);
      fields.estimated_hours = h;
    }
    // 不 trim 開頭：多行 wiki 語法的縮排要保留
    const description = text("description");
    if (description !== undefined) fields.description = description.trimEnd();
    const append = text("description_append");
    if (append !== undefined) {
      if (fields.description !== undefined) {
        throw new LawpjError("invalid_input", `#${key} 不能同時給 description（整段取代）與 description_append（附加）`);
      }
      fields.description_append = append.trim();
    }
    const base = t.description_base;
    if (base !== undefined) {
      if (typeof base !== "string" || !base.trim()) throw badValue(`#${key} 的 description_base`, "字串", base);
      if (fields.description === undefined) {
        throw new LawpjError("invalid_input", `#${key} 的 description_base 只和 description（整段取代）一起用`);
      }
    }
    if (Object.keys(fields).length === 0) {
      throw new LawpjError("invalid_input", `#${key} 沒有任何可更新的欄位（可用：${UPDATE_FIELDS.join(", ")}）`);
    }
    return { key, fields, descriptionBase: base?.trim() };
  });
  return { targets };
}

export type UpdatePreview = {
  key: number;
  url: string;
  subject: string;
  projectName: string;
  trackerName: string;
  before: {
    status: string;
    priority?: string;
    assignedTo?: string;
    startDate?: string;
    dueDate?: string;
    estimatedHours?: number;
    doneRatio?: number;
    description: string;
  };
  after: {
    subject?: string;
    status?: string;
    priority?: string;
    assignedTo?: string;
    startDate?: string;
    dueDate?: string;
    estimatedHours?: number;
    doneRatio?: number;
    description?: string;
    /** description_append 會接到最下方的整段（含統一小標題）。 */
    descriptionAppend?: string;
  };
  notes?: string;
  fields: UpdateFields;
};

/** 附加段的標題署名要 login：整批只查一次。 */
async function loginFor(client: Client, targets: ValidUpdate[]): Promise<string> {
  return targets.some((t) => t.fields.description_append !== undefined) ? (await currentUser(client)).login : "";
}

/** 整段取代前核對取文時的概述還在。訊息不給現在的指紋：照抄就能蓋掉沒看過的內容。 */
function checkDescriptionBase(t: ValidUpdate, current: string): void {
  if (t.fields.description === undefined) return;
  if (t.descriptionBase === undefined ? !current.trim() : t.descriptionBase === descriptionBase(current)) return;
  const why = t.descriptionBase === undefined ? "整段取代概述要帶 description_base" : "的概述在取文之後被改過（或 description_base 不對）";
  throw new LawpjError("invalid_input", `#${t.key} ${why}，沒有送出`, {
    hint: `用 pj-axi issue get ${t.key} --full 重新取回全文與 description_base，在最新的全文上改好再送。`,
  });
}

const appendBlock = (login: string, text: string) => buildAppendBlock({ date: todayLocal(), login, parts: [text] });

/**
 * 取每張的現況、把 id 換成名稱給人核對（不發任何 PUT）。同時查幾張；回傳照 `targets` 順序，多張擋下時報順序最前的那張。
 * 指派對象不在這張 issue 的可指派清單時直接擋下——送出去會被 422，而錯誤訊息看不出原因。
 * 可指派清單（含群組）優先用 Easy 的 assignable_users；查不到才退回專案成員。
 * 狀態不在這張 issue 的允許清單裡也直接擋下——送出去會被**靜默忽略**（見檔頭）。
 * 端點不開放（401／403／404）或清單是空的（已關閉的 issue）就不擋，交給 apply 的讀回比對；
 * 查詢本身出錯（5xx、非 JSON）則整個預覽失敗——狀態沒檢查過就送，notes 會貼出去而狀態沒變。
 */
export async function previewUpdates(client: Client, targets: ValidUpdate[]): Promise<UpdatePreview[]> {
  const statuses = await listStatuses(client);
  const login = await loginFor(client, targets);
  const priorities = targets.some((t) => t.fields.priority_id !== undefined) ? await listPriorities(client) : [];
  // 存 promise：同一專案的幾張同時走到這裡時，成員名單也只查一次
  const memberCache = new Map<number, Promise<Map<number, string>>>();
  return mapLimit(targets, CONCURRENCY, async (t): Promise<UpdatePreview> => {
    const issue = await getIssue(client, t.key);
    checkDescriptionBase(t, issue.description);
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
    if (t.fields.priority_id !== undefined) {
      after.priority = findPriority(priorities, t.fields.priority_id).name;
    }
    if (t.fields.assigned_to_id !== undefined) {
      const assignable = await listAssignable(client, t.key);
      let names: Map<number, string>;
      if (assignable) {
        names = assignableNames(assignable);
      } else {
        const pid = issue.project.id;
        if (!memberCache.has(pid)) {
          memberCache.set(pid, listMembers(client, pid).then((ms) => new Map(ms.map((m) => [m.userId, m.name]))));
        }
        names = await memberCache.get(pid)!;
      }
      const name = names.get(t.fields.assigned_to_id);
      if (!name) {
        throw new LawpjError("invalid_input", `#${t.key}：${t.fields.assigned_to_id} 不能被指派到這張 issue（專案「${issue.project.name}」），送出會被拒`, {
          hint: `用 pj-axi ref members --issue ${t.key} 查可指派的人`,
        });
      }
      after.assignedTo = name;
    }
    if (t.fields.subject !== undefined) after.subject = t.fields.subject;
    if (t.fields.start_date) after.startDate = t.fields.start_date;
    if (t.fields.due_date) after.dueDate = t.fields.due_date;
    if (t.fields.estimated_hours !== undefined) after.estimatedHours = t.fields.estimated_hours;
    if (t.fields.done_ratio !== undefined) after.doneRatio = t.fields.done_ratio;
    if (t.fields.description !== undefined) after.description = t.fields.description;
    if (t.fields.description_append !== undefined) after.descriptionAppend = appendBlock(login, t.fields.description_append);
    return {
      key: t.key,
      url: issue.url,
      subject: issue.subject,
      projectName: issue.project.name,
      trackerName: issue.tracker.name,
      before: {
        status: issue.status.name,
        priority: issue.priority?.name,
        assignedTo: issue.assignedTo?.name,
        startDate: issue.startDate,
        dueDate: issue.dueDate,
        estimatedHours: issue.estimatedHours,
        doneRatio: issue.doneRatio,
        description: issue.description,
      },
      after,
      notes: t.fields.notes,
      fields: t.fields,
    };
  });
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
  miss("subject", issue.subject.trim() === fields.subject);
  miss("status_id", issue.status.id === fields.status_id);
  miss("priority_id", issue.priority?.id === fields.priority_id);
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

/** 逐筆寫入的進度回呼；沒送出的筆不會呼叫。`onResult` 在讀回比對之後。 */
export type UpdateProgress = {
  onSend?(key: number): void;
  onResult?(result: UpdateResult): void;
};

/**
 * 逐筆 PUT 後讀回比對，單筆失敗續跑，結果不明就停下。被 workflow 拒（422 或靜默忽略）時原樣回報，
 * **不要**自己換一個狀態重試；列在 `notApplied` 的筆重送時別再帶 notes（第一次已寫入）。
 */
export async function applyUpdates(
  client: Client,
  targets: ValidUpdate[],
  progress: UpdateProgress = {},
): Promise<{ results: UpdateResult[]; summary: { ok: number; fail: number; total: number } }> {
  const results: UpdateResult[] = [];
  const done = (r: UpdateResult) => {
    results.push(r);
    progress.onResult?.(r);
  };
  const login = await loginFor(client, targets);
  let held = false;
  for (const t of targets) {
    if (held) {
      results.push({ key: t.key, ok: false, error: HELD_BACK });
      continue;
    }
    progress.onSend?.(t.key);
    let append: { original: string; expected: string } | undefined;
    try {
      let payload: Record<string, unknown> = { ...t.fields };
      if (t.fields.description_append !== undefined) {
        // 送出前一刻才讀最新概述，縮短和別人同時改撞到的窗口
        const { description_append, ...rest } = t.fields;
        const original = (await getIssue(client, t.key)).description;
        const expected = appendToDescription(original, appendBlock(login, description_append));
        payload = { ...rest, description: expected };
        append = { original, expected };
      } else if (t.fields.description !== undefined) {
        // 預覽讀過之後可能又被改了；批次越長，離預覽那次讀取越久
        checkDescriptionBase(t, (await getIssue(client, t.key)).description);
      }
      await client.send("PUT", `/issues/${t.key}.json`, { issue: payload });
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      held = isUnknownOutcome(error);
      done({ key: t.key, ok: false, error });
      continue;
    }
    const sent = Object.keys(t.fields).sort();
    try {
      const fresh = await getIssue(client, t.key);
      const notApplied = unappliedFields(t.fields, fresh);
      if (append && !appendLanded(append.original, append.expected, fresh.description)) notApplied.push("description_append");
      const changed = sent.filter((k) => !notApplied.includes(k));
      if (notApplied.length === 0) {
        done({ key: t.key, ok: true, changed });
      } else {
        const appended = t.fields.description_append !== undefined && !notApplied.includes("description_append");
        done({
          key: t.key,
          ok: false,
          changed,
          notApplied,
          error:
            `伺服器回成功，但讀回 ${notApplied.join(", ")} 不如預期（status_id／priority_id 多半是 workflow 不允許此轉換或欄位唯讀；` +
            `description_append 多半是有人同時在改概述）` +
            (t.fields.notes ? "；notes 已寫入，重送時別再帶" : "") +
            (appended ? "；description_append 已寫入，重送時要拿掉它（不拿掉概述會再附一段）" : ""),
        });
      }
    } catch (e) {
      done({
        key: t.key,
        ok: false,
        changed: sent,
        error: `${UNVERIFIED_WRITE}，無法確認欄位是否生效：${e instanceof Error ? e.message : String(e)}`,
      });
    }
  }
  const ok = results.filter((r) => r.ok).length;
  return { results, summary: { ok, fail: results.length - ok, total: results.length } };
}
