import { afterEach, expect, test } from "bun:test";
import { defineComponent } from "@pikit/core";
import { ADMIN_CLIENT_HEADER, type AdminAuth, type ArtifactAction, type ArtifactInfo, type ArtifactInventory, type ArtifactResult, type Artifacts, type ProjectStore } from "@pikit/contracts";
import { CHAT_CLIENT_HEADER } from "./api.ts";
import { testDirectory } from "./directory.test-support.ts";
import { FakeAccounts, secretsOf, serve, tickingClock } from "./runtime.test-support.ts";
import { createChannelWebWorker } from "./worker.ts";

const ROOT = "/admin/api/artifacts";
const NOW = 1_800_000_000_000;
const domains = ["preview.example.com", "share.example.com"];
const preview = "https://preview.example.com/a/v/ticket/index.html";
const doc = { kind: "document", format: 2, value: [{ id: "a", type: "p", children: [{ text: "Hi" }] }] };
const opened: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of opened.splice(0)) await stop();
});

/** `admin.auth` as admin-auth-token behaves: a bearer token always; a session cookie, to change anything, only with ADMIN_CLIENT_HEADER. */
const auth: AdminAuth = {
  async verify(request) {
    if (request.headers.get("authorization") === "Bearer ops-token") return { id: "ops" };
    if (!/(?:^|;\s*)admin=ops(?:;|$)/.test(request.headers.get("cookie") ?? "")) return undefined;
    const safe = ["GET", "HEAD", "OPTIONS"].includes(request.method);
    return safe || request.headers.get(ADMIN_CLIENT_HEADER) !== null ? { id: "ops" } : undefined;
  },
};

const inventory: ArtifactInventory = {
  items: [
    { id: "draft", title: "Draft", kind: "document", version: 3, createdAt: NOW - 10, updatedAt: NOW, owner: "web:ana", assistant: "writer", project: "team", shared: true, bytes: 10, files: 1, comments: 2 },
    { id: "mine", title: "Mine", kind: "html", version: 1, createdAt: NOW - 5, updatedAt: NOW - 5, owner: "dashboard:ops", shared: false, bytes: 5, files: 1, comments: 0 },
    { id: "gone", title: "Gone", kind: "html", version: 1, createdAt: NOW - 5, updatedAt: NOW - 5, owner: "web:removed", shared: false, bytes: 5, files: 1, comments: 0 },
  ],
  nextOffset: 3, total: 4,
  stats: { bytes: 20, files: 3, versions: 5, published: 0, shared: 1, comments: 2 },
};

/** The provider's operator rules, as artifacts-sql applies them: `dashboard:<id>` manages any artifact, never lists or removes. */
function service(): { service: Artifacts; calls: ArtifactAction[] } {
  const calls: ArtifactAction[] = [];
  let version = 3;
  const base = { id: "draft", title: "Draft", kind: "document" as const, entry: "index.html", createdAt: NOW - 10 };
  const run = async (action: ArtifactAction): Promise<ArtifactResult> => {
    calls.push(action);
    const operator = /^dashboard:.+/.test(action.who);
    if (!operator && !/^web:.+/.test(action.who)) return { ok: false, error: "invalid" };
    if ((action.op === "inventory" && !operator) || (operator && (action.op === "list" || action.op === "remove"))) return { ok: false, error: "forbidden" };
    if (action.op === "inventory") return { ok: true, inventory };
    if (action.op === "create") {
      return { ok: true, artifact: { ...base, id: "new", title: action.title, version: 1, updatedAt: NOW, owned: true, ...(operator && { operator: true, ownedBy: action.who }) } };
    }
    if (action.op === "list") return { ok: true, artifacts: [] };
    if (action.id !== "draft") return { ok: false, error: "not_found" };
    const owned = action.who === "web:ana";
    if (!owned && !operator) return { ok: false, error: "forbidden" };
    const artifact: ArtifactInfo = {
      ...base, version, updatedAt: NOW, owned, ...(operator && { operator: true, ownedBy: "web:ana" }),
      access: { readers: ["web:ben"], readerRoles: { "web:ben": "editor" }, project: "team", projectRole: "commenter" },
      publication: { host: "share.example.com", token: "token", version: 2 },
    };
    switch (action.op) {
      case "get": return { ok: true, artifact };
      case "source": return { ok: true, artifact, source: doc };
      case "update":
        if (action.expected !== version) return { ok: false, error: "conflict" };
        return { ok: true, artifact: { ...artifact, version: ++version } };
      case "history": return { ok: true, history: [{ version, title: "Draft", entry: "index.html", kind: "document", createdAt: NOW, author: "dashboard:ops" }] };
      case "revision": return { ok: true, revision: { version: action.version, title: "Draft", entry: "index.html", kind: "document", createdAt: NOW, author: "web:ana" }, preview, source: doc };
      case "restore": return { ok: true, restored: ++version };
      case "comments": return { ok: true, comments: [], canComment: true };
      case "comment": return { ok: true, comment: { id: "c1", threadId: "c1", version: action.version, text: action.text, author: action.author, mine: true, createdAt: NOW, resolved: false }, mentioned: (action.mentions ?? []).map((m) => m.principal) };
      case "resolveComment": return { ok: true, resolved: action.resolved };
      case "deleteComment": return { ok: true, removed: true };
      case "applySuggestion": return { ok: true, artifact: { ...artifact, version: ++version } };
      case "people": return { ok: true, people: ["web:ana", "web:ben"] };
      default: return { ok: true, artifact };
    }
  };
  return {
    calls,
    service: {
      domains, run: (action) => run(action),
      async preview() { return preview; },
      async download(who, id, options) {
        calls.push({ op: "get", who, id });
        const body = new Response("PK").body!;
        return id === "draft" ? { ok: true, filename: "draft.zip", name: "Draft.zip", type: "application/zip", size: 2, body, ...(options.version && {}) } : { ok: false, error: "not_found" };
      },
    },
  };
}

const projects = {
  locate: async (id: string) => (id === "team" ? "space-team" : undefined),
  get: async (space: string, caller: { kind: string }) => (space === "space-team" && caller.kind === "operator" ? { id: "team", space, name: "Team" } : undefined),
} as unknown as ProjectStore;

async function fixture(options: { auth?: boolean; artifacts?: boolean } = {}) {
  const accounts = new FakeAccounts();
  accounts.add("ana").name = "Ana";
  accounts.add("ben").name = "Ben";
  accounts.add("cy");
  const { service: artifacts, calls } = service();
  const unexpected = async () => { throw new Error("unexpected mailbox call"); };
  const components = [
    secretsOf(),
    defineComponent({ name: "mailbox-test", setup: (pikit) => pikit.provide("actor.mailbox", { send: unexpected, call: unexpected, stream: unexpected }) }),
    testDirectory().provider(),
    defineComponent({ name: "projects-test", setup: (pikit) => pikit.provide("projects", projects) }),
    ...(options.artifacts === false ? [] : [defineComponent({ name: "artifacts-test", setup: (pikit) => pikit.provide("artifacts", artifacts) })]),
    ...(options.auth === false ? [] : [defineComponent({ name: "admin-auth-test", setup: (pikit) => pikit.provide("admin.auth", auth) })]),
    createChannelWebWorker(accounts.wiring()),
  ];
  const worker = await serve(components, {}, "durable", undefined, { ...tickingClock(), now: () => NOW });
  opened.push(() => worker.app.stop());
  /** As the operator's browser: the session cookie, and the dashboard's header. */
  const send = (path: string, method = "GET", body?: unknown, headers: Record<string, string> = { cookie: "admin=ops", [ADMIN_CLIENT_HEADER]: "1" }) =>
    worker.fetch(ROOT + path, { method, headers: { ...headers, "content-type": "application/json" }, ...(body !== undefined && { body: JSON.stringify(body) }) });
  return { worker, send, calls };
}

test("operator routes: 404 without admin.auth, 401 without an operator, changes need the dashboard header with a cookie, never a chat session", async () => {
  const absent = await fixture({ auth: false });
  expect((await absent.send("")).status).toBe(404);
  expect((await absent.send("/draft", "POST", undefined, { authorization: "Bearer ops-token" })).status).toBe(404);

  const { send, calls } = await fixture();
  const routes: [string, string, unknown?][] = [
    ["GET", ""], ["POST", "", { kind: "document", title: "T", source: doc }], ["GET", "/draft"], ["GET", "/draft/source"],
    ["POST", "/draft/source", { kind: "document", title: "T", source: doc, expected: 3 }], ["GET", "/draft/history"], ["GET", "/draft/history/1"],
    ["POST", "/draft/restore", { version: 1, expected: 3 }], ["POST", "/draft/access", { emails: [] }], ["POST", "/draft/publish", { domain: domains[1], version: 1 }],
    ["DELETE", "/draft/publish"], ["GET", "/draft/comments"], ["POST", "/draft/comments", { version: 3, text: "x" }], ["POST", "/draft/comments/c1/resolve", { resolved: true }],
    ["DELETE", "/draft/comments/c1"], ["POST", "/draft/comments/c1/apply", { expected: 3 }], ["GET", "/draft/people"], ["GET", "/draft/download"], ["GET", "/draft/thumbnail"],
  ];
  for (const [method, path, body] of routes) {
    // Nobody, a chat user's session (even claiming a principal), a wrong token.
    expect((await send(path, method, body, {})).status).toBe(401);
    expect((await send(`${path}?who=dashboard:ops`, method, body, { ...FakeAccounts.session("ana"), [CHAT_CLIENT_HEADER]: "1", "x-pikit-principal": "dashboard:ops" })).status).toBe(401);
    expect((await send(path, method, body, { authorization: "Bearer wrong" })).status).toBe(401);
    // The cookie alone (a page of another site): reads only.
    if (method !== "GET") expect((await send(path, method, body, { cookie: "admin=ops" })).status).toBe(401);
  }
  expect(calls).toEqual([]);
  // A bearer token is no cookie a page can ride: it needs no header.
  expect((await send("/draft/restore", "POST", { version: 1, expected: 3 }, { authorization: "Bearer ops-token" })).status).toBe(200);
  expect(calls.map((call) => call.who)).toEqual(["dashboard:ops"]);
  // No artifacts provider: absent.
  expect((await (await fixture({ artifacts: false })).send("/draft")).status).toBe(404);
});

test("the operator edits, restores, shares and publishes another user's artifact as dashboard:<id>; ownership is never claimed", async () => {
  const { send, calls } = await fixture();
  const detail = await send("/draft?who=web:ana");
  expect(detail.headers.get("cache-control")).toBe("no-store");
  expect(await detail.json()).toEqual({
    artifact: {
      id: "draft", title: "Draft", kind: "document", version: 3, updatedAt: NOW, owner: false, operator: true,
      emails: ["ben@example.com"], readerRoles: { "ben@example.com": "editor" }, people: [{ id: "web:ben", email: "ben@example.com", name: "Ben", role: "editor" }], projectRole: "commenter", project: "team", pendingRequests: 0,
      publication: { url: "https://share.example.com/a/p/token/", version: 2 },
      ownerId: "web:ana", ownerName: "Ana", ownerEmail: "ana@example.com", projectName: "Team",
    },
    preview, domains,
  });
  expect(await (await send("/draft/source")).json()).toMatchObject({ artifact: { owner: false, operator: true }, source: doc });
  expect(await (await send("/draft/source", "POST", { kind: "document", title: "Draft", source: doc, expected: 3 })).json()).toMatchObject({ artifact: { version: 4, owner: false, operator: true }, coalesced: false });
  expect((await send("/draft/source", "POST", { kind: "document", title: "Draft", source: doc, expected: 3 })).status).toBe(409);
  expect(await (await send("/draft/history")).json()).toEqual({ items: [{ version: 4, title: "Draft", entry: "index.html", kind: "document", createdAt: NOW, author: { id: "dashboard:ops", name: "Operator", mine: true } }] });
  expect(await (await send("/draft/history/1")).json()).toMatchObject({ revision: { version: 1, author: { id: "web:ana", name: "Ana", mine: false } }, preview, source: doc });
  expect(await (await send("/draft/restore", "POST", { version: 1, expected: 4 })).json()).toEqual({ ok: true, version: 5 });
  expect(await (await send("/draft/access", "POST", { emails: ["BEN@example.com"], readerRoles: { "ben@example.com": "editor" }, project: "team" })).json()).toEqual({ ok: true });
  expect((await send("/draft/access", "POST", { emails: ["nobody@example.com"] })).status).toBe(400);
  expect(await (await send("/draft/publish", "POST", { domain: "share.example.com", version: 2, expiresDays: 1 })).json()).toEqual({ ok: true });
  expect((await send("/draft/publish", "POST", { domain: "foreign.test", version: 2 })).status).toBe(400);
  expect(await (await send("/draft/publish", "DELETE")).json()).toEqual({ ok: true });
  // Moderation: comments read, write (as the operator, never an email as a name), resolve, delete, apply.
  expect(await (await send("/draft/comments")).json()).toEqual({ comments: [], canComment: true });
  expect(await (await send("/draft/comments", "POST", { version: 5, text: "Looks good", mentions: ["web:ben", "web:nobody"] })).json()).toMatchObject({ comment: { author: "ops" }, mentioned: ["web:ben"] });
  expect(await (await send("/draft/comments/c1/resolve", "POST", { resolved: true })).json()).toEqual({ ok: true });
  expect(await (await send("/draft/comments/c1/apply", "POST", { expected: 5 })).json()).toMatchObject({ artifact: { version: 6, owner: false, operator: true } });
  expect(await (await send("/draft/comments/c1", "DELETE")).json()).toEqual({ ok: true });
  // People: emails shown to a manager; the operator itself is never a candidate.
  expect(await (await send("/draft/people")).json()).toEqual({ people: [{ id: "web:ana", name: "Ana", email: "ana@example.com" }, { id: "web:ben", name: "Ben", email: "ben@example.com" }] });
  // Whom to add: the owner too is never a candidate; the operator searches like an owner.
  expect(await (await send("/draft/people/search?q=example")).json()).toEqual({ people: [{ id: "web:cy", name: "cy", email: "cy@example.com" }, { id: "web:ben", name: "Ben", email: "ben@example.com" }] });
  const zip = await send("/draft/download");
  expect([zip.status, zip.headers.get("content-disposition"), await zip.text()]).toEqual([200, "attachment; filename=\"draft.zip\"; filename*=UTF-8''Draft.zip", "PK"]);
  // No thumbnail support in this provider.
  expect((await send("/draft/thumbnail")).status).toBe(404);

  const id = { who: "dashboard:ops", id: "draft" };
  expect(calls.filter((call) => call.op !== "get")).toEqual([
    { ...id, op: "source" },
    { ...id, op: "update", expected: 3, title: "Draft", kind: "document", source: doc },
    { ...id, op: "update", expected: 3, title: "Draft", kind: "document", source: doc },
    { ...id, op: "history", limit: 50 },
    { ...id, op: "revision", version: 1 },
    { ...id, op: "restore", version: 1, expected: 4 },
    { ...id, op: "access", access: { project: "team", readers: ["web:ben"], readerRoles: { "web:ben": "editor" } } },
    { ...id, op: "publish", host: "share.example.com", version: 2, expiresAt: NOW + 86_400_000 },
    { ...id, op: "unpublish" },
    { ...id, op: "comments" },
    { ...id, op: "comment", author: "ops", version: 5, text: "Looks good", mentions: [{ principal: "web:ben", name: "Ben" }] },
    { ...id, op: "resolveComment", commentId: "c1", resolved: true },
    { ...id, op: "applySuggestion", commentId: "c1", expected: 5 },
    { ...id, op: "deleteComment", commentId: "c1" },
    { ...id, op: "people" },
  ]);
  expect(calls.every((call) => call.who === "dashboard:ops")).toBe(true);
});

test("the operator creates as dashboard:<id>, and never removes an artifact or lists a library", async () => {
  const { send, calls } = await fixture();
  const created = await send("", "POST", { kind: "document", title: "Ops note", source: doc });
  expect(created.status).toBe(201);
  expect(await created.json()).toEqual({ artifact: { id: "new", title: "Ops note", kind: "document", version: 1, updatedAt: NOW, owner: true, operator: true, shared: false } });
  expect(calls).toEqual([{ op: "create", who: "dashboard:ops", title: "Ops note", kind: "document", source: doc }]);
  // No removal route at all: a DELETE of an artifact matches nothing.
  expect((await send("/draft", "DELETE")).status).toBe(404);
  expect(calls.some((call) => call.op === "remove" || call.op === "list")).toBe(false);
  expect((await send("/missing")).status).toBe(404);
});

test("the inventory passes checked filters to the provider and names owners and projects", async () => {
  const { send, calls } = await fixture();
  const page = await send("");
  expect(await page.json()).toEqual({
    items: [
      { ...inventory.items[0], ownerName: "Ana", ownerEmail: "ana@example.com", projectName: "Team" },
      inventory.items[1],
      inventory.items[2],
    ],
    nextOffset: 3, total: 4, stats: inventory.stats,
  });
  expect(calls.at(-1)).toEqual({ op: "inventory", who: "dashboard:ops", filter: { limit: 50, offset: 0 } });
  await send(`?limit=2&offset=4&q=%20Draft%20&owner=web:ana&assistant=writer&project=team&kind=document&from=1&to=${NOW}&visibility=shared&who=web:ana`);
  expect(calls.at(-1)).toEqual({ op: "inventory", who: "dashboard:ops", filter: { limit: 2, offset: 4, q: "Draft", owner: "web:ana", assistant: "writer", project: "team", kind: "document", from: 1, to: NOW, visibility: "shared" } });
  const before = calls.length;
  for (const query of ["limit=0", "limit=101", "offset=-1", "kind=design", "visibility=all", "from=x", "from=1.5", "from=5&to=4", `q=${"a".repeat(257)}`, "owner=%07"]) {
    expect((await send(`?${query}`)).status).toBe(400);
  }
  expect(calls.length).toBe(before);
});
