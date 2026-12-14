import { isJsonObject, type ArtifactAction, type ArtifactResult, type SqlStatements } from "@pikit/contracts";
import type { Action, Artifact, CommentAction, Result } from "./types.ts";

type Comment = Extract<ArtifactResult, { comment: unknown }>["comment"];
type Anchor = NonNullable<Comment["anchor"]>;
export const COMMENTS = "artifacts_sql_comments";
// One bounded read returns complete threads. A thread retains its id, version and anchor even
// when the author of its first message deletes that message (never anyone else's replies).
const MAX_COMMENTS = 200;
export const commentSchema = `CREATE TABLE IF NOT EXISTS ${COMMENTS} (
  id TEXT NOT NULL, comment_id TEXT NOT NULL, thread_id TEXT NOT NULL, version INTEGER NOT NULL,
  anchor TEXT, principal TEXT NOT NULL, author TEXT NOT NULL, body TEXT NOT NULL, created_at BIGINT NOT NULL,
  resolved INTEGER NOT NULL, PRIMARY KEY (id, comment_id))`;

type Row = {
  comment_id: string; thread_id: string; version: number; anchor: string | null;
  principal: string; author: string; body: string; created_at: number; resolved: number;
};
const invalid = { ok: false, error: "invalid" } as const;
const forbidden = { ok: false, error: "forbidden" } as const;
const missing = { ok: false, error: "not_found" } as const;
const token = (value: string) => typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
const text = (value: string, max: number) => typeof value === "string" && value.length <= max && value.trim() !== "" && !/[\p{Cc}\p{Cs}]/u.test(value.replace(/[\r\n\t]/g, ""));
const fraction = (value: unknown) => typeof value === "number" && value >= 0 && value <= 1;
const keys = (value: object, allowed: string[]) => Object.keys(value).every((key) => allowed.includes(key));
/** New anchors only. Stored `design` anchors stay readable, but nobody can create one any more. */
function validAnchor(value: Anchor) {
  if (!isJsonObject(value)) return false;
  if (value.kind === "page") {
    const { target, x, y, w, sy } = value;
    return keys(value, ["kind", "target", "x", "y", "w", "sy"]) && target === "page" && fraction(x) && fraction(y)
      && (w === undefined || (typeof w === "number" && Number.isFinite(w) && w > 0 && w <= 16384)) && (sy === undefined || fraction(sy));
  }
  if (!keys(value, ["kind", "target", "x", "y", "quote"])) return false;
  const { kind, target, x, y, quote } = value;
  return (kind === "gallery" || kind === "document") && text(target, 256) && !/[\r\n\t]/.test(target)
    && ((x === undefined && y === undefined) || (fraction(x) && fraction(y))) && (quote === undefined || text(quote, 512));
}

export function isCommentAction(action: Action | ArtifactAction): action is CommentAction {
  return action.op === "comments" || action.op === "comment" || action.op === "resolveComment" || action.op === "deleteComment";
}

/** Only after visible() in the same transaction. Never trust roles, authorship or ownership on an action. */
export async function handleComments(tx: SqlStatements, artifact: Artifact & { role?: string }, a: CommentAction, now: number): Promise<Result> {
  const { id, who } = a;
  const manager = artifact.owned || artifact.operator === true;
  const canComment = manager || artifact.role === "commenter" || artifact.role === "editor";
  if (a.op === "comments") {
    // A new invitation never grants comments (including quotes) on older revisions.
    const rows = await tx.query<Row>(`SELECT * FROM ${COMMENTS} WHERE id = ? AND (? = 1 OR version = ?) ORDER BY created_at, comment_id`, [id, manager ? 1 : 0, artifact.version]);
    const comments = rows.map((row): Comment => ({
      id: row.comment_id, threadId: row.thread_id, version: row.version,
      ...(row.anchor !== null && { anchor: JSON.parse(row.anchor) }),
      text: row.body, author: row.author, mine: row.principal === who, createdAt: row.created_at, resolved: row.resolved === 1,
    }));
    return { ok: true, comments, canComment };
  }
  if (a.op === "comment") {
    if (!canComment) return forbidden;
    if (!text(a.text, 2000) || !text(a.author, 128) || !Number.isSafeInteger(a.version) || a.version < 1) return invalid;
    if (a.anchor !== undefined && !validAnchor(a.anchor)) return invalid;
    if (a.version > artifact.version || (!manager && a.version !== artifact.version)) return missing;
    let anchor = a.anchor;
    if (a.threadId !== undefined) {
      if (!token(a.threadId) || anchor !== undefined) return invalid;
      const [thread] = await tx.query<Row>(`SELECT * FROM ${COMMENTS} WHERE id = ? AND thread_id = ? AND version = ? LIMIT 1`, [id, a.threadId, a.version]);
      if (!thread) return missing;
      if (thread.resolved) return { ok: false, error: "conflict" };
      if (thread.anchor !== null) anchor = JSON.parse(thread.anchor);
    }
    const [count] = await tx.query<{ total: number }>(`SELECT COUNT(*) AS total FROM ${COMMENTS} WHERE id = ?`, [id]);
    if (Number(count?.total) >= MAX_COMMENTS) return invalid;
    const commentId = crypto.randomUUID();
    const threadId = a.threadId ?? commentId;
    const body = a.text.trim();
    await tx.run(`INSERT INTO ${COMMENTS} (id, comment_id, thread_id, version, anchor, principal, author, body, created_at, resolved)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`, [id, commentId, threadId, a.version, anchor ? JSON.stringify(anchor) : null, who, a.author, body, now]);
    return { ok: true, comment: {
      id: commentId, threadId, version: a.version, ...(anchor && { anchor }), text: body, author: a.author, mine: true, createdAt: now, resolved: false,
    } };
  }
  if (!token(a.commentId)) return invalid;
  if (a.op === "resolveComment") {
    if (typeof a.resolved !== "boolean") return invalid;
    // The thread's author is the principal of its first message; once deleted, only managers resolve it.
    const [thread] = await tx.query<{ thread_id: string; version: number; author: string | null }>(
      `SELECT c.thread_id, c.version, (SELECT f.principal FROM ${COMMENTS} f WHERE f.id = c.id AND f.comment_id = c.thread_id) AS author
       FROM ${COMMENTS} c WHERE c.id = ? AND c.comment_id = ?`, [id, a.commentId]);
    if (!thread || (!manager && thread.version !== artifact.version)) return missing;
    if (!manager && !(canComment && thread.author === who)) return forbidden;
    await tx.run(`UPDATE ${COMMENTS} SET resolved = ? WHERE id = ? AND thread_id = ?`, [a.resolved ? 1 : 0, id, thread.thread_id]);
    return { ok: true, resolved: a.resolved };
  }
  const [row] = await tx.query<{ principal: string }>(`SELECT principal FROM ${COMMENTS} WHERE id = ? AND comment_id = ? AND (? = 1 OR version = ?)`, [id, a.commentId, manager ? 1 : 0, artifact.version]);
  if (!row) return missing;
  if (!manager && row.principal !== who) return forbidden;
  await tx.run(`DELETE FROM ${COMMENTS} WHERE id = ? AND comment_id = ?`, [id, a.commentId]);
  return { ok: true, removed: true };
}
