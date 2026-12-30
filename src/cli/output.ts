// AXI 輸出層：TOON 本體＋尾端 help[]；錯誤一律結構化寫 stdout（代理不讀 stderr 也看得到）。

import { encode } from "@toon-format/toon";
import { LawpjError, needsCheck, UNKNOWN_WAIT } from "../core/index.ts";

export const EXIT_OK = 0;
export const EXIT_ERROR = 1;
export const EXIT_USAGE = 2;

/** 以 `undefined` 移除空欄位，讓 TOON 表格不出現一堆空格子。 */
export function compact<T extends Record<string, unknown>>(o: T): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== "") out[k] = v;
  return out as Partial<T>;
}

// 第一條遮 http(s) 網址 @ 前的任何東西；其他協定要有冒號（密碼）才遮，`ssh://git@host` 這種不動。
// 字元不含括號、逗號與分號，免得把緊接在網址後面的文字也吃掉
const USERINFO = [
  /(https?:\/\/)[A-Za-z0-9._~%!$&*+=:@-]+@/gi,
  /([a-z][a-z0-9+.-]*:\/\/)[A-Za-z0-9._~%!$&*+=@-]*:[A-Za-z0-9._~%!$&*+=:@-]*@/gi,
];

/** 遮掉金鑰與網址帳密。`print` 會自己套用；寫到別處的內容要先過這裡。 */
export function maskText(text: string): string {
  const key = (process.env.LAWPJ_API_KEY ?? "").trim();
  // 太短的不是金鑰，整串替換只會把輸出弄花
  const out = key.length >= 8 ? text.replaceAll(key, "***") : text;
  return USERINFO.reduce((s, re) => s.replace(re, "$1***@"), out);
}

function mask(v: unknown): unknown {
  if (typeof v === "string") return maskText(v);
  if (Array.isArray(v)) return v.map(mask);
  if (v === null || typeof v !== "object" || "toJSON" in v) return v;
  return Object.fromEntries(
    Object.entries(v).map(([k, x]) => [maskText(k), /^api_key$/i.test(k) && x !== undefined ? "***" : mask(x)]),
  );
}

export function renderHelp(help: string[]): string {
  if (help.length === 0) return "";
  return `help[${help.length}]:\n${help.map((h) => `  - ${h}`).join("\n")}`;
}

export function render(data: Record<string, unknown>, help: string[] = []): string {
  const body = encode(mask(data));
  const tail = renderHelp(help.map(maskText));
  return tail ? `${body}\n${tail}` : body;
}

/**
 * 批次寫入的逐筆進度：做完一筆就寫 stdout，行程在中途被中止時才看得到送到哪。
 * `send` 在送出前呼叫，`done` 在拿到結果後呼叫。
 */
export function writeProgress(total: number, check: string) {
  let n = 0;
  const line = (text: string) => process.stdout.write(`${maskText(text.replace(/\s+/g, " "))}\n`);
  // 這行不能含 UNKNOWN_OUTCOME：它每次都印，會讓照那串字判斷的人把成功的批次當成要查
  line(`# 逐筆寫入 ${total} 筆。中途被中止時：只有「送出」沒有「結果」的那筆不知道有沒有寫進去，沒有「送出」的沒送；不要整份重跑，先查（${check}）。${UNKNOWN_WAIT}`);
  return {
    send(what: string) {
      line(`送出 ${++n}/${total}：${what}`);
    },
    done(outcome: string) {
      line(`結果 ${n}/${total}：${outcome}`);
    },
  };
}

export function print(data: Record<string, unknown>, help: string[] = []): void {
  process.stdout.write(`${render(data, help)}\n`);
}

/** 認得 `truncate` 附的提示；兩邊的字要一起改。 */
export const TRUNCATION_MARK = /…（已截斷，共 \d+ 字；加 --full 看全文）/;

/** 長文字截斷並附大小提示（AXI 原則 3）。 */
export function truncate(raw: string, max: number, full: boolean): string {
  // 先遮再截：切在金鑰中間，輸出端就認不出來了
  const text = maskText(raw);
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

/** 寫入「結果不明」或「寫了但沒核對到」時，附上該指令要先查什麼。`always`：前面已有寫入送出，任何失敗都要查。 */
export async function withHelp<T>(write: Promise<T>, help: string[], always = false): Promise<T> {
  try {
    return await write;
  } catch (e) {
    if (e instanceof LawpjError && (always || needsCheck(e.message))) errorHelp.set(e, help);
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
