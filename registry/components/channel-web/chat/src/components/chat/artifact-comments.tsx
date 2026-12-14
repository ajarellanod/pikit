// Review stays in the authenticated page. Anchor labels and quotes are text, never iframe commands.
import { useState } from "react";
import { Button } from "@/components/bui/Button";
import { artifactPath, type Artifact } from "@/lib/artifacts";
import { request, useGet } from "@/lib/client";
import { asError } from "@/lib/errors";

type Comment = {
  id: string; threadId: string; version: number; text: string; createdAt: number;
  author: string; mine: boolean; resolved: boolean;
  anchor?: { kind: string; target: string; x?: number; y?: number; quote?: string };
};

export function ArtifactComments({ artifact }: { artifact: Artifact }) {
  const path = `${artifactPath(artifact.id)}/comments`;
  const read = useGet<{ comments: Comment[]; canComment: boolean }>(path);
  const [text, setText] = useState("");
  const [reply, setReply] = useState<string>();
  const [kind, setKind] = useState("");
  const [target, setTarget] = useState("");
  const [problem, setProblem] = useState<string>();
  const [saving, setSaving] = useState(false);
  const busy = saving || read.loading;
  const data = read.error ? undefined : read.data;
  const threads = new Map<string, Comment[]>();
  for (const message of data?.comments ?? []) {
    const thread = threads.get(message.threadId);
    if (thread) thread.push(message);
    else threads.set(message.threadId, [message]);
  }
  const parent = reply ? threads.get(reply)?.[0] : undefined;

  async function change(method: string, suffix: string, body?: unknown) {
    if (busy) return;
    setProblem(undefined);
    setSaving(true);
    try {
      await request(method, path + suffix, body);
      if (!suffix) {
        setText("");
        setReply(undefined);
        setTarget("");
        setKind("");
      }
    } catch (error) {
      setProblem(asError(error).message);
    } finally {
      setSaving(false);
      read.reload(); // Also recheck grants and hide stale data after a refusal.
    }
  }

  return (
    <section aria-label="Comments" className="max-h-[48dvh] shrink-0 overflow-y-auto border-b border-line px-3 pb-3 text-[13px]">
      <div className="sticky top-0 flex items-center justify-between gap-2 bg-page py-2">
        <h2 className="font-medium">Comments {data && `(${data.comments.length}/200)`}</h2>
        <Button size="xs" variant="quiet" disabled={busy} onClick={() => { setProblem(undefined); read.reload(); }}>{read.loading ? "Loading..." : "Refresh"}</Button>
      </div>
      {(problem || read.error) && <p role="alert" className="mb-2 text-red">{read.error?.message ?? problem}</p>}
      {data?.canComment && (
        <form className="mb-2 grid gap-2" onSubmit={(event) => {
          event.preventDefault();
          void change("POST", "", { text, version: parent?.version ?? artifact.version, ...(reply ? { threadId: reply } : kind && { anchor: { kind, target: target.trim() } }) });
        }}>
          {reply && <div className="flex items-center justify-between gap-2">
            <span className="truncate">{parent && !parent.resolved ? `Reply to ${parent.author}: ${parent.text}` : "Thread unavailable"}</span>
            <Button size="xs" variant="quiet" disabled={busy} onClick={() => setReply(undefined)}>Cancel reply</Button>
          </div>}
          <textarea required maxLength={2000} aria-label={reply ? "Reply" : "Add a comment"} rows={2} disabled={saving} value={text} onChange={(event) => setText(event.target.value)}
            placeholder={reply ? "Write a reply" : `Comment on v${artifact.version}`} className="w-full resize-y rounded-control border border-line bg-page p-2" />
          <div className="flex flex-wrap items-center gap-2">
            {!reply && <select aria-label="Anchor type" className="control appearance-auto" disabled={busy} value={kind} onChange={(event) => setKind(event.target.value)}>
              <option value="">General</option><option value="gallery">Gallery item</option><option value="design">Design layer</option><option value="document">Document block</option>
            </select>}
            {!reply && kind && <input required maxLength={256} aria-label="Anchor target" placeholder="Item, layer or block ID" className="control min-w-24 flex-1" disabled={busy} value={target} onChange={(event) => setTarget(event.target.value)} />}
            <Button type="submit" variant="primary" className="ml-auto" disabled={busy || !text.trim() || data.comments.length >= 200 || (reply ? !parent || parent.resolved : !!kind && !target.trim())}>{reply ? "Reply" : "Post"}</Button>
          </div>
        </form>
      )}
      {data && !threads.size && <p className="text-ink-3">No comments yet.</p>}
      {[...threads.values()].reverse().map((messages) => {
        const first = messages[0]!;
        const { anchor, threadId, resolved } = first;
        return (
          <article key={threadId} className="space-y-1 border-t border-line py-2 [overflow-wrap:anywhere]">
            <div className="text-[12px] text-ink-3">
              v{first.version}{resolved && " · Resolved"}{anchor && ` · ${anchor.kind}: ${anchor.target}`}
              {anchor?.x !== undefined && anchor.y !== undefined && ` (${Math.round(anchor.x * 100)}%, ${Math.round(anchor.y * 100)}%)`}
              {anchor?.quote && <blockquote className="border-l-2 border-line pl-2 italic">{anchor.quote}</blockquote>}
            </div>
            {messages.map((message) => (
              <div key={message.id} className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <span className="font-medium">{message.mine ? "You" : message.author}</span> <span className="text-[11px] text-ink-3">{new Date(message.createdAt).toLocaleString()}</span>
                  <p className="whitespace-pre-wrap">{message.text}</p>
                </div>
                {(message.mine || artifact.owner) && <Button size="xs" variant="quiet" className="text-red" disabled={busy} onClick={() => {
                  if (window.confirm("Delete this comment?")) void change("DELETE", `/${message.id}`);
                }}>Delete</Button>}
              </div>
            ))}
            <div className="flex gap-1">
              {!resolved && data?.canComment && <Button size="xs" variant="quiet" disabled={busy} onClick={(event) => {
                setReply(threadId);
                event.currentTarget.closest("section")?.querySelector("textarea")?.focus();
              }}>Reply</Button>}
              {artifact.owner && <Button size="xs" variant="quiet" disabled={busy} onClick={() => void change("POST", `/${first.id}/resolve`, { resolved: !resolved })}>{resolved ? "Reopen" : "Resolve"}</Button>}
            </div>
          </article>
        );
      })}
    </section>
  );
}
