// CLI 執行環境：從環境變數建 client、讀 plan、快取目前使用者。

import { readFileSync } from "node:fs";
import {
  API_KEY_HINT,
  type Client,
  createClient,
  type CurrentUser,
  currentUser,
  type FetchInit,
  type FetchLike,
  type FetchResponse,
  LawpjError,
} from "../core/index.ts";
import { TRUNCATION_MARK } from "./output.ts";

export type Ctx = { client: Client; me(): Promise<CurrentUser> };

type AbortableFetch = (
  url: string,
  init?: Omit<FetchInit, "signal"> & { signal?: AbortSignal; redirect?: "manual" },
) => Promise<FetchResponse & { headers?: { get(name: string): string | null } }>;

function timeoutOverride(env: NodeJS.ProcessEnv): number | undefined {
  const text = (env.LAWPJ_TIMEOUT_MS ?? "").trim();
  if (!text) return undefined;
  const ms = Number(text);
  // 上限是 node 計時器能收的最大值，超過會變成幾乎立刻逾時
  if (!Number.isInteger(ms) || ms <= 0 || ms > 2_147_483_647) {
    throw new LawpjError("invalid_input", `環境變數 LAWPJ_TIMEOUT_MS 要是正整數（毫秒）：${text}`);
  }
  return ms;
}

function manualRedirect(base: AbortableFetch): FetchLike {
  return async (url, init) => {
    // 自動跟隨轉址時，自訂的金鑰標頭（和 307／308 的寫入內容）會一起送到目標主機
    const res = await base(url, { ...init, signal: init?.signal as AbortSignal | undefined, redirect: "manual" });
    return {
      ok: res.ok,
      status: res.status,
      location: res.headers?.get("location") ?? undefined,
      text: () => res.text(),
      arrayBuffer: () => res.arrayBuffer(),
    };
  };
}

/** 網址裡夾了帳號密碼；解析不出 http(s) 網址時，有 `@` 就當作有。 */
export function hasCredentials(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.username || u.password) return true;
    if (u.protocol === "http:" || u.protocol === "https:") return false;
  } catch {
    // 落到下面
  }
  return url.includes("@");
}

export function makeCtx(env: NodeJS.ProcessEnv = process.env, fetchImpl: AbortableFetch = globalThis.fetch as AbortableFetch): Ctx {
  const apiKey = (env.LAWPJ_API_KEY ?? "").trim();
  if (!apiKey) throw new LawpjError("no_api_key", "未設定環境變數 LAWPJ_API_KEY", { hint: API_KEY_HINT });
  if (hasCredentials(env.LAWPJ_BASE_URL ?? "")) {
    // 訊息不可帶原值；放著不擋的話，fetch 拒收時會把整個網址寫進錯誤訊息
    throw new LawpjError("invalid_input", "環境變數 LAWPJ_BASE_URL 不可夾帶帳號或密碼", {
      hint: "改成只有主機與路徑的網址，或清掉這個環境變數改用預設網址。",
    });
  }
  const client = createClient({
    apiKey,
    fetch: manualRedirect(fetchImpl),
    baseUrl: env.LAWPJ_BASE_URL,
    timeoutMs: timeoutOverride(env),
  });
  let cached: Promise<CurrentUser> | undefined;
  return { client, me: () => (cached ??= currentUser(client)) };
}

/** 讀使用者給的檔案；讀不到是輸入錯誤，不是程式錯誤。 */
export function readInput(path: string, what: string): Buffer {
  try {
    return readFileSync(path);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    throw new LawpjError("invalid_input", code === "ENOENT" ? `找不到${what}：${path}` : `讀不到${what}（${code}）：${path}`);
  }
}

/**
 * 讀使用者給的文字檔。寫進 LawPJ 收不回，所以不是 UTF-8 就拒絕，不能用替代字元湊合。
 * BOM 由 TextDecoder 拿掉。
 */
export function readText(path: string, what: string): string {
  const bytes = readInput(path, what);
  // 沒有 BOM 的 UTF-16 英數字是合法的 UTF-8，只有 NUL 認得出來；帶 BOM 的 UTF-16 解碼就會失敗
  const text = bytes.includes(0) ? undefined : decodeUtf8(bytes);
  if (text === undefined) {
    throw new LawpjError("invalid_input", `${what.trim()}不是 UTF-8：${path}`, {
      hint: "把檔案存成 UTF-8 再重跑。Windows PowerShell 5.1 用 Set-Content -Encoding utf8（不加 -Encoding 的 Set-Content、> 與 Out-File 存的都不是 UTF-8）",
    });
  }
  return text;
}

function decodeUtf8(bytes: Buffer): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/** 讀 JSON 輸入：路徑，或 `-` 讀 stdin。中文與換行一律走檔案，別塞命令列。 */
export function readJson(pathOrDash: string): unknown {
  const text = pathOrDash === "-" ? readFileSync(0, "utf8") : readText(pathOrDash, " plan 檔");
  let plan: unknown;
  try {
    plan = JSON.parse(text.replace(/^﻿/, ""));
  } catch (e) {
    throw new LawpjError("invalid_input", `plan 不是合法 JSON（${pathOrDash}）：${(e as Error).message}`);
  }
  if (pathOrDash === "-") rejectLostCharacters(plan);
  rejectMaskedUrls(plan);
  rejectTruncated(plan);
  return plan;
}

/**
 * Windows PowerShell 5.1 預設用 ASCII 把管線內容傳給外部程式，中文在進到這裡之前就成了 `?`，
 * 寫進 LawPJ 又收不回。只查 stdin：檔案沒有這層管線轉碼，內容裡的問號是作者自己寫的。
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

/** 輸出把網址帳密遮成 `***`；把讀到的概述整段寫回去會蓋掉原文，而預覽兩邊都遮著、看不出來。 */
function rejectMaskedUrls(plan: unknown): void {
  if (stringValues(plan).some((t) => t.includes("://***@"))) {
    throw new LawpjError("invalid_input", "plan 裡有遮蔽過的網址（://***@），寫進 LawPJ 會蓋掉原本的帳密", {
      hint: "這是 pj-axi 輸出時遮掉的，不是原文；要保留原網址就到網頁上編輯，或把它從 plan 拿掉。",
    });
  }
}

/** 把截斷過的輸出寫回去，沒印出來的後半段就從 LawPJ 消失了。 */
function rejectTruncated(plan: unknown): void {
  if (stringValues(plan).some((t) => TRUNCATION_MARK.test(t))) {
    throw new LawpjError("invalid_input", "plan 裡有 pj-axi 的截斷標記（…（已截斷，共 N 字…）），這段文字不完整", {
      hint: "用 pj-axi issue get <id> --full（討論與變更另加 --journals --details）取回全文再改。",
    });
  }
}

function stringValues(v: unknown): string[] {
  if (typeof v === "string") return [v];
  return v !== null && typeof v === "object" ? Object.values(v).flatMap(stringValues) : [];
}
