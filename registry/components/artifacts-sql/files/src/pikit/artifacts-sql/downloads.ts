/** Downloads for an authenticated reader, served by the channel on its own session: never a bearer URL.
 * A ZIP holds the revision's files as stored (no compression), streamed one blob at a time. */
import type { AppContext } from "@pikit/core";
import type { ArtifactFileResult, BlobStore } from "@pikit/contracts";
import { isDocumentV1, isDocumentV2, markdownOfDocument } from "./document.ts";
import type { Ask } from "./service.ts";
import { isOperator, type Artifact, type ArtifactFile } from "./types.ts";

export type Reads = { ask: Ask; blob(): BlobStore; audience(who: string, id: string, ctx: AppContext): Promise<string[]> };
type Failure = Extract<ArtifactFileResult, { ok: false }>;
const fail = (error: Failure["error"]): Failure => ({ ok: false, error });
const utf8 = new TextEncoder();

/** The caller's head, checked as a preview is: current grant, current project membership. */
export async function headOf(reads: Reads, who: string, id: string, ctx: AppContext): Promise<{ artifact: Artifact; projects: string[] } | Failure> {
  if ((!isOperator(who) && (!who.startsWith("web:") || who.length === 4)) || typeof id !== "string") return fail("invalid");
  const projects = await reads.audience(who, id, ctx);
  const result = await reads.ask({ op: "get", who, projects, id }, ctx);
  if (!result.ok) return fail(result.error === "conflict" ? "invalid" : result.error);
  if (!("artifact" in result)) throw new Error("artifacts-sql: expected an artifact");
  return { artifact: result.artifact, projects };
}

/** An ASCII `filename` safe inside a quoted header, and the readable `name` for `filename*`. */
export function filenamesOf(title: string, suffix: string): { filename: string; name: string } {
  const name = title.replace(/[\p{Cc}\p{Cs}/\\:*?"<>|]+/gu, " ").replace(/\s+/g, " ").trim().replace(/^\.+/, "").slice(0, 100).trim() || "artifact";
  const ascii = name.normalize("NFKD").replace(/[^A-Za-z0-9 ._-]+/g, "").replace(/\s+/g, " ").trim().replace(/^\.+/, "").slice(0, 80).trim() || "artifact";
  return { filename: ascii + suffix, name: name + suffix };
}

const CRC = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
export function crc32(bytes: Uint8Array, crc = 0): number {
  let c = ~crc >>> 0;
  for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  return ~c >>> 0;
}

export type ZipEntry = { path: string; size: number; open(): Promise<ReadableStream<Uint8Array>> };
const FLAGS = 0x0808; // sizes known, CRC in a data descriptor; UTF-8 names

function dosTime(ms: number) {
  const d = new Date(Math.max(ms, Date.UTC(1980, 0, 1)));
  return {
    time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1),
    date: ((d.getUTCFullYear() - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
  };
}

/** Exact byte length of `zip(entries)`: no ZIP64 (at most 3000 files and 500 MiB per revision). */
export function zipSize(entries: readonly Pick<ZipEntry, "path" | "size">[]): number {
  return entries.reduce((sum, e) => sum + 30 + 16 + 46 + 2 * utf8.encode(e.path).length + e.size, 22);
}

/** A stored (uncompressed) ZIP, pulled one chunk at a time: memory stays at one blob chunk. A blob whose
 * length differs from its recorded size errors the stream rather than produce a corrupt archive silently. */
export function zip(entries: readonly ZipEntry[], modified: number): ReadableStream<Uint8Array> {
  const { time, date } = dosTime(modified);
  async function* parts(): AsyncGenerator<Uint8Array> {
    const central: Uint8Array[] = [];
    let offset = 0;
    for (const entry of entries) {
      const name = utf8.encode(entry.path);
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true);
      local.setUint16(4, 20, true);
      local.setUint16(6, FLAGS, true);
      local.setUint16(10, time, true);
      local.setUint16(12, date, true);
      local.setUint32(18, entry.size, true);
      local.setUint32(22, entry.size, true);
      local.setUint16(26, name.length, true);
      yield new Uint8Array(local.buffer);
      yield name;
      let crc = 0;
      let read = 0;
      const reader = (await entry.open()).getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          read += value.length;
          if (read > entry.size) throw new Error("artifacts-sql: blob larger than recorded");
          crc = crc32(value, crc);
          yield value;
        }
      } finally {
        reader.releaseLock();
      }
      if (read !== entry.size) throw new Error("artifacts-sql: blob shorter than recorded");
      const descriptor = new DataView(new ArrayBuffer(16));
      descriptor.setUint32(0, 0x08074b50, true);
      descriptor.setUint32(4, crc, true);
      descriptor.setUint32(8, entry.size, true);
      descriptor.setUint32(12, entry.size, true);
      yield new Uint8Array(descriptor.buffer);
      const header = new DataView(new ArrayBuffer(46));
      header.setUint32(0, 0x02014b50, true);
      header.setUint16(4, 20, true);
      header.setUint16(6, 20, true);
      header.setUint16(8, FLAGS, true);
      header.setUint16(12, time, true);
      header.setUint16(14, date, true);
      header.setUint32(16, crc, true);
      header.setUint32(20, entry.size, true);
      header.setUint32(24, entry.size, true);
      header.setUint16(28, name.length, true);
      header.setUint32(42, offset, true);
      central.push(new Uint8Array(header.buffer), name);
      offset += 30 + name.length + entry.size + 16;
    }
    let size = 0;
    for (const part of central) {
      size += part.length;
      yield part;
    }
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, entries.length, true);
    end.setUint16(10, entries.length, true);
    end.setUint32(12, size, true);
    end.setUint32(16, offset, true);
    yield new Uint8Array(end.buffer);
  }
  const source = parts();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await source.next();
        if (done) controller.close();
        else controller.enqueue(value);
      } catch (error) {
        controller.error(error);
      }
    },
    async cancel() { await source.return(undefined); },
  });
}

async function opened(blob: BlobStore, file: ArtifactFile): Promise<ReadableStream<Uint8Array>> {
  const value = await blob.getStream(file.key);
  if (!value) throw new Error("artifacts-sql: missing blob");
  if (value.size !== file.size) {
    await value.body.cancel();
    throw new Error("artifacts-sql: blob size differs from its record");
  }
  return value.body;
}

export function createDownloads(reads: Reads) {
  return async function download(who: string, id: string, options: { version?: number; format?: "zip" | "md" | "html" }, ctx: AppContext): Promise<ArtifactFileResult> {
    const format = options.format ?? "zip";
    if (!["zip", "md", "html"].includes(format) || (options.version !== undefined && (!Number.isSafeInteger(options.version) || options.version < 1))) return fail("invalid");
    const head = await headOf(reads, who, id, ctx);
    if (!("artifact" in head)) return head;
    const { artifact, projects } = head;
    const manager = artifact.owned || artifact.operator === true;
    const version = options.version ?? artifact.version;
    // Older revisions: owners and operators only, even for readers who may browse history.
    if (version !== artifact.version && !manager) return fail("forbidden");
    if (format !== "zip" && artifact.kind !== "document") return fail("invalid");
    const files = await reads.ask({ op: "files", who, projects, id, version }, ctx);
    if (!files.ok) return fail(files.error === "conflict" ? "invalid" : files.error);
    if (!("manifest" in files)) throw new Error("artifacts-sql: expected files");
    const { manifest } = files;
    const suffix = (extension: string) => `${version === artifact.version ? "" : ` v${version}`}.${extension}`;
    if (format === "md") {
      // Markdown comes from the private source: only callers allowed to read it (owner, operator, editor).
      let source = manifest.source;
      if (version === artifact.version && source === undefined) {
        const head = await reads.ask({ op: "source", who, projects, id }, ctx);
        if (!head.ok) return fail(head.error === "conflict" ? "invalid" : head.error);
        if ("artifact" in head && head.artifact.version === version) source = head.source;
      }
      if (!isDocumentV2(source) && !isDocumentV1(source)) return fail("forbidden");
      const bytes = utf8.encode(markdownOfDocument(source));
      return { ok: true, ...filenamesOf(manifest.title, suffix("md")), type: "text/markdown; charset=utf-8", size: bytes.length, body: new Blob([bytes]).stream() };
    }
    const blob = reads.blob();
    if (format === "html") {
      // The stored entry is the renderer's output for this revision.
      const file = manifest.files.find((f) => f.path === manifest.entry);
      if (!file) return fail("not_found");
      const body = await opened(blob, file).catch(() => undefined);
      if (!body) return fail("not_found");
      return { ok: true, ...filenamesOf(manifest.title, suffix("html")), type: "text/html; charset=utf-8", size: file.size, body };
    }
    const entries = manifest.files.map((file) => ({ path: file.path, size: file.size, open: () => opened(blob, file) }));
    return { ok: true, ...filenamesOf(manifest.title, suffix("zip")), type: "application/zip", size: zipSize(entries), body: zip(entries, artifact.updatedAt) };
  };
}
