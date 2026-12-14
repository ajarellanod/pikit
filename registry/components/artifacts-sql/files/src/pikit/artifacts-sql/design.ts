/** A canvas is data, not markup. Elements paint in array order; all coordinates are in canvas pixels. */
export type DesignElement = {
  id: string;
  type: "text" | "rect" | "ellipse";
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
  text?: string;
  fontSize?: number;
};
export type Design = { kind: "design"; width: number; height: number; background: string; elements: DesignElement[] };

function fields(value: unknown, names: string[]): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    && Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));
}
const color = (value: unknown) => typeof value === "string" && /^#[a-f0-9]{6}$/i.test(value);
const pixels = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;

export function isDesign(value: unknown): value is Design {
  if (!fields(value, ["kind", "width", "height", "background", "elements"]) || value.kind !== "design"
    || !pixels(value.width, 64, 4096) || !pixels(value.height, 64, 4096) || !color(value.background)
    || !Array.isArray(value.elements) || value.elements.length > 200) return false;
  const ids = new Set<string>();
  for (const element of value.elements) {
    const keys = ["id", "type", "x", "y", "width", "height", "color"];
    if (element?.type === "text") keys.push("text", "fontSize");
    if (!fields(element, keys) || typeof element.id !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(element.id)
      || ids.has(element.id) || !color(element.color)
      || !pixels(element.x, 0, value.width - 1) || !pixels(element.y, 0, value.height - 1)
      || !pixels(element.width, 1, value.width - element.x) || !pixels(element.height, 1, value.height - element.y)) return false;
    if (element.type === "text") {
      if (typeof element.text !== "string" || element.text.length > 4096 || /[\0\p{Cs}]/u.test(element.text)
        || !pixels(element.fontSize, 6, 512)) return false;
    } else if (element.type !== "rect" && element.type !== "ellipse") return false;
    ids.add(element.id);
  }
  return new TextEncoder().encode(JSON.stringify(value)).length <= 256 * 1024;
}

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** Scale text with the same containing block as the boxes, without scripts, assets or user CSS. */
export function renderDesign(source: Design, title: string): string {
  if (!isDesign(source)) throw new Error("Invalid design");
  const { width, height, background, elements } = source;
  const layers = elements.map(e => {
    const box = `left:${100 * e.x / width}%;top:${100 * e.y / height}%;width:${100 * e.width / width}%;height:${100 * e.height / height}%`;
    if (e.type === "text") return `<div style="${box};color:${e.color};font-size:${100 * e.fontSize! / width}cqw">${escape(e.text!)}</div>`;
    return `<div style="${box};background:${e.color};border-radius:${e.type === "ellipse" ? "50%" : "0"}"></div>`;
  });
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>${escape(title)}</title><style>
body{margin:0}main{position:relative;container-type:inline-size;margin:auto;max-width:${width}px;aspect-ratio:${width}/${height};overflow:hidden;background:${background}}
div{position:absolute;overflow:hidden;white-space:pre-wrap;overflow-wrap:anywhere;font:400 1em/1.2 system-ui,sans-serif}
</style></head><body><main>${layers.join("")}</main></body></html>`;
}
