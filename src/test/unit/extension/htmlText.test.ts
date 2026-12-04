import { describe, expect, test } from "@jest/globals";
import { htmlText } from "../../../../scripts/html-text.cjs";

describe("HTML text extraction (#794)", () => {
  test("tag attributes containing > cannot leak into a date", () => {
    expect(htmlText('<span title="a > b">June 10, 2029</span>')).toBe("June 10, 2029");
  });

  test("comments and script/style contents are not documentation text", () => {
    expect(htmlText('<p>before<!-- hidden --><ScRiPt>"<script>"</ScRiPt><style>.bad {display:none}</style>after</p>')).toBe("beforeafter");
  });

  test("SQL entities are decoded once as text, never reparsed as tags", () => {
    expect(htmlText('<code>x &lt; 2 AND y &gt; 1 &amp;&amp; s = &quot;&lt;script&gt;&quot; &amp;lt;</code>')).toBe('x < 2 AND y > 1 && s = "<script>" &lt;');
  });

  test("optional closing tags and non-breaking spaces remain readable", () => {
    expect(htmlText('<p>18&nbsp;LTS<p>June 10, 2029')).toBe("18 LTSJune 10, 2029");
  });

  test("only code extraction requests br line breaks", () => {
    expect(htmlText('a<br>b<BR/>c', { lineBreaks: true })).toBe("a\nb\nc");
    expect(htmlText('a<br>b')).toBe("ab");
  });
});
