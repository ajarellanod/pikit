/** The session supplies the only identity. `artifacts.run` checks current project membership and
 * ownership; only the owner may translate addresses to web accounts or see the audience and link. */
import type { AppContext, Pikit } from "@pikit/core";
import type { ArtifactAction, ArtifactInfo, ArtifactResult, Artifacts } from "@pikit/contracts";
import Type from "typebox";
import type { Accounts } from "./accounts/types.ts";
import { displayName, provideArtifactComments } from "./artifact-comments.ts";
import { provideArtifactDownloads } from "./artifact-downloads.ts";
import { provideGuestRoutes } from "./artifact-guests.ts";
import { API, bodyOf, checked, json, pageOf, Refused, userRoutes } from "./routes.ts";

const ROOT = `${API}/artifacts`;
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

const Version = Type.Integer({ minimum: 1, maximum: 2_147_483_647 });
const RestoreBody = Type.Object({ version: Version, expected: Version }, { additionalProperties: false });

function versionOf(raw: string) {
  if (!/^[1-9][0-9]{0,9}$/.test(raw)) throw new Refused(400, "invalid_request", "invalid version");
  return checked(Version, Number(raw));
}

function revisionOf({ version, createdAt, title, kind, entry, author, restoredFrom }: Extract<ArtifactResult, { revision: unknown }>["revision"]) {
  return { version, createdAt, title, kind, entry, author, ...(restoredFrom !== undefined && { restoredFrom }) };
}
/** At most this many accounts are looked up for the mention picker. */
const MAX_PEOPLE = 50;

const KINDS = ["html", "gallery", "document"] as const;
const SORTS = ["updated", "created", "title"] as const;

/** Library filters: `q` (title substring), `kind`, `owner=me|shared`, `sort=updated|created|title`. */
function listQueryOf(request: Request) {
  const params = new URL(request.url).searchParams;
  const q = params.get("q")?.trim();
  const kind = params.get("kind");
  const owner = params.get("owner");
  const sort = params.get("sort");
  if ((q !== undefined && (q.length > 256 || /[\p{Cc}\p{Cs}]/u.test(q))) || (kind !== null && !(KINDS as readonly string[]).includes(kind)) ||
      (owner !== null && owner !== "me" && owner !== "shared") || (sort !== null && !(SORTS as readonly string[]).includes(sort))) {
    throw new Refused(400, "invalid_request", "q is at most 256 characters; kind html, gallery or document; owner me or shared; sort updated, created or title");
  }
  return {
    ...(q && { q }), ...(kind !== null && { kind: kind as (typeof KINDS)[number] }),
    ...(owner !== null && { owner: owner as "me" | "shared" }), ...(sort !== null && { sort: sort as (typeof SORTS)[number] }),
  };
}

function idOf(request: Request): string {
  const id = new URL(request.url).pathname.split("/")[4] ?? "";
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new Refused(404, "not_found", "no such artifact");
  return id;
}

async function run(service: Artifacts, action: ArtifactAction, ctx: AppContext) {
  const result = await service.run(action, ctx);
  if (result.ok) return result;
  switch (result.error) {
    case "invalid": throw new Refused(400, result.error, "invalid artifact request");
    case "not_found": throw new Refused(404, result.error, "no such artifact");
    case "forbidden": throw new Refused(403, result.error, "not allowed to change this artifact");
    case "conflict": throw new Refused(409, result.error, "the artifact changed; refresh it");
  }
}

async function get(service: Artifacts, who: string, id: string, ctx: AppContext): Promise<ArtifactInfo> {
  const result = await run(service, { op: "get", who, id }, ctx);
  if (!("artifact" in result)) throw new Error("artifacts: expected an artifact");
  return result.artifact;
}

/** Account search matches substrings of names too. Always verify the full email or id. */
async function account(accounts: Accounts, field: "email" | "id", value: string, ctx: AppContext) {
  const page = await accounts.list({ limit: 100, offset: 0, q: value.slice(0, 200) }, ctx);
  return page.items.find((user) => user.emailVerified && !user.banned && (field === "id" ? user.id : user.email.toLowerCase()) === value);
}

/** Only resolve readers for an owner's detail view. A list needs no accounts calls. */
async function emailsOf(info: ArtifactInfo, accounts: Accounts, ctx: AppContext) {
  const readerRoles: Record<string, NonNullable<ArtifactInfo["role"]>> = {};
  const emails = await Promise.all((info.access?.readers ?? []).map(async (reader) => {
    if (!reader.startsWith("web:")) return undefined;
    const email = (await account(accounts, "id", reader.slice(4), ctx))?.email.toLowerCase();
    const role = info.access?.readerRoles?.[reader];
    if (email && role) readerRoles[email] = role;
    return email;
  }));
  return { emails: emails.filter((email) => email !== undefined), ...(Object.keys(readerRoles).length && { readerRoles }) };
}

function shown(info: ArtifactInfo, readers?: Awaited<ReturnType<typeof emailsOf>>) {
  const { id, title, kind, version, updatedAt, owned, access, publication, items, excerpt, count, thumbnail } = info;
  // Gallery items come only with a detail read; they are inert data, paths within the revision.
  const item = {
    id, title, kind, version, updatedAt, owner: owned, ...(items && { items }),
    ...(excerpt !== undefined && { excerpt }), ...(count !== undefined && { count }), ...(thumbnail && { thumbnail }),
  };
  if (!owned) return { ...item, role: info.role };
  return {
    ...item,
    ...(readers === undefined ? { shared: access?.project !== undefined || (access?.readers?.length ?? 0) > 0 } : { ...readers, projectRole: access?.projectRole }),
    project: access?.project,
    ...(publication !== undefined && {
      publication: { url: `https://${publication.host}/a/p/${publication.token}/`, version: publication.version, expiresAt: publication.expiresAt },
    }),
  };
}

export function provideArtifactRoutes(pikit: Pikit, options: { accounts(): Accounts; artifacts(): Artifacts | undefined }): void {
  const user = userRoutes(pikit, options.accounts);
  provideGuestRoutes(pikit, user, options.artifacts, idOf);
  const forUser = (userId: string) => {
    const service = options.artifacts();
    if (service === undefined) throw new Refused(404, "not_found", "artifacts are not available here");
    return { service, who: `web:${userId}` };
  };

  user(`POST ${ROOT}`, async (request, ctx, me) => {
    const { service, who } = forUser(me.id);
    const { title, kind, source } = checked(Create, await bodyOf(request, EDIT_BODY));
    const result = await run(service, { op: "create", who, title, kind, source }, ctx);
    if (!("artifact" in result)) throw new Error("artifacts: expected a new artifact");
    return json(201, { artifact: shown(result.artifact) });
  });

  user(`GET ${ROOT}/:id/source`, async (request, ctx, me) => {
    const { service, who } = forUser(me.id);
    const result = await run(service, { op: "source", who, id: idOf(request) }, ctx);
    if (!("artifact" in result) || result.source === undefined) throw new Error("artifacts: expected a source");
    return json(200, { artifact: shown(result.artifact), source: result.source });
  });

  user(`POST ${ROOT}/:id/source`, async (request, ctx, me) => {
    const { service, who } = forUser(me.id);
    const { title, kind, source, expected } = checked(Update, await bodyOf(request, EDIT_BODY));
    const result = await run(service, { op: "update", who, id: idOf(request), expected, title, kind, source }, ctx);
    if (!("artifact" in result)) throw new Error("artifacts: expected a revision");
    // A coalesced autosave keeps the version number: the head's content changed in place.
    return json(200, { artifact: shown(result.artifact), coalesced: result.coalesced === true });
  });
  provideArtifactComments(user, {
    forUser, idOf, run, shown: (info) => shown(info),
    account: (userId, ctx) => account(options.accounts(), "id", userId, ctx),
  });

  // Who may be mentioned: any signed-in reader asks; emails only for the owner.
  user(`GET ${ROOT}/:id/people`, async (request, ctx, me) => {
    const { service, who } = forUser(me.id);
    const id = idOf(request);
    const info = await get(service, who, id, ctx);
    const result = await run(service, { op: "people", who, id }, ctx);
    if (!("people" in result)) throw new Error("artifacts: expected people");
    const found = await Promise.all(result.people.filter((principal) => principal !== who && principal.startsWith("web:")).slice(0, MAX_PEOPLE)
      .map(async (principal) => ({ principal, user: await account(options.accounts(), "id", principal.slice(4), ctx) })));
    const people = found.flatMap(({ principal, user }) => user ? [{
      id: principal, name: displayName(user) ?? "Collaborator", ...(info.owned && { email: user.email.toLowerCase() }),
    }] : []);
    return json(200, { people });
  });
  provideArtifactDownloads(user, { forUser, idOf });

  user(`GET ${ROOT}`, async (request, ctx, me) => {
    const { service, who } = forUser(me.id);
    const { limit } = pageOf(request);
    const raw = new URL(request.url).searchParams.get("offset") ?? "0";
    const offset = Number(raw);
    if (!/^[0-9]+$/.test(raw) || !Number.isSafeInteger(offset + limit)) throw new Refused(400, "invalid_request", "offset is a non-negative integer");
    const result = await run(service, { op: "list", who, limit, offset, ...listQueryOf(request) }, ctx);
    if (!("artifacts" in result)) throw new Error("artifacts: expected a list");
    // The service can filter stale project grants out of a full page.
    return json(200, { items: result.artifacts.map((item) => shown(item)), domains: service.domains, nextOffset: result.nextOffset });
  });

  user(`GET ${ROOT}/:id`, async (request, ctx, me) => {
    const { service, who } = forUser(me.id);
    const info = await get(service, who, idOf(request), ctx);
    const artifact = shown(info, info.owned ? await emailsOf(info, options.accounts(), ctx) : undefined);
    return json(200, { artifact, preview: await service.preview(who, info, ctx), domains: service.domains });
  });

  user(`GET ${ROOT}/:id/history`, async (request, ctx, me) => {
    const { service, who } = forUser(me.id);
    const { limit } = pageOf(request);
    const before = new URL(request.url).searchParams.get("before");
    const result = await run(service, { op: "history", who, id: idOf(request), limit, ...(before !== null && { before: versionOf(before) }) }, ctx);
    if (!("history" in result)) throw new Error("artifacts: expected history");
    return json(200, { items: result.history.map(revisionOf), nextBefore: result.nextBefore });
  });

  user(`GET ${ROOT}/:id/history/:version`, async (request, ctx, me) => {
    const { service, who } = forUser(me.id);
    const version = versionOf(new URL(request.url).pathname.split("/")[6] ?? "");
    const result = await run(service, { op: "revision", who, id: idOf(request), version }, ctx);
    if (!("revision" in result)) throw new Error("artifacts: expected revision");
    // Owner or operator only (the provider refuses others): the source, to show changes.
    return json(200, { revision: revisionOf(result.revision), preview: result.preview, ...(result.source !== undefined && { source: result.source }) });
  });

  user(`POST ${ROOT}/:id/restore`, async (request, ctx, me) => {
    const { service, who } = forUser(me.id);
    const { version, expected } = checked(RestoreBody, await bodyOf(request, BODY));
    const result = await run(service, { op: "restore", who, id: idOf(request), version, expected }, ctx);
    if (!("restored" in result)) throw new Error("artifacts: expected restore");
    return json(200, { ok: true, version: result.restored });
  });

  user(`POST ${ROOT}/:id/access`, async (request, ctx, me) => {
    const { service, who } = forUser(me.id);
    const id = idOf(request);
    const { emails, project, readerRoles, projectRole } = checked(AccessBody, await bodyOf(request, BODY * 2));
    if (project === undefined && emails === undefined) throw new Refused(400, "invalid_request", "give a project or email addresses");
    const addresses = new Set((emails ?? []).map((each) => each.trim().toLowerCase()));
    if ((projectRole !== undefined && project === undefined) || (readerRoles !== undefined &&
        (!addresses.size || Object.keys(readerRoles).some((email) => !addresses.has(email))))) {
      throw new Refused(400, "invalid_request", "assign roles only to the selected project or email addresses");
    }
    // Do not let a non-owner probe which addresses have accounts.
    if (!(await get(service, who, id, ctx)).owned) throw new Refused(403, "forbidden", "only the owner may change this artifact");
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

  user(`POST ${ROOT}/:id/publish`, async (request, ctx, me) => {
    const { service, who } = forUser(me.id);
    const { domain, version, expiresDays } = checked(PublishBody, await bodyOf(request, BODY));
    if (!service.domains.includes(domain)) throw new Refused(400, "invalid_request", "choose a configured publication domain");
    const expiresAt = expiresDays === undefined ? undefined : ctx.clock.now() + expiresDays * DAY;
    if (expiresAt !== undefined && !Number.isFinite(new Date(expiresAt).getTime())) throw new Refused(400, "invalid_request", "expiration is too far in the future");
    await run(service, { op: "publish", who, id: idOf(request), host: domain, version, ...(expiresAt !== undefined && { expiresAt }) }, ctx);
    return json(200, { ok: true });
  });

  for (const [suffix, op] of [["/publish", "unpublish"], ["", "remove"]] as const) {
    user(`DELETE ${ROOT}/:id${suffix}`, async (request, ctx, me) => {
      const { service, who } = forUser(me.id);
      await run(service, { op, who, id: idOf(request) }, ctx);
      return json(200, { ok: true });
    });
  }
}
