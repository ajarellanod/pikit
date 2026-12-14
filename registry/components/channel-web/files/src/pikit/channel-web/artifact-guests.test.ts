import { expect, spyOn, test } from "bun:test";
import { defineComponent } from "@pikit/core";
import type { Artifacts } from "@pikit/contracts";
import { CHAT_CLIENT_HEADER } from "./api.ts";
import { provideArtifactRoutes } from "./artifact-routes.ts";
import { FakeAccounts, serve } from "./runtime.test-support.ts";

const owner = "/chat/api/artifacts/draft/guests";
const redeem = "/chat/api/artifact-guests/redeem";
const invitation = "b".repeat(32);
const code = "private-code";
const client = { [CHAT_CLIENT_HEADER]: "1", origin: "http://pikit.test" };
const session = { ...client, ...FakeAccounts.session("alice") };

test("guest management needs session and CSRF; redemption has neither account lookup nor cookies", async () => {
  const accounts = new FakeAccounts();
  accounts.add("alice");
  const user = spyOn(accounts, "user");
  const calls: unknown[] = [];
  const service: Artifacts = {
    domains: [], run: async () => ({ ok: false, error: "not_found" }), preview: async () => "",
    async guests(action) {
      calls.push(action);
      if (action.op === "guests") return { ok: true, available: false, guests: [] };
      if (action.op === "redeem") {
        if (action.code !== code) throw new Error(action.code);
        return { ok: true, preview: "https://preview.test/a/v/private", expiresAt: 1234 };
      }
      return { ok: true, changed: true };
    },
  };
  const app = await serve([defineComponent({ name: "guest-test", setup(pikit) {
    provideArtifactRoutes(pikit, { accounts: () => accounts, artifacts: () => service });
  } })]);
  const send = (path: string, headers: Record<string, string>, body: unknown, method = "POST") => app.fetch(path, { method, headers, body: JSON.stringify(body) });
  try {
    const invite = { email: "external@example.org", version: 1 };
    expect((await app.fetch(owner)).status).toBe(401);
    for (const method of ["POST", "DELETE"]) {
      expect((await send(owner, client, {}, method)).status).toBe(401);
      expect((await send(owner, FakeAccounts.session("alice"), {}, method)).status).toBe(400);
      expect((await send(owner, { ...session, origin: "https://evil.test" }, {}, method)).status).toBe(400);
    }
    expect((await send(owner, session, { ...invite, who: "web:other" })).status).toBe(400);
    expect(calls).toEqual([]);
    expect(await (await app.fetch(owner, { headers: session })).json()).toEqual({ available: false, guests: [] });
    expect((await send(owner, session, invite)).status).toBe(200);
    expect((await send(owner, session, { invitation }, "DELETE")).status).toBe(200);
    expect(calls).toEqual([
      { op: "guests", id: "draft", who: "web:alice" },
      { op: "invite", id: "draft", who: "web:alice", ...invite },
      { op: "revoke", id: "draft", who: "web:alice", invitation },
    ]);
    user.mockClear();
    const body = { invitation, code };
    expect((await send(redeem, {}, body)).status).toBe(400);
    expect((await send(redeem, { ...client, origin: "null" }, body)).status).toBe(400);
    expect((await send(redeem, client, { ...body, id: "other" })).status).toBe(400);
    const opened = await send(redeem, client, body);
    expect(await opened.json()).toEqual({ preview: "https://preview.test/a/v/private", expiresAt: 1234 });
    expect(opened.headers.get("cache-control")).toBe("no-store");
    expect(opened.headers.has("set-cookie")).toBe(false);
    expect(user).not.toHaveBeenCalled();
    const refused = await send(redeem, client, { invitation, code: "never-log-this" });
    expect(refused.status).toBe(503);
    expect(await refused.text()).not.toContain("never-log-this");
    expect(JSON.stringify(app.logged)).not.toContain("never-log-this");
    expect((await send(owner, client, body)).status).toBe(401);
    for (let i = 0; i < 18; i++) await send(redeem, client, body);
    expect((await send(redeem, client, body)).status).toBe(429);
  } finally { await app.app.stop(); }
});
