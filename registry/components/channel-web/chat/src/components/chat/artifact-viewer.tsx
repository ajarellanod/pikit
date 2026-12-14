// One viewer for the standalone route and conversation links. Only the API supplies the iframe URL.
import { Maximize, NavArrowLeft, RefreshDouble, Xmark } from "iconoir-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/bui/Button";
import { LoaderGrid } from "@/components/bui/LoadingState";
import { ArtifactHistory } from "./artifact-history";
import { ArtifactShare } from "./artifact-share";
import { ArtifactEditor } from "./artifact-editor";
import { ArtifactComments } from "./artifact-comments";
import { ErrorNote } from "@/components/pikit/error-note";
import { type ArtifactDetail, ARTIFACTS_PATH, artifactPath, visibilityOf } from "@/lib/artifacts";
import { useGet } from "@/lib/client";
import { usePageTitle, useSession } from "@/lib/session";

function PageTitle({ title }: { title: string }) {
  usePageTitle(useSession().config.name, title);
  return null;
}

function Viewer({ id, close }: { id: string; close?: () => void }) {
  const read = useGet<ArtifactDetail>(artifactPath(id));
  const [sharing, setSharing] = useState(false);
  const [comments, setComments] = useState(false);
  const detail = read.data;
  const item = detail?.artifact;
  const editable = item && (item.kind === "document" || item.kind === "design") && (item.owner || item.role === "editor");
  return (
    <>
      {!close && <PageTitle title={item?.title ?? "Artifact"} />}
      <header className="flex shrink-0 items-center gap-1 border-b border-line px-2 py-2">
        {!close && (
          <a className="btn btn-ghost btn-icon" aria-label="All artifacts" title="All artifacts" href={`#${ARTIFACTS_PATH}`}><NavArrowLeft width={18} height={18} /></a>
        )}
        <div className="min-w-0 flex-1">
          <h1 className="text-[13px] font-medium"><span className="block truncate">{item?.title ?? "Artifact"}</span></h1>
          {item && <p className="truncate text-[12px] text-ink-3">v{item.version} · {visibilityOf(item)}</p>}
        </div>
        {item && <Button variant={comments ? "secondary" : "quiet"} aria-expanded={comments} onClick={() => setComments(!comments)}>Comments</Button>}
        <Button variant="quiet" className="btn-icon" disabled={read.loading} onClick={read.reload} aria-label="Reload preview" title="Reload preview (preview links expire after one hour)">
          <RefreshDouble width={17} height={17} />
        </Button>
        {item?.owner && <ArtifactHistory key={item.id} artifact={item} loading={read.loading} reload={read.reload} />}
        {item?.owner && <Button disabled={read.loading} onClick={() => setSharing(true)}>Share</Button>}
        {close && (
          <>
            <a className="btn btn-ghost btn-icon" aria-label="Open full screen" title="Open full screen" href={`#${artifactPath(id)}`} target="_blank" rel="noopener noreferrer"><Maximize width={16} height={16} /></a>
            <Button variant="quiet" className="btn-icon" aria-label="Close preview" title="Close preview" onClick={close}><Xmark width={18} height={18} /></Button>
          </>
        )}
      </header>
      {sharing && detail?.artifact.owner && <ArtifactShare detail={detail} loading={read.loading} reload={read.reload} close={() => setSharing(false)} />}
      {comments && item && <ArtifactComments key={item.id} artifact={item} />}
      {read.error && <div className="p-5"><ErrorNote error={read.error} title="Couldn't open this artifact" /></div>}
      {read.error && !editable ? null : !detail ? (
        <div role="status" className="flex items-center justify-center gap-2 py-8 text-[13px] text-ink-3"><LoaderGrid /> Loading</div>
      ) : editable ? (
        <ArtifactEditor key={id} detail={detail} reload={read.reload} />
      ) : (
        <iframe key={read.at} title={detail.artifact.title} sandbox="allow-scripts allow-downloads" referrerPolicy="no-referrer" src={detail.preview} className="min-h-0 w-full flex-1 border-0 bg-white" />
      )}
    </>
  );
}

export function ArtifactScreen({ id }: { id: string }) {
  return <main className="flex h-dvh min-w-0 flex-col bg-page text-ink"><Viewer key={id} id={id} /></main>;
}

/** Use the same breakpoint as Context. On smaller screens keep the conversation mounted behind a modal. */
export function ArtifactPanel({ id, close }: { id: string; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [wide, setWide] = useState(() => window.matchMedia("(min-width: 1024px)").matches);
  const [width, setWidth] = useState(50);
  const resize = (percent: number) => setWidth(Math.max(40, Math.min(60, Math.round(percent))));
  useEffect(() => {
    const query = window.matchMedia("(min-width: 1024px)");
    const update = () => setWide(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    if (!wide) dialog.current?.showModal();
  }, [wide]);

  if (!wide) return (
    <dialog
      ref={dialog}
      aria-label="Artifact preview"
      onClose={(event) => { if (event.target === event.currentTarget) close(); }}
      className="m-0 h-dvh max-h-none w-full max-w-none bg-page p-0 text-ink open:flex open:flex-col"
    >
      <Viewer key={id} id={id} close={close} />
    </dialog>
  );

  return (
    <aside aria-label="Artifact preview" className="relative flex min-w-0 shrink-0" style={{ width: `${width}%` }}>
      <div
        role="separator" aria-label="Resize artifact preview" aria-orientation="vertical" tabIndex={0}
        aria-valuemin={40} aria-valuemax={60} aria-valuenow={width}
        className="absolute inset-y-0 -left-2 flex w-2 cursor-col-resize touch-none items-center justify-center rounded-control hover:bg-hover-2 focus-visible:bg-hover-2"
        onPointerDown={(event) => event.currentTarget.setPointerCapture(event.pointerId)}
        onPointerMove={(event) => {
          if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
          const split = event.currentTarget.parentElement?.parentElement?.getBoundingClientRect();
          if (split) resize(100 * (split.right - event.clientX) / split.width);
        }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          event.preventDefault();
          resize(width + (event.key === "ArrowLeft" ? 2 : -2));
        }}
      >
        <div className="h-8 w-0.5 rounded-full bg-line-strong" />
      </div>
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-window border border-line bg-page">
        <Viewer key={id} id={id} close={close} />
      </div>
    </aside>
  );
}
