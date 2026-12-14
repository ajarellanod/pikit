export type DocumentSource = {
  kind: "document";
  blocks: { id: string; type: "heading" | "paragraph" | "bullet" | "number"; text: string }[];
};

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

export function isDocument(value: unknown): value is DocumentSource {
  if (!record(value) || value.kind !== "document" || Object.keys(value).length !== 2) return false;
  const { blocks } = value;
  if (!Array.isArray(blocks) || !blocks.length || blocks.length > 500) return false;
  const ids = new Set<string>();
  for (const block of blocks) {
    if (!record(block) || Object.keys(block).length !== 3) return false;
    const { id, type, text } = block;
    if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(id) || ids.has(id)) return false;
    if (type !== "heading" && type !== "paragraph" && type !== "bullet" && type !== "number") return false;
    if (typeof text !== "string" || text.length > 16384 || /(?![\t\r\n])[\p{Cc}\p{Cs}]/u.test(text)) return false;
    ids.add(id);
  }
  return new TextEncoder().encode(JSON.stringify(value)).length <= 256 * 1024;
}

// Only literal elements and text nodes. Neither the block ids nor the source model leave the editor.
const escapeText = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export function renderDocument(source: DocumentSource, title: string): string {
  const heading = escapeText(title);
  let html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${heading}</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<style>body{margin:4rem auto;max-width:44rem;padding:0 1.5rem;color:#202020;font:17px/1.6 system-ui;overflow-wrap:anywhere}h1,h2{line-height:1.25}p,h2,li{white-space:pre-wrap}p:empty{min-height:1em}</style></head><body><main><h1>${heading}</h1>`;
  let list = "";
  for (const { type, text } of source.blocks) {
    const next = type === "bullet" ? "ul" : type === "number" ? "ol" : "";
    if (next !== list) {
      if (list) html += `</${list}>`;
      if (next) html += `<${next}>`;
      list = next;
    }
    const tag = list ? "li" : type === "heading" ? "h2" : "p";
    html += `<${tag}>${escapeText(text)}</${tag}>`;
  }
  if (list) html += `</${list}>`;
  return `${html}</main></body></html>`;
}
