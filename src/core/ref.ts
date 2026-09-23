// 查表：追蹤類型、狀態、工時活動、專案成員。

import { type Client, fetchAllPages, LawpjError } from "./client.ts";

export type Tracker = { id: number; name: string };
export type Status = { id: number; name: string; isClosed: boolean };
export type Activity = { id: number; name: string; isDefault: boolean; active: boolean };
export type Member = { userId: number; name: string };

export async function listTrackers(client: Client): Promise<Tracker[]> {
  const data = await client.get<{ trackers?: Tracker[] }>("/trackers.json", undefined, { setFilter: false });
  return (data.trackers ?? []).map((t) => ({ id: t.id, name: t.name }));
}

/** 全域狀態清單。**不等於**某張 issue 現在能轉去的狀態——那由 workflow（角色 × 追蹤類型）決定，送出仍可能 422。 */
export async function listStatuses(client: Client): Promise<Status[]> {
  const data = await client.get<{ issue_statuses?: { id: number; name: string; is_closed?: boolean }[] }>(
    "/issue_statuses.json",
    undefined,
    { setFilter: false },
  );
  return (data.issue_statuses ?? []).map((s) => ({ id: s.id, name: s.name, isClosed: Boolean(s.is_closed) }));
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
