import type { SqlStatements } from "@pikit/contracts";
import type { Action, Artifact, Result, Revision } from "./types.ts";

// Before revision tracking only the creation time of v1 is known. updated_at can also
// change on sharing and publication; never present it as the time of a historical save.
export async function readHistory(tx: SqlStatements, head: Artifact, a: Extract<Action, { op: "history" | "revision" }>): Promise<Result> {
  const single = a.op === "revision";
  const limit = single ? 1 : a.limit ?? 50;
  const bound = single ? a.version : a.before === undefined ? head.version : a.before - 1;
  const rows = await tx.query<Pick<Revision, "version" | "title" | "entry" | "kind"> & { created_at: number | null; author: string | null; restored_from: number | null }>(
    `SELECT v.version, v.title, v.entry, v.kind, h.created_at, h.author, h.restored_from
     FROM artifacts_sql_versions v LEFT JOIN artifacts_sql_history h ON h.id = v.id AND h.version = v.version
     WHERE v.id = ? AND v.version ${single ? "=" : "<="} ? ORDER BY v.version DESC LIMIT ?`,
    [head.id, bound, single ? 1 : limit + 1],
  );
  const history = rows.map(({ created_at, author, restored_from, ...revision }) => ({
    ...revision, createdAt: created_at ?? (revision.version === 1 ? head.createdAt : null), ...(author !== null && { author }),
    ...(restored_from !== null && restored_from !== undefined && { restoredFrom: restored_from }),
  }));
  if (single) return history[0] ? { ok: true, revision: history[0] } : { ok: false, error: "not_found" };
  if (history.length <= limit) return { ok: true, history };
  history.pop();
  return { ok: true, history, nextBefore: history[limit - 1]!.version };
}
