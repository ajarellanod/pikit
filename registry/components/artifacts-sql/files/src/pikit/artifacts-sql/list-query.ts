/** The read predicate shared by a single read and a library page, with the library's filters.
 * Filter before LIMIT, never after it, and keep every statement within 100 bound parameters. */
import type { SqlStatements } from "@pikit/contracts";
import { isDocumentV1, isDocumentV2, toDocumentV2, type DocNode } from "./document.ts";
import { isOperator, type Action, type Artifact, type Identity, type Role } from "./types.ts";

const ITEMS = "artifacts_sql_items";
const VERSIONS = "artifacts_sql_versions";
const FILES = "artifacts_sql_files";
const SOURCES = "artifacts_sql_sources";
const READERS = "artifacts_sql_readers";
/** Derived, per artifact: valid only for the head version and update time it names (a revision or a
 * change of access recomputes it). Never a source of truth; removed with the artifact. */
export const SUMMARIES = "artifacts_sql_summaries";
export const summarySchema = `CREATE TABLE IF NOT EXISTS ${SUMMARIES} (id TEXT PRIMARY KEY, version INTEGER NOT NULL,
  stamp BIGINT NOT NULL, excerpt TEXT, count INTEGER)`;

/** Bundle-root thumbnails, in the order a lookup tries them. Only these names, types and sizes. */
export const THUMBNAILS = [
  { path: "thumbnail.jpg", type: "image/jpeg" }, { path: "thumbnail.png", type: "image/png" }, { path: "thumbnail.webp", type: "image/webp" },
] as const;
export const MAX_THUMBNAIL_BYTES = 512 * 1024;
const thumbnailSql = `v.kind != 'document' AND EXISTS (SELECT 1 FROM ${FILES} t WHERE t.id = a.id AND t.version = a.version
  AND t.size <= ${MAX_THUMBNAIL_BYTES} AND (${THUMBNAILS.map(({ path, type }) => `(t.path = '${path}' AND t.type = '${type}')`).join(" OR ")}))`;
const EXCERPT = 160;

export type ListQuery = Pick<Extract<Action, { op: "list" }>, "q" | "kind" | "owner" | "sort" | "project">;
const SORTS = { updated: "a.updated_at DESC, a.id", created: "a.created_at DESC, a.id", title: "lower(v.title), v.title, a.id" } as const;

export function validQuery(a: ListQuery): boolean {
  const { q, kind, owner, sort, project } = a;
  return (q === undefined || (typeof q === "string" && q.length >= 1 && q.length <= 256 && !/[\p{Cc}\p{Cs}]/u.test(q))) &&
    (project === undefined || (typeof project === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(project))) &&
    (kind === undefined || kind === "html" || kind === "gallery" || kind === "document") &&
    (owner === undefined || owner === "me" || owner === "shared") &&
    (sort === undefined || Object.hasOwn(SORTS, sort));
}

/** Plain text of a document's head, whitespace collapsed, cut at a word near 160 characters. */
export function excerptOf(source: unknown): string | undefined {
  const doc = isDocumentV2(source) ? source : isDocumentV1(source) ? toDocumentV2(source) : undefined;
  if (!doc) return;
  const parts: string[] = [];
  let length = 0;
  const walk = (nodes: DocNode[]) => {
    for (const node of nodes) {
      if (length > EXCERPT * 2) return;
      if ("text" in node) { parts.push(node.text); length += node.text.length; }
      else { walk(node.children); parts.push(" "); }
    }
  };
  walk(doc.value);
  const text = parts.join("").replace(/\s+/g, " ").trim();
  if (text.length <= EXCERPT) return text || undefined;
  const cut = text.slice(0, EXCERPT);
  const space = cut.lastIndexOf(" ");
  return `${(space > EXCERPT / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

type Head = Pick<Artifact, "id" | "title" | "kind" | "entry" | "version"> & {
  owner: string; created_at: number; updated_at: number; project: string | null; project_role: Role;
  host: string | null; token: string | null; pinned: number | null; expires_at: number | null;
  direct: number; thumb: number; assistant: string | null; excerpt: string | null; item_count: number | null; summarized: number | null; has_json: number;
};
const marks = (values: readonly unknown[]) => values.map(() => "?").join(",");
const best = (roles: Role[]): Role | undefined => roles.includes("editor") ? "editor" : roles.includes("commenter") ? "commenter" : roles.length ? "viewer" : undefined;

/** Fill missing document excerpts and gallery counts known without bytes. A gallery with an
 * `artifact.json` stays `uncounted` until the service, which reads blobs, records its count. */
async function summarize(tx: SqlStatements, rows: Head[]): Promise<void> {
  for (const row of rows) {
    if (row.summarized) continue;
    let excerpt: string | null = null;
    let count: number | null = null;
    if (row.kind === "document") {
      const [source] = await tx.query<{ source: string }>(`SELECT source FROM ${SOURCES} WHERE id = ? AND version = ?`, [row.id, row.version]);
      excerpt = source ? excerptOf(JSON.parse(source.source)) ?? null : null;
    } else if (row.kind === "gallery") {
      if (row.has_json) continue;
      count = -1;
    }
    await recordSummary(tx, row.id, row.version, row.updated_at, excerpt, count);
    row.excerpt = excerpt;
    row.item_count = count;
    row.summarized = 1;
  }
}

/** Only for the head it was computed from. -1 records "no item count". */
export async function recordSummary(tx: SqlStatements, id: string, version: number, stamp: number, excerpt: string | null, count: number | null) {
  await tx.run(`INSERT INTO ${SUMMARIES} (id, version, stamp, excerpt, count)
    SELECT id, version, updated_at, ?, ? FROM ${ITEMS} WHERE id = ? AND version = ? AND updated_at = ?
    ON CONFLICT (id) DO UPDATE SET version = excluded.version, stamp = excluded.stamp, excerpt = excluded.excerpt, count = excluded.count`,
  [excerpt, count, id, version, stamp]);
}

/** The same exact-match predicate for one id and a page. A caller sees an artifact it owns, holds a
 * named grant on, or (given as a member) shares through its project; both kinds of grant may coexist. */
export async function visible(tx: SqlStatements, caller: Identity, now: number, id?: string, limit = 1, offset = 0, query: ListQuery = {}): Promise<Artifact[]> {
  // Only targeted operator reads can bypass grants. The inventory has no sharing tokens or source.
  const operator = id !== undefined && isOperator(caller.who);
  const people = [caller.who, ...(caller.also ?? [])];
  const projects = caller.projects ?? [];
  const filters: string[] = [];
  const filterParams: (string | number)[] = [];
  if (query.q !== undefined) {
    // instr is a literal substring match: % and _ are plain characters. lower() folds ASCII only.
    filters.push("instr(lower(v.title), lower(?)) > 0");
    filterParams.push(query.q);
  }
  if (query.kind !== undefined) { filters.push("v.kind = ?"); filterParams.push(query.kind); }
  // Only that project's artifacts; readable as for any page (owned, named, or a member given in `projects`).
  if (query.project !== undefined) { filters.push("a.project = ?"); filterParams.push(query.project); }
  if (query.owner === "me") filters.push("a.owner IN (SELECT p FROM me)");
  if (query.owner === "shared") filters.push("a.owner NOT IN (SELECT p FROM me)");
  if (id !== undefined) { filters.push("a.id = ?"); filterParams.push(id); }
  // With more projects than fit in the remaining bindings, check membership on bounded pages of
  // candidates, counting only accessible rows towards the requested page.
  const budget = 100 - people.length - 1 - filterParams.length - 2;
  const many = projects.length > budget;
  const direct = `(a.owner IN (SELECT p FROM me) OR EXISTS (SELECT 1 FROM ${READERS} r WHERE r.id = a.id AND r.principal IN (SELECT p FROM me)))`;
  const membership = query.owner === "me" ? "" : many ? "OR a.project IS NOT NULL" : projects.length ? `OR a.project IN (${marks(projects)})` : "";
  const params = [...people, operator ? 1 : 0, ...(many || query.owner === "me" ? [] : projects), ...filterParams];
  const rows: Head[] = [];
  let skip = many ? offset : 0;
  const size = many ? 100 : limit;
  for (let start = many ? 0 : offset; rows.length < limit; start += size) {
    const batch = await tx.query<Head>(
      `WITH me(p) AS (VALUES ${people.map(() => "(?)").join(",")})
       SELECT a.*, v.title, v.kind, v.entry, ${direct} AS direct, ${thumbnailSql} AS thumb,
         (SELECT c.assistant FROM artifacts_sql_creators c WHERE c.id = a.id) AS assistant,
         s.excerpt, s.count AS item_count, s.id IS NOT NULL AS summarized,
         EXISTS (SELECT 1 FROM ${FILES} j WHERE j.id = a.id AND j.version = a.version AND j.path = 'artifact.json') AS has_json
       FROM ${ITEMS} a JOIN ${VERSIONS} v ON v.id = a.id AND v.version = a.version
       LEFT JOIN ${SUMMARIES} s ON s.id = a.id AND s.version = a.version AND s.stamp = a.updated_at
       WHERE (? = 1 OR ${direct} ${membership}) ${filters.map((f) => `AND ${f}`).join(" ")}
       ORDER BY ${SORTS[query.sort ?? "updated"]} LIMIT ? OFFSET ?`, [...params, size, start],
    );
    for (const row of batch) {
      if (many && !row.direct && (row.project === null || !projects.includes(row.project))) continue;
      if (skip > 0) skip--;
      else rows.push(row);
      if (rows.length === limit) break;
    }
    if (batch.length < size) break;
  }
  const page = id === undefined;
  if (page) await summarize(tx, rows);
  const pageIds = rows.map((r) => r.id);
  const readers = pageIds.length ? await tx.query<{ id: string; principal: string; role: Role }>(
    `SELECT id, principal, role FROM ${READERS} WHERE id IN (${marks(pageIds)}) ORDER BY principal`, pageIds,
  ) : [];
  return rows.map((r) => {
    const { id, title, entry, kind, version, created_at: createdAt, updated_at: updatedAt } = r;
    const item: Artifact = { id, title, entry, kind, version, createdAt, updatedAt, owned: people.includes(r.owner) };
    const grants = readers.filter((row) => row.id === id);
    if (r.thumb) item.thumbnail = true;
    if (r.assistant !== null) item.assistant = r.assistant;
    // Only a library page computes summaries; a single read would show a stale or missing one.
    if (page) {
      if (r.excerpt !== null && r.kind === "document") item.excerpt = r.excerpt;
      if (r.item_count !== null && r.item_count >= 0 && r.kind === "gallery") item.count = r.item_count;
      if (r.kind === "gallery" && !r.summarized && r.has_json) item.uncounted = true;
    }
    if (r.project !== null) item.access = { project: r.project };
    if (operator) {
      item.operator = true;
      item.ownedBy = r.owner;
    }
    if (!item.owned && !operator) {
      const named = best(grants.filter((grant) => people.includes(grant.principal)).map((grant) => grant.role));
      // The service drops `access.project` after its membership recheck and falls back to `direct`.
      if (named) item.direct = named;
      const shared = r.project !== null && projects.includes(r.project) ? [r.project_role] : [];
      item.role = best([...(named ? [named] : []), ...shared]) ?? "viewer";
    } else {
      const access = item.access ?? {};
      if (r.project !== null) access.projectRole = r.project_role;
      if (grants.length) {
        access.readers = grants.map((grant) => grant.principal);
        access.readerRoles = Object.fromEntries(grants.map(({ principal, role }) => [principal, role]));
      }
      item.access = access;
      if (r.host && r.token && r.pinned && (r.expires_at === null || r.expires_at > now)) {
        item.publication = { host: r.host, token: r.token, version: r.pinned, ...(r.expires_at !== null && { expiresAt: r.expires_at }) };
      }
    }
    return item;
  });
}
