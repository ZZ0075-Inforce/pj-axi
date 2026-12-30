// plan 驗證共用：寫錯的鍵與值整份擋下，不略過後照寫——建錯的 issue 刪不掉、討論收不回。

import { LawpjError } from "./client.ts";

export function rejectUnknownKeys(where: string, obj: Record<string, unknown>, known: readonly string[], note = ""): void {
  const unknown = Object.keys(obj).filter((k) => !known.includes(k));
  if (unknown.length === 0) return;
  throw new LawpjError("invalid_input", `${where}有不認得的欄位：${unknown.join(", ")}`, {
    hint: `可用：${known.join(", ")}${note}`,
  });
}

export const badValue = (where: string, expected: string, got: unknown) =>
  new LawpjError("invalid_input", `${where} 要是${expected}，收到：${JSON.stringify(got)}`);

/** 只收數字與數字字串：`Number()` 會把 `true`、`[6]` 也轉成數字。其餘回 NaN。 */
export const toNumber = (v: unknown): number => (typeof v === "number" || (typeof v === "string" && v.trim() !== "") ? Number(v) : Number.NaN);
