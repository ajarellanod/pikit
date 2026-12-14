/** No guest request touches accounts. Only the owner routes take a session, never a caller id from the page. */
import type { AppContext, Pikit } from "@pikit/core";
import { type Artifacts, CLIENT_ADDRESS_HEADER } from "@pikit/contracts";
import Type from "typebox";
import { CHAT_CLIENT_HEADER } from "./api.ts";
import { createRateLimiter } from "./rate.ts";
import { answering, API, bodyOf, checked, json, Refused, type UserRoute } from "./routes.ts";

const locator = Type.String({ pattern: "^[a-f0-9]{32}$" });
const Invite = Type.Object({ email: Type.String({ minLength: 3, maxLength: 254 }), version: Type.Integer({ minimum: 1 }) }, { additionalProperties: false });
const Revoke = Type.Object({ invitation: locator }, { additionalProperties: false });
const Redeem = Type.Object({ invitation: locator, code: Type.String({ minLength: 1, maxLength: 128 }) }, { additionalProperties: false });
const ownerPath = `${API}/artifacts/:id/guests`;
const redeem = `POST ${API}/artifact-guests/redeem`;
const unavailable = () => new Refused(503, "guest_unavailable", "Email invitations are unavailable.");

function sameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (request.headers.get(CHAT_CLIENT_HEADER) !== "1" || (origin !== null && origin !== new URL(request.url).origin)) {
    throw new Refused(400, "invalid_request", "use the chat page to make this request");
  }
}

export function provideGuestRoutes(pikit: Pikit, user: UserRoute, artifacts: () => Artifacts | undefined, idOf: (request: Request) => string) {
  async function run(action: Parameters<NonNullable<Artifacts["guests"]>>[0], ctx: AppContext) {
    const service = artifacts();
    if (!service?.guests) throw unavailable();
    // Do not pass a provider's exception (which might quote its input) to the request logger.
    const result = await service.guests(action, ctx).catch(() => { throw unavailable(); });
    if (result.ok) return result;
    switch (result.error) {
      case "rate_limited": throw new Refused(429, result.error, "too many invitations");
      case "conflict": throw new Refused(409, result.error, "the artifact changed; refresh it");
      case "invalid": throw new Refused(400, result.error, "enter one email address");
      case "unavailable": throw unavailable();
      case "not_found": throw new Refused(404, result.error, "invitation or artifact unavailable");
    }
  }
  user(`GET ${ownerPath}`, async (request, ctx, me) => {
    const result = await run({ op: "guests", who: `web:${me.id}`, id: idOf(request) }, ctx);
    if (!("guests" in result)) throw unavailable();
    return json(200, { available: result.available, guests: result.guests });
  });
  user(`POST ${ownerPath}`, async (request, ctx, me) => {
    sameOrigin(request);
    const { email, version } = checked(Invite, await bodyOf(request, 2048));
    await run({ op: "invite", who: `web:${me.id}`, id: idOf(request), version, email: email.trim() }, ctx);
    return json(200, { ok: true });
  });
  user(`DELETE ${ownerPath}`, async (request, ctx, me) => {
    sameOrigin(request);
    const { invitation } = checked(Revoke, await bodyOf(request, 2048));
    await run({ op: "revoke", who: `web:${me.id}`, id: idOf(request), invitation }, ctx);
    return json(200, { ok: true });
  });
  // The index actor enforces a persistent attempt limit per invitation, across IPs and restarts.
  const attempts = createRateLimiter(20);
  pikit.provideKeyed("http.route", redeem, answering(redeem, async (request, ctx) => {
    sameOrigin(request);
    if (attempts.take(request.headers.get(CLIENT_ADDRESS_HEADER) ?? "unknown", ctx.clock.now())) throw new Refused(429, "rate_limited", "too many attempts");
    const { invitation, code } = checked(Redeem, await bodyOf(request, 2048));
    const result = await run({ op: "redeem", invitation, code }, ctx);
    if (!("preview" in result)) throw unavailable();
    return json(200, { preview: result.preview, expiresAt: result.expiresAt });
  }));
}
