// Textile → HTML：照 LawPJ（Redmine 4.0）網頁的顯示規則，給「送出前預覽」用。
//
// 移植自 Redmine 4.0 `lib/redcloth3.rb` 與 `application_helper.rb` 的連結處理。規則的順序與正規式的
// 怪癖都刻意保留：預覽要看得到「語法沒生效」，自己寫一套比較合理的規則反而看不出來。改之前先讀
// docs/api-notes.md「概述與討論的顯示」。沒做的：語法上色、collapse 以外的巨集、wiki／版本／commit 連結。
//
// Ruby 與 JS 正規式的差別：Ruby 的 \s 只認 ASCII 空白（全形空白不算）、^ 與 $ 一律逐行、
// [[:punct:]] 含全形標點。下面用 WS／PUNCT 明寫，並固定帶 m 旗標。

export type TextileOptions = {
  /** `!檔名!` 用到的附件圖片：回 `src`；沒有這個附件就回 undefined（網頁上是破圖）。 */
  image?(filename: string): string | undefined;
  /** `attachment:檔名` 用到的附件：有這個附件就回 true。 */
  attachment?(filename: string): boolean;
  /** `#123`、`##123` 指到的 issue；看不到或不存在就回 undefined（網頁上是純文字）。沒給時一律當作存在。 */
  issue?(id: number): { tracker: string; subject: string } | undefined;
  /** 相對連結（`/issues/123`）的網站位址。 */
  baseUrl?: string;
};

export type TextileResult = {
  html: string;
  /** 會破圖的嵌圖檔名。 */
  missingImages: string[];
  /** 寫了 `attachment:` 但網頁上不會變成連結的原文。 */
  deadAttachments: string[];
  /** 被當成縮寫說明而看不到括號內容的原文，例 `DECODE(a,b)`。 */
  hidden: string[];
  /** 這裡沒有照網頁顯示的語法（巨集、wiki 連結）。 */
  unsupported: string[];
  /** 網頁上會變成錯誤框的巨集原文。 */
  errorMacros: string[];
  /** 寫了 `{{collapse` 但格式不對、網頁上照原文顯示的那一行。 */
  brokenCollapse: string[];
};

const WS = "[ \\t\\r\\n\\f\\v]";
const NWS = "[^ \\t\\r\\n\\f\\v]";
const PUNCT = "[\\p{P}$+<=>^`|~]";
const ALNUM = "\\p{L}\\p{M}\\p{N}";

// 原版是 (?:<>|<|>|=|[()]+)+，一長串括號會讓比對時間暴增；這樣寫比對結果相同
const A_HLGN = "(?:[<>=()]+)";
const A_VLGN = "[\\-^~]";
const C_CLAS = '(?:\\([^")]+\\))';
const C_LNGE = "(?:\\[[a-z\\-_]+\\])";
const C_STYL = '(?:\\{[^{][^"}]+\\})';
const S_CSPN = "(?:\\\\\\d+)";
const S_RSPN = "(?:/\\d+)";
const A = `(?:${A_HLGN}?${A_VLGN}?|${A_VLGN}?${A_HLGN}?)`;
const S = `(?:${S_CSPN}?${S_RSPN}|${S_RSPN}?${S_CSPN}?)`;
const C = `(?:${C_CLAS}?${C_STYL}?${C_LNGE}?|${C_STYL}?${C_LNGE}?${C_CLAS}?|${C_LNGE}?${C_STYL}?${C_CLAS}?)`;

const SPAN_TAGS: [string, string][] = [
  ["**", "b"],
  ["*", "strong"],
  ["??", "cite"],
  ["-", "del"],
  ["__", "i"],
  ["_", "em"],
  ["%", "span"],
  ["+", "ins"],
  ["^", "sup"],
  ["~", "sub"],
];
const quote = (s: string) => s.replace(/[*?+^]/g, "\\$&");
const SPAN_JOIN = SPAN_TAGS.map(([rc]) => quote(rc)).join("|");
const SPANS = SPAN_TAGS.map(([rc, tag]) => ({
  tag,
  re: new RegExp(
    `(^|[>\\(]|${WS})(?!--)(${SPAN_JOIN}|)(${quote(rc)})([${ALNUM}_]|${NWS}.*?${NWS})(?!--)${quote(rc)}(${SPAN_JOIN}|)(?=${PUNCT}|<|${WS}|\\)|$)`,
    "gmu",
  ),
}));
const SPAN_ATTS = new RegExp(`^(${C})(.+)$`, "m");

const TABLE = new RegExp(`^(?:table(_?${S}${A}${C})\\. ?\\n)?^(${A}${C}\\.? ?\\|[\\s\\S]*?\\|)(\\n\\n|(?![\\s\\S]))`, "gm");
const ROW_ATTS = new RegExp(`^(${A}${C}\\. )([\\s\\S]*)`, "m");
const CELL = new RegExp(`\\|(_?${S}${A}${C}\\. ?)?((?:\\[\\[[^|\\]]*\\|[^|\\]]*\\]\\]|[^|])*?)(?=\\|)`, "g");
const LISTS = new RegExp(`^([#*]+?${C} [\\s\\S]*?)$(?![^#*])`, "gm");
const LIST_ITEM = new RegExp(`^([#*]+)(${A}${C}) ([\\s\\S]*)$`);
const QUOTES = /(?:^>+[^\n]*?(?:\n|$))+/gm;
const BLOCK_PREFIX = new RegExp(`^(([a-z]+)(\\d*))(${A}${C})\\.(?::([^ \\t\\r\\n]+))? ([\\s\\S]*)$`, "m");
const RULE = /^( ?(\* ?){3,}| ?(- ?){3,}| ?(_ ?){3,})$/gm;

const IMAGE = new RegExp(
  `(>|${WS}|^)!(<|=|>)?(${C})(?:\\. )?([^ \\t\\r\\n\\f\\v(!]+?)${WS}?(?:\\(((?:[^()]|\\([^)]+\\))+?)\\))?!` +
    `(?::(${NWS}+?)([^A-Za-z0-9_ \\t\\r\\n/;=?]*?)(?=${WS}|<|$))?`,
  "gm",
);
const LINK = new RegExp(
  `((${WS}|[\\[{(]|[!"#$%&'*+,\\-./:;=?@\\\\^_\`|~])?"(${C})([^"\\n]+?)${WS}?(?:\\(([^)]+?)\\)(?="))?":` +
    `((?:/|[a-zA-Z]+://|www\\.|mailto:)[${ALNUM}_/]${NWS}+?)(/)?([^${ALNUM}_=/;()]*?))(?=<|${WS}|$)`,
  "gmu",
);
const CODE = /([^A-Za-z0-9_])@(?:\|(\w+?)\|)?(.+?)@(?=[^A-Za-z0-9_])/g;
const AUTO_LINK = new RegExp(
  `(<\\w+[^>]*?>|[(\\[,;]|${WS}|^)(https?://|s?ftps?://|www\\.)([^<]${NWS}*?/?)((?:&gt;)?|[^${ALNUM}_=/;()\\-]*?)(?=<|${WS}|$)`,
  "gmu",
);
/** 大寫縮寫接括號：括號內容變成滑鼠停留才看得到的說明，`DECODE(a,b)` 只剩 `DECODE`。 */
const ACRONYM = /(?<![\p{L}\p{M}\p{N}_])([A-Z][A-Z0-9]+)\(([^)]*)\)/gu;
/** 緊接在文字後面的 `[數字]` 是註腳，`arr[0]` 也會中。 */
const FOOTNOTE = /(?<=[\p{L}\p{M}\p{N}_])\[(\d+?)\]/gu;
const AUTO_MAIL = /([\w.!#$%\-+/]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g;

const OFFTAGS = "code|pre|kbd|notextile";
const OFFTAG = new RegExp(`(?:(</(?:${OFFTAGS})\\b>)|(<(${OFFTAGS})\\b[^>]*>))([\\s\\S]*?)(?=</?(?:${OFFTAGS})\\b\\W|(?![\\s\\S]))`, "gi");
const ALLOWED_TAGS = new Set(["redpre", "pre", "code", "kbd", "notextile"]);
const SIMPLE_TAGS = new Set(
  "tt b i big small em strong dfn code samp kbd var cite abbr acronym a img br map q sub sup span bdo".split(" "),
);

/** Redmine 只把這些副檔名的 `!檔名!` 對到附件；webp 不在內，寫了就是破圖。 */
const INLINE_IMAGE = /^[^/"]+\.(bmp|gif|jpg|jpe|jpeg|png)$/i;
const REFERENCE = new RegExp(
  `(^|[(,\\-\\[>]|${WS})(!)?(?:##?(\\d+)(?:(?:#note)?-(\\d+))?|(attachment):("[^"]+?"|[^" \\t\\r\\n\\f\\v<>][^ \\t\\r\\n\\f\\v<>]*?))` +
    `(?=${PUNCT}[^A-Za-z0-9_/]|,|${WS}|\\]|<|$)`,
  "gmu",
);

// Redmine 4.0 的 MACROS_RE：在 textile 之前整段抽走；區塊內文要前後換行，取最近的 `}}`（所以不能巢狀）
const MACRO = /(!)?\{\{(\w+)(\(([^\n]*?)\))?(\n(?:[\s\S]*?\n)?)?\}\}/g;
/** 巨集抽走後的佔位；私用區字元不會被任何 textile 規則認走。 */
const HELD = /<p>\uE000(\d+)\uE001<\/p>|<[^<>]*>|\uE000(\d+)\uE001/g;
/** 在 issue 上用會出錯：這兩個要 wiki 頁面。 */
const ERROR_MACROS = new Set(["child_pages", "include"]);

const strip = (s: string) => s.replace(/^[ \t\r\n\f\v]+|[ \t\r\n\f\v]+$/g, "");
/** `&` 先換成記號，最後才換回來，免得同一個字被轉兩次。 */
const escapeText = (s: string) => s.replaceAll("&", "x%x%").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const escapeAttr = (s: string) => escapeText(s).replaceAll('"', "&quot;");
const unescapeText = (s: string) =>
  s.replaceAll("x%x%", "&").replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">").replace(/&#0?38;|&amp;/g, "&");

const H_ALIGN: Record<string, string> = { "<": "left", "=": "center", ">": "right", "<>": "justify" };
const V_ALIGN: Record<string, string> = { "^": "top", "-": "middle", "~": "bottom" };

/** LawPJ 只留這幾類樣式，其他（position、url()…）會被拿掉。 */
const STYLE =
  /^(color|(min-|max-)?(width|height)|border|background|padding|margin|font|text|float)(-[a-z]+)*:\s*((\d+%?|\d+px|\d+(\.\d+)?em|#[0-9a-f]+|[a-z]+)\s*)+$/i;

/** `(class#id){style}[lang]<>` 這類修飾寫法 → HTML 屬性。 */
function attributes(source: string | undefined, element = ""): string {
  if (!source) return "";
  let text = source;
  const style: string[] = [];
  let span = "";
  if (element === "td") {
    const col = /\\(\d+)/.exec(text)?.[1];
    const row = /\/(\d+)/.exec(text)?.[1];
    if (col) span += ` colspan="${col}"`;
    if (row) span += ` rowspan="${row}"`;
    const v = /[\-^~]/.exec(text)?.[0];
    if (v) style.push(`vertical-align:${V_ALIGN[v]};`);
  }
  text = text.replace(/\{([^"}]*)\}/, (_, css: string) => {
    const kept = css.split(";").map((d) => d.trim()).filter((d) => STYLE.test(d));
    if (kept.length) style.push(`${kept.join(";")};`);
    return "";
  });
  text = text.replace(/\[([a-z\-_]+?)\]/, "").replace(/\(([^()]+?)\)/, "");
  text = text.replace(/\(+/, (m) => (style.push(`padding-left:${m.length}em;`), ""));
  text = text.replace(/\)+/, (m) => (style.push(`padding-right:${m.length}em;`), ""));
  const h = /<>|<|>|=/.exec(text)?.[0];
  if (h) style.push(`text-align:${H_ALIGN[h]};`);
  return (style.length ? ` style="${style.join("")}"` : "") + span;
}

/** 把一段概述或討論轉成 LawPJ 網頁上的 HTML。輸出已跳脫，但仍應放在禁止 script 的頁面裡。 */
export function renderTextile(source: string, opts: TextileOptions = {}): TextileResult {
  const missingImages = new Set<string>();
  const deadAttachments = new Set<string>();
  const hidden = new Set<string>();
  const unsupported = new Set<string>();
  const errorMacros = new Set<string>();
  const brokenCollapse = new Set<string>();
  /** 抽走的巨集；沒有 `html` 的是網頁上會出錯的那幾個。 */
  const macros: { raw: string; html?: string }[] = [];
  const shelf: string[] = [];
  const preserved: string[] = [];
  const base = (opts.baseUrl ?? "").replace(/\/+$/, "");
  const shelve = (attrs: string) => (attrs ? ` :redsh#${shelf.push(attrs) - 1}:` : "");

  /** 把 <pre>／<code> 的內容抽走，免得裡面的符號被當成語法。 */
  function ripOffTags(text: string, escape = true): string {
    if (!/<.*>/.test(text)) return text;
    let depth = 0;
    let used = new Set<string>();
    const append = (s: string) => {
      preserved[preserved.length - 1] = (preserved.at(-1) ?? "") + (escape ? escapeText(s) : s);
      return "";
    };
    return text.replace(OFFTAG, (line: string, close: string | undefined, open: string | undefined, tag: string, after: string) => {
      if (open) {
        depth++;
        used.add(tag);
        if (depth > used.size) return append(line);
        const cls = tag === "code" ? /class=("[^"]+"|'[^']+')/i.exec(open)?.[0] : undefined;
        preserved.push(`<${tag}${cls ? ` ${cls}` : ""}>${escape ? escapeText(after) : after}`);
        return `<redpre#${preserved.length - 1}>`;
      }
      if (close && depth > 0) {
        const nested = depth > used.size;
        const out = nested ? append(line) : line;
        if (--depth === 0) used = new Set();
        return out;
      }
      return line;
    });
  }

  function holdMacros(text: string): string {
    return text.replace(MACRO, (raw: string, escaped: string | undefined, name: string, _parens, args: string | undefined, body: string | undefined) => {
      const macro = name.toLowerCase();
      if (escaped || (macro !== "collapse" && !ERROR_MACROS.has(macro))) return raw;
      let html: string | undefined;
      if (macro === "collapse") {
        const inner = renderTextile(body ?? "", opts);
        for (const [into, from] of [
          [missingImages, inner.missingImages],
          [deadAttachments, inner.deadAttachments],
          [hidden, inner.hidden],
          [unsupported, inner.unsupported],
          [errorMacros, inner.errorMacros],
          [brokenCollapse, inner.brokenCollapse],
        ] as const) {
          for (const item of from) into.add(item);
        }
        const label = args?.split(",")[0]?.trim() || "顯示";
        html = `<details class="collapse"><summary>${escapeAttr(label).replaceAll("x%x%", "&#38;")}</summary><div>${inner.html}</div></details>`;
      }
      return `\uE000${macros.push({ raw, html }) - 1}\uE001`;
    });
  }

  /** 放回巨集。`<pre>`／`<code>` 裡與標籤屬性裡的不執行，照原文。 */
  function putMacros(html: string): string {
    let off = 0;
    const literal = (i: string) => escapeAttr(unescapeText(macros[Number(i)]!.raw)).replaceAll("x%x%", "&#38;");
    return html.replace(HELD, (part: string, alone: string | undefined, inline: string | undefined) => {
      const i = alone ?? inline;
      if (i === undefined) {
        const tag = /^<(\/?)(?:pre|code)\b/i.exec(part);
        if (tag) off += tag[1] ? -1 : 1;
        return part.replace(/\uE000(\d+)\uE001/g, (_all, n: string) => literal(n));
      }
      const macro = macros[Number(i)]!;
      // 摺疊區塊是區塊元素，不能包在 <p> 裡
      if (off === 0 && macro.html !== undefined) return macro.html;
      if (off === 0) errorMacros.add(unescapeText(macro.raw));
      return alone === undefined ? literal(i) : `<p>${literal(i)}</p>`;
    });
  }

  function quotes(text: string): string {
    return text.replace(QUOTES, (match) => {
      let out = "";
      let indent = 0;
      for (const line of match.replace(/\n+$/, "").split("\n")) {
        const m = /^([> ]+)(.*)$/.exec(line);
        const level = (m?.[1] ?? "").split(">").length - 1;
        if (level !== indent) {
          out += `\n\n${level > indent ? "<blockquote>".repeat(level - indent) : "</blockquote>".repeat(indent - level)}\n\n`;
          indent = level;
        }
        out += `${m?.[2] ?? ""}\n`;
      }
      return `${out}\n${"</blockquote>".repeat(indent)}\n\n`;
    });
  }

  function table(text: string): string {
    return text.replace(TABLE, (_all, tableAtts: string | undefined, fullRow: string) => {
      const rows = fullRow
        .replace(/([^| \t\r\n\f\v])[ \t\r\n\f\v]*\n/g, "$1<br />")
        .split("\n")
        .map((line) => {
          const m = ROW_ATTS.exec(line);
          const row = m ? m[2]! : line;
          const cells = [...row.matchAll(CELL)].map(([, mod, cell]) => {
            const tag = mod?.startsWith("_") ? "th" : "td";
            return `\t\t\t<${tag}${shelve(attributes(mod, "td"))}>${cell}</${tag}>`;
          });
          return `\t\t<tr${shelve(attributes(m?.[1], "tr"))}>\n${cells.join("\n")}\n\t\t</tr>`;
        });
      return `\t<table${shelve(attributes(tableAtts, "table"))}>\n${rows.join("\n")}\n\t</table>\n\n`;
    });
  }

  function lists(text: string): string {
    const kind = (marks: string) => (marks.endsWith("#") ? "ol" : "ul");
    return text.replace(LISTS, (match) => {
      const lines = match.split("\n");
      const depth: string[] = [];
      let last = -1;
      lines.forEach((line, i) => {
        const m = LIST_ITEM.exec(line);
        if (m) {
          const marks = m[1]!;
          if (depth.length) {
            while (depth.length && depth.at(-1)!.length > marks.length) lines[i - 1] += `</li>\n\t</${kind(depth.pop()!)}>\n\t`;
            if (depth.at(-1)?.length === marks.length) lines[i - 1] += "</li>";
          }
          if (depth.at(-1) !== marks) {
            depth.push(marks);
            lines[i] = `\t<${kind(marks)}${shelve(attributes(m[2]))}>\n\t<li>${m[3]}`;
          } else {
            lines[i] = `\t\t<li>${m[3]}`;
          }
        }
        last = i;
        if (i === lines.length - 1) while (depth.length) lines[last] += `</li>\n\t</${kind(depth.pop()!)}>`;
      });
      return lines.join("\n");
    });
  }

  function prefix(text: string): string {
    const m = BLOCK_PREFIX.exec(text);
    if (!m) return text;
    const [all, tag, pre, num, atts, , content] = m;
    let out: string;
    if (tag === "p" || /^h[1-6]$/.test(tag!)) out = `\t<${tag}${shelve(attributes(atts))}>${content}</${tag}>`;
    else if (tag === "bq") out = `\t<blockquote>\n\t\t<p${shelve(attributes(atts))}>${content}</p>\n\t</blockquote>`;
    else if (pre === "fn" && num) out = `\t<p${shelve(`${attributes(atts)} class="footnote"`)}><sup>${num}</sup> ${content}</p>`;
    else return text;
    return text.slice(0, m.index) + out + text.slice(m.index + all.length);
  }

  function blocks(text: string, deepCode = false): string {
    return text
      .split(/\n{2,}(?! )/)
      .map((block) => {
        const plain = !/^[#*> ]/.test(block);
        const tag = /^<\/?(\w+).*>/m.exec(block)?.[1];
        if (tag && !SIMPLE_TAGS.has(tag)) return block;
        let blk = strip(block);
        if (!blk) return blk;
        let code = "";
        blk = blk.replace(/(?:\n(?:\n +[^\n]*)+)+/g, (indented) => {
          const inner = blocks(flushLeft(indented), plain).replace(/^([^ \t\r\n])/gm, "\t$1");
          if (!plain) return inner;
          code = inner;
          return "";
        });
        let out = blk;
        for (const rule of [table, lists, prefix, (t: string) => t.replace(RULE, "<hr />")]) out = rule(out);
        if (out === blk) out = deepCode ? `\t<pre><code>${blk}</code></pre>` : `\t<p>${blk}</p>`;
        return `${out}\n${code}`;
      })
      .join("\n\n");
  }

  function image(text: string): string {
    return text.replace(
      IMAGE,
      (all: string, start: string, align: string | undefined, atts: string, url: string, title: string | undefined, href: string | undefined, tail: string | undefined) => {
        if (/^[a-z][a-z0-9+.-]*:/i.test(url) && !/^(https?|ftp|mailto):/i.test(url)) return all;
        const name = unescapeText(url);
        let src: string | undefined = name;
        if (INLINE_IMAGE.test(name)) src = opts.image?.(name);
        else if (!/^(https?:)?\/\//i.test(name)) src = name.startsWith("/") ? `${base}${name}` : undefined;
        let out: string;
        if (src === undefined) {
          missingImages.add(name);
          out = `<span${shelve(' class="broken-image"')}>${name.replace(/[<>&"@*_+^~%\-]/g, (ch) => `&#${ch.charCodeAt(0)};`).replaceAll("&", "x%x%")}</span>`;
        } else {
          const label = title ? ` title="${escapeAttr(title)}"` : "";
          out = `<img${shelve(` src="${escapeAttr(src)}"${attributes(atts)}${label} alt="${escapeAttr(title ?? "")}"`)} />`;
        }
        if (href && /^(https?:\/\/|\/|mailto:)/i.test(href)) out = `<a${shelve(` href="${escapeAttr(href.startsWith("/") ? base + href : href)}"`)}>${out}</a>${tail ?? ""}`;
        return align ? `${start}<span${shelve(` style="float:${H_ALIGN[align]}"`)}>${out}</span>` : start + out;
      },
    );
  }

  /** 網址尾端多出來的 `)` 屬於外面的括號。 */
  function balance(url: string, post: string): [string, string] {
    const extra = url.endsWith(")") && url.split("(").length < url.split(")").length;
    return extra ? [url.slice(0, -1), `)${post}`] : [url, post];
  }

  function link(text: string): string {
    return text.replace(
      LINK,
      (all: string, _whole: string, pre: string | undefined, atts: string, label: string, title: string | undefined, rawUrl: string, slash: string | undefined, rawPost: string) => {
        if (label.includes("<br />")) return all;
        const [url, post] = balance(rawUrl, rawPost);
        if (!/^(\/|https?:\/\/|s?ftps?:\/\/|www\.|mailto:)/i.test(url)) return all;
        const href = `${url.startsWith("/") ? base : ""}${url}${slash ?? ""}`;
        const external = /^https?:\/\//.test(url) ? ' class="external"' : "";
        return `${pre ?? ""}<a${shelve(` href="${escapeAttr(href)}"${attributes(atts)}${title ? ` title="${escapeAttr(title)}"` : ""}`)}${external}>${label}</a>${post}`;
      },
    );
  }

  const code = (text: string) =>
    text.replace(CODE, (_all, before: string, _lang, content: string) => ripOffTags(`${before}<code>${content}</code>`, false));

  function spans(text: string): string {
    let out = text;
    for (const { tag, re } of SPANS) {
      out = out.replace(re, (_all, start: string, before: string, _mark: string, raw: string, after: string) => {
        const m = SPAN_ATTS.exec(raw);
        return `${start}${before}<${tag}${shelve(attributes(m?.[1]))}>${m ? m[2] : raw}</${tag}>${after}`;
      });
    }
    return out;
  }

  function autoLink(text: string): string {
    return text
      .replace(AUTO_LINK, (all: string, lead: string, proto: string, rawUrl: string, rawPost: string) => {
        if (/^<a\s/i.test(lead)) return all;
        const [url, post] = balance(rawUrl, rawPost);
        const href = `${proto === "www." ? "http://www." : proto}${url}`;
        return `${lead}<a class="external"${shelve(` href="${escapeAttr(href)}"`)}>${proto}${url}</a>${post}`;
      })
      .replace(AUTO_MAIL, (mail: string, _m, at: number, whole: string) => {
        const before = whole.slice(0, at);
        if (before.lastIndexOf("<a") > before.lastIndexOf("</a>")) return mail;
        return `<a class="email"${shelve(` href="mailto:${escapeAttr(mail)}"`)}>${mail}</a>`;
      });
  }

  function glyphs(html: string): string {
    let off = 0;
    return html.replace(/(<(\/?)(\w+)[^\n>]*>)|[^<]+|</g, (part: string, tagText: string | undefined, close: string | undefined, name: string | undefined) => {
      if (tagText) {
        if (/^(code|pre|kbd|notextile)$/i.test(name!)) off += close ? -1 : 1;
        return part;
      }
      if (off > 0) return part;
      return part
        .replace(ACRONYM, (_all, word: string, inside: string) => {
          if (inside) hidden.add(`${word}(${unescapeText(inside)})`);
          return `<abbr${shelve(` title="${escapeAttr(inside)}"`)}>${word}</abbr>`;
        })
        .replace(FOOTNOTE, '<sup><a href="#fn$1">$1</a></sup>');
    });
  }

  /** `#123` 與 `attachment:檔名`。只碰標籤外、且不在 <pre>／<code>／<a> 裡的文字。 */
  function references(html: string): string {
    const stack: string[] = [];
    // 前導字元可以是標籤的 `>`，所以連同前面那個標籤一起看
    return html.replace(/(<\/?(\w+)[^>]*>)|[^<]+|</g, (part: string, tagText: string | undefined, name: string | undefined, at: number) => {
      if (tagText && name) {
        if (/^(pre|code|a)$/i.test(name)) {
          if (tagText.startsWith("</")) stack.pop();
          else stack.push(name);
        }
        return part;
      }
      if (stack.length) return part;
      const lead = at > 0 && html[at - 1] === ">" ? ">" : "";
      const follow = html[at + part.length] === "<" ? "<" : "";
      const out = (lead + part + follow).replace(
        REFERENCE,
        (all: string, before: string, escaped: string | undefined, issueId: string | undefined, comment: string | undefined, _kind: string | undefined, file: string | undefined) => {
          if (escaped) return before + all.slice(before.length + 1);
          if (issueId) {
            const found = opts.issue?.(Number(issueId));
            if (opts.issue && !found) return all;
            // `##123` 是 Easy Redmine 的寫法：連結文字換成「追蹤類型 #編號」，後面接標題
            const full = found && all.startsWith("##", before.length);
            const label = full ? `${escapeText(found.tracker.trim())} #${issueId}` : all.slice(before.length);
            const tail = full ? `: ${escapeText(found.subject)}` : "";
            const target = `${base}/issues/${issueId}${comment ? `#note-${comment}` : ""}`;
            return `${before}<a class="issue" href="${escapeAttr(target)}"${found ? ` title="${escapeAttr(found.subject)}"` : ""}>${label}</a>${tail}`;
          }
          const filename = unescapeText(file!.replace(/^"|"$/g, ""));
          if (!opts.attachment?.(filename)) return all;
          return `${before}<a class="attachment">${escapeText(filename)}</a>`;
        },
      );
      for (const m of part.matchAll(/(?<!!)\{\{collapse\b[^\n]*/gi)) brokenCollapse.add(unescapeText(m[0]));
      for (const m of part.matchAll(/!?\{\{(?!collapse\b)\w+.*?\}\}|!?\[\[[^\]\n]+\]\]/gi)) if (!m[0].startsWith("!")) unsupported.add(unescapeText(m[0]));
      const body = out.slice(lead.length, follow ? -1 : undefined);
      for (const m of body.matchAll(/(?<![\w!])attachment:(?:"[^"]+"|[^ \t\r\n<>]+)/g)) deadAttachments.add(unescapeText(m[0]));
      return body;
    });
  }

  let text = source.replace(/&(?![#a-z0-9]+;)/gi, "x%x%");
  text = text.replace(/\r\n?/g, "\n").replaceAll("\t", "    ").replace(/^ +$/gm, "").replace(/\n{3,}/g, "\n\n").replace(/"$/gm, '" ');
  text = ripOffTags(holdMacros(flushLeft(text)));
  text = text.replace(/(^|[ \t\r\n])==([^=]+.*?)==([ \t\r\n]|$)?/gm, (_all, a: string, b: string, c: string | undefined) => `${a}<notextile>${b}</notextile>${c ?? ""}`);
  text = text.replace(/<(\/?([!\w]+)[^<>\n]*)(>?)/g, (all: string, body: string, name: string, end: string) =>
    ALLOWED_TAGS.has(name) ? all : `&lt;${body}${end ? "&gt;" : ""}`,
  );
  text = quotes(text);
  text = text.replace(/(.)\n(?!\n|(?![\s\S])| *([#*=]+([ \t\r\n]|$)|[{|]))/g, "$1<br />");
  text = blocks(text);
  for (const rule of [image, link, code, spans, autoLink, glyphs]) text = rule(text);
  text = text.replace(/<redpre#(\d+)>/g, (_all, i: string) => preserved[Number(i)] ?? "");
  // 屬性裡可能還有抽走的屬性，由後往前放回
  for (let i = shelf.length - 1; i >= 0; i--) text = text.replaceAll(` :redsh#${i}:`, () => shelf[i]!);
  text = references(text.replace(/<\/?notextile>/g, ""));
  text = putMacros(strip(text.replaceAll("x%x%", "&#38;")));
  return {
    html: text,
    missingImages: [...missingImages],
    deadAttachments: [...deadAttachments],
    hidden: [...hidden],
    unsupported: [...unsupported],
    errorMacros: [...errorMacros],
    brokenCollapse: [...brokenCollapse],
  };
}

/** 整段都縮排時往左推齊。 */
function flushLeft(text: string): string {
  if (!/^ /m.test(text)) return text;
  const indent = Math.min(...[...text.matchAll(/^( *)[^ ]/gm)].map((m) => m[1]!.length));
  return Number.isFinite(indent) && indent > 0 ? text.replace(new RegExp(`^ {${indent}}`, "gm"), "") : text;
}
