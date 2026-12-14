/** The session supplies the only identity. `artifacts.run` checks current project membership and
 * ownership; only the owner may translate addresses to web accounts or see the audience and link. */
import type { AppContext, Pikit } from "@pikit/core";
import type { ArtifactAction, ArtifactInfo, ArtifactResult, Artifacts } from "@pikit/contracts";
import Type from "typebox";
import type { Accounts } from "./accounts/types.ts";
import { API, bodyOf, checked, json, pageOf, Refused, userRoutes } from "./routes.ts";

const ROOT = `${API}/artifacts`;
const BODY = 32 * 1024;
const DAY = 86_400_000;
const AccessBody = Type.Object(
  {
    emails: Type.Optional(Type.Array(Type.String({ minLength: 3, maxLength: 254, pattern: "^\\s*[^\\s@]+@[^\\s@]+\\s*$" }), { maxItems: 64 })),
    project: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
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

function revisionOf({ version, createdAt, title, kind, entry, author }: Extract<ArtifactResult, { revision: unknown }>["revision"]) {
  return { version, createdAt, title, kind, entry, author };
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
async function emailsOf(info: ArtifactInfo, accounts: Accounts, ctx: AppContext): Promise<string[]> {
  const emails = await Promise.all((info.access?.readers ?? []).map(async (reader) => {
    if (!reader.startsWith("web:")) return undefined;
    return (await account(accounts, "id", reader.slice(4), ctx))?.email;
  }));
  return emails.filter((email) => email !== undefined);
}

function shown(info: ArtifactInfo, emails?: string[]) {
  const { id, title, kind, version, updatedAt, owned, access, publication } = info;
  const item = { id, title, kind, version, updatedAt, owner: owned };
  if (!owned) return item;
  return {
    ...item,
    ...(emails === undefined ? { shared: access?.project !== undefined || (access?.readers?.length ?? 0) > 0 } : { emails }),
    project: access?.project,
    ...(publication !== undefined && {
      publication: { url: `https://${publication.host}/a/p/${publication.token}/`, version: publication.version, expiresAt: publication.expiresAt },
    }),
  };
}

export function provideArtifactRoutes(pikit: Pikit, options: { accounts(): Accounts; artifacts(): Artifacts | undefined }): void {
  const user = userRoutes(pikit, options.accounts);
  const forUser = (userId: string) => {
    const service = options.artifacts();
    if (service === undefined) throw new Refused(404, "not_found", "artifacts are not available here");
    return { service, who: `web:${userId}` };
  };

  user(`GET ${ROOT}`, async (request, ctx, me) => {
    const { service, who } = forUser(me.id);
    const { limit } = pageOf(request);
    const raw = new URL(request.url).searchParams.get("offset") ?? "0";
    const offset = Number(raw);
    if (!/^[0-9]+$/.test(raw) || !Number.isSafeInteger(offset + limit)) throw new Refused(400, "invalid_request", "offset is a non-negative integer");
    const result = await run(service, { op: "list", who, limit, offset }, ctx);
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
    return json(200, { revision: revisionOf(result.revision), preview: result.preview });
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
    const { emails, project } = checked(AccessBody, await bodyOf(request, BODY));
    if (project === undefined && emails === undefined) throw new Refused(400, "invalid_request", "give a project or email addresses");
    if (project !== undefined && emails?.length) throw new Refused(400, "invalid_request", "choose a project or email addresses, not both");
    // Do not let a non-owner probe which addresses have accounts.
    if (!(await get(service, who, id, ctx)).owned) throw new Refused(403, "forbidden", "only the owner may change this artifact");
    const readers: string[] = [];
    for (const email of new Set((emails ?? []).map((each) => each.trim().toLowerCase()))) {
      const found = await account(options.accounts(), "email", email, ctx);
      if (found === undefined) throw new Refused(400, "invalid_request", "every address must belong to a verified chat user");
      readers.push(`web:${found.id}`);
    }
    const access = project !== undefined ? { project } : readers.length > 0 ? { readers } : {};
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
