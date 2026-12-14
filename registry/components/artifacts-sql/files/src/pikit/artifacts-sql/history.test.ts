import { afterEach, beforeEach, expect, test } from "bun:test";
import type { AppContext } from "@pikit/core";
import type { BlobStore } from "@pikit/contracts";
import { openSqliteDatabase } from "@pikit/pi-adapter/testing";
import { contentRoute } from "./content.ts";
import { createService } from "./service.ts";
import { createArtifactStore } from "./store.ts";
import { createTickets } from "./tickets.ts";
import type { Action, Manifest } from "./types.ts";

const who = "web:owner";
const reader = "web:reader";
const host = "preview.example.org";
const first: Manifest = { title: "First", kind: "html", entry: "old/a b.html", files: [
  { path: "old/a b.html", key: "one", size: 3, type: "text/html" },
  { path: "old/asset.png", key: "pic", size: 3, type: "image/png" },
] };
const second: Manifest = { title: "Second", kind: "gallery", entry: "new.png", files: [
  { path: "new.png", key: "two", size: 3, type: "image/png" },
] };
const missing = { ok: false, error: "not_found" } as const;
const invalid = { ok: false, error: "invalid" } as const;
let db: ReturnType<typeof openSqliteDatabase>;
let run: ReturnType<typeof createArtifactStore>["run"];
beforeEach(() => {
  db = openSqliteDatabase(":memory:", { durableObjectLimits: true });
  run = createArtifactStore(db.database).run;
});
afterEach(() => db.close());

async function item(action: Action) {
  const result = await run(action);
  if (!("artifact" in result)) throw new Error("expected artifact");
  return result.artifact;
}

async function twoVersions() {
  const original = await item({ op: "create", who, manifest: first });
  const { id } = original;
  await item({ op: "access", id, who, access: { readers: [reader] } });
  const head = await item({ op: "revise", id, who, manifest: second, expected: 1 });
  return { id, original, head };
}

test("history is a bounded, newest-first page of metadata, stable across appends", async () => {
  const { id, original, head } = await twoVersions();
  const page = { op: "history", who, id, limit: 1 } as const;
  expect(await run(page)).toEqual({ ok: true, nextBefore: 2, history: [
    { version: 2, createdAt: head.updatedAt, title: second.title, kind: second.kind, entry: second.entry, author: who },
  ] });
  await item({ op: "revise", id, who, expected: 2, manifest: first });
  expect(await run({ ...page, before: 2 })).toEqual({ ok: true, history: [
    { version: 1, createdAt: original.createdAt, title: first.title, kind: first.kind, entry: first.entry, author: who },
  ] });
  expect(await run({ ...page, before: 1 })).toEqual({ ok: true, history: [] });
  for (const bad of [{ limit: 0 }, { limit: 101 }, { before: -1 }, { before: 1.5 }]) expect(await run({ ...page, ...bad })).toEqual(invalid);
  expect(await run({ op: "revision", id, who, version: 4 })).toEqual(missing);
  expect(await run({ op: "revision", id, who, version: 0 })).toEqual(invalid);
  await run({ op: "remove", who, id });
  expect(await db.database.query("SELECT id FROM artifacts_sql_history")).toEqual([]);
});

test("restore copies the complete old manifest once, leaving ACL, pinned public link and prior versions alone", async () => {
  const { id } = await twoVersions();
  const { publication, access } = await item({ op: "publish", id, who, host, version: 2 });
  const restore = { op: "restore", id, who, version: 1, expected: 2 } as const;
  for (const bad of [{ version: 0 }, { version: 2 }, { version: 3 }, { expected: 2.5 }, { expected: 2_147_483_647 }]) {
    expect(await run({ ...restore, ...bad })).toEqual(invalid);
  }
  expect(await run({ ...restore, expected: 1 })).toEqual({ ok: false, error: "conflict" });
  const outcomes = await Promise.all([run(restore), run(restore)]);
  expect(outcomes).toContainEqual({ ok: true, restored: 3 });
  expect(outcomes).toContainEqual({ ok: false, error: "conflict" });
  run = createArtifactStore(db.database).run;
  const head = await item({ op: "get", id, who });
  expect(head).toMatchObject({ version: 3, title: first.title, kind: first.kind, entry: first.entry, publication, access });
  expect(await run({ op: "resolve", host, token: publication!.token })).toEqual({ ok: true, file: second.files[0] });
  for (const [i, manifest] of [first, second, first].entries()) {
    expect(await run({ op: "files", id, who, version: i + 1 })).toEqual({ ok: true, manifest });
  }
  expect(await run({ op: "files", id, who: reader, version: 3 })).toEqual({ ok: true, manifest: first });
  expect(await run({ op: "revision", id, who, version: 3 })).toMatchObject({ revision: { author: who, createdAt: head.updatedAt } });
});

test("only owners can list, preview or restore old versions; previously issued reader tickets stop at the next save", async () => {
  const { id, original } = await twoVersions();
  const tickets = await createTickets("x".repeat(32), host);
  const deps = { ask: run, domains: [host], tickets: () => tickets };
  const { service, audience } = createService({ ...deps, blob: () => { throw new Error("unexpected blob access"); }, projects: () => undefined, principals: () => undefined });
  let now = Date.now();
  const ctx = { clock: { now: () => now } } as AppContext;
  const blob = { getStream: async (key: string) => ({ body: new Response(key).body, size: key.length }) } as BlobStore;
  const route = contentRoute({ ...deps, audience, blob: () => blob });
  const get = (url: string) => route(new Request(`https://${host}/artifact-content/read`, {
    headers: { "x-artifact-path": new URL(url).pathname.slice(3) },
  }), ctx);
  const revision = { op: "revision", id, version: 1 } as const;
  for (const action of [revision, { op: "history", id }, { op: "restore", id, expected: 2, version: 1 }] as const) {
    expect(await service.run({ ...action, who: reader }, ctx)).toEqual({ ok: false, error: "forbidden" });
    expect(await service.run({ ...action, who: "web:stranger" }, ctx)).toEqual(missing);
  }
  expect(await run({ op: "files", id, version: 1, who: reader })).toEqual(missing);
  expect((await get(await service.preview(reader, original, ctx))).status).toBe(404);
  const result = await service.run({ ...revision, who }, ctx);
  if (!("preview" in result)) throw new Error("expected preview");
  expect(result.preview).toEndWith("/old/a%20b.html");
  expect(await (await get(result.preview)).text()).toBe("one");
  const asset = new URL("asset.png", result.preview).href;
  expect(await (await get(asset)).text()).toBe("pic");
  now += 3_600_000;
  expect((await get(asset)).status).toBe(404);
  expect(await service.run({ op: "restore", id, who, version: 1, expected: 2 }, ctx)).toEqual({ ok: true, restored: 3 });
});

test("an existing v1 database opens in place; unrecorded save dates remain unknown", async () => {
  const sql = db.database;
  await sql.run(`CREATE TABLE artifacts_sql_items (id TEXT PRIMARY KEY, owner TEXT NOT NULL, version INTEGER NOT NULL,
    created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL, project TEXT, host TEXT, token TEXT UNIQUE, pinned INTEGER, expires_at BIGINT)`);
  await sql.run(`CREATE TABLE artifacts_sql_versions (id TEXT NOT NULL, version INTEGER NOT NULL, title TEXT NOT NULL,
    kind TEXT NOT NULL, entry TEXT NOT NULL, PRIMARY KEY (id, version))`);
  await sql.run(`CREATE TABLE artifacts_sql_files (id TEXT NOT NULL, version INTEGER NOT NULL, position INTEGER NOT NULL,
    path TEXT NOT NULL, key TEXT NOT NULL, size BIGINT NOT NULL, type TEXT NOT NULL, PRIMARY KEY (id, version, path))`);
  const id = "old";
  await sql.run("INSERT INTO artifacts_sql_items (id,owner,version,created_at,updated_at) VALUES (?,?,2,10,60)", [id, who]);
  for (const n of [1, 2]) {
    await sql.run("INSERT INTO artifacts_sql_versions VALUES (?,?,?,'html','index.html')", [id, n, `Draft ${n}`]);
    await sql.run("INSERT INTO artifacts_sql_files VALUES (?,?,0,'index.html',?,3,'text/html')", [id, n, `key-${n}`]);
  }
  const page = { op: "history", who, id } as const;
  expect(await run(page)).toEqual({ ok: true, history: [
    { version: 2, createdAt: null, title: "Draft 2", kind: "html", entry: "index.html" },
    { version: 1, createdAt: 10, title: "Draft 1", kind: "html", entry: "index.html" },
  ] });
  expect(await run({ op: "restore", who, id, version: 1, expected: 2 })).toEqual({ ok: true, restored: 3 });
  expect(await run({ op: "resolve", who, id, version: 3 })).toMatchObject({ file: { key: "key-1" } });
  expect(await run({ op: "resolve", who, id, version: 2 })).toMatchObject({ file: { key: "key-2" } });
});
