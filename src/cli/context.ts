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
  let plan: unknown;
  try {
    plan = JSON.parse(text.replace(/^﻿/, ""));
  } catch (e) {
    throw new LawpjError("invalid_input", `plan 不是合法 JSON（${pathOrDash}）：${(e as Error).message}`);
  }
  if (pathOrDash === "-") rejectLostCharacters(plan);
  return plan;
}

/**
 * Windows PowerShell 5.1 預設用 ASCII 把管線內容傳給外部程式，中文在進到這裡之前就成了 `?`，
 * 寫進 LawPJ 又收不回。只查 stdin：檔案沒有這層轉碼，內容裡的問號是作者自己寫的。
 */
function rejectLostCharacters(plan: unknown): void {
  const texts = stringValues(plan);
  // 轉 ASCII 會換掉每一個非 ASCII 字元，所以只要還留著任何一個，問號就是原文
  const allAscii = !/[^\x00-\x7f]/.test(JSON.stringify(plan));
  if (texts.some((t) => t.includes("\uFFFD") || (allAscii && t.includes("??")))) {
    throw new LawpjError("invalid_input", "從 stdin 讀到的 plan 疑似有文字在傳入途中變成問號或亂碼", {
      hint: "把 plan 存成 UTF-8 檔案，改用 --plan <檔案路徑>（PowerShell 一律用檔案）",
    });
  }
}

function stringValues(v: unknown): string[] {
  if (typeof v === "string") return [v];
  return v !== null && typeof v === "object" ? Object.values(v).flatMap(stringValues) : [];
}
