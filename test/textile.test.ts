// textile → HTML。期望值是 LawPJ 網頁實際的顯示規則（docs/api-notes.md「概述與討論的顯示」），不是 textile 的理想語法。

import { describe, expect, it } from "vitest";
import { renderTextile, type TextileOptions } from "../src/core/index.ts";

const html = (source: string, opts?: TextileOptions) => renderTextile(source, opts).html.replace(/\s*\n\s*/g, "").replace(/\t/g, "");

describe("段落與標題", () => {
  it("CRLF 當換行；同段換行變 <br />、空行分段；統一小標題是 h4", () => {
    expect(html("甲\r\n乙\r\n\r\nh4. ▼ 2026-01-02 demo\r\n\r\n丙")).toBe("<p>甲<br />乙</p><h4>▼ 2026-01-02 demo</h4><p>丙</p>");
  });

  it("標題後面沒空行時，下一行會併進標題", () => {
    expect(html("h4. 標題\n內文")).toBe("<h4>標題<br />內文</h4>");
  });

  it("引言、分隔線", () => {
    expect(html("> 引言\n\n---\n\n後")).toBe("<blockquote><p>引言</p></blockquote><hr /><p>後</p>");
  });
});

describe("清單與表格", () => {
  it("上線 checklist 的巢狀清單", () => {
    expect(html("* ☐ 甲\n** 乙\n* 丙")).toBe("<ul><li>☐ 甲<ul><li>乙</li></ul></li><li>丙</li></ul>");
    expect(html("# 一\n# 二")).toBe("<ol><li>一</li><li>二</li></ol>");
  });

  it("上線 checklist 的表格：|_. 是表頭", () => {
    expect(html("|_. repo |_. commit |\n| A | ☐ |")).toBe("<table><tr><th>repo </th><th>commit </th></tr><tr><td> A </td><td> ☐ </td></tr></table>");
  });

  it("列尾多了空白仍是同一個表格的分列，不會多出一格", () => {
    expect(html("| a | \n| c |")).toBe("<table><tr><td> a </td></tr><tr><td> c </td></tr></table>");
  });

  it("合併儲存格", () => {
    expect(html("|\\2. 寬 |\n| a | b |")).toContain('<td colspan="2">寬 </td>');
  });
});

describe("行內語法", () => {
  it("粗體後面接全形標點有效；前面緊接全形標點無效", () => {
    expect(html("*原因*：甲")).toBe("<p><strong>原因</strong>：甲</p>");
    expect(html("說明，*粗體* 甲")).toBe("<p>說明，*粗體* 甲</p>");
  });

  it("日期與單號裡的 - 不會變成刪除線", () => {
    expect(html("2026-01-02 ITG025-190 a-b-c")).toBe("<p>2026-01-02 ITG025-190 a-b-c</p>");
  });

  it("@程式碼@ 與 <pre> 裡的符號原樣顯示", () => {
    expect(html("用 @a*b*c@ 執行")).toBe("<p>用 <code>a*b*c</code> 執行</p>");
    expect(renderTextile("<pre>\nselect *\nfrom a where b < 1 and c = '*x*'\n</pre>").html).toBe("<pre>\nselect *\nfrom a where b &lt; 1 and c = '*x*'\n</pre>");
  });

  it("裸網址、具名連結、信箱", () => {
    expect(html("見 https://example.com/a?b=1。")).toContain('<a class="external" href="https://example.com/a?b=1">https://example.com/a?b=1</a>。');
    expect(html('"文件":https://example.com/x')).toBe('<p><a href="https://example.com/x" class="external">文件</a></p>');
    expect(html("寄 a.b@example.com")).toContain('href="mailto:a.b@example.com"');
  });

  it("大寫縮寫接括號會吃掉括號內容：列進 hidden；前面緊接中文或包在 @ 裡就不會", () => {
    const r = renderTextile("改用 DECODE(a,b) 判斷");
    expect(r.html).toBe('<p>改用 <abbr title="a,b">DECODE</abbr> 判斷</p>');
    expect(r.hidden).toEqual(["DECODE(a,b)"]);
    expect(renderTextile("PB(2人)").hidden).toEqual(["PB(2人)"]);
    expect(renderTextile("改用DECODE(a,b)，或 @NVL(a,b)@。").hidden).toEqual([]);
  });

  it("緊接在文字後面的 [數字] 是註腳", () => {
    expect(html("arr[0] 與 [1]")).toBe('<p>arr<sup><a href="#fn0">0</a></sup> 與 [1]</p>');
  });

  it("巨集與 wiki 連結列進 unsupported", () => {
    expect(renderTextile("{{toc}}\n\n看 [[首頁]]").unsupported).toEqual(["{{toc}}", "[[首頁]]"]);
  });
});

describe("附件與 issue", () => {
  const opts: TextileOptions = {
    baseUrl: "https://pj.example",
    image: (n) => (n === "原因-說明.png" ? "data:image/png;base64,AA==" : undefined),
    attachment: (n) => n === "1-報告.html",
    issue: (id) => (id === 5 ? { tracker: "任務 ", subject: "標題<x>" } : undefined),
  };

  it("有這張附件就嵌圖，沒有就標成破圖", () => {
    expect(html("!原因-說明.png!", opts)).toBe('<p><img src="data:image/png;base64,AA==" alt="" /></p>');
    const r = renderTextile("!沒_有_這張.png!", opts);
    expect(r.missingImages).toEqual(["沒_有_這張.png"]);
    expect(r.html).toContain('class="broken-image"');
    expect(r.html).not.toContain("<em>");
  });

  it("attachment: 沒加雙引號、標點後接中文時不會變成連結；加了就會", () => {
    const bare = renderTextile("attachment:1-報告.html", opts);
    expect(bare.html).toBe("<p>attachment:1-報告.html</p>");
    expect(bare.deadAttachments).toEqual(["attachment:1-報告.html"]);
    const quoted = renderTextile('見下\nattachment:"1-報告.html"', opts);
    expect(quoted.html).toBe('<p>見下<br /><a class="attachment">1-報告.html</a></p>');
    expect(quoted.deadAttachments).toEqual([]);
  });

  it("#編號連到 issue；##編號另外帶出標題；看不到的維持純文字", () => {
    expect(html("見 #5", opts)).toBe('<p>見 <a class="issue" href="https://pj.example/issues/5" title="標題&lt;x&gt;">#5</a></p>');
    expect(html("見 ##5", opts)).toContain(">任務 #5</a>: 標題&lt;x&gt;");
    expect(html("見 #6", opts)).toBe("<p>見 #6</p>");
  });
});

describe("別人寫的內容不能變成標籤", () => {
  it("HTML 標籤原樣顯示", () => {
    expect(html('<script>alert(1)</script><img src=x onerror=alert(1)>')).not.toMatch(/<(script|img)/);
  });

  it("圖片與連結不收 javascript:；樣式只留白名單", () => {
    expect(html("!javascript:alert(1)!")).not.toContain("<img");
    expect(html('"a":javascript:alert(1)')).not.toContain("<a");
    expect(html("p{color:red;position:fixed;background:url(x)}. 甲")).toBe('<p style="color:red;">甲</p>');
  });

  it("屬性值跳脫雙引號", () => {
    const r = renderTextile("!a.png!", { image: () => 'x" onerror="y' });
    expect(r.html).toContain('src="x&quot; onerror=&quot;y"');
  });
});

it("一長串括號或等號不會卡住", () => {
  const t = Date.now();
  renderTextile(`${"(".repeat(2000)} x\n\n${"<>=".repeat(700)} y`);
  expect(Date.now() - t).toBeLessThan(2000);
});

// 期望值是 LawPJ（Redmine 4.0）的巨集規則：{{ 之後換行、}} 自成一行才是區塊；<pre>／@…@ 裡不執行
describe("摺疊區塊巨集", () => {
  it("顯示成可展開區塊，內文照語法轉換；沒給標題時是「顯示」", () => {
    expect(html("前\n\n{{collapse(看紀錄, 收起)\nh5. 小標\n\n* 甲\n}}\n\n後")).toBe(
      '<p>前</p><details class="collapse"><summary>看紀錄</summary><div><h5>小標</h5><ul><li>甲</li></ul></div></details><p>後</p>',
    );
    expect(html("{{collapse\r\n乙\r\n}}")).toBe('<details class="collapse"><summary>顯示</summary><div><p>乙</p></div></details>');
  });

  it("<pre>、@…@ 與 ! 開頭的照原文，不展開也不提醒", () => {
    const r = renderTextile("<pre>\n{{collapse\nx\n}}\n{{child_pages}}\n</pre>\n\n寫 @{{include(a)}}@\n\n!{{child_pages}}");
    expect(r.html).not.toContain("<details");
    expect(r.html).toContain("<pre>\n{{collapse\nx\n}}\n{{child_pages}}\n</pre>");
    expect(r.html).toContain("<code>{{include(a)}}</code>");
    expect([r.errorMacros, r.brokenCollapse, r.unsupported]).toEqual([[], [], []]);
  });

  it("寫在同一行的 collapse 不是區塊；區塊裡的提醒也收得到", () => {
    expect(renderTextile("{{collapse(甲) 乙}}").brokenCollapse).toEqual(["{{collapse(甲) 乙}}"]);
    const r = renderTextile("{{collapse\n!沒有.png!\n{{child_pages}}\n}}", { image: () => undefined });
    expect(r.missingImages).toEqual(["沒有.png"]);
    expect(r.errorMacros).toEqual(["{{child_pages}}"]);
  });
});
