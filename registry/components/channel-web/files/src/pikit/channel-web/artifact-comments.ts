/** Only session-authenticated chat routes. Neither a public token nor a preview ticket grants access. */
import type { AppContext } from "@pikit/core";
import type { ArtifactAction, ArtifactResult, Artifacts } from "@pikit/contracts";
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
}, strict);
const Resolve = Type.Object({ resolved: Type.Boolean() }, strict);

function commentIdOf(request: Request) {
  const id = new URL(request.url).pathname.split("/")[6] ?? "";
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new Refused(404, "not_found", "no such comment");
  return id;
}

export function provideArtifactComments(user: UserRoute, { forUser, idOf, run }: {
  forUser(userId: string): { service: Artifacts; who: string };
  idOf(request: Request): string;
  run(service: Artifacts, action: ArtifactAction, ctx: AppContext): Promise<Extract<ArtifactResult, { ok: true }>>;
}) {
  user(`GET ${ROOT}`, async (request, ctx, me) => {
    const { service, who } = forUser(me.id);
    const result = await run(service, { op: "comments", id: idOf(request), who }, ctx);
    if (!("comments" in result)) throw new Error("artifacts: expected comments");
    return json(200, { comments: result.comments, canComment: result.canComment });
  });
  user(`POST ${ROOT}`, async (request, ctx, me) => {
    const { service, who } = forUser(me.id);
    const { version, text, threadId, anchor } = checked(Create, await bodyOf(request, 20 * 1024));
    if (!text.trim() || (threadId && anchor) || (anchor && anchor.kind !== "page" && ((anchor.x === undefined) !== (anchor.y === undefined) || !anchor.target.trim() || anchor.quote?.trim() === ""))) {
      throw new Refused(400, "invalid_request", "invalid comment or anchor");
    }
    // Do not use email addresses as fallback display names.
    const name = me.name.trim();
    const author = name && name.length <= 128 && !name.includes("@") ? name : "Collaborator";
    const result = await run(service, { op: "comment", id: idOf(request), who, author, version, text, ...(threadId && { threadId }), ...(anchor && { anchor }) }, ctx);
    if (!("comment" in result)) throw new Error("artifacts: expected a comment");
    return json(201, { comment: result.comment });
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
