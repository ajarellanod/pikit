import { afterEach, expect, spyOn, test } from "bun:test";
import { defineComponent } from "@pikit/core";
import type { ArtifactAction, ArtifactInfo, ArtifactResult, Artifacts } from "@pikit/contracts";
import { CHAT_CLIENT_HEADER } from "./api.ts";
import { testDirectory } from "./directory.test-support.ts";
import { FakeAccounts, secretsOf, serve, tickingClock } from "./runtime.test-support.ts";
import { createChannelWebWorker } from "./worker.ts";

const ROOT = "/chat/api/artifacts";
const NOW = 1_800_000_000_000;
const domains = ["preview.example.com", "share.example.com"];
const item = { id: "draft", title: "Draft", version: 3, kind: "html" as const, updatedAt: NOW };
const info: ArtifactInfo = {
  ...item, entry: "private/index.html", createdAt: NOW - 1, owned: true,
  access: { readers: ["web:ben", "web:gone", "other:someone"] },
  publication: { host: "share.example.com", token: "token", version: 1, expiresAt: NOW + 1000 },
};
const preview = "https://preview.example.com/a/v/ticket/private/index.html";
const items = [{ id: "one", title: "One", src: "a.png", width: 300, height: 250 }];
const opened: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of opened.splice(0)) await stop();
});

async function fixture(installed = true) {
  const accounts = new FakeAccounts();
  for (const id of ["ana", "ben", "cy", "ben2", "banned"]) accounts.add(id);
  accounts.add("unverified").emailVerified = false;
  await accounts.ban("banned", true);
  const lookup = spyOn(accounts, "list");
  const calls: ArtifactAction[] = [];
  const previews: { who: string; info: ArtifactInfo }[] = [];
  const service: Artifacts = {
    domains,
    async run(action): Promise<ArtifactResult> {
      calls.push(action);
      const owned = action.who === "web:ana";
      // Even if the service returns owner fields to another reader, the page never sees them.
      const artifact = { ...info, owned };
      if (action.op === "list") {
        if (action.offset === 10) return { ok: true, artifacts: [], nextOffset: 15 };
        return { ok: true, artifacts: [artifact] };
      }
      if (action.op === "inventory" || action.id !== item.id) return { ok: false, error: "not_found" };
      if (action.op === "get") return { ok: true, artifact: action.who === "web:cy" ? { ...artifact, kind: "gallery", items } : artifact };
      if (!owned || (action.op === "access" && action.access.project === "left")) return { ok: false, error: "forbidden" };
      if (action.op === "publish" && action.version > item.version) return { ok: false, error: "conflict" };
      return action.op === "remove" ? { ok: true, removed: true } : { ok: true, artifact };
    },
    async preview(who, info) {
      previews.push({ who, info });
      return preview;
    },
  };
  const unexpected = async () => { throw new Error("unexpected mailbox call"); };
  const mailbox = defineComponent({ name: "mailbox-test", setup: (pikit) => pikit.provide("actor.mailbox", { send: unexpected, call: unexpected, stream: unexpected }) });
  const provider = defineComponent({ name: "artifacts-test", setup: (pikit) => pikit.provide("artifacts", service) });
  const worker = await serve(
    [secretsOf(), mailbox, testDirectory().provider(), ...(installed ? [provider] : []), createChannelWebWorker(accounts.wiring())],
    {}, "durable", undefined, { ...tickingClock(), now: () => NOW },
  );
  opened.push(() => worker.app.stop());
  const send = (path: string, method = "GET", body?: unknown, user = "ana") => worker.fetch(ROOT + path, {
    method, headers: { ...FakeAccounts.session(user), [CHAT_CLIENT_HEADER]: "1", "content-type": "application/json" },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  return { worker, send, calls, previews, lookup };
}

test("all artifact routes require a session, all changes the chat header; the capability is optional", async () => {
  const { worker, send, calls } = await fixture();
  for (const [method, path] of [["GET", ""], ["GET", "/draft"], ["POST", "/draft/access"], ["POST", "/draft/publish"], ["DELETE", "/draft/publish"], ["DELETE", "/draft"]] as const) {
    expect((await send(path, method, undefined, "unknown")).status).toBe(401);
    if (method !== "GET") expect((await worker.fetch(ROOT + path, { method, headers: FakeAccounts.session("ana") })).status).toBe(400);
  }
  expect(calls).toEqual([]);
  expect((await (await fixture(false)).send("")).status).toBe(404);
});

test("pagination uses the service's next offset, even when stale membership checks empty a page", async () => {
  const { send, calls } = await fixture();
  for (const query of ["limit=0", "limit=101", "offset=-1", "offset=1.1"]) expect((await send(`?${query}`)).status).toBe(400);
  expect(await (await send("?offset=10&limit=5")).json()).toEqual({ items: [], domains, nextOffset: 15 });
  expect(calls).toEqual([{ op: "list", who: "web:ana", limit: 5, offset: 10 }]);
});

test("list and detail return only UI fields, with a viewer-bound preview and owner-only emails and link", async () => {
  const { send, previews, calls, lookup } = await fixture();
  const artifact = { ...item, owner: true, publication: { url: "https://share.example.com/a/p/token/", version: 1, expiresAt: NOW + 1000 } };
  const list = await send("?who=web:ben&projects=other");
  expect(list.headers.get("cache-control")).toBe("no-store");
  expect(await list.json()).toEqual({ items: [{ ...artifact, shared: true }], domains });
  expect(calls).toEqual([{ op: "list", who: "web:ana", limit: 50, offset: 0 }]);
  expect(lookup).not.toHaveBeenCalled();
  expect(previews).toEqual([]);
  expect(await (await send("/draft")).json()).toEqual({ artifact: { ...artifact, emails: ["ben@example.com"] }, preview, domains });
  lookup.mockClear();
  const reader = await send("/draft?who=web:ana", "GET", undefined, "ben");
  expect(await reader.json()).toEqual({ artifact: { ...item, owner: false }, preview, domains });
  expect(lookup).not.toHaveBeenCalled();
  expect((await send("/missing")).status).toBe(404);
  // Gallery items pass through to any reader's detail, and the page cannot ask for another principal.
  expect(await (await send("/draft?who=dashboard:ops", "GET", undefined, "cy")).json()).toEqual({ artifact: { ...item, kind: "gallery", owner: false, items }, preview, domains });
  expect(calls.filter((call) => call.op === "get").map((call) => call.who)).toEqual(["web:ana", "web:ben", "web:ana", "web:cy"]);
  previews.splice(2);
  expect(previews).toEqual([{ who: "web:ana", info }, { who: "web:ben", info: { ...info, owned: false } }]);
});

test("access replaces the audience atomically with verified web ids, a project, both, or nobody", async () => {
  const { send, calls } = await fixture();
  const change = (body: unknown) => send("/draft/access", "POST", body);
  const base = { op: "access", who: "web:ana", id: "draft" } as const;
  expect(await (await change({ emails: [" BEN@example.com ", "ben@example.com", "cy@example.com"] })).json()).toEqual({ ok: true });
  expect(calls.at(-1)).toEqual({ ...base, access: { readers: ["web:ben", "web:cy"] } });
  expect(await (await change({ project: "current" })).json()).toEqual({ ok: true });
  expect(calls.at(-1)).toEqual({ ...base, access: { project: "current" } });
  const both = { emails: ["ben@example.com"], readerRoles: { "ben@example.com": "editor" }, project: "current", projectRole: "commenter" };
  expect(await (await change(both)).json()).toEqual({ ok: true });
  expect(calls.at(-1)).toEqual({ ...base, access: { project: "current", projectRole: "commenter", readers: ["web:ben"], readerRoles: { "web:ben": "editor" } } });
  expect((await change({ emails: [], project: "left" })).status).toBe(403);
  expect(await (await change({ emails: [] })).json()).toEqual({ ok: true });
  expect(calls.at(-1)).toEqual({ ...base, access: {} });
});

test("only owners may look up recipients; no partial grants, substring matches or client-supplied identities", async () => {
  const { send, calls, lookup } = await fixture();
  const change = (body: unknown, user = "ana") => send("/draft/access", "POST", body, user);
  expect((await change({ emails: ["cy@example.com"] }, "ben")).status).toBe(403);
  expect(lookup).not.toHaveBeenCalled();
  for (const email of ["unverified@example.com", "banned@example.com", "en@example.com", "missing@example.com"]) {
    expect((await change({ emails: ["ben@example.com", email] })).status).toBe(400);
  }
  for (const body of [{}, { emails: ["ben@example.com"], projectRole: "editor" }, { emails: [], who: "web:ana" }, { readers: ["web:ben"] }, { emails: "ben" }]) {
    expect((await change(body)).status).toBe(400);
  }
  expect(calls.some((call) => call.op === "access")).toBe(false);
});

test("publication pins the chosen revision on a configured host, optional expiry uses the app clock; deletion is separate", async () => {
  const { send, calls } = await fixture();
  const body = { domain: "share.example.com", version: 2 };
  const publish = (input: unknown) => send("/draft/publish", "POST", input);
  for (const input of [{ ...body, domain: "foreign.test" }, { ...body, version: 0 }, { ...body, expiresDays: -2 }, { ...body, expiresDays: 1e20 }, { ...body, rotate: true }]) {
    expect((await publish(input)).status).toBe(400);
  }
  expect(calls).toEqual([]);
  expect(await (await publish({ ...body, expiresDays: 2 })).json()).toEqual({ ok: true });
  expect(await (await publish({ ...body, version: 3 })).json()).toEqual({ ok: true });
  expect(await (await send("/draft/publish", "DELETE")).json()).toEqual({ ok: true });
  expect(await (await send("/draft", "DELETE")).json()).toEqual({ ok: true });
  const base = { who: "web:ana", id: "draft" };
  expect(calls).toEqual([
    { ...base, op: "publish", host: body.domain, version: 2, expiresAt: NOW + 172_800_000 },
    { ...base, op: "publish", host: body.domain, version: 3 },
    { ...base, op: "unpublish" },
    { ...base, op: "remove" },
  ]);
  expect((await publish({ ...body, version: 4 })).status).toBe(409);
  expect((await send("/draft?who=web:ana", "DELETE", undefined, "ben")).status).toBe(403);
});
