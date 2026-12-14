/** The session supplies the only identity (`web:<id>`; the operator routes, artifact-admin-routes.ts,
 * `dashboard:<operator>`). `artifacts.run` checks current project membership and ownership; only a
 * manager (the owner, an operator) may translate addresses to web accounts or see the audience and link. */
import type { AppContext, Pikit } from "@pikit/core";
import type { ArtifactAction, ArtifactInfo, ArtifactResult, Artifacts } from "@pikit/contracts";
import Type from "typebox";
import type { Accounts } from "./accounts/types.ts";
import { displayName, provideArtifactComments } from "./artifact-comments.ts";
import { provideArtifactDownloads } from "./artifact-downloads.ts";
import { provideGuestRoutes } from "./artifact-guests.ts";
import { API, bodyOf, checked, json, pageOf, Refused, userRoutes } from "./routes.ts";

const ROOT = `${API}/artifacts`;

/** Who calls an artifact route: the service, the principal it acts as, and the display name its comments carry. */
export type ArtifactCaller = { service: Artifacts; who: string; author: string };
/** Registers an authenticated artifact route (a chat user's, an operator's): refusals are its answer. */
export type ArtifactRoute = (key: string, handler: (request: Request, ctx: AppContext, caller: ArtifactCaller) => Promise<Response>) => void;
const BODY = 32 * 1024;
const DAY = 86_400_000;
const Role = Type.Union([Type.Literal("viewer"), Type.Literal("commenter"), Type.Literal("editor")]);
const EDIT_BODY = 260 * 1024;
const Kind = Type.Literal("document");
const Editable = {
  kind: Kind,
  title: Type.String({ minLength: 1, maxLength: 256 }),
  // The provider validates every node of the format 2 value before storing anything.
  source: Type.Object({ kind: Kind }),
};
const Create = Type.Object(Editable, { additionalProperties: false });
const Update = Type.Object({ ...Editable, expected: Type.Integer({ minimum: 1, maximum: 2_147_483_646 }) }, { additionalProperties: false });
const AccessBody = Type.Object(
  {
    emails: Type.Optional(Type.Array(Type.String({ minLength: 3, maxLength: 254, pattern: "^\\s*[^\\s@]+@[^\\s@]+\\s*$" }), { maxItems: 64 })),
    readerRoles: Type.Optional(Type.Record(Type.String(), Role, { maxProperties: 64 })),
    project: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
    projectRole: Type.Optional(Role),
  },
  { additionalProperties: false },
);
const PublishBody = Type.Object(
  {
    domain: Type.String({ minLength: 1, maxLength: 253 }),
    version: Type.Integer({ minimum: 1, maximum: 2_147_483_647 }),
    expiresDays: Type.Optional(Type.Integer({ minimum: 1 })),
  },
  { additionalProperties: false },
);

const RequestBody = Type.Object({ message: Type.Optional(Type.String({ maxLength: 500 })) }, { additionalProperties: false });
const DecideBody = Type.Object({ approve: Type.Boolean(), role: Type.Optional(Role) }, { additionalProperties: false });

const Version = Type.Integer({ minimum: 1, maximum: 2_147_483_647 });
const RestoreBody = Type.Object({ version: Version, expected: Version }, { additionalProperties: false });

function versionOf(raw: string) {
  if (!/^[1-9][0-9]{0,9}$/.test(raw)) throw new Refused(400, "invalid_request", "invalid version");
  return checked(Version, Number(raw));
}

/** A revision's author as a page shows it: the principal, a display name (never an email address) and whether it is the caller's. */
export type ArtifactAuthor = { id: string; name: string; mine: boolean };
type Revision = Extract<ArtifactResult, { revision: unknown }>["revision"];

function revisionOf({ version, createdAt, title, kind, entry, author, restoredFrom }: Revision, authorOf: (principal: string) => ArtifactAuthor) {
  return { version, createdAt, title, kind, entry, ...(author !== undefined && { author: authorOf(author) }), ...(restoredFrom !== undefined && { restoredFrom }) };
}
/** At most this many accounts are looked up for the mention picker. */
const MAX_PEOPLE = 50;
/** The share dialog's search: at least this many characters, at most this many people, from one accounts page this long. */
const SEARCH_MIN = 2;
const SEARCH_MAX = 8;
const SEARCH_PAGE = 50;

export const KINDS = ["html", "gallery", "document"] as const;
const SORTS = ["updated", "created", "title"] as const;

/** Library filters: `q` (title substring), `kind`, `owner=me|shared`, `sort=updated|created|title`, `project`
 * (only those shared with that project; the service checks membership). */
function listQueryOf(request: Request) {
  const params = new URL(request.url).searchParams;
  const q = params.get("q")?.trim();
  const kind = params.get("kind");
  const owner = params.get("owner");
  const sort = params.get("sort");
  const project = params.get("project");
  if (project !== null && !/^[A-Za-z0-9_-]{1,128}$/.test(project)) throw new Refused(400, "invalid_request", "project is a project id");
  if ((q !== undefined && (q.length > 256 || /[\p{Cc}\p{Cs}]/u.test(q))) || (kind !== null && !(KINDS as readonly string[]).includes(kind)) ||
      (owner !== null && owner !== "me" && owner !== "shared") || (sort !== null && !(SORTS as readonly string[]).includes(sort))) {
    throw new Refused(400, "invalid_request", "q is at most 256 characters; kind html, gallery or document; owner me or shared; sort updated, created or title");
  }
  return {
    ...(q && { q }), ...(kind !== null && { kind: kind as (typeof KINDS)[number] }),
    ...(owner !== null && { owner: owner as "me" | "shared" }), ...(sort !== null && { sort: sort as (typeof SORTS)[number] }),
    ...(project !== null && { project }),
  };
}

/** The `:id` of `/chat/api/artifacts/:id` and `/admin/api/artifacts/:id` (segment 4 of both). */
export function idOf(request: Request): string {
  const id = new URL(request.url).pathname.split("/")[4] ?? "";
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new Refused(404, "not_found", "no such artifact");
  return id;
}

export async function run(service: Artifacts, action: ArtifactAction, ctx: AppContext) {
  const result = await service.run(action, ctx);
  if (result.ok) return result;
  switch (result.error) {
    case "invalid": throw new Refused(400, result.error, "invalid artifact request");
    case "not_found": throw new Refused(404, result.error, "no such artifact");
    case "forbidden": throw new Refused(403, result.error, "not allowed to change this artifact");
    case "conflict": throw new Refused(409, result.error, "the artifact changed; refresh it");
  }
}

export async function get(service: Artifacts, who: string, id: string, ctx: AppContext): Promise<ArtifactInfo> {
  const result = await run(service, { op: "get", who, id }, ctx);
  if (!("artifact" in result)) throw new Error("artifacts: expected an artifact");
  return result.artifact;
}

/** Account search matches substrings of names too. Always verify the full email or id. */
async function account(accounts: Accounts, field: "email" | "id", value: string, ctx: AppContext) {
  const page = await accounts.list({ limit: 100, offset: 0, q: value.slice(0, 200) }, ctx);
  return page.items.find((user) => user.emailVerified && !user.banned && (field === "id" ? user.id : user.email.toLowerCase()) === value);
}

/**
 * Display names for `principals` (a page of revisions), each looked up once: `web:<id>` from the
 * accounts (a verified, unbanned one's name, never an email address; else "Collaborator"),
 * `dashboard:<operator>` "Operator". `mine`: the caller's own.
 */
async function authorsOf(principals: readonly string[], who: string, accounts: Accounts, ctx: AppContext): Promise<(principal: string) => ArtifactAuthor> {
  const nameOf = async (principal: string): Promise<string> => {
    if (principal.startsWith("dashboard:")) return "Operator";
    if (!principal.startsWith("web:")) return "Collaborator";
    try {
      const user = await account(accounts, "id", principal.slice(4), ctx);
      return (user && displayName(user)) ?? "Collaborator";
    } catch (error) {
      ctx.logger.warn("channel-web: a revision author's account could not be read", { error: error instanceof Error ? error.message : String(error) });
      return "Collaborator";
    }
  };
  const names = new Map(await Promise.all([...new Set(principals)].map(async (principal) => [principal, await nameOf(principal)] as const)));
  return (principal) => ({ id: principal, name: names.get(principal) ?? "Collaborator", mine: principal === who });
}

/** Only resolve readers for an owner's detail view. A list needs no accounts calls. `emails` and
 * `readerRoles` (keyed by address) are what `POST /:id/access` takes; `people` adds names and roles. */
async function emailsOf(info: ArtifactInfo, accounts: Accounts, ctx: AppContext) {
  const readerRoles: Record<string, NonNullable<ArtifactInfo["role"]>> = {};
  const found = await Promise.all((info.access?.readers ?? []).map(async (reader) => {
    if (!reader.startsWith("web:")) return [];
    const user = await account(accounts, "id", reader.slice(4), ctx);
    if (user === undefined) return [];
    const email = user.email.toLowerCase();
    const role = info.access?.readerRoles?.[reader];
    if (role) readerRoles[email] = role;
    return [{ id: reader, email, name: displayName(user) ?? "Collaborator", role: role ?? "viewer" }];
  }));
  const people = found.flat();
  return { emails: people.map((person) => person.email), people, ...(Object.keys(readerRoles).length && { readerRoles }) };
}

/** The owner, or an operator (`dashboard:<id>`): sees the audience and the public link, and may change them. */
const manages = (info: ArtifactInfo): boolean => info.owned || info.operator === true;

/** What a page sees of `info`. `owner` is actual ownership; an operator's view says `operator: true`. */
export function shown(info: ArtifactInfo, readers?: Awaited<ReturnType<typeof emailsOf>>) {
  const { id, title, kind, version, updatedAt, owned, access, publication, items, excerpt, count, thumbnail, assistant } = info;
  // Gallery items come only with a detail read; they are inert data, paths within the revision.
  const item = {
    id, title, kind, version, updatedAt, owner: owned, ...(items && { items }),
    ...(excerpt !== undefined && { excerpt }), ...(count !== undefined && { count }), ...(thumbnail && { thumbnail }),
    ...(assistant !== undefined && { assistant }),
  };
  if (!manages(info)) return { ...item, role: info.role };
  return {
    ...item, ...(info.operator && { operator: true }),
    ...(readers === undefined ? { shared: access?.project !== undefined || (access?.readers?.length ?? 0) > 0 } : { ...readers, projectRole: access?.projectRole }),
    project: access?.project,
    ...(publication !== undefined && {
      publication: { url: `https://${publication.host}/a/p/${publication.token}/`, version: publication.version, expiresAt: publication.expiresAt },
    }),
  };
}

/** Which artifacts may be listed is the caller's own business (a library, an inventory): `provideArtifactApi` serves one artifact. */
export interface ArtifactApiOptions {
  accounts(): Accounts;
  /** More fields of a detail read (an operator's: who owns it, the project's name). */
  detail?(info: ArtifactInfo, ctx: AppContext, caller: ArtifactCaller): Promise<Record<string, unknown>>;
  /** A detail read that finds nothing (unknown or unreadable, the same) says `canRequest: true`: the
   * caller may ask for access (`POST <root>/:id/request-access`, the chat's). */
  canRequest?: boolean;
}

/** The `:requestId` of `<root>/:id/requests/:requestId` (segment 6). */
function requestIdOf(request: Request): string {
  const id = new URL(request.url).pathname.split("/")[6] ?? "";
  if (!/^[0-9a-f]{48}$/.test(id)) throw new Refused(404, "not_found", "no such request");
  return id;
}

/**
 * The routes on one artifact under `root` (`/chat/api/artifacts`, `/admin/api/artifacts`), the same
 * JSON for a chat user and an operator: create, detail, source, comments, people, downloads, history,
 * restore, access and publication. Never a list or a removal: each caller adds its own.
 */
export function provideArtifactApi(route: ArtifactRoute, root: string, options: ArtifactApiOptions): void {
  route(`POST ${root}`, async (request, ctx, { service, who }) => {
    const { title, kind, source } = checked(Create, await bodyOf(request, EDIT_BODY));
    const result = await run(service, { op: "create", who, title, kind, source }, ctx);
    if (!("artifact" in result)) throw new Error("artifacts: expected a new artifact");
    return json(201, { artifact: shown(result.artifact) });
  });

  route(`GET ${root}/:id/source`, async (request, ctx, { service, who }) => {
    const result = await run(service, { op: "source", who, id: idOf(request) }, ctx);
    if (!("artifact" in result) || result.source === undefined) throw new Error("artifacts: expected a source");
    return json(200, { artifact: shown(result.artifact), source: result.source });
  });

  route(`POST ${root}/:id/source`, async (request, ctx, { service, who }) => {
    const { title, kind, source, expected } = checked(Update, await bodyOf(request, EDIT_BODY));
    const result = await run(service, { op: "update", who, id: idOf(request), expected, title, kind, source }, ctx);
    if (!("artifact" in result)) throw new Error("artifacts: expected a revision");
    // A coalesced autosave keeps the version number: the head's content changed in place.
    return json(200, { artifact: shown(result.artifact), coalesced: result.coalesced === true });
  });
  provideArtifactComments(route, root, {
    idOf, run, shown: (info) => shown(info),
    account: (userId, ctx) => account(options.accounts(), "id", userId, ctx),
  });

  // Who may be mentioned: any signed-in reader asks; emails only for a manager.
  route(`GET ${root}/:id/people`, async (request, ctx, { service, who }) => {
    const id = idOf(request);
    const info = await get(service, who, id, ctx);
    const result = await run(service, { op: "people", who, id }, ctx);
    if (!("people" in result)) throw new Error("artifacts: expected people");
    const found = await Promise.all(result.people.filter((principal) => principal !== who && principal.startsWith("web:")).slice(0, MAX_PEOPLE)
      .map(async (principal) => ({ principal, user: await account(options.accounts(), "id", principal.slice(4), ctx) })));
    const people = found.flatMap(({ principal, user }) => user ? [{
      id: principal, name: displayName(user) ?? "Collaborator", ...(manages(info) && { email: user.email.toLowerCase() }),
    }] : []);
    return json(200, { people });
  });

  // Whom the owner (an operator) may add: verified, unbanned accounts whose name or email holds `q`.
  // One bounded accounts page per call, and none before the caller is known to manage the artifact.
  route(`GET ${root}/:id/people/search`, async (request, ctx, { service, who }) => {
    const q = (new URL(request.url).searchParams.get("q") ?? "").trim().toLowerCase();
    if (q.length < SEARCH_MIN || q.length > 200 || /[\p{Cc}\p{Cs}]/u.test(q)) {
      throw new Refused(400, "invalid_request", `q is ${SEARCH_MIN} to 200 characters`);
    }
    const info = await get(service, who, idOf(request), ctx);
    if (!manages(info)) throw new Refused(403, "forbidden", "only the owner may share this artifact");
    const page = await options.accounts().list({ limit: SEARCH_PAGE, offset: 0, q }, ctx);
    const people = page.items
      .filter((user) => user.emailVerified && !user.banned && `web:${user.id}` !== who && `web:${user.id}` !== info.ownedBy &&
        (user.name.toLowerCase().includes(q) || user.email.toLowerCase().includes(q)))
      .slice(0, SEARCH_MAX)
      .map((user) => ({ id: `web:${user.id}`, name: displayName(user) ?? "Collaborator", email: user.email.toLowerCase() }));
    return json(200, { people });
  });
  provideArtifactDownloads(route, root, { idOf });

  route(`GET ${root}/:id`, async (request, ctx, caller) => {
    const { service, who } = caller;
    let info: ArtifactInfo;
    try {
      info = await get(service, who, idOf(request), ctx);
    } catch (error) {
      // The same body for an unknown id and an unreadable one.
      if (options.canRequest && error instanceof Refused && error.status === 404) return json(404, { error: "not_found", message: error.message, canRequest: true });
      throw error;
    }
    const managed = manages(info);
    const artifact = {
      ...shown(info, managed ? await emailsOf(info, options.accounts(), ctx) : undefined),
      ...(managed && { pendingRequests: info.pendingRequests ?? 0 }), ...(await options.detail?.(info, ctx, caller)),
    };
    return json(200, { artifact, preview: await service.preview(who, info, ctx), domains: service.domains });
  });

  // Owner or operator (the provider refuses others): pending access requests with the requesters' names and emails.
  route(`GET ${root}/:id/requests`, async (request, ctx, { service, who }) => {
    const result = await run(service, { op: "requests", who, id: idOf(request) }, ctx);
    if (!("requests" in result)) throw new Error("artifacts: expected requests");
    const requests = await Promise.all(result.requests.map(async ({ id, principal, message, createdAt }) => {
      const user = principal.startsWith("web:") ? await account(options.accounts(), "id", principal.slice(4), ctx).catch(() => undefined) : undefined;
      const name = user && displayName(user);
      return { id, principal, name: name ?? "Collaborator", ...(user && { email: user.email.toLowerCase() }), ...(message !== undefined && { message }), createdAt };
    }));
    return json(200, { requests });
  });

  route(`POST ${root}/:id/requests/:request`, async (request, ctx, { service, who }) => {
    const { approve, role } = checked(DecideBody, await bodyOf(request, 1024));
    if (role !== undefined && !approve) throw new Refused(400, "invalid_request", "a role only with an approval");
    const result = await run(service, { op: "decideRequest", who, id: idOf(request), requestId: requestIdOf(request), approve, ...(role && { role }) }, ctx);
    if (!("decided" in result)) throw new Error("artifacts: expected a decision");
    return json(200, { ok: true, decided: result.decided });
  });

  route(`GET ${root}/:id/history`, async (request, ctx, { service, who }) => {
    const { limit } = pageOf(request);
    const before = new URL(request.url).searchParams.get("before");
    const result = await run(service, { op: "history", who, id: idOf(request), limit, ...(before !== null && { before: versionOf(before) }) }, ctx);
    if (!("history" in result)) throw new Error("artifacts: expected history");
    const authorOf = await authorsOf(result.history.flatMap((each) => each.author ?? []), who, options.accounts(), ctx);
    return json(200, { items: result.history.map((each) => revisionOf(each, authorOf)), nextBefore: result.nextBefore });
  });

  route(`GET ${root}/:id/history/:version`, async (request, ctx, { service, who }) => {
    const version = versionOf(new URL(request.url).pathname.split("/")[6] ?? "");
    const result = await run(service, { op: "revision", who, id: idOf(request), version }, ctx);
    if (!("revision" in result)) throw new Error("artifacts: expected revision");
    // Owner or operator only (the provider refuses others): the source, to show changes.
    const authorOf = await authorsOf(result.revision.author === undefined ? [] : [result.revision.author], who, options.accounts(), ctx);
    return json(200, { revision: revisionOf(result.revision, authorOf), preview: result.preview, ...(result.source !== undefined && { source: result.source }) });
  });

  route(`POST ${root}/:id/restore`, async (request, ctx, { service, who }) => {
    const { version, expected } = checked(RestoreBody, await bodyOf(request, BODY));
    const result = await run(service, { op: "restore", who, id: idOf(request), version, expected }, ctx);
    if (!("restored" in result)) throw new Error("artifacts: expected restore");
    return json(200, { ok: true, version: result.restored });
  });

  route(`POST ${root}/:id/access`, async (request, ctx, { service, who }) => {
    const id = idOf(request);
    const { emails, project, readerRoles, projectRole } = checked(AccessBody, await bodyOf(request, BODY * 2));
    if (project === undefined && emails === undefined) throw new Refused(400, "invalid_request", "give a project or email addresses");
    const addresses = new Set((emails ?? []).map((each) => each.trim().toLowerCase()));
    if ((projectRole !== undefined && project === undefined) || (readerRoles !== undefined &&
        (!addresses.size || Object.keys(readerRoles).some((email) => !addresses.has(email))))) {
      throw new Refused(400, "invalid_request", "assign roles only to the selected project or email addresses");
    }
    // Do not let a non-owner probe which addresses have accounts.
    if (!manages(await get(service, who, id, ctx))) throw new Refused(403, "forbidden", "only the owner may change this artifact");
    const readers: string[] = [];
    const roles: Record<string, NonNullable<ArtifactInfo["role"]>> = {};
    for (const email of addresses) {
      const found = await account(options.accounts(), "email", email, ctx);
      if (found === undefined) throw new Refused(400, "invalid_request", "every address must belong to a verified chat user");
      const reader = `web:${found.id}`;
      readers.push(reader);
      if (readerRoles?.[email]) roles[reader] = readerRoles[email];
    }
    // People and a project may share an artifact together; each keeps its own role.
    const access = {
      ...(project !== undefined && { project, ...(projectRole && { projectRole }) }),
      ...(readers.length > 0 && { readers, ...(readerRoles && { readerRoles: roles }) }),
    };
    await run(service, { op: "access", who, id, access }, ctx);
    return json(200, { ok: true });
  });

  route(`POST ${root}/:id/publish`, async (request, ctx, { service, who }) => {
    const { domain, version, expiresDays } = checked(PublishBody, await bodyOf(request, BODY));
    if (!service.domains.includes(domain)) throw new Refused(400, "invalid_request", "choose a configured publication domain");
    const expiresAt = expiresDays === undefined ? undefined : ctx.clock.now() + expiresDays * DAY;
    if (expiresAt !== undefined && !Number.isFinite(new Date(expiresAt).getTime())) throw new Refused(400, "invalid_request", "expiration is too far in the future");
    await run(service, { op: "publish", who, id: idOf(request), host: domain, version, ...(expiresAt !== undefined && { expiresAt }) }, ctx);
    return json(200, { ok: true });
  });

  route(`DELETE ${root}/:id/publish`, async (request, ctx, { service, who }) => {
    await run(service, { op: "unpublish", who, id: idOf(request) }, ctx);
    return json(200, { ok: true });
  });
}

/** `?limit&offset`, checked: a page of a library or an inventory. */
export function offsetPageOf(request: Request): { limit: number; offset: number } {
  const { limit } = pageOf(request);
  const raw = new URL(request.url).searchParams.get("offset") ?? "0";
  const offset = Number(raw);
  if (!/^[0-9]+$/.test(raw) || !Number.isSafeInteger(offset + limit)) throw new Refused(400, "invalid_request", "offset is a non-negative integer");
  return { limit, offset };
}

/** The service, or `404` when no `artifacts` provider is installed. */
export function serviceOf(artifacts: () => Artifacts | undefined): Artifacts {
  const service = artifacts();
  if (service === undefined) throw new Refused(404, "not_found", "artifacts are not available here");
  return service;
}

/** A stored access request, for telling the owner (never the requester): `requester` and `name` are who asked. */
export type ArtifactAccessNotice = { id: string; title: string; owner: string; requester: string; name: string; message?: string };

export function provideArtifactRoutes(pikit: Pikit, options: {
  accounts(): Accounts; artifacts(): Artifacts | undefined;
  /** Tell `owner` someone asked for access. Called only for a stored request; its failures are logged. */
  onAccessRequest?(notice: ArtifactAccessNotice, ctx: AppContext): Promise<void>;
}): void {
  const user = userRoutes(pikit, options.accounts);
  provideGuestRoutes(pikit, user, options.artifacts, idOf);
  // Do not use email addresses as fallback display names.
  const route: ArtifactRoute = (key, handler) => user(key, (request, ctx, me) =>
    handler(request, ctx, { service: serviceOf(options.artifacts), who: `web:${me.id}`, author: displayName(me) ?? "Collaborator" }));
  provideArtifactApi(route, ROOT, { accounts: options.accounts, canRequest: true });

  // Always `202 { ok: true }` for a well-formed request: never whether the artifact exists, is readable or was asked for already.
  route(`POST ${ROOT}/:id/request-access`, async (request, ctx, { service, who, author }) => {
    const { message: raw } = checked(RequestBody, await bodyOf(request, 4096));
    const message = raw?.trim();
    if (message && /[\p{Cs}]|[^\P{Cc}\n\t]/u.test(message)) throw new Refused(400, "invalid_request", "/message: plain text only");
    const id = new URL(request.url).pathname.split("/")[4] ?? "";
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) return json(202, { ok: true });
    const result = await run(service, { op: "requestAccess", who, id, ...(message && { message }) }, ctx);
    if ("notify" in result && result.notify && options.onAccessRequest) {
      await options.onAccessRequest({ id, title: result.notify.title, owner: result.notify.owner, requester: who, name: author, ...(message && { message }) }, ctx)
        .catch((error: unknown) => ctx.logger.warn("channel-web: an access request's owner could not be told", { error: error instanceof Error ? error.message : String(error) }));
    }
    return json(202, { ok: true });
  });

  route(`GET ${ROOT}`, async (request, ctx, { service, who }) => {
    const { limit, offset } = offsetPageOf(request);
    const result = await run(service, { op: "list", who, limit, offset, ...listQueryOf(request) }, ctx);
    if (!("artifacts" in result)) throw new Error("artifacts: expected a list");
    // The service can filter stale project grants out of a full page.
    return json(200, { items: result.artifacts.map((item) => shown(item)), domains: service.domains, nextOffset: result.nextOffset });
  });

  // Only the owner removes; an operator never does (the provider refuses), so only the chat has this route.
  route(`DELETE ${ROOT}/:id`, async (request, ctx, { service, who }) => {
    await run(service, { op: "remove", who, id: idOf(request) }, ctx);
    return json(200, { ok: true });
  });
}
