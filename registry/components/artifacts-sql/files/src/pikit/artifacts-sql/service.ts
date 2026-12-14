import type { AppContext } from "@pikit/core";
import type { ArtifactAction, ArtifactGalleryItem, ArtifactInfo, ArtifactResult, Artifacts, BlobStore, JsonValue, Principals, ProjectStore } from "@pikit/contracts";
import { isDocumentV2, replaceBlock } from "./document.ts";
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
  try { data = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes)); } catch { return; }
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

/** Whether everyone who can see a conversation in `scope.project` can read `artifact`: its access (an
 * owner's or operator's view, or `{ access: { project } }` from the index's current project) names that
 * project, whose current members read it. No project (a personal or group chat): false. */
export function audienceCovers(artifact: Pick<ArtifactInfo, "access">, scope: { project?: string }): boolean {
  return scope.project !== undefined && artifact.access?.project === scope.project;
}

/** At most this many people are offered for mentions. */
export const MAX_PEOPLE = 50;
const web = (principal: unknown): principal is string => typeof principal === "string" && /^web:[A-Za-z0-9_-]{1,128}$/.test(principal);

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
  /** Current web members of `project`, as the caller may list them; none when they no longer may. */
  async function membersOf(who: string, project: string, ctx: AppContext): Promise<string[]> {
    const projects = deps.projects();
    const space = projects && await projects.locate(project, ctx);
    if (!projects || !space) return [];
    const caller = isOperator(who) ? { kind: "operator" as const, id: who.slice(10) } : { kind: "people" as const, principals: await identities(who, ctx) };
    const page = await projects.members(space, { limit: 100 }, caller, ctx).catch(() => undefined);
    return (page?.items ?? []).filter((m) => m.principal.channel === "web").map((m) => `web:${m.principal.id}`);
  }
  async function people(action: Extract<ArtifactAction, { op: "people" }>, projects: string[], ctx: AppContext): Promise<ArtifactResult> {
    const found = await ask({ op: "people", who: action.who, projects, id: action.id }, ctx);
    if (!found.ok) return found;
    if (!("owner" in found)) throw new Error("artifacts-sql: unexpected people");
    const candidates = [found.owner, ...found.readers, ...(found.project ? await membersOf(action.who, found.project, ctx) : [])];
    return { ok: true, people: [...new Set(candidates.filter(web))].slice(0, MAX_PEOPLE) };
  }
  /** One structured update of the current head; the store marks the suggestion in the same commit. */
  async function applySuggestion(action: Extract<ArtifactAction, { op: "applySuggestion" }>, projects: string[], ctx: AppContext): Promise<ArtifactResult> {
    const { who, id, commentId, expected } = action;
    if (typeof commentId !== "string" || !Number.isSafeInteger(expected) || expected < 1) return { ok: false, error: "invalid" };
    const found = await ask({ op: "suggestion", who, projects, id, commentId }, ctx);
    if (!found.ok) return found;
    if (!("suggestion" in found)) throw new Error("artifacts-sql: unexpected suggestion");
    if (found.suggestion.appliedVersion !== undefined) return { ok: false, error: "conflict" };
    const head = await ask({ op: "source", who, projects, id }, ctx);
    if (!head.ok) return head;
    if (!("artifact" in head)) throw new Error("artifacts-sql: unexpected source");
    if (head.artifact.version !== expected) return { ok: false, error: "conflict" };
    if (head.artifact.kind !== "document" || !isDocumentV2(head.source)) return { ok: false, error: "invalid" };
    // The block was removed since: the suggestion no longer applies to this head.
    if (!head.source.value.some((block) => block.id === found.suggestion.target)) return { ok: false, error: "conflict" };
    const source = replaceBlock(head.source, found.suggestion.target, found.suggestion.markdown);
    if (!source) return { ok: false, error: "invalid" };
    const update = { op: "update", who, id, expected, kind: "document", title: head.artifact.title, source: source as unknown as JsonValue } as const;
    const result = await saveStructured(update, projects, ask, deps.blob(), ctx, audience, commentId);
    return result as ArtifactResult;
  }
  async function list(action: Extract<ArtifactAction, { op: "list" }>, ctx: AppContext): Promise<ArtifactResult> {
    const { who } = action;
    const projects = deps.projects();
    const candidates: string[] = [];
    const checked = new Map<string, boolean>();
    if (action.project !== undefined) {
      // One project: membership in it alone, never the caller's whole project list.
      if (typeof action.project !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(action.project)) return { ok: false, error: "invalid" };
      const current = await member(who, action.project, ctx);
      checked.set(action.project, current);
      if (current) candidates.push(action.project);
    } else if (projects) {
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
      if ((!operator && (!who.startsWith("web:") || who.length === 4)) || "also" in action || "projects" in action || "operator" in action ||
          "members" in action || "apply" in action) return { ok: false, error: "invalid" };
      if ((action as { op: string }).op === "count") return { ok: false, error: "invalid" };
      if ((action.op === "inventory" && !operator) || (operator && (action.op === "remove" || action.op === "list"))) return { ok: false, error: "forbidden" };
      if (action.op === "list") return list(action, ctx);
      if (action.op === "publish" && !domains.includes(action.host)) return { ok: false, error: "invalid" };
      const projects = action.op === "get" || action.op === "source" || action.op === "update" || action.op === "people" ||
        action.op === "applySuggestion" || isCommentAction(action) ? await audience(who, action.id, ctx) : [];
      if (action.op === "access" && action.access?.project !== undefined) {
        if (!await member(who, action.access.project, ctx)) return { ok: false, error: "forbidden" };
        projects.push(action.access.project);
      }
      if (action.op === "create" && action.project !== undefined) {
        if (typeof action.project !== "string" || !action.project) return { ok: false, error: "invalid" };
        if (!await member(who, action.project, ctx)) return { ok: false, error: "forbidden" };
        projects.push(action.project);
      }
      if (action.op === "requestAccess") {
        // Only signed-in web people ask; operators already read everything.
        if (operator || typeof action.id !== "string") return { ok: false, error: "invalid" };
        return await ask({ op: "requestAccess", who, id: action.id, projects: await audience(who, action.id, ctx), ...(action.message !== undefined && { message: action.message }) }, ctx) as ArtifactResult;
      }
      if (action.op === "requests" || action.op === "decideRequest") return await ask({ ...action, projects: [] }, ctx) as ArtifactResult;
      if (action.op === "people") return people(action, projects, ctx);
      // Mentioned principals of a project artifact count only while they are members now.
      const members: string[] = [];
      if (action.op === "comment" && Array.isArray(action.mentions) && action.mentions.length <= 10) {
        const owning = await ask({ op: "project", id: action.id }, ctx);
        const project = owning.ok && "project" in owning ? owning.project : undefined;
        for (const principal of new Set(action.mentions.map((m) => m?.principal))) {
          if (project && web(principal) && principal !== who && await member(principal, project, ctx)) members.push(principal);
        }
      }
      const result = action.op === "create" || action.op === "update"
        ? await saveStructured(action, projects, ask, deps.blob(), ctx, audience)
        : action.op === "applySuggestion" ? await applySuggestion(action, projects, ctx)
        : await ask({ ...action, projects, ...(members.length && { members }) }, ctx);
      if (!result.ok || "inventory" in result || "removed" in result || "history" in result || "restored" in result ||
          "comments" in result || "comment" in result || "resolved" in result) return result;
      if ("revision" in result && action.op === "revision") {
        const { revision, source } = result;
        return { ok: true, revision, preview: await preview(who, { id: action.id, ...revision }, ctx), ...(source !== undefined && { source }) };
      }
      if (!("artifact" in result)) throw new Error("artifacts-sql: unexpected result");
      if (!result.artifact.owned && !result.artifact.operator) delete result.artifact.access;
      // Internal store fields (types.ts), never returned.
      const internal = result.artifact as { direct?: unknown; uncounted?: unknown };
      delete internal.direct;
      delete internal.uncounted;
      if (action.op === "get" && result.artifact.kind === "gallery") {
        const items = await itemsOf(who, projects, result.artifact, ctx);
        if (items) result.artifact.items = items;
      }
      return result;
    },
  };
  /** `[project]` when `who` is a current member, else `[]`: the `projects` of an upload's create with `project`. */
  const membership = async (who: string, project: string, ctx: AppContext): Promise<string[]> =>
    typeof project === "string" && project && await member(who, project, ctx) ? [project] : [];
  return { service, audience, membership };
}
