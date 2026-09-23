// CLI 執行環境：從環境變數建 client、讀 plan、快取目前使用者。

import { readFileSync } from "node:fs";
import {
  API_KEY_HINT,
  type Client,
  createClient,
  type CurrentUser,
  currentUser,
  type FetchLike,
  LawpjError,
} from "../core/index.ts";

export type Ctx = { client: Client; me(): Promise<CurrentUser> };

export function makeCtx(env: NodeJS.ProcessEnv = process.env, fetchImpl: FetchLike = globalThis.fetch as FetchLike): Ctx {
  const apiKey = (env.LAWPJ_API_KEY ?? "").trim();
  if (!apiKey) throw new LawpjError("no_api_key", "未設定環境變數 LAWPJ_API_KEY", { hint: API_KEY_HINT });
  const client = createClient({ apiKey, fetch: fetchImpl, baseUrl: env.LAWPJ_BASE_URL });
  let cached: Promise<CurrentUser> | undefined;
  return { client, me: () => (cached ??= currentUser(client)) };
}

/** 讀 JSON 輸入：路徑，或 `-` 讀 stdin。中文與換行一律走檔案，別塞命令列。 */
export function readJson(pathOrDash: string): unknown {
  const text = pathOrDash === "-" ? readFileSync(0, "utf8") : readFileSync(pathOrDash, "utf8");
  try {
    return JSON.parse(text.replace(/^﻿/, ""));
  } catch (e) {
    throw new LawpjError("invalid_input", `plan 不是合法 JSON（${pathOrDash}）：${(e as Error).message}`);
  }
}
