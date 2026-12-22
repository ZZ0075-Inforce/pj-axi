// AXI 輸出層：TOON 本體＋尾端 help[]；錯誤一律結構化寫 stdout（代理不讀 stderr 也看得到）。

import { encode } from "@toon-format/toon";
import { isUnknownOutcome, LawpjError, UNVERIFIED_WRITE } from "../core/index.ts";

export const EXIT_OK = 0;
export const EXIT_ERROR = 1;
export const EXIT_USAGE = 2;

/** 以 `undefined` 移除空欄位，讓 TOON 表格不出現一堆空格子。 */
export function compact<T extends Record<string, unknown>>(o: T): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== "") out[k] = v;
  return out as Partial<T>;
}

export function renderHelp(help: string[]): string {
  if (help.length === 0) return "";
  return `help[${help.length}]:\n${help.map((h) => `  - ${h}`).join("\n")}`;
}

export function render(data: Record<string, unknown>, help: string[] = []): string {
  const body = encode(data);
  const tail = renderHelp(help);
  return tail ? `${body}\n${tail}` : body;
}

export function print(data: Record<string, unknown>, help: string[] = []): void {
  process.stdout.write(`${render(data, help)}\n`);
}

/** 長文字截斷並附大小提示（AXI 原則 3）。 */
export function truncate(text: string, max: number, full: boolean): string {
  if (full || text.length <= max) return text;
  return `${text.slice(0, max)}…（已截斷，共 ${text.length} 字；加 --full 看全文）`;
}

export class UsageError extends Error {
  readonly help: string[];
  constructor(message: string, help: string[] = []) {
    super(message);
    this.name = "UsageError";
    this.help = help;
  }
}

// 掛在外面而不是放進 LawpjError：core 的型別形狀不因 CLI 的建議指令而變
const errorHelp = new WeakMap<LawpjError, string[]>();

/** 寫入「結果不明」或「寫了但沒核對到」時，附上該指令要先查什麼。 */
export async function withHelp<T>(write: Promise<T>, help: string[]): Promise<T> {
  try {
    return await write;
  } catch (e) {
    if (e instanceof LawpjError && (isUnknownOutcome(e.message) || e.message.startsWith(UNVERIFIED_WRITE))) errorHelp.set(e, help);
    throw e;
  }
}

export function renderError(e: unknown): { text: string; exitCode: number } {
  if (e instanceof UsageError) {
    return { text: render({ error: { code: "usage", message: e.message } }, e.help), exitCode: EXIT_USAGE };
  }
  if (e instanceof LawpjError) {
    const err: Record<string, unknown> = compact({ code: e.code, message: e.message, status: e.status, hint: e.hint });
    if (e.code === "ambiguous" && Array.isArray(e.details)) err.candidates = e.details;
    return { text: render({ error: err }, errorHelp.get(e)), exitCode: EXIT_ERROR };
  }
  const code = (e as { code?: string } | null)?.code;
  if (typeof code === "string" && code.startsWith("ERR_PARSE_ARGS")) {
    return {
      text: render({ error: { code: "usage", message: (e as Error).message } }, ["加 --help 看這個指令的用法"]),
      exitCode: EXIT_USAGE,
    };
  }
  const message = e instanceof Error ? e.message : String(e);
  return { text: render({ error: { code: "internal", message } }), exitCode: EXIT_ERROR };
}
