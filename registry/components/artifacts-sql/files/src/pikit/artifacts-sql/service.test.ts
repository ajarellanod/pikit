import { afterEach, expect, test } from "bun:test";
import type { AppContext } from "@pikit/core";
import type { ArtifactAction, BlobStore } from "@pikit/contracts";
import { openSqliteDatabase } from "@pikit/pi-adapter/testing";
import { galleryItems, createService } from "./service.ts";
import { createArtifactStore } from "./store.ts";
import type { Manifest } from "./types.ts";

const close: (() => void)[] = [];
afterEach(() => { for (const release of close.splice(0)) release(); });
const utf8 = (value: unknown) => new TextEncoder().encode(typeof value === "string" ? value : JSON.stringify(value));
const paths = new Set(["index.html", "pieces/300x250.html", "a.png"]);

test("artifact.json items are strict inert data naming files of the revision", () => {
  const items = [
    { id: "es_300x250", title: "Display ES", src: "pieces/300x250.html", width: 300, height: 250, group: "Display" },
    { id: "hero", title: "Hero", src: "a.png" },
  ];
  expect(galleryItems(utf8({ items }), paths)).toEqual(items);
  expect(galleryItems(utf8({ items: [], extra: true }), paths)).toEqual([]);
  const bad: unknown[] = [
    "not json", [], { items: {} }, { items: [null] }, { items: [{ ...items[0], src: "missing.html" }] },
    { items: [{ ...items[0], src: "../index.html" }] }, { items: [items[1], items[1]] }, { items: [{ ...items[1], id: "a b" }] },
    { items: [{ ...items[1], id: "x".repeat(65) }] }, { items: [{ ...items[1], title: "" }] }, { items: [{ ...items[1], title: "<b>\u0000" }] },
    { items: [{ ...items[1], width: 0 }] }, { items: [{ ...items[1], height: 1.5 }] }, { items: [{ ...items[1], html: "<script>" }] },
    { items: [{ ...items[1], group: 3 }] }, { items: Array.from({ length: 501 }, (_, i) => ({ ...items[1], id: `i${i}` })) },
  ];
  for (const each of bad) expect(galleryItems(utf8(each), paths)).toBeUndefined();
  expect(galleryItems(new Uint8Array([0xff, 0xfe]), paths)).toBeUndefined();
  expect(galleryItems(utf8({ items: [], pad: "x".repeat(256 * 1024) }), paths)).toBeUndefined();
});

test("a gallery's get carries the current revision's items for every reader; other reads and kinds do not", async () => {
  const sqlite = openSqliteDatabase(":memory:", { durableObjectLimits: true });
  close.push(() => sqlite.close());
  const store = createArtifactStore(sqlite.database);
  const bytes = new Map<string, Uint8Array>();
  let reads = 0;
  const blob = { async get(key: string) { reads++; const value = bytes.get(key); return value && { bytes: value }; } } as BlobStore;
  const { service } = createService({
    domains: ["preview.example.org"], ask: store.run, blob: () => blob, tickets: () => { throw new Error("no preview"); },
    projects: () => undefined, principals: () => undefined,
  });
  const run = (action: ArtifactAction) => service.run(action, {} as AppContext);
  const items = [{ id: "one", title: "One", src: "a.png", width: 300, height: 250 }];
  bytes.set("json1", utf8({ items }));
  bytes.set("json2", utf8({ items: [{ id: "two", title: "Two", src: "gone.png" }] }));
  const files = [
    { path: "index.html", key: "page", size: 1, type: "text/html" }, { path: "a.png", key: "png", size: 1, type: "image/png" },
    { path: "artifact.json", key: "json1", size: bytes.get("json1")!.length, type: "application/json" },
  ];
  const gallery: Manifest = { title: "Banners", kind: "gallery", entry: "index.html", files };
  const created = await store.run({ op: "create", who: "web:ana", manifest: gallery });
  if (!("artifact" in created)) throw new Error("create failed");
  const { id } = created.artifact;
  await store.run({ op: "access", who: "web:ana", id, access: { readers: ["web:ben"] } });
  for (const who of ["web:ana", "web:ben", "dashboard:ops"]) {
    expect(await run({ op: "get", who, id })).toMatchObject({ artifact: { items } });
  }
  expect(await run({ op: "get", who: "web:stranger", id })).toEqual({ ok: false, error: "not_found" });
  // An invalid file (src outside the revision) means no items, not a partial list.
  const json2 = { ...files[2]!, key: "json2", size: bytes.get("json2")!.length };
  await store.run({ op: "revise", who: "web:ana", id, expected: 1, manifest: { ...gallery, files: [files[0]!, json2] } });
  expect((await run({ op: "get", who: "web:ben", id }) as { artifact: object }).artifact).not.toHaveProperty("items");
  // Bytes that disagree with the recorded size are never trusted; html artifacts are never read.
  await store.run({ op: "revise", who: "web:ana", id, expected: 2, manifest: { ...gallery, files: [files[0]!, files[1]!, { ...files[2]!, size: 3 }] } });
  expect((await run({ op: "get", who: "web:ana", id }) as { artifact: object }).artifact).not.toHaveProperty("items");
  await store.run({ op: "revise", who: "web:ana", id, expected: 3, manifest: { ...gallery, kind: "html", files } });
  reads = 0;
  expect((await run({ op: "get", who: "web:ana", id }) as { artifact: object }).artifact).not.toHaveProperty("items");
  expect(reads).toBe(0);
});
