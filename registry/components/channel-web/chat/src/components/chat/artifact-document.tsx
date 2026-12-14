import { ArrowDown, ArrowUp, Plus, Trash } from "iconoir-react";
import { useLayoutEffect, useRef } from "react";
import { Button } from "@/components/bui/Button";

const labels = { paragraph: "Paragraph", heading: "Heading", bullet: "Bullet", number: "Number" };
type Block = { id: string; type: keyof typeof labels; text: string };
export type DocumentSource = { kind: "document"; blocks: Block[] };
const blank = (): Block => ({ id: crypto.randomUUID(), type: "paragraph", text: "" });
export const newDocument = (): DocumentSource => ({ kind: "document", blocks: [blank()] });

export function ArtifactDocument({ source, onChange }: { source: DocumentSource; onChange: (source: DocumentSource) => void }) {
  const { blocks } = source;
  const list = useRef<HTMLDivElement>(null);
  const focus = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!focus.current) return;
    const field = list.current?.querySelector<HTMLTextAreaElement>(`textarea[data-block="${focus.current}"]`);
    field?.focus();
    field?.setSelectionRange(0, 0);
    focus.current = null;
  }, [blocks]);
  function replace(at: number, count: number, ...insert: Block[]) {
    onChange({ ...source, blocks: blocks.toSpliced(at, count, ...insert) });
  }
  function add(i: number, input?: HTMLTextAreaElement) {
    const block = blocks[i];
    const next = blank();
    if (block.type === "number" || block.type === "bullet") next.type = block.type;
    focus.current = next.id;
    if (!input) return replace(i + 1, 0, next);
    next.text = block.text.slice(input.selectionEnd);
    replace(i, 1, { ...block, text: block.text.slice(0, input.selectionStart) }, next);
  }
  let number = 0;
  return (
    <div ref={list} className="flex flex-col gap-2">
      {blocks.map((block, i) => {
        const { id, type, text } = block;
        number = type === "number" ? number + 1 : 0;
        return (
          <div key={id} className="group flex flex-wrap items-start gap-1 rounded-control border border-transparent p-1 focus-within:border-line hover:border-line">
            <div className="flex min-w-0 flex-1 items-start gap-2 py-1">
              {(type === "bullet" || number > 0) && <span aria-hidden>{number ? `${number}.` : "•"}</span>}
              <textarea data-block={id} aria-label={`${labels[type]} ${i + 1}`} value={text} placeholder={labels[type]}
                rows={Math.min(14, Math.max(1, text.split("\n").length))} maxLength={16384}
                className={`min-h-8 w-full min-w-32 resize-y bg-transparent px-1 outline-none [field-sizing:content] ${type === "heading" ? "text-xl font-semibold" : "text-base"}`}
                onChange={event => replace(i, 1, { ...block, text: event.target.value })}
                onKeyDown={event => {
                  if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || blocks.length >= 500) return;
                  event.preventDefault();
                  add(i, event.currentTarget);
                }} />
            </div>
            <div className="ml-auto flex items-center gap-0.5" role="group" aria-label={`Block ${i + 1}`}>
              <select aria-label={`Block ${i + 1} type`} className="control px-1 text-xs" value={type}
                onChange={event => replace(i, 1, { ...block, type: event.target.value as Block["type"] })}>
                {Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
              <Button variant="quiet" className="btn-icon" aria-label="Move up" disabled={!i} onClick={() => replace(i - 1, 2, block, blocks[i - 1])}><ArrowUp width={15} /></Button>
              <Button variant="quiet" className="btn-icon" aria-label="Move down" disabled={i === blocks.length - 1} onClick={() => replace(i, 2, blocks[i + 1], block)}><ArrowDown width={15} /></Button>
              <Button variant="quiet" className="btn-icon" aria-label="Insert below" disabled={blocks.length >= 500} onClick={() => add(i)}><Plus width={15} /></Button>
              <Button variant="quiet" className="btn-icon" aria-label="Remove block" disabled={blocks.length === 1} onClick={() => replace(i, 1)}><Trash width={15} /></Button>
            </div>
          </div>
        );
      })}
      <Button variant="ghost" className="self-start" disabled={blocks.length >= 500} onClick={() => add(blocks.length - 1)}><Plus width={16} /> Add block</Button>
    </div>
  );
}
