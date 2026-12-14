import type { AppContext } from "@pikit/core";
import type { ArtifactAction, ArtifactInfo, ArtifactResult, Artifacts, BlobStore, Principals, ProjectStore } from "@pikit/contracts";
import { saveStructured } from "./editor.ts";
import { isOperator, type Action, type Result } from "./types.ts";
import { encodePath, type Tickets } from "./tickets.ts";

import { isCommentAction } from "./comments.ts";

export type Ask = (action: Action, ctx: AppContext) => Promise<Result>;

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
        if (!checked.get(project)) continue;
        delete item.access;
      }
      artifacts.push(item);
    }
    const limit = action.limit ?? 50;
    return { ok: true, artifacts, ...(result.artifacts.length === limit && { nextOffset: (action.offset ?? 0) + limit }) };
  }
  async function preview(who: string, artifact: Pick<ArtifactInfo, "id" | "version" | "entry">, ctx: AppContext) {
    const ticket = await deps.tickets().seal({ who, id: artifact.id, version: artifact.version }, ctx.clock.now());
    return `https://${domains[0]}/a/v/${ticket}/${encodePath(artifact.entry)}`;
  }
  const service: Artifacts = {
    domains, preview,
    async run(action, ctx) {
      const { who } = action;
      const operator = isOperator(who);
      if ((!operator && (!who.startsWith("web:") || who.length === 4)) || "also" in action || "projects" in action || "operator" in action) return { ok: false, error: "invalid" };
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
      return result;
    },
  };
  return { service, audience };
}
