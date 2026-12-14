/** A document's private source. Format 2 is a Plate value restricted to an allowlist; format 1
 * (blocks) is only read from older revisions and migrated. Never render a source without validating it. */

export type DocumentV1 = {
  kind: "document";
  blocks: { id: string; type: "heading" | "paragraph" | "bullet" | "number"; text: string }[];
};
/** @deprecated Format 1. Kept for older revisions; saves accept format 2 only. */
export type DocumentSource = DocumentV1;

const MARKS = ["bold", "italic", "underline", "strikethrough", "code"] as const;
type Mark = (typeof MARKS)[number];
export type DocText = { text: string } & { [mark in Mark]?: boolean };
const BLOCKS = ["p", "h1", "h2", "h3", "blockquote", "code_block", "hr", "table"] as const;
export type DocElement = {
  type: (typeof BLOCKS)[number] | "code_line" | "a" | "tr" | "td" | "th";
  children: DocNode[];
  id?: string;
  indent?: number;
  listStyleType?: "disc" | "decimal" | "todo";
  listStart?: number;
  checked?: boolean;
  align?: "left" | "center" | "right";
  /** Links only: http, https or mailto. */
  url?: string;
  /** Code blocks only. */
  lang?: string;
};
export type DocNode = DocElement | DocText;
export type DocumentV2 = { kind: "document"; format: 2; value: DocElement[] };

const MAX_BYTES = 256 * 1024;
const MAX_DEPTH = 8;
const MAX_NODES = 5000;
const encoder = new TextEncoder();
const record = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
};
const ID = /^[a-zA-Z0-9_-]{1,64}$/;
// Tabs and newlines are text; other controls and lone surrogates are not.
const plain = (text: unknown): text is string => typeof text === "string" && !/(?![\t\r\n])[\p{Cc}\p{Cs}]/u.test(text);

export function isDocumentV1(value: unknown): value is DocumentV1 {
  if (!record(value) || value.kind !== "document" || Object.keys(value).length !== 2) return false;
  const { blocks } = value;
  if (!Array.isArray(blocks) || !blocks.length || blocks.length > 500) return false;
  const ids = new Set<string>();
  for (const block of blocks) {
    if (!record(block) || Object.keys(block).length !== 3) return false;
    const { id, type, text } = block;
    if (typeof id !== "string" || !ID.test(id) || ids.has(id)) return false;
    if (type !== "heading" && type !== "paragraph" && type !== "bullet" && type !== "number") return false;
    if (!plain(text) || text.length > 16384) return false;
    ids.add(id);
  }
  return encoder.encode(JSON.stringify(value)).length <= MAX_BYTES;
}
/** @deprecated Use isDocumentV1. */
export const isDocument = isDocumentV1;

type Content = "inline" | "text" | "blocks" | "cells" | "rows" | "lines";
const CHILDREN: Record<DocElement["type"], Content> = {
  p: "inline", h1: "inline", h2: "inline", h3: "inline", blockquote: "inline", a: "text", code_line: "text", hr: "text",
  code_block: "lines", table: "rows", tr: "cells", td: "blocks", th: "blocks",
};
const isText = (node: DocNode): node is DocText => !("type" in node);

/** Plate value only from the allowlist; unknown types, marks or properties are refused, not dropped.
 * Ids are unique across the document and required on top-level blocks. */
export function isDocumentV2(value: unknown): value is DocumentV2 {
  if (!record(value) || value.kind !== "document" || value.format !== 2 || Object.keys(value).length !== 3) return false;
  if (!Array.isArray(value.value) || !value.value.length) return false;
  let json: string;
  try { json = JSON.stringify(value); } catch { return false; }
  if (encoder.encode(json).length > MAX_BYTES) return false;
  let nodes = 0;
  const ids = new Set<string>();
  function text(node: unknown): boolean {
    if (!record(node) || !plain(node.text)) return false;
    return Object.keys(node).every((key) => key === "text" || ((MARKS as readonly string[]).includes(key) && typeof node[key] === "boolean"));
  }
  function element(node: unknown, allowed: readonly string[], depth: number): boolean {
    if (++nodes > MAX_NODES || depth > MAX_DEPTH || !record(node) || typeof node.type !== "string" || !allowed.includes(node.type)) return false;
    const type = node.type as DocElement["type"];
    for (const [key, field] of Object.entries(node)) {
      const ok = key === "type" || key === "children" ||
        (key === "id" && typeof field === "string" && ID.test(field) && !ids.has(field) && !!ids.add(field)) ||
        (key === "indent" && Number.isInteger(field) && (field as number) >= 1 && (field as number) <= 8) ||
        (key === "listStyleType" && (field === "disc" || field === "decimal" || field === "todo")) ||
        (key === "listStart" && Number.isInteger(field) && (field as number) >= 0 && (field as number) <= 1_000_000) ||
        (key === "checked" && typeof field === "boolean") ||
        (key === "align" && (field === "left" || field === "center" || field === "right")) ||
        (key === "url" && type === "a" && safeUrl(field)) ||
        (key === "lang" && type === "code_block" && typeof field === "string" && /^[A-Za-z0-9_+#.-]{1,32}$/.test(field));
      if (!ok) return false;
    }
    if (type === "a" && node.url === undefined) return false;
    const { children } = node;
    if (!Array.isArray(children) || !children.length) return false;
    const content = CHILDREN[type];
    const child = (allowed: readonly string[]) => children.every((c) => element(c, allowed, depth + 1));
    const inline = () => children.every((c) => record(c) && "type" in c ? element(c, ["a"], depth + 1) : ++nodes <= MAX_NODES && text(c));
    switch (content) {
      case "text": return children.every((c) => ++nodes <= MAX_NODES && text(c));
      // A blockquote holds either inline content or blocks, never a mix.
      case "inline": return inline() || (type === "blockquote" && child(BLOCKS.filter((b) => b !== "table")));
      case "lines": return child(["code_line"]);
      case "rows": return child(["tr"]);
      case "cells": return child(["td", "th"]);
      case "blocks": return child(BLOCKS.filter((b) => b !== "table"));
    }
  }
  // Every top-level block has its own id (Plate's NodeIdPlugin): comment anchors and selections name it.
  return value.value.every((block) => record(block) && typeof block.id === "string" && element(block, BLOCKS, 1));
}

function safeUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048 || /[\p{Cc}\p{Cs}\s]/u.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" || url.protocol === "mailto:";
  } catch { return false; }
}

/** Format 1 blocks keep their ids. Headings become h1; list blocks become indented list paragraphs. */
export function toDocumentV2(source: DocumentV1 | DocumentV2): DocumentV2 {
  if ("format" in source) return source;
  return {
    kind: "document", format: 2, value: source.blocks.map(({ id, type, text }): DocElement => {
      const children = [{ text }];
      if (type === "heading") return { type: "h1", id, children };
      if (type === "paragraph") return { type: "p", id, children };
      return { type: "p", id, indent: 1, listStyleType: type === "bullet" ? "disc" : "decimal", children };
    }),
  };
}

// Only literal elements and text nodes. Neither ids nor the source model leave the editor.
const escapeText = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const escapeAttribute = (value: string) => escapeText(value).replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const TAGS: Record<Mark, string> = { bold: "strong", italic: "em", underline: "u", strikethrough: "s", code: "code" };

function inlineHtml(nodes: DocNode[]): string {
  return nodes.map((node) => {
    if (!isText(node)) return `<a href="${escapeAttribute(node.url ?? "")}" rel="noopener noreferrer nofollow" target="_blank">${inlineHtml(node.children)}</a>`;
    let html = escapeText(node.text);
    for (const mark of MARKS) if (node[mark]) html = `<${TAGS[mark]}>${html}</${TAGS[mark]}>`;
    return html;
  }).join("");
}

const alignment = (node: DocElement) => node.align ? ` style="text-align:${node.align}"` : "";

function blockHtml(node: DocElement, plainIndent = true): string {
  const indent = plainIndent && node.indent && !node.listStyleType ? `margin-left:${node.indent * 1.5}em;` : "";
  const style = indent || node.align ? ` style="${indent}${node.align ? `text-align:${node.align}` : ""}"` : "";
  switch (node.type) {
    case "p": case "h1": case "h2": case "h3": {
      // The document's own title is the page's h1; content headings sit one level below it.
      const tag = node.type === "p" ? "p" : `h${Number(node.type[1]) + 1}`;
      return `<${tag}${style}>${inlineHtml(node.children)}</${tag}>`;
    }
    case "blockquote":
      return `<blockquote${style}>${node.children.every(isText) || node.children.some((c) => !isText(c) && c.type === "a")
        ? inlineHtml(node.children) : blocksHtml(node.children as DocElement[])}</blockquote>`;
    case "code_block":
      return `<pre${style}><code${node.lang ? ` class="language-${escapeAttribute(node.lang)}"` : ""}>${
        node.children.map((line) => escapeText((line as DocElement).children.map((t) => (t as DocText).text).join(""))).join("\n")}</code></pre>`;
    case "hr": return "<hr>";
    case "table":
      return `<table${style}><tbody>${node.children.map((row) => `<tr>${(row as DocElement).children.map((cell) => {
        const c = cell as DocElement;
        return `<${c.type}${alignment(c)}>${blocksHtml(c.children as DocElement[])}</${c.type}>`;
      }).join("")}</tr>`).join("")}</tbody></table>`;
    default: return "";
  }
}

/** Indent lists (Plate's list plugin): consecutive list blocks nest by indent level. */
function blocksHtml(blocks: DocElement[]): string {
  let html = "";
  const open: { tag: "ul" | "ol"; kind: string; indent: number }[] = [];
  const close = () => { html += `</li></${open.pop()!.tag}>`; };
  for (const block of blocks) {
    if (!block.listStyleType) {
      while (open.length) close();
      html += blockHtml(block);
      continue;
    }
    const indent = block.indent ?? 1;
    const tag = block.listStyleType === "decimal" ? "ol" : "ul";
    while (open.length && (open.at(-1)!.indent > indent || (open.at(-1)!.indent === indent && open.at(-1)!.kind !== block.listStyleType))) close();
    if (open.at(-1)?.indent === indent) html += "</li>";
    else {
      const start = tag === "ol" && block.listStart !== undefined && block.listStart !== 1 ? ` start="${block.listStart}"` : "";
      html += `<${tag}${start}${block.listStyleType === "todo" ? ' class="todo"' : ""}>`;
      open.push({ tag, kind: block.listStyleType, indent });
    }
    const box = block.listStyleType === "todo" ? `<input type="checkbox" disabled${block.checked ? " checked" : ""}> ` : "";
    html += `<li${alignment(block)}>${box}${block.type === "p" ? inlineHtml(block.children) : blockHtml(block, false)}`;
  }
  while (open.length) close();
  return html;
}

export function renderDocument(source: DocumentV1 | DocumentV2, title: string): string {
  if (!isDocumentV2(source) && !isDocumentV1(source)) throw new Error("Invalid document");
  const heading = escapeText(title);
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${heading}</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<style>body{margin:4rem auto;max-width:44rem;padding:0 1.5rem;color:#202020;font:17px/1.6 system-ui;overflow-wrap:anywhere}h1,h2,h3,h4{line-height:1.25}p,h2,h3,h4,li{white-space:pre-wrap}p:empty{min-height:1em}blockquote{margin:1em 0;padding-left:1em;border-left:3px solid #d0d0d0;color:#505050}pre{overflow-x:auto;padding:1em;background:#f5f5f5;border-radius:6px}code{font:0.9em ui-monospace,monospace}table{border-collapse:collapse;margin:1em 0}td,th{border:1px solid #d0d0d0;padding:.3em .6em;vertical-align:top}td>p,th>p{margin:0}ul.todo{list-style:none;padding-left:1.2em}a{color:#0b57d0}</style></head><body><main><h1>${heading}</h1>${blocksHtml(toDocumentV2(source).value)}</main></body></html>`;
}

// Markdown, both ways: headings, paragraphs, (task) lists, blockquotes, fenced code, rules, links,
// bold/italic/strikethrough/code and GFM tables. Anything else is kept as literal text.

const newId = () => [...crypto.getRandomValues(new Uint8Array(8))].map((n) => n.toString(36).padStart(2, "0")).join("").slice(0, 10);

function inline(source: string, marks: Partial<Record<Mark, boolean>> = {}): DocNode[] {
  const out: DocNode[] = [];
  let buffer = "";
  const flush = () => {
    if (buffer) out.push({ text: buffer, ...marks });
    buffer = "";
  };
  const push = (nodes: DocNode[]) => { flush(); out.push(...nodes); };
  for (let i = 0; i < source.length;) {
    const rest = source.slice(i);
    const char = source[i]!;
    if (char === "\\" && /^[\\`*_{}[\]()#+\-.!|~<>]/.test(rest.slice(1))) { buffer += rest[1]; i += 2; continue; }
    if (char === "`") {
      const run = /^`+/.exec(rest)![0];
      const end = source.indexOf(run, i + run.length);
      if (end > i) {
        let code = source.slice(i + run.length, end);
        if (code.startsWith(" ") && code.endsWith(" ") && code.trim()) code = code.slice(1, -1);
        push([{ text: code, ...marks, code: true }]);
        i = end + run.length;
        continue;
      }
    }
    const auto = /^<((?:https?:\/\/|mailto:)[^\s<>]+)>/.exec(rest);
    if (auto && safeUrl(auto[1])) {
      push([{ type: "a", url: auto[1]!, children: [{ text: auto[1]!.replace(/^mailto:/, ""), ...marks }] }]);
      i += auto[0].length;
      continue;
    }
    if (char === "[") {
      const link = /^\[((?:\\.|[^\]\\])*)\]\(\s*<?([^\s)<>]*)>?(?:\s+"[^"]*")?\s*\)/.exec(rest);
      if (link && link[1] && safeUrl(link[2])) {
        const children = inline(link[1], marks).flatMap((node) => isText(node) ? [node] : node.children);
        push([{ type: "a", url: link[2]!, children: children.length ? children : [{ text: "" }] }]);
        i += link[0].length;
        continue;
      }
    }
    const pair = /^(\*\*|__|~~)/.exec(rest)?.[1];
    if (pair) {
      const end = source.indexOf(pair, i + 2);
      if (end > i + 2 && !/\s/.test(source[i + 2]!) && !/\s/.test(source[end - 1]!)) {
        push(inline(source.slice(i + 2, end), { ...marks, [pair === "~~" ? "strikethrough" : "bold"]: true }));
        i = end + 2;
        continue;
      }
    }
    if ((char === "*" || char === "_") && !/\s/.test(source[i + 1] ?? " ") && (char === "*" || !/[\p{L}\p{N}]/u.test(source[i - 1] ?? " "))) {
      let end = i + 1;
      while ((end = source.indexOf(char, end)) !== -1 && (source[end + 1] === char || source[end - 1] === char || /\s/.test(source[end - 1]!))) end += source[end + 1] === char ? 2 : 1;
      if (end > i + 1 && (char === "*" || !/[\p{L}\p{N}]/u.test(source[end + 1] ?? " "))) {
        push(inline(source.slice(i + 1, end), { ...marks, italic: true }));
        i = end + 1;
        continue;
      }
    }
    buffer += char;
    i++;
  }
  flush();
  // Merge neighbours with the same marks; an empty element still needs one text child.
  const merged: DocNode[] = [];
  for (const node of out) {
    const last = merged.at(-1);
    if (last && isText(last) && isText(node) && MARKS.every((m) => !!last[m] === !!node[m])) last.text += node.text;
    else merged.push(node);
  }
  return merged.length ? merged : [{ text: "" }];
}

const cellsOf = (line: string) => {
  const body = line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "");
  return body.split(/(?<!\\)\|/).map((cell) => cell.trim());
};
const DELIMITER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)\s*$/;
const LIST = /^(\s*)([-*+]|(\d{1,9})[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/;
const RULE = /^ {0,3}([-*_])(\s*\1){2,}\s*$/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;

function parseBlocks(lines: string[], ids: boolean): DocElement[] {
  const blocks: DocElement[] = [];
  const add = (block: DocElement) => blocks.push(ids ? { ...block, id: newId() } : block);
  for (let i = 0; i < lines.length;) {
    const line = lines[i]!;
    if (!line.trim()) { i++; continue; }
    const fence = FENCE.exec(line);
    if (fence) {
      const body: string[] = [];
      for (i++; i < lines.length && !lines[i]!.trim().startsWith(fence[1]!); i++) body.push(lines[i]!);
      i++;
      const lang = fence[2] && /^[A-Za-z0-9_+#.-]{1,32}$/.test(fence[2]) ? fence[2] : undefined;
      add({ type: "code_block", ...(lang && { lang }), children: (body.length ? body : [""]).map((text) => ({ type: "code_line", children: [{ text }] })) });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      add({ type: `h${Math.min(heading[1]!.length, 3)}` as "h1", children: inline(heading[2]!) });
      i++;
      continue;
    }
    if (RULE.test(line)) { add({ type: "hr", children: [{ text: "" }] }); i++; continue; }
    if (/^ {0,3}>/.test(line)) {
      const quoted: string[] = [];
      for (; i < lines.length && /^ {0,3}>/.test(lines[i]!); i++) quoted.push(lines[i]!.replace(/^ {0,3}> ?/, ""));
      const inner = parseBlocks(quoted, false);
      const only = inner.length === 1 && inner[0]!.type === "p" && !inner[0]!.listStyleType ? inner[0]! : undefined;
      add({ type: "blockquote", children: only ? only.children : inner.length ? inner : [{ text: "" }] });
      continue;
    }
    if (line.includes("|") && i + 1 < lines.length && DELIMITER.test(lines[i + 1]!) && lines[i + 1]!.includes("-")) {
      const aligns = cellsOf(lines[i + 1]!).map((d): DocElement["align"] => d.startsWith(":") && d.endsWith(":") ? "center" : d.endsWith(":") ? "right" : d.startsWith(":") ? "left" : undefined);
      const rows = [cellsOf(line)];
      for (i += 2; i < lines.length && lines[i]!.trim() && lines[i]!.includes("|"); i++) rows.push(cellsOf(lines[i]!));
      const width = rows[0]!.length;
      add({ type: "table", children: rows.map((row, r) => ({ type: "tr", children: Array.from({ length: width }, (_, c) => ({
        type: r === 0 ? "th" : "td", ...(aligns[c] && { align: aligns[c] }),
        children: [{ type: "p", children: inline((row[c] ?? "").replaceAll("\\|", "|")) } as DocElement],
      })) })) });
      continue;
    }
    const item = LIST.exec(line);
    if (item) {
      const [, space, , number, box, text] = item;
      const indent = Math.min(8, Math.floor(space!.replaceAll("\t", "    ").length / 2) + 1);
      const listStyleType = box !== undefined ? "todo" : number !== undefined ? "decimal" : "disc";
      const previous = blocks.at(-1);
      const first = !(previous?.listStyleType === listStyleType && (previous.indent ?? 1) >= indent) && !blocks.some((b, n) => n === blocks.length - 1 && b.listStyleType && (b.indent ?? 1) > indent);
      let body = text!;
      for (i++; i < lines.length && lines[i]!.trim() && !LIST.exec(lines[i]!) && /^\s{2,}/.test(lines[i]!) ; i++) body += " " + lines[i]!.trim();
      add({
        type: "p", indent, listStyleType, ...(box !== undefined && { checked: box !== " " }),
        ...(number !== undefined && first && Number(number) !== 1 && { listStart: Number(number) }),
        children: inline(body),
      });
      continue;
    }
    const paragraph: string[] = [];
    for (; i < lines.length && lines[i]!.trim() && !FENCE.test(lines[i]!) && !HEADING.test(lines[i]!) && !RULE.test(lines[i]!) &&
      !/^ {0,3}>/.test(lines[i]!) && !LIST.test(lines[i]!) &&
      !(lines[i]!.includes("|") && DELIMITER.test(lines[i + 1] ?? "") && (lines[i + 1] ?? "").includes("-")); i++) paragraph.push(lines[i]!.trim());
    add({ type: "p", children: inline(paragraph.join(" ")) });
  }
  return blocks;
}

/** New top-level blocks get fresh ids. Check the result with isDocumentV2: it enforces the limits. */
export function documentFromMarkdown(markdown: string): DocumentV2 {
  const value = parseBlocks(markdown.replace(/\r\n?/g, "\n").split("\n"), true);
  return { kind: "document", format: 2, value: value.length ? value : [{ type: "p", id: newId(), children: [{ text: "" }] }] };
}

const escapeMarkdown = (text: string) => text.replace(/([\\`*_[\]<>|~])/g, "\\$1");

function inlineMarkdown(nodes: DocNode[]): string {
  return nodes.map((node) => {
    if (!isText(node)) return `[${inlineMarkdown(node.children)}](${node.url})`;
    if (!node.text) return "";
    if (node.code) {
      const ticks = "`".repeat(Math.max(0, ...(node.text.match(/`+/g) ?? []).map((run) => run.length)) + 1);
      return ticks + (node.text.startsWith("`") || node.text.endsWith("`") ? ` ${node.text} ` : node.text) + ticks;
    }
    // Markers must hug the text: keep surrounding whitespace outside them. Underline has no Markdown.
    const [, lead, core, trail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(node.text)!;
    if (!core) return node.text;
    let text = escapeMarkdown(core!.replaceAll("\n", " "));
    if (node.italic) text = `_${text}_`;
    if (node.bold) text = `**${text}**`;
    if (node.strikethrough) text = `~~${text}~~`;
    return lead + text + trail;
  }).join("");
}

function blocksMarkdown(blocks: DocElement[]): string {
  const out: string[] = [];
  const counters: number[] = [];
  const kinds: string[] = [];
  let previousList = false;
  for (const block of blocks) {
    let text: string;
    if (block.listStyleType) {
      const indent = block.indent ?? 1;
      // A different list type at the same level starts a new list: separate it with a blank line.
      const fresh = kinds[indent - 1] !== block.listStyleType;
      counters.length = kinds.length = indent;
      counters[indent - 1] = block.listStart ?? (fresh ? 0 : counters[indent - 1] ?? 0) + 1;
      const split = fresh && kinds[indent - 1] !== undefined;
      kinds[indent - 1] = block.listStyleType;
      const marker = block.listStyleType === "decimal" ? `${counters[indent - 1]}.` : block.listStyleType === "todo" ? `- [${block.checked ? "x" : " "}]` : "-";
      text = `${"  ".repeat(indent - 1)}${marker} ${block.type === "p" ? inlineMarkdown(block.children) : blockMarkdown(block)}`;
      out.push((previousList && !split ? "\n" : "\n\n") + text);
      previousList = true;
      continue;
    }
    counters.length = kinds.length = 0;
    previousList = false;
    out.push("\n\n" + blockMarkdown(block));
  }
  return out.join("").replace(/^\n+/, "");
}

function blockMarkdown(block: DocElement): string {
  switch (block.type) {
    case "h1": case "h2": case "h3": return `${"#".repeat(Number(block.type[1]))} ${inlineMarkdown(block.children)}`;
    case "p": return inlineMarkdown(block.children).replace(/^(\s*)(#|\d+[.)]|[-+*] |>)/, "$1\\$2");
    case "hr": return "---";
    case "code_block": {
      const body = block.children.map((line) => (line as DocElement).children.map((t) => (t as DocText).text).join("")).join("\n");
      const fence = "`".repeat(Math.max(3, ...(body.match(/`{3,}/g) ?? []).map((run) => run.length + 1)));
      return `${fence}${block.lang ?? ""}\n${body}\n${fence}`;
    }
    case "blockquote": {
      const inner = block.children.every(isText) || block.children.some((c) => !isText(c) && c.type === "a")
        ? inlineMarkdown(block.children) : blocksMarkdown(block.children as DocElement[]);
      return inner.split("\n").map((line) => line ? `> ${line}` : ">").join("\n");
    }
    case "table": {
      const rows = block.children.map((row) => (row as DocElement).children.map((cell) =>
        (cell as DocElement).children.map((b) => (b as DocElement).type === "p" ? inlineMarkdown((b as DocElement).children) : blockMarkdown(b as DocElement).replaceAll("\n", " ")).join(" ")));
      const width = Math.max(...rows.map((row) => row.length));
      const first = (block.children[0] as DocElement).children as DocElement[];
      const line = (cells: string[]) => `| ${Array.from({ length: width }, (_, c) => cells[c] ?? "").join(" | ")} |`;
      const delimiter = Array.from({ length: width }, (_, c) => {
        const align = first[c]?.align;
        return align === "center" ? ":---:" : align === "right" ? "---:" : align === "left" ? ":---" : "---";
      });
      return [line(rows[0]!), `| ${delimiter.join(" | ")} |`, ...rows.slice(1).map(line)].join("\n");
    }
    default: return "";
  }
}

/** Lossy where Markdown has no syntax: underline, alignment outside tables, and block ids. */
export function markdownOfDocument(source: DocumentV1 | DocumentV2): string {
  return blocksMarkdown(toDocumentV2(source).value) + "\n";
}

const idsIn = (nodes: readonly DocNode[], into: Set<string>): Set<string> => {
  for (const node of nodes) {
    if (isText(node)) continue;
    if (node.id !== undefined) into.add(node.id);
    idsIn(node.children, into);
  }
  return into;
};

/** Replace top-level block `target` with the blocks of `markdown`: the first keeps the target's id, the
 * others get ids unused in the document. `undefined` when the block is gone or the result is invalid. */
export function replaceBlock(document: DocumentV2, target: string, markdown: string): DocumentV2 | undefined {
  const index = document.value.findIndex((block) => block.id === target);
  if (index < 0) return;
  const taken = idsIn([...document.value.slice(0, index), ...document.value.slice(index + 1)], new Set([target]));
  const fresh = (): string => { let id: string; do id = newId(); while (taken.has(id)); taken.add(id); return id; };
  // Nested ids from the parser are never set; top-level ones are replaced.
  const parsed = documentFromMarkdown(markdown).value;
  const original = document.value[index]!;
  const only = parsed.length === 1 ? parsed[0]! : undefined;
  // A suggestion is the block's plain text (the rail's field): a lone plain paragraph takes the place of the
  // target's words only, so a list item stays a list item and a heading a heading.
  const keepsKind = only !== undefined && only.type === "p" && only.indent === undefined && only.listStyleType === undefined &&
    original.children.every((child) => isText(child) || child.type === "a");
  const blocks = keepsKind
    ? [{ ...original, children: only.children }]
    : parsed.map((block, i) => ({ ...block, id: i === 0 ? target : fresh() }));
  const next: DocumentV2 = { ...document, value: [...document.value.slice(0, index), ...blocks, ...document.value.slice(index + 1)] };
  return isDocumentV2(next) ? next : undefined;
}
