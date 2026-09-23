// 測試用 FetchLike 替身：依「方法 路徑」比對回應，並記下每次呼叫。

import type { FetchInit, FetchLike } from "../src/core/index.ts";

export type Call = { method: string; url: string; path: string; query: URLSearchParams; init: FetchInit };
type Reply = { status?: number; body?: unknown; text?: string };
export type Route = Reply | ((call: Call) => Reply);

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
