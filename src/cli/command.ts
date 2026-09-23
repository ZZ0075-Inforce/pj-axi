// 指令的共用型別與小工具。

import type { ParseArgsConfig } from "node:util";
import { isDate, todayLocal } from "../core/index.ts";
import type { Ctx } from "./context.ts";
import { UsageError } from "./output.ts";

export type Options = NonNullable<ParseArgsConfig["options"]>;
export type Values = Record<string, string | boolean | (string | boolean)[] | undefined>;

export type Command = {
  /** 例：`issue get`。 */
  name: string;
  summary: string;
  usage: string;
  options: Options;
  /** 說明文字尾的補充（例：plan JSON 格式）。 */
  notes?: string[];
  run(ctx: () => Ctx, values: Values, positionals: string[]): Promise<void>;
};

export const str = (v: Values[string]): string | undefined => (typeof v === "string" ? v : undefined);
export const bool = (v: Values[string]): boolean => v === true;

/** `--date today` 或 `YYYY-MM-DD`。 */
export function dateArg(v: Values[string], name: string): string | undefined {
  const s = str(v);
  if (s === undefined) return undefined;
  if (s === "today") return todayLocal();
  if (!isDate(s)) throw new UsageError(`--${name} 要 YYYY-MM-DD 或 today：${s}`);
  return s;
}

export function intArg(v: Values[string], name: string): number | undefined {
  const s = str(v);
  if (s === undefined) return undefined;
  const n = Number(s);
  if (!Number.isInteger(n) || n < 0) throw new UsageError(`--${name} 要是非負整數：${s}`);
  return n;
}

export function needPositional(positionals: string[], i: number, what: string, usage: string): string {
  const v = positionals[i];
  if (v === undefined) throw new UsageError(`缺少 ${what}`, [usage]);
  return v;
}

/** `--fields a,b` → 集合。 */
export function fieldsArg(v: Values[string]): Set<string> {
  return new Set((str(v) ?? "").split(",").map((s) => s.trim()).filter(Boolean));
}

export const APPLY_OPTION = { apply: { type: "boolean" as const } };
export const FULL_OPTION = { full: { type: "boolean" as const } };
