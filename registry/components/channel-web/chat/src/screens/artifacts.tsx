// The signed-in user's artifacts, including ones other people shared with them.
import { MediaImage, Page, Trash, ViewGrid } from "iconoir-react";
import { useState } from "react";
import { Button } from "@/components/bui/Button";
import { ConfirmDialog } from "@/components/chat/dialog";
import { NewArtifact } from "@/components/chat/artifact-editor";
import { Badge } from "@/components/bui/Badge";
import EmptyState from "@/components/bui/EmptyState";
import { LoaderGrid } from "@/components/bui/LoadingState";
import { ErrorNote } from "@/components/pikit/error-note";
import { type Artifact, ARTIFACTS_PATH, artifactPath, visibilityOf } from "@/lib/artifacts";
import { request, useGet } from "@/lib/client";
import { asError } from "@/lib/errors";
import { formatAgo } from "@/lib/format";
import { usePageTitle, useSession } from "@/lib/session";

function Loading() {
  return <div role="status" className="flex items-center justify-center gap-2 py-8 text-[13px] text-ink-3"><LoaderGrid /> Loading</div>;
}

export function ArtifactsScreen() {
  const { config } = useSession();
  const [deleting, setDeleting] = useState<Artifact>();
  const [deletion, setDeletion] = useState<Error | "deleted">();
  const [offsets, setOffsets] = useState([0]);
  const offset = offsets.at(-1) ?? 0;
  const read = useGet<{ items: Artifact[]; nextOffset?: number }>(`${ARTIFACTS_PATH}?offset=${offset}`);
  const next = read.data?.nextOffset;
  usePageTitle(config.name, "Artifacts");
  return (
    <>
      <div key={offset} className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[880px] px-4 pt-6 pb-16 sm:px-8 sm:pt-10">
          <h1 className="text-[20px] font-medium tracking-tight">Artifacts</h1>
          <p className="mt-1 mb-4 text-[13px] text-ink-3">Your documents, designs, pages and galleries, including those shared with you.</p>
          {read.data && <NewArtifact />}
          {deletion instanceof Error && <ErrorNote error={deletion} title="Couldn't delete this artifact" />}
          {deletion === "deleted" && <p role="status" className="text-[13px] text-ink-2">Artifact deleted</p>}
          {read.loading ? <Loading /> : read.error ? <ErrorNote error={read.error} title="Couldn't load artifacts" /> : !read.data?.items.length ? (
            <EmptyState icon={<ViewGrid />} title="No artifacts yet" hint="Create a document or design, or ask an assistant to make a page or gallery." />
          ) : (
            <ul className="divide-y divide-line">
              {read.data.items.map((item) => {
                const Icon = item.kind === "gallery" ? MediaImage : Page;
                return (
                  <li key={item.id} className="flex items-center gap-1">
                    <a className="flex min-w-0 flex-1 items-center gap-3 rounded-control px-2 py-3 hover:bg-hover" href={`#${artifactPath(item.id)}`}>
                      <Icon width={20} height={20} className="shrink-0 text-ink-3" aria-hidden />
                      <div className="min-w-0 flex-1">
                        <span className="block truncate text-[14px] font-medium">{item.title}</span>
                        <span className="block truncate text-[12px] text-ink-3">
                          {{ gallery: "Gallery", html: "HTML", document: "Document", design: "Design" }[item.kind]} · v{item.version} · {item.owner ? "Yours" : "Shared"} · {formatAgo(item.updatedAt)}
                        </span>
                      </div>
                      <Badge>{visibilityOf(item)}</Badge>
                    </a>
                    {item.owner && (
                      <Button variant="quiet" className="btn-icon hover:text-red" title="Delete artifact" aria-label={`Delete ${item.title}`} onClick={() => setDeleting(item)}>
                        <Trash width={16} height={16} />
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {(offset > 0 || next !== undefined) && (
            <nav aria-label="Artifact pages" className="mt-4 flex justify-end gap-2">
              <Button disabled={read.loading || offset === 0} onClick={() => setOffsets(offsets.slice(0, -1))}>Previous</Button>
              <Button disabled={read.loading || next === undefined || !!read.error} onClick={() => next !== undefined && setOffsets([...offsets, next])}>Next</Button>
            </nav>
          )}
        </div>
      </div>
      <ConfirmDialog
        open={deleting !== undefined}
        title="Delete this artifact?"
        description={`“${deleting?.title}” and all its versions will be deleted. Its shared and public links will stop working. This cannot be undone.`}
        action="Delete"
        onClose={() => setDeleting(undefined)}
        onConfirm={() => {
          if (!deleting?.owner) return;
          setDeletion(undefined);
          request("DELETE", artifactPath(deleting.id)).then(
            () => { setDeletion("deleted"); read.reload(); },
            (error: unknown) => setDeletion(asError(error)),
          );
        }}
      />
    </>
  );
}
