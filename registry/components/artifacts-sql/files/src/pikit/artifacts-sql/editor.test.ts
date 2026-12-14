import { afterEach, expect, test } from "bun:test";
import type { AppContext } from "@pikit/core";
import type { ArtifactAction, BlobStore } from "@pikit/contracts";
import { openSqliteDatabase } from "@pikit/pi-adapter/testing";
import { type DocumentSource, type DocumentV2, isDocument, renderDocument, toDocumentV2 } from "./document.ts";
import { createService } from "./service.ts";
import { createArtifactStore } from "./store.ts";
import type { Manifest } from "./types.ts";

const who = "web:ana";
const reader = "web:ben";
const host = "preview.example.org";
const source: DocumentSource = { kind: "document", blocks: [
  { id: "private_id", type: "heading", text: "<img src=x>" },
  { id: "b", type: "bullet", text: "A&B" }, { id: "c", type: "bullet", text: "Two" },
  { id: "n", type: "number", text: "Three" }, { id: "p", type: "paragraph", text: "Line\nbreak" },
] };
const v2: DocumentV2 = toDocumentV2(source);
const create = { op: "create", who, kind: "document", source: v2, title: "</title><script>" } as const;
const design = { kind: "design", width: 512, height: 512, background: "#ffffff", elements: [] };
const close: (() => void)[] = [];
afterEach(() => { for (const release of close.splice(0)) release(); });

function fixture() {
  const sqlite = openSqliteDatabase(":memory:", { durableObjectLimits: true });
  close.push(() => sqlite.close());
  const store = createArtifactStore(sqlite.database);
  const bytes = new Map<string, string>();
  const blob = {
    async put(key: string, value: Uint8Array) { bytes.set(key, new TextDecoder().decode(value)); },
    async delete(key: string) { bytes.delete(key); },
  } as BlobStore;
  const { service } = createService({
    domains: [host], ask: store.run, blob: () => blob, tickets: () => { throw new Error("unexpected ticket"); },
    principals: () => undefined, projects: () => undefined,
  });
  const run = (action: ArtifactAction) => service.run(action, {} as AppContext);
  return { store, bytes, run, sqlite };
}

test("document export uses only escaped text and fixed list markup; strict blocks, ids and UTF-8 size", () => {
  expect(isDocument(source)).toBe(true);
  const html = renderDocument(source, create.title);
  expect(html).toContain("&lt;/title&gt;&lt;script&gt;");
  expect(html).toContain("<h2>&lt;img src=x&gt;</h2><ul><li>A&amp;B</li><li>Two</li></ul><ol><li>Three</li></ol><p>Line\nbreak</p>");
  expect(html).not.toMatch(/<img|<script|private_id/);
  const first = source.blocks[0]!;
  for (const blocks of [[], [first, first], [null], [false], [{ ...first, html: "" }], [{ ...first, type: "script" }],
    [{ ...first, id: "x y" }], [{ ...first, text: "\0" }], [{ ...first, text: 1 }], [{ ...first, text: "a".repeat(16385) }],
    Array.from({ length: 501 }, (_, i) => ({ ...first, id: `${i}` })),
    Array.from({ length: 10 }, (_, i) => ({ ...first, id: `${i}`, text: "é".repeat(16000) })),
  ]) expect(isDocument({ kind: "document", blocks })).toBe(false);
});

test("only renders resolve; source survives reopen, follows the head, and is removed with all revisions", async () => {
  const { run, store, bytes, sqlite } = fixture();
  const result = await run(create);
  if (!("artifact" in result)) throw new Error("create failed");
  const { id } = result.artifact;
  expect(result).not.toHaveProperty("source");
  expect(await run({ op: "get", id, who })).toEqual(result);
  await run({ op: "access", id, who, access: { readers: [reader] } });
  expect(await run({ op: "source", id, who: reader })).toEqual({ ok: false, error: "forbidden" });
  const publish = await run({ op: "publish", id, who, host, version: 1 });
  if (!("artifact" in publish)) throw new Error("publish failed");
  const link = { op: "resolve", host, token: publish.artifact.publication!.token } as const;
  const pinned = await store.run(link);
  if (!("file" in pinned)) throw new Error("missing render");
  expect(bytes.get(pinned.file.key)).toEqual(renderDocument(v2, create.title));
  expect(await store.run({ ...link, path: "source.json" })).toEqual({ ok: false, error: "not_found" });
  const update = { ...create, op: "update", id, expected: 1, source: { ...v2, value: v2.value.slice(1) } } as const;
  expect(await run({ ...update, who: reader })).toEqual({ ok: false, error: "forbidden" });
  // Neither designs nor format 1 documents are saved any more.
  expect(await run({ ...update, kind: "design", source: design } as never)).toEqual({ ok: false, error: "invalid" });
  expect(await run({ ...create, kind: "design", source: design } as never)).toEqual({ ok: false, error: "invalid" });
  expect(await run({ ...create, source })).toEqual({ ok: false, error: "invalid" });
  expect(await run({ ...update, source })).toEqual({ ok: false, error: "invalid" });
  expect(bytes.size).toBe(1);
  const attempts = await Promise.all([run(update), run(update)]);
  expect(attempts.filter(r => r.ok)).toHaveLength(1);
  expect(attempts).toContainEqual({ ok: false, error: "conflict" });
  expect(bytes.size).toBe(2);
  const reopened = createArtifactStore(sqlite.database);
  expect(await reopened.run({ op: "source", who, id })).toMatchObject({ source: update.source, artifact: { version: 2 } });
  expect(await reopened.run(link)).toEqual(pinned);
  expect(await reopened.run({ op: "files", id, who, version: 1 })).toMatchObject({ manifest: { source: v2, files: [pinned.file] } });
  await run({ op: "remove", id, who });
  expect(await sqlite.database.query("SELECT * FROM artifacts_sql_sources")).toEqual([]);
});

test("format 1 documents are read and restored as format 2; uploads never replace a document", async () => {
  const { run, store, sqlite } = fixture();
  const result = await run(create);
  if (!("artifact" in result)) throw new Error("create failed");
  const { id } = result.artifact;
  // A revision saved before format 2 existed.
  await sqlite.database.query("UPDATE artifacts_sql_sources SET source = ? WHERE id = ?", [JSON.stringify(source), id]);
  expect(await run({ who, op: "source", id })).toMatchObject({ source: v2 });
  const update = await run({ ...create, op: "update", id, expected: 1, source: { ...v2, value: v2.value.slice(0, 1) } });
  expect(update.ok).toBe(true);
  expect(await run({ who, op: "restore", id, version: 1, expected: 2 })).toEqual({ ok: true, restored: 3 });
  expect(await run({ who, op: "source", id })).toMatchObject({ source: v2, artifact: { version: 3 } });
  const manifest = { kind: "html", title: "Site", entry: "index.html", files: [{ path: "index.html", key: "k", size: 1, type: "text/html" }] } as const;
  expect(await store.run({ op: "revise", who, id, expected: 3, manifest: { ...manifest, files: [...manifest.files] } })).toEqual({ ok: false, error: "invalid" });
});

test("stored designs become html once, in one transaction, keeping their render and dropping the source", async () => {
  const sqlite = openSqliteDatabase(":memory:", { durableObjectLimits: true });
  close.push(() => sqlite.close());
  const html: Manifest = { kind: "html", title: "Site", entry: "index.html", files: [{ path: "index.html", key: "render", size: 1, type: "text/html; charset=utf-8" }] };
  const first = await createArtifactStore(sqlite.database).run({ op: "create", who, manifest: html });
  if (!("artifact" in first)) throw new Error("create failed");
  const { id } = first.artifact;
  const doc = await createArtifactStore(sqlite.database).run({ op: "create", who, manifest: { ...html, kind: "document", source: v2 } });
  if (!("artifact" in doc)) throw new Error("create failed");
  // As written by the previous version: a design revision with its source, and no migration marker.
  const db = sqlite.database;
  await db.query("UPDATE artifacts_sql_versions SET kind = 'design' WHERE id = ?", [id]);
  await db.query("INSERT INTO artifacts_sql_sources (id, version, source) VALUES (?, 1, ?)", [id, JSON.stringify(design)]);
  await db.query("DELETE FROM artifacts_sql_migrations WHERE name = 'designs'");
  const store = createArtifactStore(db);
  expect(await store.run({ op: "get", who, id })).toMatchObject({ artifact: { kind: "html", version: 1 } });
  expect(await store.run({ op: "source", who, id })).toEqual({ ok: false, error: "not_found" });
  expect(await store.run({ op: "resolve", who, id, version: 1 })).toEqual({ ok: true, file: html.files[0] });
  expect(await db.query("SELECT id FROM artifacts_sql_sources")).toEqual([{ id: doc.artifact.id }]);
  expect(await db.query("SELECT name FROM artifacts_sql_migrations ORDER BY name")).toEqual([{ name: "collaboration" }, { name: "designs" }, { name: "roles" }]);
  // Uploads may replace what was a design.
  expect(await store.run({ op: "revise", who, id, expected: 1, manifest: { ...html, files: [...html.files] } })).toMatchObject({ ok: true });
});
