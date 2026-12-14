import type { ArtifactInfo, ArtifactInventory, ArtifactInventoryFilter, SqlStatements } from "@pikit/contracts";

export function validFilter(value: unknown): value is ArtifactInventoryFilter {
  if (value === null || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  if (proto !== null && proto !== Object.prototype) return false;
  const filter = value as Record<string, unknown>;
  for (const key of Reflect.ownKeys(filter)) {
    if (typeof key !== "string") return false;
    const field = filter[key];
    switch (key) {
      case "limit": case "offset": case "from": case "to":
        if (typeof field !== "number" || !Number.isSafeInteger(field) || field < 0) return false;
        if (key === "limit" && (field < 1 || field > 100)) return false;
        break;
      case "q": case "owner": case "assistant": case "project":
        if (typeof field !== "string" || !field || field.length > 256 || field.trim() !== field || /[\p{Cc}\p{Cs}]/u.test(field)) return false;
        break;
      case "kind":
        if (field !== "html" && field !== "gallery" && field !== "document" && field !== "design") return false;
        break;
      case "visibility":
        if (field !== "private" && field !== "shared" && field !== "public") return false;
        break;
      default: return false;
    }
  }
  return typeof filter.from !== "number" || typeof filter.to !== "number" || filter.from <= filter.to;
}

type Row = {
  id: string; title: string; kind: ArtifactInfo["kind"]; version: number; created_at: number; updated_at: number;
  owner: string; assistant: string | null; project: string | null; shared: number; published: number;
  host: string | null; pinned: number | null; expires_at: number | null; bytes: number; files: number; comments: number;
};

/** Called inside the index transaction, after operator authorization. Never select bearer credentials or file contents. */
export async function inventory(tx: SqlStatements, filter: ArtifactInventoryFilter, now: number): Promise<ArtifactInventory> {
  if (!validFilter(filter)) throw new Error("artifacts-sql: invalid inventory filter");
  const { limit = 50, offset = 0, q, owner, assistant, project, kind, from, to, visibility } = filter;
  const conditions: string[] = [];
  const params: (string | number)[] = [now];
  function match(condition: string, value: string | number | undefined) {
    if (value === undefined) return;
    conditions.push(condition);
    params.push(value);
  }
  // Removing a literal substring changes the title iff it occurs. No pattern syntax or DO pattern limit.
  match("REPLACE(LOWER(v.title), LOWER(?), '') <> LOWER(v.title)", q);
  match("a.owner = ?", owner);
  match("c.assistant = ?", assistant);
  match("a.project = ?", project);
  match("v.kind = ?", kind);
  match("a.updated_at >= ?", from);
  match("a.updated_at <= ?", to);
  const audience = visibility === "public" ? "published = 1" : visibility === "shared" ? "published = 0 AND shared = 1"
    : visibility === "private" ? "published = 0 AND shared = 0" : "1 = 1";
  const matched = `WITH heads AS (
    SELECT a.id, v.title, v.kind, a.version, a.created_at, a.updated_at, a.owner, c.assistant, a.project,
      a.host, a.pinned, a.expires_at,
      CASE WHEN a.project IS NOT NULL OR EXISTS (SELECT 1 FROM artifacts_sql_readers r WHERE r.id = a.id) THEN 1 ELSE 0 END AS shared,
      CASE WHEN a.host IS NOT NULL AND a.token IS NOT NULL AND a.pinned IS NOT NULL
        AND (a.expires_at IS NULL OR a.expires_at > ?) THEN 1 ELSE 0 END AS published,
      (SELECT COUNT(*) FROM artifacts_sql_comments m WHERE m.id = a.id) AS comments
    FROM artifacts_sql_items a JOIN artifacts_sql_versions v ON v.id = a.id AND v.version = a.version
    LEFT JOIN artifacts_sql_creators c ON c.id = a.id
    ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}
  ), matched AS (SELECT * FROM heads WHERE ${audience})`;

  // Restores point at existing immutable keys. Count each key once across all matching revisions,
  // independently of the number of grants, comments, or items returned on this page.
  const [summary] = await tx.query<ArtifactInventory["stats"] & { total: number }>(`${matched}, blobs AS (
      SELECT f.key, MAX(f.size) AS size FROM artifacts_sql_files f JOIN matched m ON m.id = f.id GROUP BY f.key
    ) SELECT COUNT(*) AS total, COALESCE(SUM(version), 0) AS versions, COALESCE(SUM(published), 0) AS published,
      COALESCE(SUM(shared), 0) AS shared, COALESCE(SUM(comments), 0) AS comments,
      (SELECT COUNT(*) FROM blobs) AS files, (SELECT COALESCE(SUM(size), 0) FROM blobs) AS bytes FROM matched`, params);
  const { total, ...stats } = summary!;
  if (offset >= total) return { items: [], total, stats };

  const rows = await tx.query<Row>(`${matched}, page AS (
      SELECT * FROM matched ORDER BY updated_at DESC, id LIMIT ? OFFSET ?
    ), blobs AS (
      SELECT f.id, f.key, MAX(f.size) AS size FROM artifacts_sql_files f JOIN page p ON p.id = f.id GROUP BY f.id, f.key
    ), sizes AS (SELECT id, COUNT(*) AS files, SUM(size) AS bytes FROM blobs GROUP BY id)
    SELECT p.*, COALESCE(s.bytes, 0) AS bytes, COALESCE(s.files, 0) AS files FROM page p
    LEFT JOIN sizes s ON s.id = p.id ORDER BY p.updated_at DESC, p.id`, [...params, limit, offset]);
  const items = rows.map((r) => ({
    id: r.id, title: r.title, kind: r.kind, version: r.version, createdAt: r.created_at, updatedAt: r.updated_at,
    owner: r.owner, ...(r.assistant !== null && { assistant: r.assistant }), ...(r.project !== null && { project: r.project }),
    shared: r.shared === 1, bytes: r.bytes, files: r.files, comments: r.comments,
    ...(r.published === 1 && { publication: {
      host: r.host!, version: r.pinned!, ...(r.expires_at !== null && { expiresAt: r.expires_at }),
    } }),
  }));
  const nextOffset = offset + items.length;
  return { items, total, stats, ...(nextOffset < total && { nextOffset }) };
}
