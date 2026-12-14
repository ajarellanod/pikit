/** Access requests (Google Docs style), inside the index transaction. Asking never reveals whether an
 * artifact exists or is already readable: every such answer is `{ ok: true, requested: true }`, and only
 * a real request is stored (one pending per artifact and principal, at most 20 per principal per hour). */
import type { ArtifactAccessRequest, SqlStatements } from "@pikit/contracts";
import type { Action, Artifact, Result, Role } from "./types.ts";

export const REQUESTS = "artifacts_sql_requests";
export const requestSchema = [
  `CREATE TABLE IF NOT EXISTS ${REQUESTS} (request TEXT PRIMARY KEY, id TEXT NOT NULL, principal TEXT NOT NULL, message TEXT,
    state TEXT NOT NULL, role TEXT, created_at BIGINT NOT NULL, decided_at BIGINT, decided_by TEXT)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS ${REQUESTS}_pending ON ${REQUESTS} (id, principal) WHERE state = 'pending'`,
  `CREATE INDEX IF NOT EXISTS ${REQUESTS}_principal ON ${REQUESTS} (principal, created_at)`,
];

export const MAX_REQUEST_MESSAGE = 500;
/** Stored requests per principal in any hour, across artifacts. Beyond it, requests are silently dropped. */
export const MAX_REQUESTS_PER_HOUR = 20;
const HOUR = 3_600_000;
const MAX_LISTED = 100;
const MAX_READERS = 64;
const READERS = "artifacts_sql_readers";
const ITEMS = "artifacts_sql_items";

const requested = { ok: true, requested: true } as const;
const invalid = { ok: false, error: "invalid" } as const;
const random = () => [...crypto.getRandomValues(new Uint8Array(24))].map((n) => n.toString(16).padStart(2, "0")).join("");
const isRole = (role: unknown): role is Role => role === "viewer" || role === "commenter" || role === "editor";

/** Plain text: no control characters other than line breaks and tabs. Checked before anything is looked up. */
export function validMessage(message: unknown): boolean {
  return message === undefined || (typeof message === "string" && message.length >= 1 && message.length <= MAX_REQUEST_MESSAGE &&
    !/[\p{Cs}]|[^\P{Cc}\n\t]/u.test(message));
}

/** `artifact`: what the caller can read of `id` now (undefined: unknown or unreadable). */
export async function requestAccess(tx: SqlStatements, a: Extract<Action, { op: "requestAccess" }>, artifact: Artifact | undefined, now: number): Promise<Result> {
  if (!a.who.startsWith("web:") || !validMessage(a.message)) return invalid;
  if (artifact) return requested;
  const [item] = await tx.query<{ owner: string; title: string }>(
    `SELECT a.owner, v.title FROM ${ITEMS} a JOIN artifacts_sql_versions v ON v.id = a.id AND v.version = a.version WHERE a.id = ?`, [a.id]);
  if (!item) return requested;
  // Decided requests are kept only as long as the rate limit needs them.
  await tx.run(`DELETE FROM ${REQUESTS} WHERE principal = ? AND state != 'pending' AND created_at <= ?`, [a.who, now - HOUR]);
  const [pending] = await tx.query(`SELECT 1 AS yes FROM ${REQUESTS} WHERE id = ? AND principal = ? AND state = 'pending'`, [a.id, a.who]);
  if (pending) return requested;
  const [recent] = await tx.query<{ n: number }>(`SELECT COUNT(*) AS n FROM ${REQUESTS} WHERE principal = ? AND created_at > ?`, [a.who, now - HOUR]);
  if ((recent?.n ?? 0) >= MAX_REQUESTS_PER_HOUR) return requested;
  await tx.run(`INSERT INTO ${REQUESTS} (request, id, principal, message, state, created_at) VALUES (?, ?, ?, ?, 'pending', ?)`,
    [random(), a.id, a.who, a.message ?? null, now]);
  return { ok: true, requested: true, notify: { owner: item.owner, title: item.title } };
}

/** Manager only (checked by the caller). */
export async function pendingCount(tx: SqlStatements, id: string): Promise<number> {
  const [row] = await tx.query<{ n: number }>(`SELECT COUNT(*) AS n FROM ${REQUESTS} WHERE id = ? AND state = 'pending'`, [id]);
  return row?.n ?? 0;
}

export async function listRequests(tx: SqlStatements, id: string): Promise<Result> {
  const rows = await tx.query<{ request: string; principal: string; message: string | null; created_at: number }>(
    `SELECT request, principal, message, created_at FROM ${REQUESTS} WHERE id = ? AND state = 'pending' ORDER BY created_at, request LIMIT ?`,
    [id, MAX_LISTED]);
  const requests: ArtifactAccessRequest[] = rows.map((r) => ({ id: r.request, principal: r.principal, ...(r.message !== null && { message: r.message }), createdAt: r.created_at }));
  return { ok: true, requests };
}

/** Approve: add or update the requester's named grant (other grants and the project unchanged). Deny: just decide. */
export async function decideRequest(tx: SqlStatements, artifact: Artifact, a: Extract<Action, { op: "decideRequest" }>, now: number): Promise<Result> {
  if (typeof a.requestId !== "string" || !/^[0-9a-f]{48}$/.test(a.requestId) || typeof a.approve !== "boolean" ||
      (a.role !== undefined && (!a.approve || !isRole(a.role)))) return invalid;
  const [row] = await tx.query<{ principal: string; state: string }>(`SELECT principal, state FROM ${REQUESTS} WHERE request = ? AND id = ?`, [a.requestId, artifact.id]);
  if (!row) return { ok: false, error: "not_found" };
  if (row.state !== "pending") return { ok: false, error: "conflict" };
  const role = a.role ?? "viewer";
  if (a.approve) {
    const [existing] = await tx.query(`SELECT 1 AS yes FROM ${READERS} WHERE id = ? AND principal = ?`, [artifact.id, row.principal]);
    const [count] = await tx.query<{ n: number }>(`SELECT COUNT(*) AS n FROM ${READERS} WHERE id = ?`, [artifact.id]);
    if (!existing && (count?.n ?? 0) >= MAX_READERS) return { ok: false, error: "conflict" };
    await tx.run(`INSERT INTO ${READERS} (id, principal, role) VALUES (?, ?, ?) ON CONFLICT (id, principal) DO UPDATE SET role = excluded.role`,
      [artifact.id, row.principal, role]);
    await tx.run(`UPDATE ${ITEMS} SET updated_at = ? WHERE id = ?`, [now, artifact.id]);
  }
  await tx.run(`UPDATE ${REQUESTS} SET state = ?, role = ?, decided_at = ?, decided_by = ? WHERE request = ?`,
    [a.approve ? "approved" : "denied", a.approve ? role : null, now, a.who, a.requestId]);
  return { ok: true, decided: { id: a.requestId, principal: row.principal, approved: a.approve, ...(a.approve && { role }) } };
}

/** After `access` replaced the named readers: requests from people now named are settled as approved. */
export async function settleGranted(tx: SqlStatements, id: string, who: string, now: number): Promise<void> {
  await tx.run(`UPDATE ${REQUESTS} SET state = 'approved', role = (SELECT r.role FROM ${READERS} r WHERE r.id = ${REQUESTS}.id AND r.principal = ${REQUESTS}.principal),
    decided_at = ?, decided_by = ? WHERE id = ? AND state = 'pending' AND principal IN (SELECT principal FROM ${READERS} WHERE id = ?)`, [now, who, id, id]);
}
