import { ClockRotateRight } from "iconoir-react";
import { useId, useRef, useState } from "react";
import { Button } from "@/components/bui/Button";
import { type Artifact, type ArtifactRevision, artifactPath } from "@/lib/artifacts";
import { post, useGet } from "@/lib/client";
import { asError } from "@/lib/errors";

function Versions({ path, current, selected, select, busy }: {
  path: string; current: number; selected: number; select: (version: number) => void; busy: boolean;
}) {
  const [pages, setPages] = useState<number[]>([]);
  const before = pages.at(-1);
  const read = useGet<{ items: ArtifactRevision[]; nextBefore?: number }>(`${path}/history?limit=20${before ? `&before=${before}` : ""}`);
  const next = read.data?.nextBefore;
  if (read.error) return <p role="alert" className="p-3">{read.error.message} <Button onClick={read.reload}>Retry</Button></p>;
  return (
    <nav aria-label="Versions" className="max-h-[25dvh] shrink-0 overflow-y-auto p-2 sm:max-h-none sm:w-60">
      {read.loading ? <p role="status">Loading versions...</p> : read.data?.items.map((item) => (
        <button key={item.version} type="button" aria-pressed={selected === item.version} disabled={busy}
          className="block w-full rounded-control px-3 py-2 text-left hover:bg-hover aria-pressed:bg-hover-2" onClick={() => select(item.version)}>
          <span className="block truncate font-medium">v{item.version} · {item.title}</span>
          <span className="block truncate text-[12px] text-ink-2">{item.version === current && "Current · "}{item.createdAt === null ? "Date unknown" : new Date(item.createdAt).toLocaleString()}</span>
          {item.author && <span className="block truncate text-[12px] text-ink-3">{item.author}</span>}
        </button>
      ))}
      <div className="flex justify-between gap-2">
        {before && <Button disabled={read.loading || busy} onClick={() => setPages(pages.slice(0, -1))}>Newer</Button>}
        {next && <Button disabled={read.loading || busy} onClick={() => setPages([...pages, next])}>Older</Button>}
      </div>
    </nav>
  );
}

function History({ artifact, done }: { artifact: Artifact; done: () => void }) {
  const path = artifactPath(artifact.id);
  const [selected, select] = useState(artifact.version);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const read = useGet<{ revision: ArtifactRevision; preview: string }>(`${path}/history/${selected}`);
  // useGet retains the last result while loading. Never offer a restore against a different preview.
  const shown = !read.error && read.data?.revision.version === selected ? read.data : undefined;
  async function restore() {
    if (!shown || saving || selected >= artifact.version) return;
    setSaving(true);
    setError(undefined);
    try {
      await post(`${path}/restore`, { version: selected, expected: artifact.version });
      done();
    } catch (problem) {
      setError(asError(problem).message);
      setSaving(false);
    }
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
      <Versions path={path} current={artifact.version} selected={selected} select={(v) => { select(v); setError(undefined); }} busy={saving} />
      <section className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 p-3" aria-label="Version preview">
        {read.error ? <p role="alert">{read.error.message} <Button onClick={read.reload}>Retry</Button></p> : !shown ? (
          <p role="status">Loading preview...</p>
        ) : (
          <>
            <p className="truncate" aria-live="polite">v{selected} · {shown.revision.title} · {shown.revision.entry}</p>
            <iframe key={selected} title={`Version ${selected}: ${shown.revision.title}`} sandbox="allow-scripts allow-downloads" referrerPolicy="no-referrer" src={shown.preview} className="min-h-0 w-full flex-1 border-0 bg-white" />
            {selected < artifact.version && (
              <div className="flex items-center justify-between gap-3">
                <p className="text-[12px] text-ink-2">Creates a new version for everyone with chat access. Public links stay unchanged.</p>
                <Button variant="primary" disabled={saving} aria-busy={saving} onClick={() => void restore()}>Restore v{selected}</Button>
              </div>
            )}
            {error && <p role="alert">{error} <Button onClick={done}>Reload</Button></p>}
          </>
        )}
      </section>
    </div>
  );
}

export function ArtifactHistory({ artifact, loading, reload }: { artifact: Artifact; loading: boolean; reload: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="quiet" className="btn-icon" title="Version history" aria-label="Version history" aria-haspopup="dialog" disabled={loading}
        onClick={() => { setOpen(true); dialog.current?.showModal(); }}><ClockRotateRight width={17} height={17} /></Button>
      <dialog ref={dialog} aria-labelledby={heading} onClose={() => setOpen(false)}
        className="m-auto h-[85dvh] w-[95vw] max-w-5xl flex-col rounded-window bg-surface p-0 text-[13px] text-ink shadow-overlay backdrop:bg-black/40 open:flex">
        <div className="flex items-center justify-between gap-3 border-b border-line p-3">
          <h2 id={heading} className="truncate text-[16px] font-medium">Version history · {artifact.title}</h2>
          <Button onClick={() => dialog.current?.close()}>Close</Button>
        </div>
        {open && <History artifact={artifact} done={() => { dialog.current?.close(); reload(); }} />}
      </dialog>
    </>
  );
}
