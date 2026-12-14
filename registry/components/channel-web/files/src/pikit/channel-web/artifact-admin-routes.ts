/**
 * The operator's routes over every artifact (`/admin/api/artifacts…`), behind `admin.auth`: without one
 * installed every route is `404`, as if absent; without an operator `401`. A cookie session must also
 * send `ADMIN_CLIENT_HEADER` to change anything: the auth's session rules (`admin.auth`) refuse it
 * otherwise, as for every admin route.
 *
 * - The identity is always `dashboard:<operator id>`, from the verified operator, never from the
 *   request. The provider lets it do on any artifact what its owner can (read, edit, restore, share,
 *   publish, moderate comments) except remove it, and never lists a user's library: the operator
 *   browses the inventory instead (`GET /admin/api/artifacts`).
 * - The routes on one artifact are the chat's (`provideArtifactApi`), with the same JSON. `owner` stays
 *   actual ownership (`false` on another's artifact); the view says `operator: true` and who owns it
 *   (`ownerId`, `ownerName`, `ownerEmail`), and the project's `projectName`.
 * - No removal and no guest invitations here: an owner's, in the chat.
 */

import type { AppContext, Handle, Pikit } from "@pikit/core";
import type { AdminAuth, ArtifactInfo, ArtifactInventory, ArtifactInventoryFilter, Artifacts, Operator, ProjectStore } from "@pikit/contracts";
import type { AccountUser, Accounts } from "./accounts/types.ts";
import { displayName } from "./artifact-comments.ts";
import { type ArtifactRoute, KINDS, offsetPageOf, provideArtifactApi, run, serviceOf } from "./artifact-routes.ts";
import { answering, failure, json, Refused } from "./routes.ts";

export const ADMIN_ARTIFACTS = "/admin/api/artifacts";

const VISIBILITY = ["private", "shared", "public"] as const;
const TEXT_FILTERS = ["q", "owner", "assistant", "project"] as const;

export interface ArtifactAdminRouteOptions {
  auth: Handle<AdminAuth | undefined>;
  accounts(): Accounts;
  artifacts(): Artifacts | undefined;
  /** The project store, when installed: project names in the inventory and the detail. */
  projects(): ProjectStore | undefined;
}

/** What an operator's page shows of who owns an artifact and of its project, beside the item's own fields. */
export type ArtifactOwnerFields = { ownerId: string; ownerName?: string; ownerEmail?: string; projectName?: string };

/** `GET /admin/api/artifacts`'s filters, checked: `400` for any malformed one. Times are epoch milliseconds. */
export function inventoryFilterOf(request: Request): ArtifactInventoryFilter {
  const params = new URL(request.url).searchParams;
  const filter: ArtifactInventoryFilter = offsetPageOf(request);
  for (const name of TEXT_FILTERS) {
    const value = params.get(name)?.trim();
    if (value === undefined || value === "") continue;
    if (value.length > 256 || /[\p{Cc}\p{Cs}]/u.test(value)) throw new Refused(400, "invalid_request", `${name} is at most 256 characters`);
    filter[name] = value;
  }
  const kind = params.get("kind");
  if (kind !== null) {
    if (!(KINDS as readonly string[]).includes(kind)) throw new Refused(400, "invalid_request", "kind is html, gallery or document");
    filter.kind = kind as (typeof KINDS)[number];
  }
  const visibility = params.get("visibility");
  if (visibility !== null) {
    if (!(VISIBILITY as readonly string[]).includes(visibility)) throw new Refused(400, "invalid_request", "visibility is private, shared or public");
    filter.visibility = visibility as (typeof VISIBILITY)[number];
  }
  for (const name of ["from", "to"] as const) {
    const raw = params.get(name);
    if (raw === null) continue;
    if (!/^[0-9]{1,15}$/.test(raw)) throw new Refused(400, "invalid_request", `${name} is a time in epoch milliseconds`);
    filter[name] = Number(raw);
  }
  if (filter.from !== undefined && filter.to !== undefined && filter.from > filter.to) throw new Refused(400, "invalid_request", "from is at most to");
  return filter;
}

export function provideArtifactAdminRoutes(pikit: Pikit, options: ArtifactAdminRouteOptions): void {
  const admin = (key: string, handler: (request: Request, ctx: AppContext, operator: Operator) => Promise<Response>): void => {
    pikit.provideKeyed("http.route", key, answering(key, async (request, ctx) => {
      const auth = options.auth.get();
      if (auth === undefined) return failure(404, "not_found");
      const operator = await auth.verify(request, ctx);
      if (operator === undefined) return Response.json({ error: "unauthorized" }, { status: 401, headers: { "www-authenticate": 'Bearer realm="pikit"', "cache-control": "no-store" } });
      return handler(request, ctx, operator);
    }));
  };
  // The operator's comments carry their id as a name only when it is not an email address.
  const route: ArtifactRoute = (key, handler) => admin(key, (request, ctx, operator) =>
    handler(request, ctx, { service: serviceOf(options.artifacts), who: `dashboard:${operator.id}`, author: displayName({ name: operator.id }) ?? "Operator" }));

  /** An account by its exact id, whatever its state (an operator sees banned owners too); `undefined` when it cannot be read. */
  const userOf = async (id: string, ctx: AppContext): Promise<AccountUser | undefined> => {
    try {
      const page = await options.accounts().list({ limit: 100, offset: 0, q: id.slice(0, 200) }, ctx);
      return page.items.find((user) => user.id === id);
    } catch (error) {
      ctx.logger.warn("channel-web: an artifact owner's account could not be read; it is shown by its id", { error: error instanceof Error ? error.message : String(error) });
      return undefined;
    }
  };
  /** A project's name as the operator sees it; `undefined` without a store or such a project. */
  const projectNameOf = async (id: string, operator: string, ctx: AppContext): Promise<string | undefined> => {
    const store = options.projects();
    if (store === undefined) return undefined;
    try {
      const space = await store.locate(id, ctx);
      return space === undefined ? undefined : (await store.get(space, { kind: "operator", id: operator }, ctx))?.name;
    } catch (error) {
      ctx.logger.warn("channel-web: an artifact's project could not be read; it is shown by its id", { error: error instanceof Error ? error.message : String(error) });
      return undefined;
    }
  };
  /** Who owns each of `owners` (principals) and each project's name, each looked up once. */
  const namesOf = async (owners: readonly string[], projects: readonly string[], operator: string, ctx: AppContext) => {
    const users = new Map(await Promise.all([...new Set(owners)].filter((owner) => owner.startsWith("web:"))
      .map(async (owner) => [owner, await userOf(owner.slice(4), ctx)] as const)));
    const names = new Map(await Promise.all([...new Set(projects)].map(async (project) => [project, await projectNameOf(project, operator, ctx)] as const)));
    return (owner: string, project: string | undefined): Omit<ArtifactOwnerFields, "ownerId"> => {
      const user = users.get(owner);
      const name = user && displayName(user);
      const projectName = project === undefined ? undefined : names.get(project);
      return { ...(name && { ownerName: name }), ...(user && { ownerEmail: user.email.toLowerCase() }), ...(projectName !== undefined && { projectName }) };
    };
  };

  provideArtifactApi(route, ADMIN_ARTIFACTS, {
    accounts: options.accounts,
    async detail(info: ArtifactInfo, ctx: AppContext, { who }): Promise<Partial<ArtifactOwnerFields>> {
      if (info.ownedBy === undefined || !info.operator) return {};
      const project = info.access?.project;
      const named = await namesOf([info.ownedBy], project === undefined ? [] : [project], who.slice("dashboard:".length), ctx);
      return { ownerId: info.ownedBy, ...named(info.ownedBy, project) };
    },
  });

  admin(`GET ${ADMIN_ARTIFACTS}`, async (request, ctx, operator) => {
    const filter = inventoryFilterOf(request);
    const service = serviceOf(options.artifacts);
    const result = await run(service, { op: "inventory", who: `dashboard:${operator.id}`, filter }, ctx);
    if (!("inventory" in result)) throw new Error("artifacts: expected an inventory");
    const { items, nextOffset, total, stats } = result.inventory;
    const named = await namesOf(items.map((item) => item.owner), items.flatMap((item) => item.project ?? []), operator.id, ctx);
    return json<{ items: (ArtifactInventory["items"][number] & Omit<ArtifactOwnerFields, "ownerId">)[]; nextOffset?: number; total: number; stats: ArtifactInventory["stats"] }>(200, {
      items: items.map((item) => ({ ...item, ...named(item.owner, item.project) })),
      ...(nextOffset !== undefined && { nextOffset }), total, stats,
    });
  });
}
