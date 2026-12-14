import { isJsonObject, type ArtifactAction, type ArtifactResult, type SqlStatements } from "@pikit/contracts";
import { documentFromMarkdown, isDocumentV2 } from "./document.ts";
import type { Action, Artifact, CommentAction, Result, Suggestion } from "./types.ts";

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
  mentions: string | null; suggestion: string | null; applied_version: number | null;
};
type Mention = NonNullable<Comment["mentions"]>[number];
const MAX_MENTIONS = 10;
const MAX_SUGGESTION = 16 * 1024;
const PRINCIPAL = /^web:[A-Za-z0-9_-]{1,128}$/;
const BLOCK = /^[a-zA-Z0-9_-]{1,64}$/;
const encoder = new TextEncoder();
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

function validMentions(value: unknown): value is Mention[] {
  if (!Array.isArray(value) || value.length > MAX_MENTIONS) return false;
  return value.every((m) => isJsonObject(m) && keys(m, ["principal", "name"]) && typeof m.principal === "string" && PRINCIPAL.test(m.principal)
    && (m.name === undefined || (typeof m.name === "string" && text(m.name, 128) && m.name.trim() === m.name && !/[@\r\n\t]/.test(m.name))));
}

/** Markdown for one block: bounded, plain text, and convertible to valid document blocks. */
function validSuggestion(value: unknown): value is { target: string; markdown: string } {
  if (!isJsonObject(value) || !keys(value, ["target", "markdown"])) return false;
  const { target, markdown } = value;
  if (typeof target !== "string" || !BLOCK.test(target) || typeof markdown !== "string" || !markdown.trim()) return false;
  if (encoder.encode(markdown).length > MAX_SUGGESTION || /(?![\t\r\n])[\p{Cc}\p{Cs}]/u.test(markdown)) return false;
  try { return isDocumentV2(documentFromMarkdown(markdown)); } catch { return false; }
}

function commentOf(row: Row, who: string): Comment {
  const suggestion = row.suggestion === null ? undefined : JSON.parse(row.suggestion) as { target: string; markdown: string };
  return {
    id: row.comment_id, threadId: row.thread_id, version: row.version,
    ...(row.anchor !== null && { anchor: JSON.parse(row.anchor) }),
    text: row.body, author: row.author, mine: row.principal === who, createdAt: row.created_at, resolved: row.resolved === 1,
    ...(row.mentions !== null && { mentions: JSON.parse(row.mentions) as Mention[] }),
    ...(suggestion && { suggestion: { ...suggestion, ...(row.applied_version !== null && { appliedVersion: row.applied_version }) } }),
  };
}

/** A suggestion the caller may see: non-managers only on the current revision, as with comments. */
export async function suggestionOf(tx: SqlStatements, artifact: Artifact, commentId: string, manager: boolean): Promise<Suggestion | typeof invalid | typeof missing> {
  if (!token(commentId)) return invalid;
  const [row] = await tx.query<Row>(`SELECT * FROM ${COMMENTS} WHERE id = ? AND comment_id = ?`, [artifact.id, commentId]);
  if (!row || row.suggestion === null || (!manager && row.version !== artifact.version)) return missing;
  const { target, markdown } = JSON.parse(row.suggestion) as { target: string; markdown: string };
  return { target, markdown, version: row.version, ...(row.applied_version !== null && { appliedVersion: row.applied_version }) };
}

/** In the transaction that wrote revision `version`: record it and resolve the suggestion's thread. */
export async function markApplied(tx: SqlStatements, id: string, commentId: string, version: number): Promise<void> {
  await tx.run(`UPDATE ${COMMENTS} SET applied_version = ? WHERE id = ? AND comment_id = ?`, [version, id, commentId]);
  await tx.run(`UPDATE ${COMMENTS} SET resolved = 1 WHERE id = ? AND thread_id = (SELECT thread_id FROM ${COMMENTS} WHERE id = ? AND comment_id = ?)`, [id, id, commentId]);
}

export function isCommentAction(action: Action | ArtifactAction): action is CommentAction {
  return action.op === "comments" || action.op === "comment" || action.op === "resolveComment" || action.op === "deleteComment";
}

/** Keep, once each, the mentioned principals who have access now: the owner, a named reader, or (for a
 * project artifact) a member the service has just checked. Never the author. Grants are read here. */
async function withAccess(tx: SqlStatements, id: string, who: string, mentions: Mention[], members: string[]): Promise<Mention[]> {
  const [item] = await tx.query<{ owner: string; project: string | null }>(`SELECT owner, project FROM artifacts_sql_items WHERE id = ?`, [id]);
  const named = new Set((await tx.query<{ principal: string }>(
    `SELECT principal FROM artifacts_sql_readers WHERE id = ? AND principal IN (${mentions.map(() => "?").join(",")})`,
    [id, ...mentions.map((m) => m.principal)],
  )).map((row) => row.principal));
  const kept = new Map<string, Mention>();
  for (const m of mentions) {
    if (m.principal === who || kept.has(m.principal)) continue;
    if (m.principal === item?.owner || named.has(m.principal) || (item?.project != null && members.includes(m.principal))) {
      kept.set(m.principal, { principal: m.principal, ...(m.name !== undefined && { name: m.name }) });
    }
  }
  return [...kept.values()];
}

/** Only after visible() in the same transaction. Never trust roles, authorship or ownership on an action. */
export async function handleComments(tx: SqlStatements, artifact: Artifact & { role?: string }, a: CommentAction, now: number): Promise<Result> {
  const { id, who } = a;
  const manager = artifact.owned || artifact.operator === true;
  const canComment = manager || artifact.role === "commenter" || artifact.role === "editor";
  if (a.op === "comments") {
    // A new invitation never grants comments (including quotes) on older revisions.
    const rows = await tx.query<Row>(`SELECT * FROM ${COMMENTS} WHERE id = ? AND (? = 1 OR version = ?) ORDER BY created_at, comment_id`, [id, manager ? 1 : 0, artifact.version]);
    return { ok: true, comments: rows.map((row) => commentOf(row, who)), canComment };
  }
  if (a.op === "comment") {
    if (!canComment) return forbidden;
    if (!text(a.text, 2000) || !text(a.author, 128) || !Number.isSafeInteger(a.version) || a.version < 1) return invalid;
    if (a.anchor !== undefined && !validAnchor(a.anchor)) return invalid;
    if (a.mentions !== undefined && !validMentions(a.mentions)) return invalid;
    if (a.members !== undefined && (!Array.isArray(a.members) || a.members.length > MAX_MENTIONS || !a.members.every((m) => typeof m === "string"))) return invalid;
    if (a.suggestion !== undefined && (!validSuggestion(a.suggestion) || artifact.kind !== "document" || a.threadId !== undefined
      || a.anchor?.kind !== "document" || a.anchor.target !== a.suggestion.target)) return invalid;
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
    const mentions = a.mentions?.length ? await withAccess(tx, id, who, a.mentions, a.members ?? []) : [];
    const suggestion = a.suggestion && { target: a.suggestion.target, markdown: a.suggestion.markdown };
    const commentId = crypto.randomUUID();
    const threadId = a.threadId ?? commentId;
    const body = a.text.trim();
    await tx.run(`INSERT INTO ${COMMENTS} (id, comment_id, thread_id, version, anchor, principal, author, body, created_at, resolved, mentions, suggestion)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`, [id, commentId, threadId, a.version, anchor ? JSON.stringify(anchor) : null, who, a.author, body, now,
      mentions.length ? JSON.stringify(mentions) : null, suggestion ? JSON.stringify(suggestion) : null]);
    return { ok: true, mentioned: mentions.map((m) => m.principal), comment: {
      id: commentId, threadId, version: a.version, ...(anchor && { anchor }), text: body, author: a.author, mine: true, createdAt: now, resolved: false,
      ...(mentions.length && { mentions }), ...(suggestion && { suggestion }),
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
