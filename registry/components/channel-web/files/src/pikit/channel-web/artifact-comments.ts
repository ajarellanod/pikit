/** Only session-authenticated chat routes. Neither a public token nor a preview ticket grants access. */
import type { AppContext } from "@pikit/core";
import type { ArtifactAction, ArtifactInfo, ArtifactMention, ArtifactResult, Artifacts } from "@pikit/contracts";
import type { AccountUser } from "./accounts/types.ts";
import Type from "typebox";
import { API, bodyOf, checked, json, Refused, type UserRoute } from "./routes.ts";

const ROOT = `${API}/artifacts/:id/comments`;
const strict = { additionalProperties: false };
const coordinate = Type.Optional(Type.Number({ minimum: 0, maximum: 1 }));
const fraction = Type.Number({ minimum: 0, maximum: 1 });
// New design anchors are refused; stored ones are still returned.
const Anchor = Type.Union([Type.Object({
  kind: Type.Union([Type.Literal("gallery"), Type.Literal("document")]),
  target: Type.String({ minLength: 1, maxLength: 256 }),
  x: coordinate, y: coordinate,
  quote: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
}, strict), Type.Object({
  kind: Type.Literal("page"), target: Type.Literal("page"), x: fraction, y: fraction,
  w: Type.Optional(Type.Number({ exclusiveMinimum: 0, maximum: 16384 })), sy: Type.Optional(fraction),
}, strict)]);
const Create = Type.Object({
  version: Type.Integer({ minimum: 1, maximum: 2_147_483_647 }),
  text: Type.String({ minLength: 1, maxLength: 2000 }),
  anchor: Type.Optional(Anchor),
  threadId: Type.Optional(Type.String({ pattern: "^[A-Za-z0-9_-]{1,128}$" })),
  // Web principals from GET /chat/api/artifacts/:id/people; the provider keeps only those with access.
  mentions: Type.Optional(Type.Array(Type.String({ pattern: "^web:[A-Za-z0-9_-]{1,128}$" }), { maxItems: 10 })),
  // Markdown replacing the anchored document block; needs a document anchor on that block.
  suggestion: Type.Optional(Type.Object({
    target: Type.String({ pattern: "^[A-Za-z0-9_-]{1,64}$" }),
    markdown: Type.String({ minLength: 1, maxLength: 16 * 1024 }),
  }, strict)),
}, strict);
const Apply = Type.Object({ expected: Type.Integer({ minimum: 1, maximum: 2_147_483_646 }) }, strict);
const Resolve = Type.Object({ resolved: Type.Boolean() }, strict);

function commentIdOf(request: Request) {
  const id = new URL(request.url).pathname.split("/")[6] ?? "";
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new Refused(404, "not_found", "no such comment");
  return id;
}

/** Never an email address as a display name. */
export function displayName(user: Pick<AccountUser, "name">): string | undefined {
  const name = user.name.trim();
  return name && name.length <= 128 && !name.includes("@") && !/[\p{Cc}\p{Cs}]/u.test(name) ? name : undefined;
}

export function provideArtifactComments(user: UserRoute, { forUser, idOf, run, account, shown }: {
  forUser(userId: string): { service: Artifacts; who: string };
  idOf(request: Request): string;
  run(service: Artifacts, action: ArtifactAction, ctx: AppContext): Promise<Extract<ArtifactResult, { ok: true }>>;
  /** A verified, unbanned chat account by id. */
  account(id: string, ctx: AppContext): Promise<AccountUser | undefined>;
  shown(info: ArtifactInfo): unknown;
}) {
  user(`GET ${ROOT}`, async (request, ctx, me) => {
    const { service, who } = forUser(me.id);
    const result = await run(service, { op: "comments", id: idOf(request), who }, ctx);
    if (!("comments" in result)) throw new Error("artifacts: expected comments");
    return json(200, { comments: result.comments, canComment: result.canComment });
  });
  user(`POST ${ROOT}`, async (request, ctx, me) => {
    const { service, who } = forUser(me.id);
    const { version, text, threadId, anchor, mentions, suggestion } = checked(Create, await bodyOf(request, 64 * 1024));
    if (!text.trim() || (threadId && anchor) || (anchor && anchor.kind !== "page" && ((anchor.x === undefined) !== (anchor.y === undefined) || !anchor.target.trim() || anchor.quote?.trim() === ""))) {
      throw new Refused(400, "invalid_request", "invalid comment or anchor");
    }
    if (suggestion && (threadId || anchor?.kind !== "document" || anchor.target !== suggestion.target || !suggestion.markdown.trim())) {
      throw new Refused(400, "invalid_request", "a suggestion needs a document anchor on the same block");
    }
    // Do not use email addresses as fallback display names.
    const author = displayName(me) ?? "Collaborator";
    const id = idOf(request);
    // Names come from the accounts, never from the page; unknown accounts are dropped.
    const named: ArtifactMention[] = [];
    for (const principal of new Set(mentions ?? [])) {
      const found = await account(principal.slice(4), ctx);
      const name = found && displayName(found);
      if (found) named.push({ principal, ...(name && { name }) });
    }
    const result = await run(service, {
      op: "comment", id, who, author, version, text, ...(threadId && { threadId }), ...(anchor && { anchor }),
      ...(named.length && { mentions: named }), ...(suggestion && { suggestion }),
    }, ctx);
    if (!("comment" in result)) throw new Error("artifacts: expected a comment");
    // `mentioned`: the people kept, for a notification; the author is never among them.
    return json(201, { comment: result.comment, mentioned: result.mentioned ?? [] });
  });
  user(`POST ${ROOT}/:comment/apply`, async (request, ctx, me) => {
    const { service, who } = forUser(me.id);
    const { expected } = checked(Apply, await bodyOf(request, 1024));
    const result = await run(service, { op: "applySuggestion", id: idOf(request), who, commentId: commentIdOf(request), expected }, ctx);
    if (!("artifact" in result)) throw new Error("artifacts: expected a revision");
    return json(200, { artifact: shown(result.artifact), coalesced: result.coalesced === true });
  });
  user(`POST ${ROOT}/:comment/resolve`, async (request, ctx, me) => {
    const { service, who } = forUser(me.id);
    const { resolved } = checked(Resolve, await bodyOf(request, 1024));
    await run(service, { op: "resolveComment", id: idOf(request), who, commentId: commentIdOf(request), resolved }, ctx);
    return json(200, { ok: true });
  });
  user(`DELETE ${ROOT}/:comment`, async (request, ctx, me) => {
    const { service, who } = forUser(me.id);
    await run(service, { op: "deleteComment", id: idOf(request), who, commentId: commentIdOf(request) }, ctx);
    return json(200, { ok: true });
  });
}
