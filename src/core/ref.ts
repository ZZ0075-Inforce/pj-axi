// 查表：追蹤類型、狀態、優先級、工時活動、專案成員。

import { type Client, fetchAllPages, LawpjError } from "./client.ts";
import type { Named } from "./issues.ts";

export type Tracker = { id: number; name: string };
export type Status = { id: number; name: string; isClosed: boolean };
export type Activity = { id: number; name: string; isDefault: boolean; active: boolean };
export type Member = { userId: number; name: string };
export type Priority = { id: number; name: string; isDefault: boolean };

export async function listTrackers(client: Client): Promise<Tracker[]> {
  const data = await client.get<{ trackers?: Tracker[] }>("/trackers.json", undefined, { setFilter: false });
  return (data.trackers ?? []).map((t) => ({ id: t.id, name: t.name }));
}

/**
 * 優先級清單（標準 Redmine enumerations）。LawPJ 的優先級是處理時限：8hr／16hr 應處理、高-五日內、
 * 正常-七日內（預設）、低-空檔處理，另有一個「里程碑」。Easy 的 `easy_autocompletes/issue_priorities.json`
 * 回同一份但沒有預設標記，不用它。
 */
export async function listPriorities(client: Client): Promise<Priority[]> {
  const data = await client.get<{ issue_priorities?: { id: number; name: string; is_default?: boolean }[] }>(
    "/enumerations/issue_priorities.json",
    undefined,
    { setFilter: false },
  );
  return (data.issue_priorities ?? []).map((p) => ({ id: p.id, name: p.name, isDefault: Boolean(p.is_default) }));
}

/** 從清單取出優先級；不存在就丟 `invalid_input`，hint 列出可用的（純函式）。 */
export function findPriority(all: Priority[], id: number): Priority {
  const p = all.find((x) => x.id === id);
  if (!p) {
    throw new LawpjError("invalid_input", `priority_id ${id} 不存在`, {
      hint: `可用：${all.map((x) => `${x.name}(${x.id})`).join("、")}；pj-axi ref priorities`,
    });
  }
  return p;
}

/** 全域狀態清單。**不等於**某張 issue 現在能轉去的狀態——那由 workflow（角色 × 追蹤類型）決定；要問某張 issue 用 `listAllowedStatuses`。 */
export async function listStatuses(client: Client): Promise<Status[]> {
  const data = await client.get<{ issue_statuses?: { id: number; name: string; is_closed?: boolean }[] }>(
    "/issue_statuses.json",
    undefined,
    { setFilter: false },
  );
  return (data.issue_statuses ?? []).map((s) => ({ id: s.id, name: s.name, isClosed: Boolean(s.is_closed) }));
}

/**
 * 這張 issue 以**目前使用者**身分現在能轉去的狀態（含目前狀態）。
 *
 * Easy 專屬：issue 頁「狀態」欄就地編輯的下拉選單來源（`data-source`），API key 可讀。標準 Redmine 4.0
 * 的 `include=allowed_statuses` 在這台不支援。實測與 workflow 一致：「任務」新建立時回 1/2/3/8/10、
 * 沒有 5（已結束）——送 5 會被靜默忽略的那個。已關閉的 issue 回空陣列。
 *
 * 端點不在時（改版、權限：401／403／404）回 `undefined`，呼叫端就當「不知道」、別擋。
 * 5xx 與非 JSON 代表這次沒查到、不代表沒有端點，照常丟錯。
 */
export async function listAllowedStatuses(client: Client, issueId: number): Promise<Named[] | undefined> {
  try {
    const data = await client.get<unknown>("/easy_autocompletes/allowed_issue_statuses.json", { issue_id: issueId }, { setFilter: false });
    if (!Array.isArray(data)) return undefined;
    return (data as { text?: unknown; value?: unknown }[])
      .filter((x) => Number.isInteger(Number(x.value)))
      .map((x) => ({ id: Number(x.value), name: String(x.text ?? "") }));
  } catch (e) {
    if (e instanceof LawpjError && ["not_found", "unauthorized", "forbidden"].includes(e.code)) return undefined;
    throw e;
  }
}

export type Assignable = { users: Named[]; groups: Named[] };

/**
 * 這張 issue 可指派的對象（使用者＋群組）。
 *
 * Easy 專屬：issue 頁「指派給」欄就地編輯的下拉選單來源，API key 可讀。比 memberships 精確——
 * 實測範例專案成員 50 位、可指派的使用者只有 47 位（角色不可被指派的人會被 422）；另外群組也能被指派。
 * 回應外形：`[["",""], {text:"用戶：", children:[{"651":"名字"}…]}, {text:"群組：", children:[…]}]`。
 *
 * 端點不在時（401／403／404）回 `undefined`，呼叫端退回 `listMembers`；5xx 與非 JSON 照常丟錯。
 */
export async function listAssignable(client: Client, issueId: number): Promise<Assignable | undefined> {
  let data: unknown;
  try {
    data = await client.get<unknown>("/easy_autocompletes/assignable_users.json", { issue_id: issueId }, { setFilter: false });
  } catch (e) {
    if (e instanceof LawpjError && ["not_found", "unauthorized", "forbidden"].includes(e.code)) return undefined;
    throw e;
  }
  if (!Array.isArray(data)) return undefined;
  const out: Assignable = { users: [], groups: [] };
  for (const g of data as unknown[]) {
    if (!g || typeof g !== "object" || Array.isArray(g)) continue;
    const { text, children } = g as { text?: unknown; children?: unknown };
    if (!Array.isArray(children)) continue;
    const bucket = /群組|group/i.test(String(text ?? "")) ? out.groups : out.users;
    for (const c of children as unknown[]) {
      for (const [id, name] of Object.entries((c ?? {}) as Record<string, unknown>)) {
        if (/^\d+$/.test(id)) bucket.push({ id: Number(id), name: String(name) });
      }
    }
  }
  return out;
}

/** 可指派對象 id → 顯示名稱；群組加註，免得和同名的人混在一起。 */
export function assignableNames({ users, groups }: Assignable): Map<number, string> {
  return new Map([...users, ...groups.map((g) => ({ id: g.id, name: `${g.name}（群組）` }))].map((a) => [a.id, a.name]));
}

/** 專案成員 id → 名稱，含群組。沒有 issue 可問 `listAssignable` 時用。 */
export async function membershipNames(client: Client, projectId: number): Promise<Map<number, string>> {
  type Raw = { user?: Named; group?: Named };
  const { items } = await fetchAllPages<Raw>(client, `/projects/${projectId}/memberships.json`, "memberships");
  const pick = (k: keyof Raw) => items.flatMap((m) => (m[k] ? [m[k]] : []));
  return assignableNames({ users: pick("user"), groups: pick("group") });
}

export async function listTimeActivities(client: Client): Promise<Activity[]> {
  type Raw = { time_entry_activities?: { id: number; name: string; is_default?: boolean; active?: boolean }[] };
  let data: Raw;
  try {
    data = await client.get<Raw>("/enumerations/time_entry_activities.json", undefined, { setFilter: false });
  } catch (e) {
    if (!(e instanceof LawpjError) || e.code !== "not_found") throw e;
    data = await client.get<Raw>("/time_entry_activities.json", undefined, { setFilter: false });
  }
  return (data.time_entry_activities ?? []).map((a) => ({
    id: a.id,
    name: a.name,
    isDefault: Boolean(a.is_default),
    active: a.active !== false,
  }));
}

/** 專案成員＝可指派的人。分頁抓完，避免只拿到前 25 筆。 */
export async function listMembers(client: Client, projectId: number): Promise<Member[]> {
  type Raw = { user?: { id: number; name: string }; group?: { id: number; name: string } };
  const { items } = await fetchAllPages<Raw>(client, `/projects/${projectId}/memberships.json`, "memberships");
  const seen = new Set<number>();
  const out: Member[] = [];
  for (const m of items) {
    if (m.user?.id && !seen.has(m.user.id)) {
      seen.add(m.user.id);
      out.push({ userId: m.user.id, name: m.user.name });
    }
  }
  return out;
}
