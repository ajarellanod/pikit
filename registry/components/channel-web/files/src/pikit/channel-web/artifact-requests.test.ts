import { afterEach, expect, test } from "bun:test";
import { defineComponent } from "@pikit/core";
import type { ArtifactAction, ArtifactInfo, ArtifactResult, Artifacts } from "@pikit/contracts";
import { CHAT_CLIENT_HEADER } from "./api.ts";
import { provideArtifactRoutes } from "./artifact-routes.ts";
import { testDirectory } from "./directory.test-support.ts";
import { FakeAccounts, secretsOf, serve, tickingClock } from "./runtime.test-support.ts";
import { createChannelWebWorker } from "./worker.ts";

const ROOT = "/chat/api/artifacts";
const NOW = 1_800_000_000_000;
const REQUEST = "a".repeat(48);
const info: ArtifactInfo = { id: "draft", title: "Draft", version: 1, kind: "html", entry: "index.html", createdAt: NOW, updatedAt: NOW, owned: true, assistant: "helper" };
const opened: (() => Promise<void>)[] = [];
afterEach(async () => { for (const stop of opened.splice(0)) await stop(); });

async function fixture() {
  const accounts = new FakeAccounts();
  for (const id of ["ana", "ben", "cy"]) accounts.add(id);
  const calls: ArtifactAction[] = [];
  const service: Artifacts = {
    domains: ["preview.example.com"],
    async run(action): Promise<ArtifactResult> {
      calls.push(action);
      if (action.op === "requestAccess") {
        // The provider answers the same for everyone; only "draft" by ben is a real request.
        return action.id === "draft" && action.who === "web:ben" ? { ok: true, requested: true, notify: { owner: "web:ana", title: "Draft" } } : { ok: true, requested: true };
      }
      if (action.op === "list" || action.op === "inventory" || action.id !== "draft") return { ok: false, error: "not_found" };
      const owned = action.who === "web:ana";
      if (action.op === "get") {
        if (action.who === "web:ben") return { ok: false, error: "not_found" };
        return { ok: true, artifact: owned ? { ...info, pendingRequests: 2 } : { ...info, owned, role: "viewer" } };
      }
      if (!owned) return { ok: false, error: "forbidden" };
      if (action.op === "requests") return { ok: true, requests: [
        { id: REQUEST, principal: "web:ben", message: "please", createdAt: NOW }, { id: "b".repeat(48), principal: "web:gone", createdAt: NOW + 1 },
      ] };
      if (action.op === "decideRequest") {
        if (action.requestId !== REQUEST) return { ok: false, error: "not_found" };
        return { ok: true, decided: { id: REQUEST, principal: "web:ben", approved: action.approve, ...(action.role && { role: action.role }) } };
      }
      return { ok: false, error: "invalid" };
    },
    async preview() { return "https://preview.example.com/a/v/t/index.html"; },
  };
  const unexpected = async () => { throw new Error("unexpected mailbox call"); };
  const mailbox = defineComponent({ name: "mailbox-test", setup: (pikit) => pikit.provide("actor.mailbox", { send: unexpected, call: unexpected, stream: unexpected }) });
  const provider = defineComponent({ name: "artifacts-test", setup: (pikit) => pikit.provide("artifacts", service) });
  const worker = await serve(
    [secretsOf(), mailbox, testDirectory().provider(), provider, createChannelWebWorker(accounts.wiring())],
    {}, "durable", undefined, { ...tickingClock(), now: () => NOW },
  );
  opened.push(() => worker.app.stop());
  const send = (path: string, method = "GET", body?: unknown, user = "ana") => worker.fetch(ROOT + path, {
    method, headers: { ...FakeAccounts.session(user), [CHAT_CLIENT_HEADER]: "1", "content-type": "application/json" },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  return { send, calls };
}

test("requesting access answers 202 the same for every id; the body never says whether anything was stored", async () => {
  const { send, calls } = await fixture();
  for (const [path, user] of [["/draft", "ben"], ["/draft", "cy"], ["/missing", "ben"], ["/bad%20id", "ben"]] as const) {
    const response = await send(`${path}/request-access`, "POST", { message: "  please  " }, user);
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ ok: true });
  }
  expect(calls).toEqual([
    { op: "requestAccess", who: "web:ben", id: "draft", message: "please" },
    { op: "requestAccess", who: "web:cy", id: "draft", message: "please" },
    { op: "requestAccess", who: "web:ben", id: "missing", message: "please" },
  ]);
  expect((await send("/draft/request-access", "POST", {}, "ben")).status).toBe(202);
  expect(calls.at(-1)).toEqual({ op: "requestAccess", who: "web:ben", id: "draft" });
  for (const body of [{ message: "x".repeat(501) }, { message: "a\u0007b" }, { who: "web:ana" }, { message: 3 }]) {
    expect((await send("/draft/request-access", "POST", body, "ben")).status).toBe(400);
  }
  expect((await send("/draft/request-access", "POST", {}, "unknown")).status).toBe(401);
});

test("a detail read that finds nothing offers to request access, the same body for unknown and unreadable ids", async () => {
  const { send } = await fixture();
  const unreadable = await send("/draft", "GET", undefined, "ben");
  const unknown = await send("/missing", "GET", undefined, "ben");
  expect(unreadable.status).toBe(404);
  expect(await unreadable.json()).toEqual({ error: "not_found", message: "no such artifact", canRequest: true });
  expect(await unknown.json()).toEqual({ error: "not_found", message: "no such artifact", canRequest: true });
  // Owners see the pending count and any reader the creating assistant.
  expect(await (await send("/draft")).json()).toMatchObject({ artifact: { pendingRequests: 2, assistant: "helper", owner: true } });
  const reader = (await (await send("/draft", "GET", undefined, "cy")).json()) as { artifact: Record<string, unknown> };
  expect(reader.artifact).toMatchObject({ assistant: "helper", owner: false });
  expect(reader.artifact).not.toHaveProperty("pendingRequests");
});

test("owners list pending requests with names and decide them; others are refused", async () => {
  const { send, calls } = await fixture();
  expect(await (await send("/draft/requests")).json()).toEqual({ requests: [
    { id: REQUEST, principal: "web:ben", name: "ben", email: "ben@example.com", message: "please", createdAt: NOW },
    { id: "b".repeat(48), principal: "web:gone", name: "Collaborator", createdAt: NOW + 1 },
  ] });
  expect((await send("/draft/requests", "GET", undefined, "cy")).status).toBe(403);
  expect(await (await send(`/draft/requests/${REQUEST}`, "POST", { approve: true, role: "commenter" })).json())
    .toEqual({ ok: true, decided: { id: REQUEST, principal: "web:ben", approved: true, role: "commenter" } });
  expect(calls.at(-1)).toEqual({ op: "decideRequest", who: "web:ana", id: "draft", requestId: REQUEST, approve: true, role: "commenter" });
  expect(await (await send(`/draft/requests/${REQUEST}`, "POST", { approve: false })).json())
    .toEqual({ ok: true, decided: { id: REQUEST, principal: "web:ben", approved: false } });
  const before = calls.length;
  for (const body of [{ approve: false, role: "editor" }, { approve: "yes" }, { approve: true, role: "owner" }, {}]) {
    expect((await send(`/draft/requests/${REQUEST}`, "POST", body)).status).toBe(400);
  }
  expect((await send("/draft/requests/not-a-request", "POST", { approve: true })).status).toBe(404);
  expect(calls.length).toBe(before);
  expect((await send(`/draft/requests/${"c".repeat(48)}`, "POST", { approve: true })).status).toBe(404);
  expect((await send(`/draft/requests/${REQUEST}`, "POST", { approve: true }, "cy")).status).toBe(403);
});

test("only a stored request tells the owner, through the channel's hook; its failure never reaches the requester", async () => {
  const accounts = new FakeAccounts();
  accounts.add("ben").name = "Ben";
  const notices: unknown[] = [];
  let fail = false;
  const service: Artifacts = {
    domains: [], preview: async () => "",
    run: async (action) => action.op === "requestAccess" && action.id === "draft"
      ? { ok: true, requested: true, notify: { owner: "web:ana", title: "Draft" } } : { ok: true, requested: true },
  };
  const app = await serve([defineComponent({ name: "requests-test", setup(pikit) {
    provideArtifactRoutes(pikit, { accounts: () => accounts, artifacts: () => service, async onAccessRequest(notice) {
      if (fail) throw new Error("mail down");
      notices.push(notice);
    } });
  } })]);
  opened.push(() => app.app.stop());
  const ask = (id: string) => app.fetch(`${ROOT}/${id}/request-access`, {
    method: "POST", headers: { ...FakeAccounts.session("ben"), [CHAT_CLIENT_HEADER]: "1", origin: "http://pikit.test" }, body: "{}",
  });
  for (const id of ["draft", "other"]) expect(await (await ask(id)).json()).toEqual({ ok: true });
  expect(notices).toEqual([{ id: "draft", title: "Draft", owner: "web:ana", requester: "web:ben", name: "Ben" }]);
  notices.length = 0;
  await app.fetch(`${ROOT}/draft/request-access`, {
    method: "POST", headers: { ...FakeAccounts.session("ben"), [CHAT_CLIENT_HEADER]: "1", origin: "http://pikit.test" }, body: JSON.stringify({ message: "  may I?\n " }),
  });
  expect(notices).toEqual([{ id: "draft", title: "Draft", owner: "web:ana", requester: "web:ben", name: "Ben", message: "may I?" }]);
  fail = true;
  const failed = await ask("draft");
  expect(failed.status).toBe(202);
  expect(await failed.json()).toEqual({ ok: true });
});
