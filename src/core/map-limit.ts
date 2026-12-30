// core 內部用，不從 index.ts 匯出。

/** 讀取 LawPJ 時同時在途的上限。 */
export const CONCURRENCY = 6;

/**
 * 有限並行的 map（保留輸入順序）。有失敗時丟**輸入順序**最前的那個錯誤，不是最先發生的——
 * 和逐筆跑報同一筆。失敗後不再開新的項目（它們排在失敗那筆後面），已在途的等完。
 */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const errors = new Map<number, unknown>();
  const worker = async () => {
    while (errors.size === 0 && next < items.length) {
      const i = next++;
      try {
        out[i] = await fn(items[i]!);
      } catch (error) {
        errors.set(i, error);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (errors.size > 0) throw errors.get(Math.min(...errors.keys()));
  return out;
}
