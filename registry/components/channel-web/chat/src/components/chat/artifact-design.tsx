import { ArrowDown, ArrowUp, Circle, NavArrowDown, Square, Text, Trash } from "iconoir-react";
import { type PointerEvent, useRef, useState } from "react";
import { Button } from "@/components/bui/Button";

// Wire format of artifacts-sql/design.ts. The browser never loads markup into the canvas.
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

export function newDesign(): Design {
  return { kind: "design", width: 960, height: 640, background: "#ffffff", elements: [] };
}

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(n)));
const names = { text: "Text", rect: "Rectangle", ellipse: "Ellipse" };
const icons = { text: Text, rect: Square, ellipse: Circle };

function Pixels({ label, value, min, max, change }: {
  label: string; value: number; min: number; max: number; change: (n: number) => void;
}) {
  const [draft, setDraft] = useState<string>();
  return (
    <label className="flex flex-col gap-1 text-xs text-ink-2">{label}
      <input type="number" className="control w-20 px-2 tabular-nums" min={min} max={max} value={draft ?? value}
        onChange={event => {
          const input = event.currentTarget;
          setDraft(input.value);
          if (input.value && input.validity.valid) change(input.valueAsNumber);
        }}
        onBlur={() => {
          if (draft && Number.isFinite(Number(draft))) change(clamp(Number(draft), min, max));
          setDraft(undefined);
        }} />
    </label>
  );
}

type Drag = { item: DesignElement; pointer: number; x: number; y: number; resize: boolean };

export function ArtifactDesign({ source, onChange, selection, onSelect, readOnly = false }: {
  source: Design;
  onChange: (source: Design) => void;
  selection?: string;
  onSelect: (id: string | undefined) => void;
  readOnly?: boolean;
}) {
  const { width, height, elements } = source;
  const drag = useRef<Drag | null>(null);
  const index = elements.findIndex(e => e.id === selection);
  const selected = elements[index];
  const replace = (items: DesignElement[]) => onChange({ ...source, elements: items });
  const patch = (item: DesignElement, changes: Partial<DesignElement>) =>
    replace(elements.map(e => e.id === item.id ? { ...e, ...changes } : e));

  function add(type: DesignElement["type"]) {
    const w = Math.round(width * (type === "text" ? 0.55 : 0.32));
    const h = Math.round(height * (type === "text" ? 0.24 : 0.32));
    const offset = (elements.length % 5) * 0.04;
    const item: DesignElement = {
      id: crypto.randomUUID(), type, width: w, height: h,
      x: Math.round((width - w) * (0.5 + offset)), y: Math.round((height - h) * (0.5 + offset)),
      color: type === "rect" ? "#5275ed" : type === "ellipse" ? "#ff895b" : "#192338",
      ...(type === "text" && { text: "Your text", fontSize: clamp(Math.min(w / 5, h / 1.5), 6, 48) }),
    };
    replace([...elements, item]);
    onSelect(item.id);
  }
  function reorder(to: number) {
    const next = [...elements];
    next.splice(index, 1);
    next.splice(to, 0, selected);
    replace(next);
  }
  function start(event: PointerEvent, item: DesignElement, resize = false) {
    if (readOnly || !event.isPrimary || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { item, pointer: event.pointerId, x: event.clientX, y: event.clientY, resize };
    onSelect(item.id);
  }
  function move(event: PointerEvent) {
    const d = drag.current;
    if (readOnly || !d || event.pointerId !== d.pointer) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const dx = (event.clientX - d.x) * width / bounds.width;
    const dy = (event.clientY - d.y) * height / bounds.height;
    const e = d.item;
    patch(e, d.resize ? {
      width: clamp(e.width + dx, 1, width - e.x), height: clamp(e.height + dy, 1, height - e.y),
    } : {
      x: clamp(e.x + dx, 0, width - e.width), y: clamp(e.y + dy, 0, height - e.height),
    });
  }
  const box = (e: DesignElement) => ({
    left: `${100 * e.x / width}%`, top: `${100 * e.y / height}%`,
    width: `${100 * e.width / width}%`, height: `${100 * e.height / height}%`,
  });

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-1">
        {(["text", "rect", "ellipse"] as const).map(type => {
          const Icon = icons[type];
          return <Button key={type} disabled={readOnly || elements.length >= 200} onClick={() => add(type)}>
            <Icon width={16} height={16} aria-hidden />{names[type]}
          </Button>;
        })}
        <label className="relative ml-auto min-w-0">
          <select className="control max-w-40" aria-label="Select layer" value={selected?.id ?? ""} onChange={event => onSelect(event.target.value || undefined)}>
            <option value="">Canvas</option>
            {elements.map((e, i) => <option key={e.id} value={e.id}>{i + 1}. {e.text?.slice(0, 40) || names[e.type]}</option>)}
          </select>
          <NavArrowDown aria-hidden width={15} height={15} className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2" />
        </label>
      </div>
      <div className="rounded-card border border-line bg-hover p-4">
        <div role="group" aria-label="Design canvas" className="relative mx-auto w-full shadow-sm"
          style={{ maxWidth: width, aspectRatio: `${width}/${height}`, containerType: "inline-size", backgroundColor: source.background }}
          onPointerDown={event => { if (event.target === event.currentTarget) onSelect(undefined); }}
          onPointerMove={move} onLostPointerCapture={() => { drag.current = null; }}>
          {elements.map(e => (
            <button type="button" key={e.id} aria-pressed={e.id === selection} aria-label={`${names[e.type]}: ${e.text || e.id}`}
              className="absolute overflow-hidden border-0 p-0 text-left tracking-normal whitespace-pre-wrap select-none"
              style={{ ...box(e), cursor: readOnly ? "pointer" : "move", touchAction: readOnly ? "auto" : "none",
                backgroundColor: e.type === "text" ? "transparent" : e.color, borderRadius: e.type === "ellipse" ? "50%" : 0 }}
              onPointerDown={event => start(event, e)} onClick={() => onSelect(e.id)}>
              {e.type === "text" && <span className="absolute inset-0" style={{ color: e.color, overflowWrap: "anywhere", font: `400 ${100 * e.fontSize! / width}cqw/1.2 system-ui,sans-serif` }}>{e.text}</span>}
            </button>
          ))}
          {selected && <div className="pointer-events-none absolute outline-2 outline-accent-blue" style={box(selected)}>
            {!readOnly && <span className="pointer-events-auto absolute -right-3 -bottom-3 grid size-6 touch-none place-items-center" style={{ cursor: "nwse-resize" }}
              title="Drag to resize" onPointerDown={event => start(event, selected, true)}>
              <span className="size-3 rounded-sm border-2 border-white bg-accent-blue shadow-sm" />
            </span>}
          </div>}
        </div>
      </div>
      <fieldset key={selected?.id ?? ""} disabled={readOnly} className="flex min-w-0 flex-wrap items-end gap-2">
        {selected?.type === "text" && <textarea className="control w-full resize-y" aria-label="Text content" rows={2} maxLength={4096}
          value={selected.text} onChange={event => patch(selected, { text: event.target.value })} />}
        <label className="flex flex-col gap-1 text-xs text-ink-2">{selected ? "Color" : "Background"}
          <input type="color" className="control w-14 p-1" value={selected?.color ?? source.background}
            onChange={event => selected ? patch(selected, { color: event.target.value }) : onChange({ ...source, background: event.target.value })} />
        </label>
        {selected ? <>
          {selected.type === "text" && <Pixels label="Font size" value={selected.fontSize!} min={6} max={512} change={fontSize => patch(selected, { fontSize })} />}
          <Pixels label="X" value={selected.x} min={0} max={width - selected.width} change={x => patch(selected, { x })} />
          <Pixels label="Y" value={selected.y} min={0} max={height - selected.height} change={y => patch(selected, { y })} />
          <Pixels label="Width" value={selected.width} min={1} max={width - selected.x} change={width => patch(selected, { width })} />
          <Pixels label="Height" value={selected.height} min={1} max={height - selected.y} change={height => patch(selected, { height })} />
          <div className="flex gap-1">
            <Button className="btn-icon" aria-label="Move backward" title="Move backward" disabled={index === 0} onClick={() => reorder(index - 1)}><ArrowDown width={16} height={16} /></Button>
            <Button className="btn-icon" aria-label="Move forward" title="Move forward" disabled={index === elements.length - 1} onClick={() => reorder(index + 1)}><ArrowUp width={16} height={16} /></Button>
            <Button variant="quiet" className="btn-icon" aria-label="Delete layer" title="Delete layer" onClick={() => { replace(elements.filter(e => e !== selected)); onSelect(undefined); }}><Trash width={16} height={16} /></Button>
          </div>
        </> : <>
          <Pixels label="Width" value={width} min={Math.max(64, ...elements.map(e => e.x + e.width))} max={4096} change={width => onChange({ ...source, width })} />
          <Pixels label="Height" value={height} min={Math.max(64, ...elements.map(e => e.y + e.height))} max={4096} change={height => onChange({ ...source, height })} />
        </>}
      </fieldset>
      <p className="text-xs text-ink-3">{selected ? `Layer ${index + 1} of ${elements.length} · ${selected.id}` : `${width} × ${height} px · ${elements.length} layers`}</p>
    </div>
  );
}
