/** Only metadata lives here. The trusted uploader has already written immutable private blobs. */
import { blobKeyProblem, isJsonObject, mediaTypeOf, type JsonValue, type SqlDatabase, type SqlStatements } from "@pikit/contracts";
import { isDocumentV1, toDocumentV2 } from "./document.ts";
import { validSource } from "./editor.ts";
import type { Action, Artifact, ArtifactFile, Identity, Manifest, Result, Role } from "./types.ts";
import { readHistory } from "./history.ts";
import { inventory, validFilter } from "./inventory.ts";
import { isOperator } from "./types.ts";

import { COMMENTS, commentSchema, handleComments, isCommentAction, markApplied, suggestionOf } from "./comments.ts";
import { GUESTS, guestSchema } from "./guests.ts";

const ITEMS = "artifacts_sql_items";
const VERSIONS = "artifacts_sql_versions";
const HISTORY = "artifacts_sql_history";
const FILES = "artifacts_sql_files";
const SOURCES = "artifacts_sql_sources";
const READERS = "artifacts_sql_readers";
const CREATORS = "artifacts_sql_creators";
const schema = [
  `CREATE TABLE IF NOT EXISTS ${CREATORS} (id TEXT PRIMARY KEY, assistant TEXT NOT NULL)`,
  commentSchema,
  ...guestSchema,
  `CREATE TABLE IF NOT EXISTS ${ITEMS} (id TEXT PRIMARY KEY, owner TEXT NOT NULL, version INTEGER NOT NULL,
    created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL, project TEXT, host TEXT, token TEXT UNIQUE, pinned INTEGER, expires_at BIGINT)`,
  `CREATE INDEX IF NOT EXISTS ${ITEMS}_owner ON ${ITEMS} (owner)`,
  `CREATE INDEX IF NOT EXISTS ${ITEMS}_project ON ${ITEMS} (project)`,
  `CREATE TABLE IF NOT EXISTS ${READERS} (id TEXT NOT NULL, principal TEXT NOT NULL, PRIMARY KEY (id, principal))`,
  `CREATE INDEX IF NOT EXISTS ${READERS}_principal ON ${READERS} (principal, id)`,
  `CREATE TABLE IF NOT EXISTS ${VERSIONS} (id TEXT NOT NULL, version INTEGER NOT NULL, title TEXT NOT NULL,
    kind TEXT NOT NULL, entry TEXT NOT NULL, PRIMARY KEY (id, version))`,
  `CREATE TABLE IF NOT EXISTS ${SOURCES} (id TEXT NOT NULL, version INTEGER NOT NULL, source TEXT NOT NULL, PRIMARY KEY (id, version))`,
  `CREATE TABLE IF NOT EXISTS ${HISTORY} (id TEXT NOT NULL, version INTEGER NOT NULL, created_at BIGINT NOT NULL,
    author TEXT NOT NULL, PRIMARY KEY (id, version))`,
  `CREATE TABLE IF NOT EXISTS ${FILES} (id TEXT NOT NULL, version INTEGER NOT NULL, position INTEGER NOT NULL,
    path TEXT NOT NULL, key TEXT NOT NULL, size BIGINT NOT NULL, type TEXT NOT NULL, PRIMARY KEY (id, version, path))`,
];

/** Upgrade in place. DDL, data changes and each marker commit together, including on the first cold start. */
async function initialize(tx: SqlStatements) {
  for (const statement of schema) await tx.run(statement);
  await tx.run(`CREATE TABLE IF NOT EXISTS artifacts_sql_migrations (name TEXT PRIMARY KEY)`);
  if (!(await tx.query(`SELECT name FROM artifacts_sql_migrations WHERE name = 'roles'`)).length) {
    await tx.run(`ALTER TABLE ${READERS} ADD COLUMN role TEXT NOT NULL DEFAULT 'viewer'`);
    await tx.run(`ALTER TABLE ${ITEMS} ADD COLUMN project_role TEXT NOT NULL DEFAULT 'viewer'`);
    await tx.run(`INSERT INTO artifacts_sql_migrations (name) VALUES ('roles')`);
  }
  // Canvas designs are no longer edited. Each revision already has its static index.html render:
  // keep serving it as html and drop the private design source, so nothing can edit or restore one.
  if (!(await tx.query(`SELECT name FROM artifacts_sql_migrations WHERE name = 'designs'`)).length) {
    await tx.run(`DELETE FROM ${SOURCES} WHERE EXISTS (SELECT 1 FROM ${VERSIONS} v
      WHERE v.id = ${SOURCES}.id AND v.version = ${SOURCES}.version AND v.kind = 'design')`);
    await tx.run(`UPDATE ${VERSIONS} SET kind = 'html' WHERE kind = 'design'`);
    await tx.run(`INSERT INTO artifacts_sql_migrations (name) VALUES ('designs')`);
  }
  // Autosave coalescing keeps a revision's first save time; restores are marked; comments gain
  // mentions, suggestions and the version a suggestion was applied in.
  if (!(await tx.query(`SELECT name FROM artifacts_sql_migrations WHERE name = 'collaboration'`)).length) {
    await tx.run(`ALTER TABLE ${HISTORY} ADD COLUMN started_at BIGINT`);
    await tx.run(`ALTER TABLE ${HISTORY} ADD COLUMN restored_from INTEGER`);
    await tx.run(`ALTER TABLE ${COMMENTS} ADD COLUMN mentions TEXT`);
    await tx.run(`ALTER TABLE ${COMMENTS} ADD COLUMN suggestion TEXT`);
    await tx.run(`ALTER TABLE ${COMMENTS} ADD COLUMN applied_version INTEGER`);
    await tx.run(`INSERT INTO artifacts_sql_migrations (name) VALUES ('collaboration')`);
  }
}

/** Same author, same document revision, for at most this long after its first save. */
export const COALESCE_WINDOW = 10 * 60_000;

const isRole = (role: unknown): role is Role => role === "viewer" || role === "commenter" || role === "editor";
const invalid = { ok: false, error: "invalid" } as const;
const missing = { ok: false, error: "not_found" } as const;
const forbidden = { ok: false, error: "forbidden" } as const;
const random = () => [...crypto.getRandomValues(new Uint8Array(24))].map((n) => n.toString(16).padStart(2, "0")).join("");
const clean = (s: string, max: number) => typeof s === "string" && s.length > 0 && s.length <= max && !/[\p{Cc}\p{Cs}]/u.test(s);
const text = (s: string, max = 256) => clean(s, max) && s.trim() === s;
const ids = (values: string[], max: number) => Array.isArray(values) && values.length <= max && values.every((s) => text(s));
const version = (n: number) => Number.isSafeInteger(n) && n >= 1 && n <= 2_147_483_647;
const host = (s: string) => text(s, 253) && s.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
// Decoded, relative URL paths only. Never decode again or silently normalize a path.
const path = (s: string) => clean(s, 512) && !s.includes("\\") && s.split("/").every((part) => part !== "" && !part.startsWith("."));

function complete(m: Manifest): boolean {
  if (!m || !text(m.title) || !path(m.entry)) return false;
  if (!Array.isArray(m.files) || !m.files.length || m.files.length > 3000) return false;
  if (m.kind === "html" || m.kind === "gallery") {
    if (m.source !== undefined) return false;
  } else if (!validSource(m.kind, m.source) || m.files.length !== 1 || m.entry !== "index.html" || m.files[0]?.type !== "text/html; charset=utf-8") return false;
  const paths = new Set<string>();
  let bytes = 0;
  for (const f of m.files) {
    if (!f || !path(f.path) || paths.has(f.path) || blobKeyProblem(f.key)) return false;
    if (!Number.isSafeInteger(f.size) || f.size < 0) return false;
    if (!text(f.type, 255) || !/^[ -~]+$/.test(f.type) || !mediaTypeOf(f.type)) return false;
    bytes += f.size;
    paths.add(f.path);
  }
  return paths.has(m.entry) && bytes <= 500 * 1024 * 1024;
}

async function insertFiles(tx: SqlStatements, id: string, n: number, files: ArtifactFile[]): Promise<void> {
  // Seven bindings per file, at most 100 per statement on a Durable Object.
  for (let i = 0; i < files.length; i += 14) {
    const batch = files.slice(i, i + 14);
    const values = batch.map(() => "(?, ?, ?, ?, ?, ?, ?)").join(",");
    const { changes } = await tx.run(
      `INSERT INTO ${FILES} (id, version, position, path, key, size, type) VALUES ${values}`,
      batch.flatMap((f, j) => [id, n, i + j, f.path, f.key, f.size, f.type]),
    );
    if (changes !== batch.length) throw new Error("artifacts-sql: incomplete file batch");
  }
}

async function append(tx: SqlStatements, id: string, n: number, m: Manifest, now: number, owner: string, restoredFrom?: number): Promise<void> {
  await tx.run(`INSERT INTO ${VERSIONS} (id, version, title, kind, entry) VALUES (?, ?, ?, ?, ?)`, [id, n, m.title, m.kind, m.entry]);
  if (m.source !== undefined) await tx.run(`INSERT INTO ${SOURCES} (id, version, source) VALUES (?, ?, ?)`, [id, n, JSON.stringify(m.source)]);
  await tx.run(`INSERT INTO ${HISTORY} (id, version, created_at, author, started_at, restored_from) VALUES (?, ?, ?, ?, ?, ?)`,
    [id, n, now, owner, now, restoredFrom ?? null]);
  await insertFiles(tx, id, n, m.files);
  // The head only moves once all the rows exist. Publication is a separate pointer.
  if (n === 1) await tx.run(`INSERT INTO ${ITEMS} (id, owner, version, created_at, updated_at) VALUES (?, ?, 1, ?, ?)`, [id, owner, now, now]);
  else await tx.run(`UPDATE ${ITEMS} SET version = ?, updated_at = ? WHERE id = ?`, [n, now, id]);
}

/** Whether a structured save by `who` may replace head `n` in place. Never a revision anyone else can
 * be looking at by its number: v1, a restore, a publication's pin, a guest's invitation, a commented one. */
async function coalescible(tx: SqlStatements, id: string, n: number, who: string, now: number): Promise<boolean> {
  if (n === 1) return false;
  const rows = await tx.query(
    `SELECT 1 AS yes FROM ${HISTORY} h JOIN ${ITEMS} a ON a.id = h.id AND a.version = h.version
     WHERE h.id = ? AND h.version = ? AND h.author = ? AND h.restored_from IS NULL AND COALESCE(h.started_at, h.created_at) >= ?
       AND EXISTS (SELECT 1 FROM ${SOURCES} s WHERE s.id = h.id AND s.version = h.version)
       AND NOT (a.pinned IS NOT NULL AND a.pinned = h.version AND a.token IS NOT NULL AND (a.expires_at IS NULL OR a.expires_at > ?))
       AND NOT EXISTS (SELECT 1 FROM ${COMMENTS} c WHERE c.id = h.id AND c.version = h.version)
       AND NOT EXISTS (SELECT 1 FROM ${GUESTS} g WHERE g.id = h.id AND g.version = h.version AND g.state != 'closed' AND g.expires_at > ?)`,
    [id, n, who, now - COALESCE_WINDOW, now, now],
  );
  return rows.length > 0;
}

/** Overwrite head `n` with a new render. Its old blob keys are dropped from the index, never reused. */
async function replace(tx: SqlStatements, id: string, n: number, m: Manifest, now: number): Promise<void> {
  await tx.run(`UPDATE ${VERSIONS} SET title = ?, kind = ?, entry = ? WHERE id = ? AND version = ?`, [m.title, m.kind, m.entry, id, n]);
  await tx.run(`UPDATE ${SOURCES} SET source = ? WHERE id = ? AND version = ?`, [JSON.stringify(m.source), id, n]);
  await tx.run(`DELETE FROM ${FILES} WHERE id = ? AND version = ?`, [id, n]);
  await insertFiles(tx, id, n, m.files);
  await tx.run(`UPDATE ${HISTORY} SET created_at = ? WHERE id = ? AND version = ?`, [now, id, n]);
  await tx.run(`UPDATE ${ITEMS} SET updated_at = ? WHERE id = ?`, [now, id]);
}

async function sourceOf(tx: SqlStatements, id: string, version: number): Promise<JsonValue | undefined> {
  const [row] = await tx.query<{ source: string }>(`SELECT source FROM ${SOURCES} WHERE id = ? AND version = ?`, [id, version]);
  if (!row) return undefined;
  // Format 1 documents are returned (and restored, then saved) as format 2.
  const source = JSON.parse(row.source) as JsonValue;
  return isDocumentV1(source) ? toDocumentV2(source) as unknown as JsonValue : source;
}

type Head = Omit<Manifest, "files" | "source"> & {
  id: string; owner: string; version: number; created_at: number; updated_at: number; project: string | null;
  project_role: Role;
  host: string | null; token: string | null; pinned: number | null; expires_at: number | null;
};
const marks = (values: string[]) => values.map(() => "?").join(",");

/** The same exact-match predicate for one id and a page. Filter before LIMIT, not after it. */
async function visible(tx: SqlStatements, caller: Identity, now: number, id?: string, limit = 1, offset = 0): Promise<Artifact[]> {
  // Only targeted operator reads can bypass grants. The inventory has no sharing tokens or source.
  const operator = id !== undefined && isOperator(caller.who);
  const people = [caller.who, ...(caller.also ?? [])];
  const projects = caller.projects ?? [];
  // With more projects than fit alongside the principals in 100 bindings, check membership
  // on bounded pages of candidates, counting only accessible rows towards the requested page.
  const many = projects.length > 64;
  const membership = many ? "OR a.project IS NOT NULL" : projects.length ? `OR a.project IN (${marks(projects)})` : "";
  const params = [operator ? 1 : 0, ...people, ...people, ...(many ? [] : projects)];
  if (id !== undefined) params.push(id);
  const rows: Head[] = [];
  let skip = many ? offset : 0;
  const size = many ? 100 : limit;
  for (let start = many ? 0 : offset; rows.length < limit; start += size) {
    const batch = await tx.query<Head>(
      `SELECT a.*, v.title, v.kind, v.entry FROM ${ITEMS} a JOIN ${VERSIONS} v ON v.id = a.id AND v.version = a.version
       WHERE (? = 1 OR a.owner IN (${marks(people)}) OR a.id IN (SELECT id FROM ${READERS} WHERE principal IN (${marks(people)}))
         ${membership}) ${id !== undefined ? "AND a.id = ?" : ""}
       ORDER BY a.updated_at DESC, a.id LIMIT ? OFFSET ?`, [...params, size, start],
    );
    for (const row of batch) {
      if (many && row.project !== null && !people.includes(row.owner) && !projects.includes(row.project)) continue;
      if (skip > 0) skip--;
      else rows.push(row);
      if (rows.length === limit) break;
    }
    if (batch.length < size) break;
  }
  const namedIds = rows.filter((r) => r.project === null).map((r) => r.id);
  const readers = namedIds.length ? await tx.query<{ id: string; principal: string; role: Role }>(
    `SELECT id, principal, role FROM ${READERS} WHERE id IN (${marks(namedIds)}) ORDER BY principal`, namedIds,
  ) : [];
  return rows.map((r) => {
    const { id, title, entry, kind, version, created_at: createdAt, updated_at: updatedAt } = r;
    const item: Artifact = { id, title, entry, kind, version, createdAt, updatedAt, owned: people.includes(r.owner) };
    const grants = readers.filter((row) => row.id === id);
    if (r.project !== null) item.access = { project: r.project };
    if (operator) item.operator = true;
    if (!item.owned && !operator) {
      if (r.project !== null) item.role = r.project_role;
      else {
        const roles = grants.filter((grant) => people.includes(grant.principal)).map((grant) => grant.role);
        item.role = roles.includes("editor") ? "editor" : roles.includes("commenter") ? "commenter" : "viewer";
      }
    } else {
      if (item.access) item.access.projectRole = r.project_role;
      else item.access = grants.length ? {
        readers: grants.map((grant) => grant.principal),
        readerRoles: Object.fromEntries(grants.map(({ principal, role }) => [principal, role])),
      } : {};
      if (r.host && r.token && r.pinned && (r.expires_at === null || r.expires_at > now)) {
        item.publication = { host: r.host, token: r.token, version: r.pinned, ...(r.expires_at !== null && { expiresAt: r.expires_at }) };
      }
    }
    return item;
  });
}

async function resolve(tx: SqlStatements, a: Extract<Action, { op: "resolve" }>, now: number): Promise<Result> {
  if (a.path !== undefined && a.path !== "" && !path(a.path)) return invalid;
  const requested = a.path || null;
  const select = `SELECT f.path, f.key, f.size, f.type FROM ${FILES} f JOIN ${VERSIONS} v ON v.id = f.id AND v.version = f.version`;
  let file: ArtifactFile | undefined;
  if ("guest" in a) {
    if ("who" in a || "host" in a || "token" in a || !text(a.guest) || !text(a.id) || !version(a.version)) return invalid;
    [file] = await tx.query<ArtifactFile>(
      `${select} JOIN ${GUESTS} g ON g.id = f.id AND g.version = f.version JOIN ${ITEMS} a ON a.id = g.id AND a.owner = g.owner
       WHERE g.invitation = ? AND g.state = 'open' AND g.expires_at > ? AND f.id = ? AND f.version = ? AND f.path = COALESCE(?, v.entry)`,
      [a.guest, now, a.id, a.version, requested],
    );
  } else if ("host" in a || "token" in a) {
    if (!("host" in a) || "who" in a || "id" in a || "version" in a || !host(a.host) || !text(a.token)) return invalid;
    [file] = await tx.query<ArtifactFile>(
      `${select} JOIN ${ITEMS} a ON a.id = f.id AND a.pinned = f.version
       WHERE a.host = ? AND a.token = ? AND (a.expires_at IS NULL OR a.expires_at > ?) AND f.path = COALESCE(?, v.entry)`,
      [a.host, a.token, now, requested],
    );
  } else {
    // Only reached after visible() has checked the caller for this id, in this transaction.
    [file] = await tx.query<ArtifactFile>(`${select} WHERE f.id = ? AND f.version = ? AND f.path = COALESCE(?, v.entry)`, [a.id, a.version, requested]);
  }
  return file ? { ok: true, file } : missing;
}

async function manifestOf(tx: SqlStatements, id: string, version: number, includeSource: boolean): Promise<Manifest | undefined> {
  const [meta] = await tx.query<Omit<Manifest, "files" | "source">>(`SELECT title, kind, entry FROM ${VERSIONS} WHERE id = ? AND version = ?`, [id, version]);
  if (!meta) return;
  const files = await tx.query<ArtifactFile>(`SELECT path, key, size, type FROM ${FILES} WHERE id = ? AND version = ? ORDER BY position`, [id, version]);
  const source = includeSource ? await sourceOf(tx, id, version) : undefined;
  return { ...meta, files, ...(source !== undefined && { source }) };
}

async function execute(tx: SqlStatements, a: Action): Promise<Result> {
  const now = Date.now();
  if (!isJsonObject(a)) return invalid;
  if (a.op === "project") {
    if (!text(a.id)) return invalid;
    const [row] = await tx.query<{ project: string | null }>(`SELECT project FROM ${ITEMS} WHERE id = ?`, [a.id]);
    return row?.project ? { ok: true, project: row.project } : { ok: true };
  }
  if (a.op === "resolve" && ("host" in a || "guest" in a)) return resolve(tx, a, now);
  if (!text(a.who) || (a.also !== undefined && !ids(a.also, 15)) || (a.projects !== undefined && !ids(a.projects, 500))) return invalid;
  if (a.op === "inventory") {
    if (!isOperator(a.who)) return forbidden;
    return validFilter(a.filter) ? { ok: true, inventory: await inventory(tx, a.filter, now) } : invalid;
  }
  if (a.op === "list") {
    const { limit = 50, offset = 0 } = a;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0) return invalid;
    return { ok: true, artifacts: await visible(tx, a, now, undefined, limit, offset) };
  }
  const id = a.op === "create" ? random() : a.id;
  if (!text(id)) return invalid;
  const updated = async (coalesced?: boolean): Promise<Result> => {
    const [artifact] = await visible(tx, a, now, id);
    if (!artifact) throw new Error("artifacts-sql: missing head after write");
    return { ok: true, artifact, ...(coalesced !== undefined && { coalesced }) };
  };
  if (a.op === "create") {
    if (!complete(a.manifest) || (a.assistant !== undefined && !text(a.assistant))) return invalid;
    await append(tx, id, 1, a.manifest, now, a.who);
    if (a.assistant) await tx.run(`INSERT INTO ${CREATORS} (id, assistant) VALUES (?, ?)`, [id, a.assistant]);
    return updated();
  }
  const [artifact] = await visible(tx, a, now, id);
  if (!artifact) return missing;
  const manager = artifact.owned || artifact.operator === true;
  if (isCommentAction(a)) return handleComments(tx, artifact, a, now);
  if (a.op === "get") return { ok: true, artifact };
  if (a.op === "people") {
    const [row] = await tx.query<{ owner: string; project: string | null }>(`SELECT owner, project FROM ${ITEMS} WHERE id = ?`, [id]);
    const readers = await tx.query<{ principal: string }>(`SELECT principal FROM ${READERS} WHERE id = ? ORDER BY principal LIMIT 100`, [id]);
    return { ok: true, owner: row!.owner, readers: readers.map((r) => r.principal), ...(row!.project !== null && { project: row!.project }) };
  }
  if (a.op === "suggestion") {
    if (!manager && artifact.role !== "editor") return forbidden;
    const found = await suggestionOf(tx, artifact, a.commentId, manager);
    return "error" in found ? found : { ok: true, suggestion: found };
  }
  if (a.op === "source") {
    if (!manager && artifact.role !== "editor") return forbidden;
    const source = await sourceOf(tx, id, artifact.version);
    return source === undefined ? missing : { ok: true, artifact, source };
  }
  if (a.op === "resolve" || a.op === "files") {
    if (!version(a.version)) return invalid;
    // A reader's former head ticket must not grant access to private history.
    if (!manager && a.version !== artifact.version) return missing;
    if (a.op === "resolve") return resolve(tx, a, now);
    const manifest = await manifestOf(tx, id, a.version, manager);
    return manifest ? { ok: true, manifest } : missing;
  }
  if (a.op === "history" || a.op === "revision" || a.op === "restore") {
    if (!manager) return forbidden;
    if (a.op === "history") {
      const { limit = 50 } = a;
      if (!Number.isInteger(limit) || limit < 1 || limit > 100 || (a.before !== undefined && !version(a.before))) return invalid;
      return readHistory(tx, artifact, a);
    }
    if (!version(a.version)) return invalid;
    if (a.op === "revision") {
      const result = await readHistory(tx, artifact, a);
      if (!result.ok || !("revision" in result)) return result;
      // Owners and operators only, even if other roles may read history: the private source, for comparing revisions.
      const source = manager ? await sourceOf(tx, id, a.version) : undefined;
      return source === undefined ? result : { ...result, source };
    }
    if (!version(a.expected) || !version(a.expected + 1)) return invalid;
    if (artifact.version !== a.expected) return { ok: false, error: "conflict" };
    if (a.version >= artifact.version) return invalid;
    const manifest = await manifestOf(tx, id, a.version, true);
    if (!manifest || !complete(manifest)) return missing;
    await append(tx, id, a.expected + 1, manifest, now, a.who, a.version);
    return { ok: true, restored: a.expected + 1 };
  }
  if (!manager && !(a.op === "revise" && artifact.role === "editor")) return forbidden;
  switch (a.op) {
    case "revise": {
      if (!version(a.expected) || !version(a.expected + 1) || !complete(a.manifest)) return invalid;
      if (artifact.kind !== a.manifest.kind && (a.manifest.source !== undefined || artifact.kind === "document")) return invalid;
      if (a.apply !== undefined && a.manifest.source === undefined) return invalid;
      if (artifact.version !== a.expected) return { ok: false, error: "conflict" };
      const suggestion = a.apply === undefined ? undefined : await suggestionOf(tx, artifact, a.apply, manager);
      if (suggestion && "error" in suggestion) return suggestion;
      if (suggestion?.appliedVersion !== undefined) return { ok: false, error: "conflict" };
      // Only structured saves coalesce; uploads always append.
      const coalesced = a.manifest.source !== undefined && await coalescible(tx, id, a.expected, a.who, now);
      const n = coalesced ? a.expected : a.expected + 1;
      if (coalesced) await replace(tx, id, n, a.manifest, now);
      else await append(tx, id, n, a.manifest, now, a.who);
      if (a.apply !== undefined) await markApplied(tx, id, a.apply, n);
      return updated(coalesced);
    }
    case "access": {
      if (!isJsonObject(a.access) || Object.keys(a.access).some((k) => !["readers", "readerRoles", "project", "projectRole"].includes(k))) return invalid;
      const { project, projectRole, readers = [], readerRoles } = a.access;
      if (!ids(readers, 64) || new Set(readers).size !== readers.length) return invalid;
      if (readerRoles !== undefined && (!isJsonObject(readerRoles) || !readers.length ||
          Object.entries(readerRoles).some(([person, role]) => !readers.includes(person) || !isRole(role)))) return invalid;
      if (projectRole !== undefined && (project === undefined || !isRole(projectRole))) return invalid;
      if (project !== undefined) {
        if (!text(project) || a.access.readers !== undefined) return invalid;
        if (!a.projects?.includes(project)) return forbidden;
      }
      await tx.run(`DELETE FROM ${READERS} WHERE id = ?`, [id]);
      for (const person of readers) {
        const role = readerRoles && Object.hasOwn(readerRoles, person) ? readerRoles[person]! : "viewer";
        await tx.run(`INSERT INTO ${READERS} (id, principal, role) VALUES (?, ?, ?)`, [id, person, role]);
      }
      await tx.run(`UPDATE ${ITEMS} SET project = ?, project_role = ?, updated_at = ? WHERE id = ?`, [project ?? null, projectRole ?? "viewer", now, id]);
      break;
    }
    case "publish": {
      const { host: domain, version: pin, expiresAt, rotate = false } = a;
      if (!host(domain) || !version(pin) || typeof rotate !== "boolean" || (expiresAt !== undefined && (!Number.isSafeInteger(expiresAt) || expiresAt <= now))) return invalid;
      const [exists] = await tx.query(`SELECT id FROM ${VERSIONS} WHERE id = ? AND version = ?`, [id, pin]);
      if (!exists) return missing;
      const token = !rotate && artifact.publication?.host === domain ? artifact.publication.token : random();
      await tx.run(`UPDATE ${ITEMS} SET host = ?, token = ?, pinned = ?, expires_at = ?, updated_at = ? WHERE id = ?`, [domain, token, pin, expiresAt ?? null, now, id]);
      break;
    }
    case "unpublish":
      await tx.run(`UPDATE ${ITEMS} SET host = NULL, token = NULL, pinned = NULL, expires_at = NULL, updated_at = ? WHERE id = ?`, [now, id]);
      break;
    case "remove":
      if (!artifact.owned || artifact.operator) return forbidden;
      for (const table of [CREATORS, COMMENTS, SOURCES, FILES, HISTORY, VERSIONS, READERS, ITEMS]) await tx.run(`DELETE FROM ${table} WHERE id = ?`, [id]);
      return { ok: true, removed: true };
    default:
      return invalid;
  }
  return updated();
}

export function createArtifactStore(db: SqlDatabase) {
  let ready = false;
  async function transaction<T>(work: (tx: SqlStatements) => Promise<T>): Promise<T> {
    const result = await db.transaction(async (tx) => {
      if (!ready) await initialize(tx);
      return work(tx);
    });
    ready = true;
    return result;
  }
  return { transaction, run: (action: Action) => transaction((tx) => execute(tx, action)) };
}
