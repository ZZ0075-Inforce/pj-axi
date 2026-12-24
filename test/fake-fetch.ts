// 測試用 FetchLike 替身：依「方法 路徑」比對回應，並記下每次呼叫。

import type { FetchInit, FetchLike } from "../src/core/index.ts";

export type Call = { method: string; url: string; path: string; query: URLSearchParams; init: FetchInit };
type Reply = { status?: number; body?: unknown; text?: string };
export type Route = Reply | ((call: Call) => Reply);

/** Redmine 建立成功的回應：把建好的 issue 整張回傳，沒有父單就沒有 parent 鍵。`override` 模擬伺服器改掉的欄位。 */
export function createdIssue(call: Call, id: number, override: Record<string, unknown> = {}): Reply {
  const sent = (JSON.parse(String(call.init.body)) as { issue: Record<string, unknown> }).issue;
  const ref = (v: unknown) => (v === undefined ? undefined : { id: v });
  const issue = {
    id,
    subject: sent.subject,
    tracker: ref(sent.tracker_id),
    parent: ref(sent.parent_issue_id),
    assigned_to: ref(sent.assigned_to_id),
    start_date: sent.start_date ?? null,
    due_date: sent.due_date ?? null,
    estimated_hours: sent.estimated_hours ?? null,
    ...override,
  };
  return { status: 201, body: { issue } };
}

export function fakeFetch(routes: Record<string, Route>): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method ?? "GET";
    const call: Call = { method, url, path: u.pathname, query: u.searchParams, init };
    calls.push(call);
    const route = routes[`${method} ${u.pathname}`];
    if (!route) {
      return { ok: false, status: 404, text: async () => "not found", arrayBuffer: async () => new ArrayBuffer(0) };
    }
    const r = typeof route === "function" ? route(call) : route;
    const status = r.status ?? 200;
    const text = r.text ?? (r.body === undefined ? "" : JSON.stringify(r.body));
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => text,
      arrayBuffer: async () => new TextEncoder().encode(text).buffer as ArrayBuffer,
    };
  };
  return { fetch, calls };
}
