// LawPJ HTTP 客戶端：注入 fetch、統一認證與 set_filter、把錯誤收斂成 LawpjError。
//
// 刻意不依賴 DOM 或 node 的型別：SlimeKit（WebView，注入 plugin-http 的 fetch）與
// CLI（node 的全域 fetch）共用這一份。

export type FetchInit = {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  /** 逾時時中止。不轉傳它的 fetch 只是被放棄等待，底層請求仍在跑。 */
  signal?: AbortSignalLike;
};

export type AbortSignalLike = { readonly aborted: boolean };

export type FetchResponse = {
  ok: boolean;
  status: number;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
  /** 沒被跟隨的 3xx 的 `Location`。自己跟隨轉址的 fetch 不用給。 */
  location?: string;
};

export type FetchLike = (url: string, init?: FetchInit) => Promise<FetchResponse>;

export const DEFAULT_BASE_URL = "https://lawpj.lawbroker.com.tw";
/** 每個請求的時限（毫秒），含讀回應內容。 */
export const TIMEOUT_MS = 30_000;
/** 上傳（`/uploads.json`）與下載要傳整個檔案。 */
export const FILE_TIMEOUT_MS = 120_000;

export type LawpjErrorCode =
  | "no_api_key"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "validation"
  | "ambiguous"
  | "invalid_input"
  | "http_error"
  | "network";

export class LawpjError extends Error {
  readonly code: LawpjErrorCode;
  readonly status: number | undefined;
  readonly hint: string | undefined;
  readonly details: unknown;

  constructor(
    code: LawpjErrorCode,
    message: string,
    opts: { status?: number; hint?: string; details?: unknown } = {},
  ) {
    super(message);
    this.name = "LawpjError";
    this.code = code;
    this.status = opts.status;
    this.hint = opts.hint;
    this.details = opts.details;
  }
}

export const API_KEY_HINT =
  '設定環境變數 LAWPJ_API_KEY（個人 Redmine API Key，40 字元；在 LawPJ「我的帳戶」頁右側取得）。' +
  'Windows：開始功能表搜尋「編輯您的帳戶的環境變數」，新增使用者變數，設完要重開終端機／app。' +
  '不要把金鑰打在命令列或貼進對話。';

export const NETWORK_HINT = "確認在公司內網或 VPN，並檢查 LAWPJ_BASE_URL。";

// 批次寫入把錯誤收成字串（`results[].error`），呼叫端只能靠訊息裡的這段字認出「不能直接重送」。
export const UNKNOWN_OUTCOME = "結果不明，可能已寫入";
/** 寫入已成功、只是讀回核對沒做成。 */
export const UNVERIFIED_WRITE = "PUT 成功但讀回失敗";
/** 結果不明時的查法：用戶端放棄等待後，伺服器可能才寫完，只查一次會誤判成沒寫入。 */
export const UNKNOWN_WAIT = "伺服器可能還在處理，隔幾分鐘再查一次，兩次都沒有才重送";
/** 批次寫入遇到結果不明就停下，之後那些筆的 `error`。 */
export const HELD_BACK = "前面有一筆結果不明，未送出";

export const isUnknownOutcome = (message: string | undefined): boolean => !!message?.includes(UNKNOWN_OUTCOME);
/** 寫入結果不明，或寫了沒核對到：重送之前要先查現況。 */
export const needsCheck = (message: string | undefined): boolean =>
  isUnknownOutcome(message) || !!message?.includes(UNVERIFIED_WRITE);

const UNKNOWN_HINT = `先查現況確認有沒有寫進去，不要直接重送；${UNKNOWN_WAIT}。`;
const HTML_HINT = "回應是 HTML，可能是公司代理或登入頁。";

/** 伺服器回了成功、內容卻不是預期的樣子：寫入可能已經做完。 */
export function unknownWriteError(method: string, path: string, reason: string, opts: { status?: number; html?: boolean } = {}): LawpjError {
  return new LawpjError("http_error", `${method} ${path} ${UNKNOWN_OUTCOME}：${reason}`, {
    status: opts.status,
    hint: `${UNKNOWN_HINT}${opts.html ? HTML_HINT : ""}`,
  });
}

// 這些代表連線根本沒建起來，請求沒送出去；其他（含認不得的）一律當成可能已送達
const NOT_SENT = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ENETUNREACH",
  "ENETDOWN",
  "EHOSTUNREACH",
  "EADDRNOTAVAIL",
  "UND_ERR_CONNECT_TIMEOUT",
  "CERT_HAS_EXPIRED",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "ERR_TLS_CERT_ALTNAME_INVALID",
]);

const CAUSE_TEXT: Record<string, string> = {
  ENOTFOUND: "找不到網域",
  EAI_AGAIN: "找不到網域",
  ECONNREFUSED: "連線被拒",
  ECONNRESET: "連線中斷",
  EPIPE: "連線中斷",
  UND_ERR_SOCKET: "連線中斷",
  ETIMEDOUT: "逾時",
  UND_ERR_CONNECT_TIMEOUT: "逾時",
};

type ErrorLike = { message?: unknown; code?: unknown; cause?: unknown; errors?: unknown };

/** node 的 fetch 只丟「fetch failed」，原因藏在 `cause`（多位址時再包一層 `errors`）。 */
function networkCause(e: unknown): { code: string; text: string } {
  const top = (typeof e === "object" && e !== null ? e : {}) as ErrorLike;
  let inner = (typeof top.cause === "object" && top.cause !== null ? top.cause : top) as ErrorLike;
  if (!inner.code && Array.isArray(inner.errors) && inner.errors[0]) inner = inner.errors[0] as ErrorLike;
  // DOMException（逾時、中止）的 code 是舊式數字，不是系統錯誤代碼
  const code = typeof inner.code === "string" ? inner.code : "";
  const raw = String(inner.message || code || (e instanceof Error ? e.message : e));
  const label = CAUSE_TEXT[code] ?? (/CERT|TLS/.test(code) ? "憑證驗證失敗" : "");
  return { code, text: label ? `${label}（${raw}）` : raw };
}

export type QueryValue = string | number | boolean | undefined | null | readonly (string | number)[];
export type Query = Record<string, QueryValue>;

export type Client = {
  readonly baseUrl: string;
  /** GET JSON。預設帶 `set_filter=1`（Easy Redmine 不帶會亂套過濾、靜默漏資料）。 */
  get<T>(path: string, query?: Query, opts?: { setFilter?: boolean }): Promise<T>;
  /** GET 純文字（atom feed 等）。 */
  getText(path: string, query?: Query): Promise<string>;
  /** 下載二進位；給 `/` 開頭的路徑，或和 baseUrl 同來源的絕對網址（附件的 content_url），其他一律拒絕。 */
  getBytes(pathOrUrl: string): Promise<Uint8Array>;
  /** POST／PUT／DELETE JSON。成功但沒有 body 時回 undefined。 */
  send<T>(method: "POST" | "PUT" | "DELETE", path: string, body?: unknown): Promise<T | undefined>;
  /** POST 原始位元組（`/uploads.json`）。 */
  postBytes<T>(path: string, bytes: Uint8Array, query?: Query): Promise<T>;
};

/** 組 query string。陣列值：鍵以 `[]` 結尾就重複鍵，否則逗號串接（Redmine 的 `issue_id=1,2`）。 */
export function buildQuery(query: Query | undefined): string {
  if (!query) return "";
  const parts: string[] = [];
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null) continue;
    if (Array.isArray(v)) {
      if (k.endsWith("[]")) {
        for (const item of v) parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(item))}`);
      } else if (v.length > 0) {
        parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(v.join(","))}`);
      }
      continue;
    }
    parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  }
  return parts.length ? `?${parts.join("&")}` : "";
}

/** errors 陣列的一項轉成文字：字串原樣，其他（Easy Gantt 會回物件）整個 JSON 化，不猜欄位名。 */
function errorItemText(item: unknown): string {
  if (typeof item === "string") return item;
  try {
    const json = JSON.stringify(item);
    if (json !== undefined) return json.length > 300 ? `${json.slice(0, 300)}…` : json;
  } catch {
    // 循環參照之類，落到下面
  }
  return String(item);
}

/** 從 Redmine 的錯誤回應抽出可讀訊息（`{"errors":[...]}` 優先，其次原文前 200 字）。 */
export function extractErrorMessage(status: number, body: string): string {
  const trimmed = body.trim();
  if (trimmed.startsWith("{")) {
    try {
      const data = JSON.parse(trimmed) as { errors?: unknown };
      if (Array.isArray(data.errors) && data.errors.length > 0) {
        return data.errors.map(errorItemText).join("；");
      }
    } catch {
      // 不是合法 JSON，落到下面
    }
  }
  if (trimmed.startsWith("<")) return `HTTP ${status}（回應是 HTML 頁面）`;
  return trimmed ? `HTTP ${status} ${trimmed.slice(0, 200)}` : `HTTP ${status}`;
}

// 型別上 core 沒有 DOM／node，但兩邊的執行環境都有這些
const runtime = globalThis as unknown as {
  URL: new (url: string, base?: string) => { origin: string };
  AbortController: new () => { signal: AbortSignalLike; abort(): void };
  // 計時器要掛在 globalThis 上呼叫：WebView 裡拆下來呼叫會丟 Illegal invocation
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(timer: unknown): void;
};

/** 一次請求的時限，送出和讀內容共用。fetch 不一定理會 signal，所以除了中止，等待的一方也要自己放棄。 */
function startDeadline(ms: number) {
  const controller = new runtime.AbortController();
  let timer: unknown;
  const expired = new Promise<never>((_, reject) => {
    timer = runtime.setTimeout(() => {
      // 先拒絕再中止：中止讓 fetch 丟出的錯誤才不會蓋過逾時訊息
      reject(new Error(`逾時（超過 ${ms / 1000} 秒沒有回應）`));
      controller.abort();
    }, ms);
  });
  return {
    signal: controller.signal,
    wait: <T>(work: Promise<T>): Promise<T> => Promise.race([work, expired]),
    abort: () => controller.abort(),
    clear: () => runtime.clearTimeout(timer),
  };
}

/** 解析不了（含沒給 base 的相對值）就回 undefined。 */
function originOf(url: string, base?: string): string | undefined {
  try {
    return new runtime.URL(url, base).origin;
  } catch {
    return undefined;
  }
}

/** 只講目標的來源：完整的 Location 可能帶登入權杖。 */
function redirectError(method: string, path: string, status: number, to: string | undefined, writes: boolean): LawpjError {
  // 轉址的一方可能已經收下內容才叫人改去別處
  const head = `${method} ${path} ${writes ? `${UNKNOWN_OUTCOME}：` : "失敗："}`;
  const msg = `${head}HTTP ${status} ${to ? `被轉到 ${to}` : "轉址（沒有目標位址）"}，沒有跟過去`;
  const hint = `${writes ? UNKNOWN_HINT : ""}確認 LAWPJ_BASE_URL；也可能是公司代理或登入頁。金鑰沒有送到轉址的目標。`;
  return new LawpjError("http_error", msg, { status, hint });
}

function errorFor(method: string, path: string, status: number, body: string, writes: boolean): LawpjError {
  // 500 可能是存檔之後、產生回應時才出錯；502／504 是閘道已把請求轉給 LawPJ。寫入有沒有做完都無從得知
  const unknown = writes && (status === 500 || status === 502 || status === 504);
  const msg = `${method} ${path} ${unknown ? `${UNKNOWN_OUTCOME}：` : "失敗："}${extractErrorMessage(status, body)}`;
  const html = body.trim().startsWith("<");
  const withHtml = (hint: string) => (html ? `${hint}${HTML_HINT}` : hint);
  // 原始回應留在 details（截 2000 字），訊息格式化漏掉的細節還查得到
  const details = body.length > 2000 ? `${body.slice(0, 2000)}…` : body;
  if (status === 401) {
    return new LawpjError("unauthorized", msg, { status, details, hint: `API key 無效或過期。${API_KEY_HINT}` });
  }
  if (status === 403) {
    return new LawpjError("forbidden", msg, {
      status,
      details,
      hint: withHtml("你的帳號沒有這個操作的權限（或該資源不允許此動作）。"),
    });
  }
  if (status === 404) return new LawpjError("not_found", msg, { status, details, hint: withHtml("查無或沒有權限。") });
  if (status === 422) {
    return new LawpjError("validation", msg, {
      status,
      details,
      // 只說「被拒」，原因交給前面 LawPJ 回的訊息——之前列舉幾種猜測，結果真正原因（沒填預估）不在其中
      hint: "LawPJ 拒絕了這筆資料，原因見前面 LawPJ 回的訊息（reason 欄）。",
    });
  }
  const hint = `${unknown ? UNKNOWN_HINT : ""}${html ? HTML_HINT : ""}`;
  return new LawpjError("http_error", msg, { status, details, hint: hint || undefined });
}

/** 沒拿到完整回應。`writes`＝這個請求可能已經改到資料。 */
function networkError(method: string, path: string, e: unknown, writes: boolean): LawpjError {
  const { text } = networkCause(e);
  return new LawpjError("network", `${method} ${path} ${writes ? UNKNOWN_OUTCOME : "連線失敗"}：${text}`, {
    hint: writes ? `${UNKNOWN_HINT}${NETWORK_HINT}` : NETWORK_HINT,
  });
}

/** `timeoutMs` 給了就套用到每個請求；不給時一般 `TIMEOUT_MS`、上傳與下載 `FILE_TIMEOUT_MS`。 */
export function createClient(opts: { apiKey: string; fetch: FetchLike; baseUrl?: string; timeoutMs?: number }): Client {
  const apiKey = opts.apiKey.trim();
  if (!apiKey) throw new LawpjError("no_api_key", "未設定 LawPJ API key", { hint: API_KEY_HINT });
  const baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
  const doFetch = opts.fetch;

  // 伺服器回的內容要在截斷之前遮掉金鑰，否則切在中間會留下半截；太短的不是金鑰，整串替換只會弄花訊息
  const scrub = (text: string) => (apiKey.length >= 8 ? text.replaceAll(apiKey, "***") : text);

  // 金鑰只跟著請求到 baseUrl 的來源。不以 / 開頭的值不能接在 baseUrl 後面：`.x`、`@x` 會換掉主機
  function urlOf(pathOrUrl: string): string {
    if (pathOrUrl.startsWith("/")) return `${baseUrl}${pathOrUrl}`;
    const target = originOf(pathOrUrl);
    const own = originOf(baseUrl);
    if (target !== undefined && target === own) return pathOrUrl;
    throw new LawpjError(
      "http_error",
      `附件網址指向 ${target ?? "無法辨認的位址"}，和 LAWPJ_BASE_URL（${own}）不是同一個來源，沒有帶金鑰去下載`,
    );
  }

  // writes＝false：非 GET 但不會改到任何看得到的資料（/uploads.json 只是暫存位元組）
  // 內容在這裡讀：逾時與斷線也可能發生在收到狀態之後
  async function call<T>(
    method: string,
    path: string,
    init: FetchInit,
    read: (res: FetchResponse) => Promise<T>,
    { writes = method !== "GET", file = false } = {},
  ): Promise<{ status: number; body: T }> {
    const url = urlOf(path);
    const limit = startDeadline(opts.timeoutMs ?? (file ? FILE_TIMEOUT_MS : TIMEOUT_MS));
    try {
      let res: FetchResponse;
      try {
        res = await limit.wait(
          doFetch(url, {
            ...init,
            method,
            headers: { "X-Redmine-API-Key": apiKey, ...(init.headers ?? {}) },
            signal: limit.signal,
          }),
        );
      } catch (e) {
        throw networkError(method, path, e, writes && !NOT_SENT.has(networkCause(e).code));
      }
      if (res.status >= 300 && res.status < 400) {
        // 內容不讀；中止才不會讓連線拖住行程
        limit.abort();
        const to = res.location ? originOf(res.location, url) : undefined;
        throw redirectError(method, path, res.status, to, writes);
      }
      // 被拒的回應讀不到內文時，仍以狀態碼回報：伺服器已經明確說沒做
      if (!res.ok) throw errorFor(method, path, res.status, scrub(await limit.wait(res.text()).catch(() => "")), writes);
      try {
        return { status: res.status, body: await limit.wait(read(res)) };
      } catch (e) {
        // 收到回應代表請求送到了，這時的原因代碼不能再當成「沒送出」
        throw networkError(method, path, e, writes);
      }
    } finally {
      limit.clear();
    }
  }

  const readText = (res: FetchResponse) => res.text();

  function parseJson<T>(method: string, path: string, res: { status: number; body: string }, writes = false): T | undefined {
    const text = res.body.trim();
    if (!text) return undefined;
    try {
      return JSON.parse(text) as T;
    } catch {
      const reason = `回應不是 JSON：${scrub(text).slice(0, 120)}`;
      if (writes) throw unknownWriteError(method, path, reason, { status: res.status, html: text.startsWith("<") });
      throw new LawpjError("http_error", `${method} ${path} ${reason}`, {
        status: res.status,
        hint: text.startsWith("<") ? HTML_HINT : undefined,
      });
    }
  }

  return {
    baseUrl,
    async get<T>(path: string, query?: Query, o?: { setFilter?: boolean }): Promise<T> {
      const q: Query = o?.setFilter === false ? { ...query } : { ...query, set_filter: 1 };
      const full = `${path}${buildQuery(q)}`;
      const res = await call("GET", full, { headers: { Accept: "application/json" } }, readText);
      const data = parseJson<T>("GET", path, res);
      if (data === undefined) throw new LawpjError("http_error", `GET ${path} 回應是空的`);
      return data;
    },
    async getText(path: string, query?: Query): Promise<string> {
      return (await call("GET", `${path}${buildQuery(query)}`, {}, readText)).body;
    },
    async getBytes(pathOrUrl: string): Promise<Uint8Array> {
      const res = await call("GET", pathOrUrl, {}, (r) => r.arrayBuffer(), { file: true });
      return new Uint8Array(res.body);
    },
    async send<T>(method: "POST" | "PUT" | "DELETE", path: string, body?: unknown): Promise<T | undefined> {
      const init: FetchInit = { headers: { Accept: "application/json" } };
      if (body !== undefined) {
        init.headers = { ...init.headers, "Content-Type": "application/json" };
        init.body = JSON.stringify(body);
      }
      return parseJson<T>(method, path, await call(method, path, init, readText), true);
    },
    async postBytes<T>(path: string, bytes: Uint8Array, query?: Query): Promise<T> {
      const full = `${path}${buildQuery(query)}`;
      const init: FetchInit = {
        headers: { Accept: "application/json", "Content-Type": "application/octet-stream" },
        body: bytes,
      };
      const res = await call("POST", full, init, readText, { writes: false, file: true });
      const data = parseJson<T>("POST", path, res);
      if (data === undefined) throw new LawpjError("http_error", `POST ${path} 回應是空的`);
      return data;
    },
  };
}

/** 分頁抓完：Redmine 列表回 `{<key>: [...], total_count, offset, limit}`。 */
export async function fetchAllPages<T>(
  client: Client,
  path: string,
  key: string,
  query: Query = {},
  opts: { pageSize?: number; max?: number } = {},
): Promise<{ items: T[]; totalCount: number }> {
  const pageSize = opts.pageSize ?? 100;
  const max = opts.max ?? Number.POSITIVE_INFINITY;
  const items: T[] = [];
  let offset = 0;
  let totalCount = 0;
  for (;;) {
    const page = await client.get<Record<string, unknown>>(path, { ...query, limit: pageSize, offset });
    const rows = (page[key] as T[] | undefined) ?? [];
    totalCount = Number(page.total_count ?? rows.length);
    items.push(...rows);
    offset += rows.length;
    if (rows.length === 0 || offset >= totalCount || items.length >= max) break;
  }
  return { items: items.slice(0, max), totalCount };
}
