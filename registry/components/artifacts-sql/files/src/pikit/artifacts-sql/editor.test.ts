import { afterEach, expect, test } from "bun:test";
import type { AppContext } from "@pikit/core";
import type { ArtifactAction, BlobStore } from "@pikit/contracts";
import { openSqliteDatabase } from "@pikit/pi-adapter/testing";
import { isDocument, renderDocument, type DocumentSource } from "./document.ts";
import { createService } from "./service.ts";
import { createArtifactStore } from "./store.ts";

const who = "web:ana";
const reader = "web:ben";
const host = "preview.example.org";
const source: DocumentSource = { kind: "document", blocks: [
  { id: "private_id", type: "heading", text: "<img src=x>" },
  { id: "b", type: "bullet", text: "A&B" }, { id: "c", type: "bullet", text: "Two" },
  { id: "n", type: "number", text: "Three" }, { id: "p", type: "paragraph", text: "Line\nbreak" },
] };
const create = { op: "create", who, kind: "document", source, title: "</title><script>" } as const;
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
  expect(bytes.get(pinned.file.key)).toEqual(renderDocument(source, create.title));
  expect(await store.run({ ...link, path: "source.json" })).toEqual({ ok: false, error: "not_found" });
  const update = { ...create, op: "update", id, expected: 1, source: { ...source, blocks: source.blocks.slice(1) } } as const;
  expect(await run({ ...update, who: reader })).toEqual({ ok: false, error: "forbidden" });
  expect(await run({ ...update, kind: "design", source: design })).toEqual({ ok: false, error: "invalid" });
  expect(await run({ ...create, source: design })).toEqual({ ok: false, error: "invalid" });
  expect(bytes.size).toBe(1);
  const attempts = await Promise.all([run(update), run(update)]);
  expect(attempts.filter(r => r.ok)).toHaveLength(1);
  expect(attempts).toContainEqual({ ok: false, error: "conflict" });
  expect(bytes.size).toBe(2);
  const reopened = createArtifactStore(sqlite.database);
  expect(await reopened.run({ op: "source", who, id })).toMatchObject({ source: update.source, artifact: { version: 2 } });
  expect(await reopened.run(link)).toEqual(pinned);
  expect(await reopened.run({ op: "files", id, who, version: 1 })).toMatchObject({ manifest: { source, files: [pinned.file] } });
  await run({ op: "remove", id, who });
  expect(await sqlite.database.query("SELECT * FROM artifacts_sql_sources")).toEqual([]);
});

test("the same service renders design data and refuses to overwrite it with an uploaded bundle", async () => {
  const { run, bytes, store } = fixture();
  const result = await run({ ...create, kind: "design", source: design });
  if (!("artifact" in result)) throw new Error("create design failed");
  const { id } = result.artifact;
  expect(await run({ who, op: "source", id })).toMatchObject({ source: design });
  expect([...bytes.values()][0]).toContain("&lt;script&gt;");
  const manifest = { kind: "html", title: "Site", entry: "index.html", files: [{ path: "index.html", key: "k", size: 1, type: "text/html" }] } as const;
  expect(await store.run({ op: "revise", who, id, expected: 1, manifest: { ...manifest, files: [...manifest.files] } })).toEqual({ ok: false, error: "invalid" });
});
