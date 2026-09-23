// 活動紀錄（Easy 的 `/activity.json`）：某人「寫入過」的事件流。**不含瀏覽**。

import type { Client } from "./client.ts";
import { toLocal } from "./dates.ts";

export type ActivityType = "issue" | "issue-edit" | "issue-note" | "issue-closed" | "attachment" | "time-entry" | string;

export type ActivityEvent = {
  id: number;
  type: ActivityType;
  title: string;
  /** 從標題解析出的 issue 編號（`#214808: 任務: …`、`1.00 小時 (#210326: …)`）。 */
  issueId?: number;
  /** UTC 原值。 */
  datetime: string;
  /** 台灣時間的日期與時分。 */
  localDate: string;
  localTime: string;
};

type RawEvent = { id: number; type: string; title: string; datetime: string; author_id?: number };

export function parseActivityEvents(raw: RawEvent[]): ActivityEvent[] {
  return raw.map((e) => {
    const local = toLocal(e.datetime);
    const m = /#(\d+)/.exec(e.title);
    return {
      id: e.id,
      type: e.type,
      title: e.title,
      issueId: m ? Number(m[1]) : undefined,
      datetime: e.datetime,
      localDate: local.date,
      localTime: local.time,
    };
  });
}

/**
 * 某人的活動紀錄，可限定台灣時間的某一天。`from` 參數在這台語意不明（實測像截止日），
 * 所以一律抓回來自己依 datetime 篩。
 */
export async function listActivity(
  client: Client,
  userId: number,
  opts: { date?: string } = {},
): Promise<ActivityEvent[]> {
  const data = await client.get<{ events?: RawEvent[] }>("/activity.json", { user_id: userId }, { setFilter: false });
  const events = parseActivityEvents(data.events ?? []);
  return opts.date ? events.filter((e) => e.localDate === opts.date) : events;
}
