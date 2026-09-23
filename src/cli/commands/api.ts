// api get：唯讀逃生口，打 pj-axi 還沒包成指令的端點（探索用）。
// 只收相對路徑：client 遇到完整網址會照打，等於把 API key header 送到任意主機。
// 開頭的 / 可省略——Git Bash 會把 / 開頭的參數改寫成 C:/Program Files/Git/...（MSYS 路徑轉換）。

import type { Query } from "../../core/index.ts";
import { bool, type Command, needPositional, type Values } from "../command.ts";
import { print, UsageError } from "../output.ts";

/** `--query k=v`（可重複）→ Query。只在第一個 `=` 切（值可能含逗號或 `=`）；同鍵重複就收成陣列。 */
export function queryArgs(v: Values[string]): Query {
  const items = v === undefined ? [] : Array.isArray(v) ? v : [v];
  const out: Record<string, string | string[]> = {};
  for (const item of items) {
    const s = String(item);
    const eq = s.indexOf("=");
    if (eq <= 0) throw new UsageError(`--query 要 k=v：${s}`);
    const k = s.slice(0, eq);
    const val = s.slice(eq + 1);
    const prev = out[k];
    out[k] = prev === undefined ? val : [...(Array.isArray(prev) ? prev : [prev]), val];
  }
  return out;
}

export const apiGet: Command = {
  name: "api get",
  summary: "唯讀：GET 任一 LawPJ 端點並以 TOON 輸出原始回應（探索用）",
  usage: "pj-axi api get <path> [--query k=v]... [--no-set-filter]",
  options: { query: { type: "string", multiple: true }, "no-set-filter": { type: "boolean" } },
  notes: [
    "path 是相對路徑且帶 .json，開頭的 / 可省略（Git Bash 請省略）：issues/214808.json、projects/12961/versions.json。不收完整網址。",
    "query 用 --query 傳、不要寫進 path：--query include=children,relations --query limit=5",
    "預設會帶 set_filter=1（Easy Redmine 不帶會亂套過濾）；要看原始行為加 --no-set-filter。",
    "不分頁的端點（例 /activity.json）會整包輸出，記得帶 limit。只能 GET，沒有寫入。",
  ],
  async run(ctx, v, positionals) {
    const raw = needPositional(positionals, 0, "path", this.usage);
    if (/^[A-Za-z]:[\\/]/.test(raw)) {
      throw new UsageError(`path 被轉成了 Windows 路徑：${raw}`, [
        "Git Bash 會把 / 開頭的參數改寫成磁碟路徑；去掉開頭的 /（例：issues/214808.json）或設 MSYS_NO_PATHCONV=1",
      ]);
    }
    if (raw.includes("://") || raw.startsWith("//")) {
      throw new UsageError(`只收 LawPJ 上的相對路徑，不收完整網址（免得金鑰送到別的主機）：${raw}`, [this.usage]);
    }
    const path = raw.startsWith("/") ? raw : `/${raw}`;
    if (path.includes("?")) throw new UsageError("query 請用 --query k=v 傳，不要寫在 path 裡", [this.usage]);
    const query = queryArgs(v.query);
    const data = await ctx().client.get<unknown>(path, query, { setFilter: !bool(v["no-set-filter"]) });
    print({ mode: "raw", path, response: data }, ["找到有用的端點就包成正式指令（core 函式＋CLI），別長期依賴 api get"]);
  },
};
