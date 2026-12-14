import type { AppContext } from "@pikit/core";
import type { ArtifactAction, ArtifactGalleryItem, ArtifactInfo, ArtifactResult, Artifacts, BlobStore, Principals, ProjectStore } from "@pikit/contracts";
import { saveStructured } from "./editor.ts";
import { isOperator, type Action, type Result } from "./types.ts";
import { encodePath, type Tickets } from "./tickets.ts";

import { isCommentAction } from "./comments.ts";
import { createDownloads } from "./downloads.ts";
import { createThumbnails } from "./thumbnails.ts";

export type Ask = (action: Action, ctx: AppContext) => Promise<Result>;

/** A gallery's optional `artifact.json` at the bundle root. */
export const GALLERY_MANIFEST = "artifact.json";
const MAX_GALLERY_BYTES = 256 * 1024;
const plain = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= max && value.trim() === value && !/[\p{Cc}\p{Cs}]/u.test(value);
const size = (value: unknown) => value === undefined || (Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= 100_000);

/** Untrusted bytes from the bundle: `{ items: [{ id, title, src, width?, height?, group? }] }`, at most 500, each
 * `src` a file of the same revision. Anything else, or any invalid item, yields no items at all. Plain data, never HTML. */
export function galleryItems(bytes: Uint8Array, paths: ReadonlySet<string>): ArtifactGalleryItem[] | undefined {
  if (bytes.length > MAX_GALLERY_BYTES) return;
  let data: unknown;
  try { data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); } catch { return; }
  if (data === null || typeof data !== "object" || Array.isArray(data) || !Array.isArray((data as { items?: unknown }).items)) return;
  const list = (data as { items: unknown[] }).items;
  if (list.length > 500) return;
  const ids = new Set<string>();
  const items: ArtifactGalleryItem[] = [];
  for (const item of list) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) return;
    const { id, title, src, width, height, group } = item as Record<string, unknown>;
    if (Object.keys(item).some((key) => !["id", "title", "src", "width", "height", "group"].includes(key))) return;
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id) || ids.has(id) || !plain(title, 256)) return;
    if (typeof src !== "string" || !paths.has(src) || !size(width) || !size(height) || (group !== undefined && !plain(group, 128))) return;
    ids.add(id);
    items.push({ id, title, src, ...(width !== undefined && { width: width as number }), ...(height !== undefined && { height: height as number }), ...(group !== undefined && { group }) });
  }
  return items;
}

/** The project index is a list of candidates only. Recheck the owning actor before disclosing even a title. */
export function createService(deps: {
  domains: readonly string[];
  ask: Ask;
  blob(): BlobStore;
  projects(): ProjectStore | undefined;
  principals(): Principals | undefined;
  tickets(): Tickets;
}) {
  const { ask, domains } = deps;
  const identities = (who: string, ctx: AppContext) => {
    const web = { channel: "web", id: who.slice(4) };
    return deps.principals()?.of(web, ctx) ?? [web];
  };
  async function member(who: string, id: string, ctx: AppContext) {
    const projects = deps.projects();
    if (!projects) return false;
    const space = await projects.locate(id, ctx);
    if (!space) return false;
    const project = await projects.get(space, isOperator(who)
      ? { kind: "operator", id: who.slice(10) }
      : { kind: "people", principals: await identities(who, ctx) }, ctx);
    return project?.id === id && project.archivedAt === undefined && project.removedAt === undefined;
  }
  async function audience(who: string, id: string, ctx: AppContext) {
    if (isOperator(who)) return [];
    const result = await ask({ op: "project", id }, ctx);
    const project = result.ok && "project" in result && result.project;
    return project && await member(who, project, ctx) ? [project] : [];
  }
  async function list(action: Extract<ArtifactAction, { op: "list" }>, ctx: AppContext): Promise<ArtifactResult> {
    const { who } = action;
    const projects = deps.projects();
    const candidates: string[] = [];
    if (projects) {
      const principals = await identities(who, ctx);
      let cursor: string | undefined;
      do {
        const page = await projects.list({ limit: 200, ...(cursor && { cursor }) }, { kind: "people", principals }, ctx);
        candidates.push(...page.items.map((p) => p.id));
        cursor = page.next;
      } while (cursor && candidates.length < 500);
    }
    const result = await ask({ ...action, projects: candidates.slice(0, 500) }, ctx);
    if (!result.ok) return result;
    if (!("artifacts" in result)) throw new Error("artifacts-sql: unexpected list");
    const checked = new Map<string, boolean>();
    const artifacts = [];
    for (const item of result.artifacts) {
      const project = item.access?.project;
      if (!item.owned && project) {
        if (!checked.has(project)) checked.set(project, await member(who, project, ctx));
        // A named grant survives leaving the project, with its own role only.
        if (!checked.get(project)) {
          if (!item.direct) continue;
          item.role = item.direct;
        }
        delete item.access;
      }
      if (item.uncounted) {
        // Once per head: read artifact.json as this reader would on `get`, then record the count.
        const items = await itemsOf(who, project && checked.get(project) ? [project] : [], item, ctx);
        const count = items?.length ?? -1;
        if (count >= 0) item.count = count;
        await ask({ op: "count", id: item.id, version: item.version, updatedAt: item.updatedAt, count }, ctx).catch(() => undefined);
      }
      delete item.direct;
      delete item.uncounted;
      artifacts.push(item);
    }
    const limit = action.limit ?? 50;
    return { ok: true, artifacts, ...(result.artifacts.length === limit && { nextOffset: (action.offset ?? 0) + limit }) };
  }
  /** Same caller, same revision: the file list check is the reader's own. A missing or invalid file means no items. */
  async function itemsOf(who: string, projects: string[], artifact: ArtifactInfo, ctx: AppContext) {
    const result = await ask({ op: "files", who, projects, id: artifact.id, version: artifact.version }, ctx);
    if (!result.ok || !("manifest" in result)) return;
    const file = result.manifest.files.find((f) => f.path === GALLERY_MANIFEST);
    if (!file || file.size > MAX_GALLERY_BYTES) return;
    const value = await deps.blob().get(file.key).catch(() => undefined);
    if (!value || value.bytes.length !== file.size) return;
    return galleryItems(value.bytes, new Set(result.manifest.files.map((f) => f.path)));
  }
  async function preview(who: string, artifact: Pick<ArtifactInfo, "id" | "version" | "entry">, ctx: AppContext) {
    const ticket = await deps.tickets().seal({ who, id: artifact.id, version: artifact.version }, ctx.clock.now());
    return `https://${domains[0]}/a/v/${ticket}/${encodePath(artifact.entry)}`;
  }
  const reads = { ask, blob: deps.blob, audience };
  const service: Artifacts = {
    domains, preview,
    download: createDownloads(reads),
    thumbnail: createThumbnails(reads),
    async run(action, ctx) {
      const { who } = action;
      const operator = isOperator(who);
      if ((!operator && (!who.startsWith("web:") || who.length === 4)) || "also" in action || "projects" in action || "operator" in action) return { ok: false, error: "invalid" };
      if ((action as { op: string }).op === "count") return { ok: false, error: "invalid" };
      if ((action.op === "inventory" && !operator) || (operator && (action.op === "remove" || action.op === "list"))) return { ok: false, error: "forbidden" };
      if (action.op === "list") return list(action, ctx);
      if (action.op === "publish" && !domains.includes(action.host)) return { ok: false, error: "invalid" };
      const projects = action.op === "get" || action.op === "source" || action.op === "update" || isCommentAction(action) ? await audience(who, action.id, ctx) : [];
      if (action.op === "access" && action.access.project !== undefined) {
        if (!await member(who, action.access.project, ctx)) return { ok: false, error: "forbidden" };
        projects.push(action.access.project);
      }
      const result = action.op === "create" || action.op === "update"
        ? await saveStructured(action, projects, ask, deps.blob(), ctx, audience)
        : await ask({ ...action, projects }, ctx);
      if (!result.ok || "inventory" in result || "removed" in result || "history" in result || "restored" in result ||
          "comments" in result || "comment" in result || "resolved" in result) return result;
      if ("revision" in result && action.op === "revision") {
        const { revision } = result;
        return { ok: true, revision, preview: await preview(who, { id: action.id, ...revision }, ctx) };
      }
      if (!("artifact" in result)) throw new Error("artifacts-sql: unexpected result");
      if (!result.artifact.owned && !result.artifact.operator) delete result.artifact.access;
      delete result.artifact.direct;
      delete result.artifact.uncounted;
      if (action.op === "get" && result.artifact.kind === "gallery") {
        const items = await itemsOf(who, projects, result.artifact, ctx);
        if (items) result.artifact.items = items;
      }
      return result;
    },
  };
  return { service, audience };
}
