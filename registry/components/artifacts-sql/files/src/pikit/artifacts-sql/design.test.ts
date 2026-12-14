import { expect, test } from "bun:test";
import { type Design, isDesign, renderDesign } from "./design.ts";

const box = { id: "box", type: "rect", x: 0, y: 20, width: 500, height: 200, color: "#142434" } as const;
const label = { ...box, id: "label", type: "text", text: "One & two\n🎨", fontSize: 50, color: "#ffffff" } as const;
const design: Design = { kind: "design", width: 1000, height: 500, background: "#66aaff", elements: [box, label] };

test("standalone design preserves paint order, aspect, multiline text and relative placement", () => {
  expect(isDesign({ ...design, elements: [] })).toBe(true);
  const page = renderDesign({ ...design, elements: [...design.elements, { ...box, id: "dot", type: "ellipse" }] }, "Poster");
  expect(page).toContain("<!doctype html>");
  expect(page).toContain("aspect-ratio:1000/500");
  expect(page).toContain("top:4%;width:50%;height:40%");
  expect(page).toContain("font-size:5cqw");
  expect(page).toContain("One &amp; two\n🎨");
  expect(page.indexOf("background:#142434")).toBeLessThan(page.indexOf("One &amp;"));
  expect(page.indexOf("One &amp;")).toBeLessThan(page.indexOf("border-radius:50%"));
});

test("title and text are inert and no extra field, style, markup or active URL can be supplied", () => {
  const attack = '</title></div><script>alert(1)</script><img src="https://example.org">';
  const html = renderDesign({ ...design, elements: [{ ...label, text: attack }] }, attack);
  expect(html).not.toMatch(/<script|<img/);
  expect(html).toContain("&lt;script&gt;");
  expect(html).toContain("default-src 'none'");
  for (const extra of [{ background: "url(https://example.org)" }, { html: attack }, { elements: [{ ...box, color: '#000000" onload="x' }] }]) {
    const bad = { ...design, ...extra };
    expect(isDesign(bad)).toBe(false);
    expect(() => renderDesign(bad, "Test")).toThrow("Invalid design");
  }
});

test("only bounded, addressable layers with valid integer geometry and text", () => {
  for (const bad of [null, [], {}, { ...design, width: 63 }, { ...design, height: 4097 }, { ...design, kind: "document" }]) {
    expect(isDesign(bad)).toBe(false);
  }
  const many = (length: number) => Array.from({ length }, (_, i) => ({ ...label, id: String(i) }));
  expect(isDesign({ ...design, elements: many(200) })).toBe(true);
  for (const elements of [
    [null], [box, box], many(201), many(100).map(e => ({ ...e, text: "🎨".repeat(1000) })),
    [{ ...label, fontSize: 0 }], [{ ...label, text: "x".repeat(4097) }], [{ ...label, text: "\0" }],
    ...[{ id: "bad id" }, { x: -1 }, { y: 301 }, { height: 0 }, { width: 3.5 }, { width: Infinity },
      { type: "html" }, { type: "text" }, { text: "hidden" }, { style: "display:none" }].map(patch => [{ ...box, ...patch }]),
  ]) expect(isDesign({ ...design, elements })).toBe(false);
});
