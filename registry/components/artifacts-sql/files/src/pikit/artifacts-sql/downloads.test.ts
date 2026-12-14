import { afterEach, expect, test } from "bun:test";
import type { AppContext } from "@pikit/core";
import type { ArtifactFileResult, Artifacts, BlobStore } from "@pikit/contracts";
import { createMemoryBlobStorage } from "@pikit/contracts/testing";
import { openSqliteDatabase } from "@pikit/pi-adapter/testing";
import { crc32, filenamesOf, zip, zipSize } from "./downloads.ts";
import { createService } from "./service.ts";
import { createArtifactStore } from "./store.ts";
import type { Manifest } from "./types.ts";

const close: (() => void)[] = [];
afterEach(() => { for (const release of close.splice(0)) release(); });
const utf8 = new TextEncoder();
const ctx = {} as AppContext;

/** A minimal reader: every central entry points at a matching local header whose bytes have the recorded CRC. */
function unzip(bytes: Uint8Array): Map<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.length - 22;
  expect(view.getUint32(end, true)).toBe(0x06054b50);
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  expect(at + view.getUint32(end + 12, true)).toBe(end);
  const files = new Map<string, string>();
  for (let i = 0; i < count; i++) {
    expect(view.getUint32(at, true)).toBe(0x02014b50);
    const crc = view.getUint32(at + 16, true);
    const size = view.getUint32(at + 24, true);
    const length = view.getUint16(at + 28, true);
    const offset = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + length));
    expect(view.getUint32(offset, true)).toBe(0x04034b50);
    expect(view.getUint16(offset + 8, true)).toBe(0); // stored
    const start = offset + 30 + view.getUint16(offset + 26, true);
    const data = bytes.subarray(start, start + size);
    expect(crc32(data)).toBe(crc);
    expect(view.getUint32(start + size + 4, true)).toBe(crc);
    files.set(name, new TextDecoder().decode(data));
    at += 46 + length;
  }
  return files;
}

async function body(result: ArtifactFileResult) {
  if (!result.ok) throw new Error(`expected a file, got ${result.error}`);
  const bytes = new Uint8Array(await new Response(result.body).arrayBuffer());
  expect(bytes.length).toBe(result.size);
  return { ...result, bytes };
}

async function fixture() {
  const sqlite = openSqliteDatabase(":memory:", { durableObjectLimits: true });
  close.push(() => sqlite.close());
  const store = createArtifactStore(sqlite.database);
  const blob: BlobStore = createMemoryBlobStorage().namespace("artifacts-sql");
  const { service } = createService({
    domains: ["preview.example.org"], ask: store.run, blob: () => blob, tickets: () => { throw new Error("no preview"); },
    projects: () => undefined, principals: () => undefined,
  });
  async function put(key: string, text: string | Uint8Array, path: string, type: string) {
    const bytes = typeof text === "string" ? utf8.encode(text) : text;
    await blob.put(key, bytes);
    return { path, key, size: bytes.length, type };
  }
  return { store, blob, service: service as Required<Artifacts>, put };
}

test("crc32 and an empty archive follow the format", async () => {
  expect(crc32(utf8.encode("123456789"))).toBe(0xcbf43926);
  const empty = new Uint8Array(await new Response(zip([], 0)).arrayBuffer());
  expect(empty.length).toBe(zipSize([]));
  expect(unzip(empty).size).toBe(0);
});

test("filenames are ASCII-safe for the header and keep a readable UTF-8 name", () => {
  expect(filenamesOf("Binter Navidad 2026", ".zip")).toEqual({ filename: "Binter Navidad 2026.zip", name: "Binter Navidad 2026.zip" });
  expect(filenamesOf('Año "nuevo"/\\..', ".md")).toEqual({ filename: "Ano nuevo ...md", name: "Año nuevo ...md" });
  expect(filenamesOf("..\r\n", " v2.zip").filename).toBe("artifact v2.zip");
  expect(filenamesOf("日本", ".zip")).toEqual({ filename: "artifact.zip", name: "日本.zip" });
});

test("a reader downloads the head as a ZIP; only owners and operators get older versions", async () => {
  const { store, service, put } = await fixture();
  const v1: Manifest = { title: "Site", kind: "html", entry: "index.html", files: [await put("i1", "<h1>one</h1>", "index.html", "text/html")] };
  const created = await store.run({ op: "create", who: "web:ana", manifest: v1 });
  if (!("artifact" in created)) throw new Error("create failed");
  const { id } = created.artifact;
  const files = [await put("i2", "<h1>two</h1>", "index.html", "text/html"), await put("p2", "ñ data", "img/ñ.txt", "text/plain")];
  await store.run({ op: "revise", who: "web:ana", id, expected: 1, manifest: { ...v1, title: "Site ✓", files } });
  await store.run({ op: "access", who: "web:ana", id, access: { readers: ["web:ben"], readerRoles: { "web:ben": "editor" } } });
  const head = await body(await service.download("web:ben", id, {}, ctx));
  expect(head).toMatchObject({ filename: "Site.zip", name: "Site ✓.zip", type: "application/zip" });
  expect(Object.fromEntries(unzip(head.bytes))).toEqual({ "index.html": "<h1>two</h1>", "img/ñ.txt": "ñ data" });
  expect(await service.download("web:ben", id, { version: 1 }, ctx)).toEqual({ ok: false, error: "forbidden" });
  const old = await body(await service.download("web:ana", id, { version: 1 }, ctx));
  expect(old.filename).toBe("Site v1.zip");
  expect(Object.fromEntries(unzip(old.bytes))).toEqual({ "index.html": "<h1>one</h1>" });
  expect(await service.download("dashboard:ops", id, { version: 1 }, ctx)).toMatchObject({ ok: true });
  expect(await service.download("web:ana", id, { version: 9 }, ctx)).toEqual({ ok: false, error: "not_found" });
  for (const who of ["web:cy", "web:", "tg:ben", "dashboard:"]) {
    expect((await service.download(who, id, {}, ctx)).ok).toBe(false);
  }
  expect(await service.download("web:ben", id, { format: "md" }, ctx)).toEqual({ ok: false, error: "invalid" });
  expect(await service.download("web:ben", id, { format: "pdf" as "md" }, ctx)).toEqual({ ok: false, error: "invalid" });
});

test("a blob that disagrees with its record errors the stream instead of producing a silent archive", async () => {
  const { store, service, put, blob } = await fixture();
  const file = await put("x", "12345", "a.txt", "text/plain");
  const created = await store.run({ op: "create", who: "web:ana", manifest: { title: "T", kind: "html", entry: "a.txt", files: [file] } });
  if (!("artifact" in created)) throw new Error("create failed");
  await blob.put("x", utf8.encode("123"));
  const result = await service.download("web:ana", created.artifact.id, {}, ctx);
  if (!result.ok) throw new Error("expected a stream");
  await expect(new Response(result.body).arrayBuffer()).rejects.toThrow();
});

test("documents download as Markdown for source readers and as the stored HTML render for every reader", async () => {
  const { service } = await fixture();
  const source = { kind: "document", format: 2, value: [{ type: "h1", id: "a", children: [{ text: "Brief" }] }, { type: "p", id: "b", children: [{ text: "Body *x*" }] }] };
  const created = await service.run({ op: "create", who: "web:ana", kind: "document", title: "Brief Q1", source }, ctx);
  if (!("artifact" in created)) throw new Error("create failed");
  const { id } = created.artifact;
  await service.run({ op: "access", who: "web:ana", id, access: { readers: ["web:ben", "web:cy"], readerRoles: { "web:cy": "editor" } } }, ctx);
  for (const who of ["web:ana", "web:cy"]) {
    const md = await body(await service.download(who, id, { format: "md" }, ctx));
    expect(md).toMatchObject({ filename: "Brief Q1.md", type: "text/markdown; charset=utf-8" });
    expect(new TextDecoder().decode(md.bytes)).toStartWith("# Brief\n");
  }
  expect(await service.download("web:ben", id, { format: "md" }, ctx)).toEqual({ ok: false, error: "forbidden" });
  const page = await body(await service.download("web:ben", id, { format: "html" }, ctx));
  expect(page).toMatchObject({ filename: "Brief Q1.html", type: "text/html; charset=utf-8" });
  expect(new TextDecoder().decode(page.bytes)).toContain("Brief");
  // Older versions: managers only, Markdown from that version's source.
  await service.run({ op: "update", who: "web:ana", id, expected: 1, kind: "document", title: "Brief Q1", source: { ...source, value: [source.value[0]!] } }, ctx);
  const older = await body(await service.download("web:ana", id, { format: "md", version: 1 }, ctx));
  expect(new TextDecoder().decode(older.bytes)).toContain("Body");
  expect(older.filename).toBe("Brief Q1 v1.md");
  expect(await service.download("web:cy", id, { format: "md", version: 1 }, ctx)).toEqual({ ok: false, error: "forbidden" });
});

test("thumbnails: only the head's bundle-root image of an allowed type, to anyone who may preview it", async () => {
  const { store, service, put } = await fixture();
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
  const files = [await put("i", "<p>", "index.html", "text/html"), await put("t", png, "thumbnail.png", "image/png")];
  const created = await store.run({ op: "create", who: "web:ana", manifest: { title: "G", kind: "gallery", entry: "index.html", files } });
  if (!("artifact" in created)) throw new Error("create failed");
  const { id } = created.artifact;
  const image = await body(await service.thumbnail("web:ana", id, ctx));
  expect(image).toMatchObject({ type: "image/png", filename: "thumbnail.png" });
  expect(image.bytes).toEqual(png);
  expect(await service.thumbnail("web:ben", id, ctx)).toEqual({ ok: false, error: "not_found" });
  await store.run({ op: "access", who: "web:ana", id, access: { readers: ["web:ben"] } });
  expect((await service.thumbnail("web:ben", id, ctx)).ok).toBe(true);
  // A revision without one has none, even though the old file still exists.
  await store.run({ op: "revise", who: "web:ana", id, expected: 1, manifest: { title: "G", kind: "gallery", entry: "index.html", files: [files[0]!] } });
  expect(await service.thumbnail("web:ben", id, ctx)).toEqual({ ok: false, error: "not_found" });
  const svg = await put("s", "<svg onload=alert(1)>", "thumbnail.png", "image/svg+xml");
  await store.run({ op: "revise", who: "web:ana", id, expected: 2, manifest: { title: "G", kind: "gallery", entry: "index.html", files: [files[0]!, svg] } });
  expect(await service.thumbnail("web:ana", id, ctx)).toEqual({ ok: false, error: "not_found" });
});
