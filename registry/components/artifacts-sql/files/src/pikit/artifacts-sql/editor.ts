import type { AppContext } from "@pikit/core";
import type { ArtifactAction, BlobStore } from "@pikit/contracts";
import { type DocumentV2, isDocumentV2, renderDocument } from "./document.ts";
import type { Ask } from "./service.ts";
import type { Manifest, Result } from "./types.ts";

type Save = Extract<ArtifactAction, { op: "create" | "update" }>;
const encoder = new TextEncoder();
const invalid = { ok: false, error: "invalid" } as const;

/** Check at both boundaries: before staging bytes and before committing the private JSON.
 * Only format 2 documents are saved; designs are no longer created (stored ones became html). */
export function validSource(kind: Manifest["kind"], source: unknown): source is DocumentV2 {
  return kind === "document" && isDocumentV2(source);
}

/** `apply`: a suggestion's comment id, marked applied in the commit transaction (an update only). */
export async function saveStructured(action: Save, projects: string[], ask: Ask, blob: BlobStore, ctx: AppContext, audience: (who: string, id: string, ctx: AppContext) => Promise<string[]>, apply?: string): Promise<Result> {
  const { kind, source, title, who } = action;
  if (typeof title !== "string" || !title || title.trim() !== title || title.length > 256 || /[\p{Cc}\p{Cs}]/u.test(title)) return invalid;
  if (!validSource(kind, source)) return invalid;
  if (action.op === "update") {
    // Avoid writing blobs for strangers or stale versions. The actor repeats this in the commit transaction.
    const head = await ask({ op: "get", who, projects, id: action.id }, ctx);
    if (!head.ok) return head;
    if (!("artifact" in head)) throw new Error("artifacts-sql: missing head");
    if (!head.artifact.owned && !head.artifact.operator && head.artifact.role !== "editor") return { ok: false, error: "forbidden" };
    if (head.artifact.kind !== kind || !Number.isSafeInteger(action.expected) || action.expected < 1) return invalid;
    if (head.artifact.version !== action.expected) return { ok: false, error: "conflict" };
  }
  const html = renderDocument(source, title);
  const bytes = encoder.encode(html);
  const file = { path: "index.html", key: crypto.randomUUID(), size: bytes.length, type: "text/html; charset=utf-8" };
  const manifest = { kind, source, title, entry: file.path, files: [file] };
  await blob.put(file.key, bytes, { contentType: file.type });
  // A create's `project` was checked by the service: it is in `projects` only for a current member.
  const result = await ask(action.op === "create" ? {
    op: "create", who, manifest, ...(action.assistant && { assistant: action.assistant }),
    ...(action.project !== undefined && { project: action.project, projects }),
  } : {
    op: "revise", who, projects: projects.length ? await audience(who, action.id, ctx) : [], manifest, id: action.id, expected: action.expected,
    ...(apply !== undefined && { apply }),
  }, ctx);
  // Never delete after a lost reply: an immutable revision may already reference the blob.
  if (!result.ok) await blob.delete(file.key).catch(() => ctx.logger.warn("artifacts-sql: could not remove uncommitted render"));
  return result;
}
