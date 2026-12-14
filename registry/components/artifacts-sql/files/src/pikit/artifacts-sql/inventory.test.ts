import { afterEach, beforeEach, expect, test } from "bun:test";
import type { AppContext } from "@pikit/core";
import type { ArtifactAction, ArtifactInventoryFilter, BlobStore, ProjectStore } from "@pikit/contracts";
import { openSqliteDatabase } from "@pikit/pi-adapter/testing";
import { toDocumentV2 } from "./document.ts";
import { inventory, validFilter } from "./inventory.ts";
import { createService } from "./service.ts";
import { createTickets } from "./tickets.ts";
import type { Manifest } from "./types.ts";
import { createArtifactStore } from "./store.ts";

let db: ReturnType<typeof openSqliteDatabase>;
let store: ReturnType<typeof createArtifactStore>;
beforeEach(async () => {
  db = openSqliteDatabase(":memory:", { durableObjectLimits: true });
  store = createArtifactStore(db.database);
  await store.transaction(async (tx) => {
    await tx.run("CREATE TABLE IF NOT EXISTS artifacts_sql_creators (id TEXT PRIMARY KEY, assistant TEXT NOT NULL)");
  });
});
afterEach(() => db.close());
const list = (filter: ArtifactInventoryFilter = {}, now = 100) => store.transaction((tx) => inventory(tx, filter, now));
const empty = { items: [], total: 0, stats: { bytes: 0, files: 0, versions: 0, published: 0, shared: 0, comments: 0 } };

test("a full DO page has stable ties and totals before pagination, even beyond the last page", async () => {
  await store.transaction(async (tx) => {
    for (let i = 0; i < 101; i++) {
      const id = String(i).padStart(3, "0");
      await tx.run("INSERT INTO artifacts_sql_items (id, owner, version, created_at, updated_at) VALUES (?, 'web:a', 1, 0, ?)", [id, i === 100 ? 2 : 1]);
      await tx.run("INSERT INTO artifacts_sql_versions VALUES (?, 1, 'Site', 'html', 'index.html')", [id]);
      await tx.run("INSERT INTO artifacts_sql_files VALUES (?, 1, 0, 'index.html', ?, 11, 'text/html')", [id, `blob-${id}`]);
    }
  });
  const stats = { bytes: 1111, files: 101, versions: 101, published: 0, shared: 0, comments: 0 };
  expect((await list()).nextOffset).toBe(50);
  const first = await list({ limit: 100 });
  expect(first.items).toHaveLength(100);
  expect(first.items[0]?.id).toBe("100");
  expect(first.items[99]?.id).toBe("098");
  expect(first.nextOffset).toBe(100);
  expect(first.stats).toEqual(stats);
  expect(await list({ offset: 100 })).toEqual({ total: 101, stats, items: [{
    id: "099", title: "Site", kind: "html", version: 1, createdAt: 0, updatedAt: 1, owner: "web:a",
    bytes: 11, files: 1, shared: false, comments: 0,
  }] });
  expect(await list({ offset: 101 })).toEqual({ total: 101, stats, items: [] });
});

test("head filters, all retained keys, internal grants and active pins are independent", async () => {
  const title = `100%_${"x".repeat(80)} Report`;
  await store.transaction(async (tx) => {
    await tx.run(`INSERT INTO artifacts_sql_items (id, owner, version, created_at, updated_at, project, host, token, pinned, expires_at) VALUES
      ('a', 'web:a', 3, 1, 5, 'p', 'example.org', 'secret', 2, 101),
      ('b', 'web:ab', 1, 1, 6, NULL, 'example.org', 'expired', 1, 100),
      ('c', 'web:a', 1, 1, 7, NULL, NULL, NULL, NULL, NULL)`);
    await tx.run("INSERT INTO artifacts_sql_creators VALUES ('a', 'designer'), ('b', 'designer2')");
    await tx.run("INSERT INTO artifacts_sql_readers (id, principal) VALUES ('b', 'one'), ('b', 'two')");
    await tx.run(`INSERT INTO artifacts_sql_versions VALUES ('a', 1, ?, 'html', 'index'), ('a', 2, 'Old', 'gallery', 'image'),
      ('a', 3, ?, 'html', 'index'), ('b', 1, 'Report', 'document', 'index'), ('c', 1, 'Draft', 'document', 'index')`, [title, title]);
    // Revision 3 restores 1. Equal byte sizes on distinct keys must still count twice.
    await tx.run(`INSERT INTO artifacts_sql_files VALUES ('a', 1, 0, 'index', 'first', 8, 'text/html'),
      ('a', 2, 0, 'image', 'second', 8, 'image/png'), ('a', 3, 0, 'index', 'first', 8, 'text/html'),
      ('b', 1, 0, 'index', 'third', 4, 'text/html'), ('c', 1, 0, 'index', 'fourth', 3, 'text/html')`);
    await tx.run(`INSERT INTO artifacts_sql_comments (id, comment_id, thread_id, version, principal, author, body, created_at, resolved)
      VALUES ('a', '1', '1', 1, 'web:a', 'Alice', 'private', 1, 1), ('a', '2', '2', 3, 'web:a', 'Alice', 'private', 5, 0)`);
  });
  const page = await list({ q: "report", limit: 1 });
  expect(page.stats).toEqual({ bytes: 20, files: 3, versions: 4, published: 1, shared: 2, comments: 2 });
  expect(page.total).toBe(2);
  expect(page.nextOffset).toBe(1);
  expect(page.items[0]?.id).toBe("b");
  expect(page.items[0]).not.toHaveProperty("publication");
  const active = await list({ visibility: "public" });
  expect(active).toEqual({ total: 1, stats: { bytes: 16, files: 2, versions: 3, published: 1, shared: 1, comments: 2 }, items: [{
    id: "a", title, kind: "html", version: 3, createdAt: 1, updatedAt: 5, owner: "web:a", assistant: "designer", project: "p",
    shared: true, publication: { host: "example.org", version: 2, expiresAt: 101 }, bytes: 16, files: 2, comments: 2,
  }] });
  expect(await list({ q: title.slice(3, -1), owner: "web:a", assistant: "designer", project: "p", kind: "html", from: 5, to: 5 })).toEqual(active);
  expect((await list({ visibility: "shared" })).items).toEqual(page.items);
  expect((await list({ visibility: "shared" }, 101)).total).toBe(2);
  expect((await list({ visibility: "private" })).items.map((r) => r.id)).toEqual(["c"]);
  expect((await list({ owner: "web:a" })).total).toBe(2);
  expect(await list({ assistant: "designer" })).toEqual(active);
  expect(await list({ q: "%_" })).toEqual(active);
  for (const filter of [{ q: "Old" }, { kind: "gallery" }, { owner: "web:%" }, { project: "P" }, { from: 8 }, { to: 4 }] as const) {
    expect(await list(filter)).toEqual(empty);
  }
});

test("invalid or unknown filters fail closed", async () => {
  for (const bad of [null, [], "", new Date(), { unknown: true }, { limit: 0 }, { limit: 101 }, { offset: -1 }, { limit: 1.1 },
    { offset: Number.MAX_SAFE_INTEGER + 1 }, { from: -1 }, { from: 2, to: 1 }, { to: Infinity }, { from: "0" },
    { visibility: "all" }, { kind: "zip" }, { owner: "" }, { assistant: null }, { project: " p" }, { q: "a\nb" }, { q: "x".repeat(257) }]) {
    expect(validFilter(bad)).toBe(false);
  }
  await expect(list({ limit: 0 })).rejects.toThrow("invalid inventory filter");
  expect(await list({ from: 0, to: 0, offset: 0, limit: 1 })).toEqual(empty);
});

const ops = "dashboard:ops";
const forbidden = { ok: false, error: "forbidden" } as const;
function service(projects?: ProjectStore) {
  const bytes = new Map<string, Uint8Array>();
  const blob = {
    async put(key: string, value: Uint8Array) { bytes.set(key, value); },
    async get(key: string) { const value = bytes.get(key); return value && { bytes: value }; },
    async delete(key: string) { bytes.delete(key); },
  } as BlobStore;
  let tickets: Awaited<ReturnType<typeof createTickets>>;
  const { service } = createService({
    domains: ["preview.example.org"], ask: store.run, blob: () => blob, tickets: () => tickets,
    projects: () => projects, principals: () => undefined,
  });
  const ctx = { clock: { now: () => Date.now() }, logger: { warn() {} } } as unknown as AppContext;
  return {
    bytes,
    async ready() { tickets = await createTickets("x".repeat(32), "preview.example.org"); },
    run: (action: ArtifactAction) => service.run(action, ctx),
  };
}

test("operators manage any artifact but never list or remove it; revisions credit them and ownership stays", async () => {
  const projects = { locate: async () => "space", get: async (_: string, who: { kind: string }) => who.kind === "operator" ? { id: "team" } : undefined } as unknown as ProjectStore;
  const { run, ready } = service(projects);
  await ready();
  const doc = toDocumentV2({ kind: "document", blocks: [{ id: "a", type: "paragraph", text: "Hello" }] });
  const created = await run({ op: "create", who: "web:ana", kind: "document", title: "Plan", source: doc });
  if (!("artifact" in created)) throw new Error("create failed");
  const { id } = created.artifact;
  const comment = await run({ op: "comment", who: "web:ana", id, version: 1, author: "Ana", text: "Mine" });
  if (!("comment" in comment)) throw new Error("comment failed");

  expect(await run({ op: "get", who: ops, id })).toMatchObject({ artifact: { id, owned: false, operator: true, ownedBy: "web:ana", access: {} } });
  expect(await run({ op: "get", who: "web:ana", id })).not.toHaveProperty("artifact.ownedBy");
  expect(await run({ op: "source", who: ops, id })).toMatchObject({ source: doc });
  expect(await run({ op: "update", who: ops, id, expected: 1, kind: "document", title: "Plan 2", source: doc })).toMatchObject({ artifact: { version: 2, owned: false } });
  expect(await run({ op: "restore", who: ops, id, version: 1, expected: 2 })).toEqual({ ok: true, restored: 3 });
  const history = await run({ op: "history", who: ops, id });
  expect(history).toMatchObject({ history: [{ version: 3, author: ops }, { version: 2, author: ops }, { version: 1, author: "web:ana" }] });
  expect(await run({ op: "revision", who: ops, id, version: 2 })).toMatchObject({ revision: { version: 2, author: ops }, preview: expect.stringContaining("https://preview.example.org/a/v/") });
  expect((await run({ op: "access", who: ops, id, access: { project: "team", projectRole: "commenter" } })).ok).toBe(true);
  expect((await run({ op: "publish", who: ops, id, host: "preview.example.org", version: 2 })).ok).toBe(true);
  expect((await run({ op: "unpublish", who: ops, id })).ok).toBe(true);
  expect(await run({ op: "resolveComment", who: ops, id, commentId: comment.comment.id, resolved: true })).toEqual({ ok: true, resolved: true });
  expect(await run({ op: "deleteComment", who: ops, id, commentId: comment.comment.id })).toEqual({ ok: true, removed: true });
  expect(await run({ op: "remove", who: ops, id })).toEqual(forbidden);
  expect(await run({ op: "list", who: ops })).toEqual(forbidden);
  // Still the user's: ownership never moves to the operator who edited, restored or shared it.
  expect(await run({ op: "get", who: "web:ana", id })).toMatchObject({ artifact: { owned: true, version: 3, access: { project: "team", projectRole: "commenter" } } });
  expect(await db.database.query("SELECT owner FROM artifacts_sql_items")).toEqual([{ owner: "web:ana" }]);
  // Only well-formed principals; a user never reaches the inventory, and nobody can smuggle grants.
  for (const who of ["dashboard:", "dashboard", "web:", "tg:1", "Dashboard:ops"]) expect(await run({ op: "get", who, id })).toEqual({ ok: false, error: "invalid" });
  expect(await run({ op: "inventory", who: "web:ana", filter: {} })).toEqual(forbidden);
  expect(await run({ op: "get", who: ops, id, also: ["web:ana"] } as never)).toEqual({ ok: false, error: "invalid" });
  expect(await run({ op: "remove", who: "web:ana", id })).toEqual({ ok: true, removed: true });
});

test("the operator inventory applies every filter through the service", async () => {
  const { run } = service();
  const html: Manifest = { title: "Banner set", kind: "html", entry: "index.html", files: [{ path: "index.html", key: "k1", size: 10, type: "text/html" }] };
  const a = await store.run({ op: "create", who: "web:ana", assistant: "designer", manifest: html });
  const b = await store.run({ op: "create", who: "web:ben", manifest: { ...html, title: "Notes", kind: "gallery", files: [{ ...html.files[0]!, key: "k2" }] } });
  if (!("artifact" in a) || !("artifact" in b)) throw new Error("create failed");
  await store.run({ op: "access", who: "web:ben", id: b.artifact.id, access: { readers: ["web:ana"] } });
  await store.run({ op: "publish", who: "web:ana", id: a.artifact.id, host: "preview.example.org", version: 1 });
  const ids = async (filter: ArtifactInventoryFilter) => {
    const result = await run({ op: "inventory", who: ops, filter });
    if (!("inventory" in result)) throw new Error(JSON.stringify(result));
    return result.inventory.items.map((item) => item.id);
  };
  const [ida, idb] = [a.artifact.id, b.artifact.id];
  expect((await ids({})).sort()).toEqual([ida, idb].sort());
  expect(await ids({ q: "BANNER" })).toEqual([ida]);
  expect(await ids({ owner: "web:ben" })).toEqual([idb]);
  expect(await ids({ assistant: "designer" })).toEqual([ida]);
  expect(await ids({ kind: "gallery" })).toEqual([idb]);
  expect(await ids({ visibility: "public" })).toEqual([ida]);
  expect(await ids({ visibility: "shared" })).toEqual([idb]);
  expect(await ids({ visibility: "private" })).toEqual([]);
  expect(await ids({ project: "none" })).toEqual([]);
  expect(await ids({ from: 0, to: Date.now() + 1000, limit: 1, offset: 1 })).toHaveLength(1);
  expect(await ids({ from: Date.now() + 1000 })).toEqual([]);
  expect(await run({ op: "inventory", who: ops, filter: { kind: "design" } as never })).toEqual({ ok: false, error: "invalid" });
  const full = await run({ op: "inventory", who: ops, filter: {} });
  expect(JSON.stringify(full)).not.toMatch(/token|"k1"|"k2"/);
});
