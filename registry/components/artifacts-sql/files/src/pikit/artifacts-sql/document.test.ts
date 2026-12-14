import { expect, test } from "bun:test";
import { type DocElement, type DocumentV2, documentFromMarkdown, isDocumentV1, isDocumentV2, markdownOfDocument, renderDocument, toDocumentV2 } from "./document.ts";

const doc = (...value: DocElement[]): DocumentV2 => ({ kind: "document", format: 2, value });
const p = (id: string, text: string, extra: Partial<DocElement> = {}): DocElement => ({ type: "p", id, children: [{ text }], ...extra });
const stripIds = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (key, field) => key === "id" ? undefined : field));

test("format 2 accepts the allowlist and refuses anything else", () => {
  const full = doc(
    { type: "h1", id: "t", children: [{ text: "Title", bold: true }] },
    p("a", "item", { indent: 2, listStyleType: "todo", checked: true, align: "center", listStart: 3 }),
    { type: "p", id: "l", children: [{ text: "see " }, { type: "a", url: "https://example.com", children: [{ text: "here", italic: true }] }] },
    { type: "blockquote", id: "q", children: [{ type: "p", children: [{ text: "quoted" }] }] },
    { type: "code_block", id: "c", lang: "ts", children: [{ type: "code_line", children: [{ text: "let x = 1" }] }] },
    { type: "hr", id: "r", children: [{ text: "" }] },
    { type: "table", id: "tb", children: [{ type: "tr", children: [{ type: "th", children: [p("h", "A")] }, { type: "td", align: "right", children: [p("d", "1")] }] }] },
  );
  expect(isDocumentV2(full)).toBe(true);
  const bad: unknown[] = [
    doc({ type: "p", children: [{ text: "no id" }] }),
    doc(p("a", "x"), p("a", "duplicate")),
    doc({ type: "script", id: "s", children: [{ text: "" }] } as never),
    doc(p("a", "x", { onclick: "x" } as never)),
    doc({ type: "p", id: "a", children: [{ text: "x", color: "red" } as never] }),
    doc({ type: "p", id: "a", children: [{ type: "a", url: "javascript:alert(1)", children: [{ text: "x" }] }] }),
    doc({ type: "p", id: "a", children: [{ type: "a", url: "https://x.test", children: [{ type: "a", url: "https://x.test", children: [{ text: "" }] }] }] }),
    doc({ type: "p", id: "a", lang: "ts", children: [{ text: "" }] }),
    doc(p("a", "x", { indent: 9 })),
    doc(p("a", "x", { listStyleType: "square" } as never)),
    doc({ type: "code_block", id: "c", children: [{ type: "p", children: [{ text: "" }] }] }),
    doc({ type: "table", id: "t", children: [{ type: "td", children: [p("x", "")] }] }),
    doc({ type: "tr", id: "t", children: [] }),
    doc({ type: "p", id: "a", children: [] }),
    doc(p("a", "bell\u0007")),
    { kind: "document", format: 2, value: [], extra: 1 },
    { kind: "document", format: 2, value: [] },
    { kind: "document", format: 1, value: [p("a", "")] },
  ];
  for (const each of bad) expect(isDocumentV2(each)).toBe(false);
  // Depth, node count and size limits.
  let deep: DocElement = p("in", "x");
  for (let i = 0; i < 8; i++) deep = { type: "blockquote", children: [deep] };
  expect(isDocumentV2(doc({ ...deep, id: "top" }))).toBe(false);
  expect(isDocumentV2(doc({ type: "p", id: "n", children: Array.from({ length: 5001 }, () => ({ text: "x", bold: true })) }))).toBe(false);
  expect(isDocumentV2(doc(p("big", "x".repeat(256 * 1024))))).toBe(false);
});

test("format 1 migrates on read with ids kept", () => {
  const v1 = { kind: "document" as const, blocks: [
    { id: "h", type: "heading" as const, text: "Plan" }, { id: "b", type: "bullet" as const, text: "one" },
    { id: "n", type: "number" as const, text: "two" }, { id: "p", type: "paragraph" as const, text: "end" },
  ] };
  expect(isDocumentV1(v1)).toBe(true);
  const v2 = toDocumentV2(v1);
  expect(v2).toEqual(doc(
    { type: "h1", id: "h", children: [{ text: "Plan" }] }, p("b", "one", { indent: 1, listStyleType: "disc" }),
    p("n", "two", { indent: 1, listStyleType: "decimal" }), p("p", "end"),
  ));
  expect(isDocumentV2(v2)).toBe(true);
  expect(renderDocument(v1, "T")).toBe(renderDocument(v2, "T"));
});

test("the renderer escapes text and attributes and emits no script", () => {
  const html = renderDocument(doc(
    { type: "h2", id: "h", children: [{ text: "<script>alert(1)</script>" }] },
    { type: "p", id: "l", children: [{ type: "a", url: "https://x.test/?a=\"><img/src=x/onerror=alert(1)>", children: [{ text: "x" }] }] },
    p("a", "one", { listStyleType: "disc", indent: 1 }), p("b", "nested", { listStyleType: "decimal", indent: 2, listStart: 4 }),
    p("c", "done", { listStyleType: "todo", indent: 1, checked: true }),
  ), "<b>T</b>");
  expect(html).not.toContain("<script>");
  expect(html).not.toContain("<img");
  expect(html).toContain("<title>&lt;b&gt;T&lt;/b&gt;</title>");
  expect(html).toContain("<h3>&lt;script&gt;alert(1)&lt;/script&gt;</h3>");
  expect(html).toContain('href="https://x.test/?a=&quot;&gt;&lt;img');
  expect(html).toContain('<ul><li>one<ol start="4"><li>nested</li></ol></li></ul><ul class="todo"><li><input type="checkbox" disabled checked> done</li></ul>');
  expect(html).toContain("default-src 'none'");
  expect(() => renderDocument({ kind: "document", format: 2, value: [] } as never, "x")).toThrow();
});

test("Markdown converts both ways", () => {
  const markdown = `# Plan

Some **bold**, _italic_, ~~gone~~, \`code\` and [a link](https://example.com).

- one
  - nested
- [x] done
- [ ] open

3. third
4. fourth

> quoted *text*

\`\`\`ts
const x = 1;
\`\`\`

---

| Name | Size |
| :--- | ---: |
| a \\| b | 2 |
`;
  const parsed = documentFromMarkdown(markdown);
  expect(isDocumentV2(parsed)).toBe(true);
  expect(parsed.value.every((block) => typeof block.id === "string")).toBe(true);
  expect(stripIds(parsed.value)).toEqual(stripIds([
    { type: "h1", children: [{ text: "Plan" }] },
    { type: "p", children: [
      { text: "Some " }, { text: "bold", bold: true }, { text: ", " }, { text: "italic", italic: true }, { text: ", " },
      { text: "gone", strikethrough: true }, { text: ", " }, { text: "code", code: true }, { text: " and " },
      { type: "a", url: "https://example.com", children: [{ text: "a link" }] }, { text: "." },
    ] },
    { type: "p", indent: 1, listStyleType: "disc", children: [{ text: "one" }] },
    { type: "p", indent: 2, listStyleType: "disc", children: [{ text: "nested" }] },
    { type: "p", indent: 1, listStyleType: "todo", checked: true, children: [{ text: "done" }] },
    { type: "p", indent: 1, listStyleType: "todo", checked: false, children: [{ text: "open" }] },
    { type: "p", indent: 1, listStyleType: "decimal", listStart: 3, children: [{ text: "third" }] },
    { type: "p", indent: 1, listStyleType: "decimal", children: [{ text: "fourth" }] },
    { type: "blockquote", children: [{ text: "quoted " }, { text: "text", italic: true }] },
    { type: "code_block", lang: "ts", children: [{ type: "code_line", children: [{ text: "const x = 1;" }] }] },
    { type: "hr", children: [{ text: "" }] },
    { type: "table", children: [
      { type: "tr", children: [{ type: "th", align: "left", children: [{ type: "p", children: [{ text: "Name" }] }] }, { type: "th", align: "right", children: [{ type: "p", children: [{ text: "Size" }] }] }] },
      { type: "tr", children: [{ type: "td", align: "left", children: [{ type: "p", children: [{ text: "a | b" }] }] }, { type: "td", align: "right", children: [{ type: "p", children: [{ text: "2" }] }] }] },
    ] },
  ]));
  // Serializing and parsing again keeps the structure.
  expect(stripIds(documentFromMarkdown(markdownOfDocument(parsed)).value)).toEqual(stripIds(parsed.value));
  expect(markdownOfDocument(parsed)).toContain("- [x] done\n- [ ] open\n\n3. third\n4. fourth");
  // Unsafe links stay literal text; escaped specials survive.
  const literal = documentFromMarkdown("[x](javascript:alert(1)) 1 \\* 2");
  expect(stripIds(literal.value)).toEqual([{ type: "p", children: [{ text: "[x](javascript:alert(1)) 1 * 2" }] }]);
  expect(markdownOfDocument(doc(p("a", "# not a heading *really*")))).toBe("\\# not a heading \\*really\\*\n");
  expect(isDocumentV2(documentFromMarkdown(""))).toBe(true);
});
