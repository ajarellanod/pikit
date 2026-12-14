import { useEffect, useState } from "react";
import { Button } from "@/components/bui/Button";
import { ErrorNote } from "@/components/pikit/error-note";
import { every } from "@/lib/activity";
import { ARTIFACTS_PATH, artifactPath, type Artifact, type ArtifactDetail } from "@/lib/artifacts";
import { post, useGet } from "@/lib/client";
import { asError, ChatFailure } from "@/lib/errors";
import { ArtifactDesign, newDesign, type Design } from "./artifact-design";
import { ArtifactDocument, newDocument, type DocumentSource } from "./artifact-document";

type Source = DocumentSource | Design;
type Revision = { artifact: Artifact; source: Source };

async function create(title: string, source: Source) {
  const { artifact } = await post<{ artifact: Artifact }>(ARTIFACTS_PATH, { title, kind: source.kind, source });
  window.location.hash = artifactPath(artifact.id);
}

export function NewArtifact() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error>();
  async function start(kind: Source["kind"]) {
    setBusy(true);
    setError(undefined);
    try {
      await create(`Untitled ${kind}`, kind === "document" ? newDocument() : newDesign());
    } catch (error) { setError(asError(error)); }
    finally { setBusy(false); }
  }
  return <div className="mb-5 flex flex-wrap gap-2">
    <Button disabled={busy} onClick={() => start("document")}>New document</Button>
    <Button disabled={busy} onClick={() => start("design")}>New design</Button>
    {error && <ErrorNote error={error} title="Couldn't create artifact" />}
  </div>;
}

export function ArtifactEditor({ detail, reload }: { detail: ArtifactDetail; reload: () => void }) {
  const { id, version } = detail.artifact;
  const path = `${artifactPath(id)}/source`;
  const remote = useGet<Revision>(path, every(5000));
  // A response started before our save can arrive afterwards. Never adopt an older head.
  const [saved, setSaved] = useState<Revision>();
  const latest = saved && saved.artifact.version > (remote.data?.artifact.version ?? 0) ? saved : remote.data;
  const [draft, setDraft] = useState<Revision>();
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState(false);
  const [error, setError] = useState<Error>();
  const [selection, setSelection] = useState<string>();
  const head = Math.max(version, latest?.artifact.version ?? 0);
  const conflict = draft && (head > draft.artifact.version || (error instanceof ChatFailure && error.status === 409));
  const current = draft ?? latest;
  const refresh = remote.reload;
  useEffect(() => {
    if (!latest) return;
    if (version > latest.artifact.version) refresh();
    if (version < latest.artifact.version) reload();
  }, [version, latest?.artifact.version, refresh, reload]);
  const dirty = !!draft;
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  async function save(copy: boolean) {
    if (!draft || saving || (conflict && !copy)) return;
    const { artifact, source } = draft;
    const title = artifact.title.trim();
    setSaving(true);
    setError(undefined);
    try {
      if (copy) await create(title, source);
      else {
        const result = await post<{ artifact: Artifact }>(path, { expected: artifact.version, kind: source.kind, title, source });
        setSaved({ artifact: result.artifact, source });
        refresh();
      }
      setDraft(undefined);
    } catch (error) {
      setError(asError(error));
      refresh();
    } finally { setSaving(false); }
  }
  if (!current) return remote.error ? <ErrorNote title="Couldn't load editor" error={remote.error} /> : <p role="status" className="p-4">Loading editor</p>;
  const { artifact, source } = current;
  const change = (source: Source) => setDraft({ artifact, source });
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2 text-xs">
        <span role="status" className="mr-auto text-ink-2">{draft ? `Unsaved changes to v${artifact.version}` : `Saved · v${artifact.version}`}</span>
        <Button onClick={() => setPreview(!preview)}>{preview ? "Edit" : "Preview saved"}</Button>
        <Button variant="primary" disabled={!draft || !artifact.title.trim() || saving || !!conflict} onClick={() => save(false)}>{saving ? "Saving" : "Save"}</Button>
      </div>
      {conflict && <div role="alert" className="flex flex-wrap items-center gap-2 border-b border-line p-3 text-[13px]">
        <p>A newer version exists. Your edits are still here. Save a private copy or discard your changes.</p>
        <Button disabled={saving || !artifact.title.trim()} onClick={() => save(true)}>Save a copy</Button>
        <Button disabled={saving || !latest || latest.artifact.version <= artifact.version} onClick={() => { setDraft(undefined); setError(undefined); setSelection(undefined); }}>Discard and reload</Button>
      </div>}
      {error && !conflict && <ErrorNote error={error} title="Couldn't save changes" />}
      {remote.error && <ErrorNote error={remote.error} title="Couldn't refresh the editor" />}
      {preview ? <iframe title={detail.artifact.title} sandbox="" referrerPolicy="no-referrer" src={detail.preview} className="min-h-0 w-full flex-1 border-0 bg-white" /> : (
        <div className="min-h-0 flex-1 overflow-y-auto p-3 sm:p-6">
          <fieldset disabled={saving} className="mx-auto flex w-full max-w-4xl min-w-0 flex-col gap-4">
            <input aria-label="Artifact title" className="w-full bg-transparent px-2 py-1 text-2xl font-semibold" maxLength={256} value={artifact.title}
              onChange={event => setDraft({ source, artifact: { ...artifact, title: event.target.value } })} />
            {source.kind === "document" ? <ArtifactDocument source={source} onChange={change} /> :
              <ArtifactDesign source={source} onChange={change} selection={selection} onSelect={setSelection} readOnly={saving} />}
          </fieldset>
        </div>
      )}
    </>
  );
}
