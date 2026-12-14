/** The Worker and the index actor share a private blob provider, never SQL or an in-memory ACL. */
import { evictDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { BACKGROUND_CONTEXT, defineApp, defineComponent, silentLogger, withContextValue } from "@pikit/core";
import type { ActorMailbox, ArtifactAction, Artifacts, EmailMessage, HttpRoute } from "@pikit/contracts";
import { WORKERS_HOST } from "@pikit/contracts/cloudflare";
import { afterEach, expect, it } from "vitest";
import actorsDo from "../../../registry/components/actors-do/files/src/pikit/actors-do/index.ts";
import artifactsSql, { worker } from "../../../registry/components/artifacts-sql/files/src/pikit/artifacts-sql/index.ts";
import executionDo from "../../../registry/components/execution-do/files/src/pikit/execution-do/index.ts";
import storageDo from "../../../registry/components/storage-do/files/src/pikit/storage-do/index.ts";
import { createMemoryBlobStorage, memoryBlob } from "../../../registry/components/tool-space-files/files/src/pikit/tool-space-files/memory-blob.test-support.ts";
import { composeObjects, PLATFORM_BINDING } from "../src/platform.ts";
import { resetObjects, workerEnv } from "./host.ts";

afterEach(async () => { await resetObjects(); });

const host = "preview.example.org";
const who = "web:owner";
const editor = "web:editor";
const missing = { ok: false, error: "not_found" };
const forbidden = { ok: false, error: "forbidden" };
const evictIndex = () => evictDurableObject(env.PLATFORM_CONVERSATION.get(env.PLATFORM_CONVERSATION.idFromName("artifacts-sql:index")));

async function fixture() {
  const blobs = createMemoryBlobStorage();
  const sent: EmailMessage[] = [];
  const email = defineComponent({ name: "email-test", setup: (pikit) => pikit.provide("email.send", {
    async send(message) { sent.push(message); return { id: "fake" }; },
  }) });
  const config = { domains: [host] };
  const secrets = defineComponent({ name: "secrets-test", setup: (pikit) => pikit.provide("secrets", {
    get: async (name) => name === "CHANNEL_WEB_AUTH_SECRET" ? "test-only-web-secret-of-at-least-32-characters" : "https://chat.example.org",
  }) });
  composeObjects([storageDo, actorsDo, executionDo, secrets, email, memoryBlob(blobs), artifactsSql], { "artifacts-sql": config });
  let mailbox!: ActorMailbox;
  let service!: Artifacts;
  let route!: HttpRoute;
  const probe = defineComponent({ name: "artifacts-probe", setup(pikit) {
    const actors = pikit.use("actor.mailbox");
    const artifacts = pikit.use("artifacts");
    const routes = pikit.useKeyed("http.route");
    return { start() {
      mailbox = actors.get();
      service = artifacts.get();
      route = routes.get("GET /artifact-content/*")!;
    } };
  } });
  const app = await defineApp({
    components: [actorsDo, secrets, memoryBlob(blobs), worker, probe], target: "durable", logger: silentLogger,
    config: { "actors-do": { binding: PLATFORM_BINDING }, "artifacts-sql-worker": config },
  }).create();
  await app.start(withContextValue(WORKERS_HOST, { env: workerEnv }, BACKGROUND_CONTEXT));
  const ctx = app.context();
  const run = (action: ArtifactAction) => service.run(action, ctx);
  const item = async (action: ArtifactAction) => {
    const result = await run(action);
    if (!("artifact" in result)) throw new Error(`${action.op}: ${JSON.stringify(result)}`);
    return result.artifact;
  };
  const read = (url: string) => {
    const { origin, pathname } = new URL(url);
    return route(new Request(`${origin}/artifact-content/read`, { headers: { "x-artifact-path": pathname.slice(3) } }), ctx);
  };
  return { app, ctx, blobs, mailbox, service, sent, run, item, read };
}

it("public and single-use guest links to the same revision revoke independently across eviction", async () => {
  const { app, ctx, blobs, mailbox, service, sent, run, item, read } = await fixture();
  try {
    const site = async (key: string, text: string) => {
      const bytes = new TextEncoder().encode(text);
      await blobs.namespace("artifacts-sql").put(key, bytes);
      return { title: key, kind: "html", entry: "index.html", files: [{ key, path: "index.html", type: "text/html", size: bytes.length }] };
    };
    const { artifact: { id } } = await mailbox.call("artifacts-sql:index", "artifacts-sql.run", {
      op: "create", who, manifest: await site("first", "Hello"),
    }, ctx) as { artifact: { id: string } };
    expect(await run({ op: "get", id, who: "web:other" })).toEqual(missing);
    const { publication } = await item({ op: "publish", who, id, version: 1, host });
    const link = `https://${host}/a/p/${publication!.token}/`;
    expect(await (await read(link)).text()).toBe("Hello");

    const guests = service.guests!;
    const invite = { op: "invite", who, id, version: 1, email: "guest@example.org" } as const;
    expect(await guests({ ...invite, who: "web:other" }, ctx)).toEqual(missing);
    expect(await guests(invite, ctx)).toEqual({ ok: true, changed: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe(invite.email);
    const invitation = /#\/guest\/([a-f0-9]{32})/.exec(sent[0]!.text)?.[1];
    const code = /One-time code: ([a-f0-9]{32})/.exec(sent[0]!.text)?.[1];
    if (!invitation || !code) throw new Error("missing guest credentials");
    expect(await mailbox.call("artifacts-sql:index", "artifacts-sql.run", {
      op: "revise", who, id, expected: 1, manifest: await site("second", "Private draft"),
    }, ctx)).toMatchObject({ artifact: { version: 2 } });
    await evictIndex();
    const redeem = { op: "redeem", invitation, code } as const;
    const opened = await guests(redeem, ctx);
    if (!("preview" in opened)) throw new Error("guest redemption failed");
    expect(await guests(redeem, ctx)).toEqual(missing);
    await item({ op: "unpublish", who, id });
    expect((await read(link)).status).toBe(404);
    expect(await (await read(opened.preview)).text()).toBe("Hello");
    expect(await guests({ op: "revoke", who, id, invitation }, ctx)).toEqual({ ok: true, changed: true });
    expect((await read(opened.preview)).status).toBe(404);
  } finally {
    await app.stop();
  }
});

it("an editor appends a document; owner restore preserves editable source and the public pin", async () => {
  const { app, ctx, service, run, item, read } = await fixture();
  try {
    const source = (text: string) => ({ kind: "document", format: 2, value: [{ type: "p", id: "private_block", children: [{ text }] }] });
    const original = source("Original draft");
    const { id } = await item({ op: "create", who, kind: "document", title: "First", source: original });
    await item({ op: "access", who, id, access: { readers: [editor], readerRoles: { [editor]: "editor" } } });
    const head = { op: "source", id, who: editor } as const;
    expect(await run(head)).toMatchObject({ source: original, artifact: { version: 1, role: "editor", owned: false } });
    const edit = { op: "update", id, who: editor, kind: "document", title: "Second", expected: 1, source: source("Public copy") } as const;
    const attempts = await Promise.all([run(edit), run(edit)]);
    expect(attempts.filter(r => r.ok)).toHaveLength(1);
    expect(attempts).toContainEqual({ ok: false, error: "conflict" });
    expect(await run({ op: "publish", who: editor, id, version: 2, host })).toEqual(forbidden);
    const { publication } = await item({ op: "publish", who, id, version: 2, host });
    const link = `https://${host}/a/p/${publication!.token}/`;
    const restore = { op: "restore", who, id, version: 1, expected: 2 } as const;
    expect(await run({ ...restore, who: editor })).toEqual(forbidden);
    // Editors read history (no authors) and old revisions (no editable source); only owners restore.
    const editorHistory = await run({ op: "history", who: editor, id });
    expect(editorHistory).toMatchObject({ ok: true });
    expect(JSON.stringify(editorHistory)).not.toContain(who);
    const revision = { op: "revision", who, id, version: 1 } as const;
    const editorRevision = await run({ ...revision, who: editor });
    expect(editorRevision).toMatchObject({ ok: true, revision: { version: 1 } });
    expect(editorRevision).not.toHaveProperty("source");
    const prior = await run(revision);
    if (!("preview" in prior)) throw new Error("missing revision preview");
    expect(await (await read(prior.preview)).text()).toContain("Original draft");
    expect(await run(restore)).toEqual({ ok: true, restored: 3 });
    await evictIndex();
    expect(await run(restore)).toEqual({ ok: false, error: "conflict" });
    expect(await run({ op: "history", who, id })).toMatchObject({ history: [
      { version: 3, title: "First", author: who }, { version: 2, title: "Second", author: editor }, { version: 1, title: "First", author: who },
    ] });
    const restored = await run(head);
    expect(restored).toMatchObject({ artifact: { version: 3, role: "editor" }, source: original });
    if (!("artifact" in restored)) throw new Error("missing restored head");
    const preview = await service.preview(editor, restored.artifact, ctx);
    expect(await (await read(preview)).text()).toContain("Original draft");
    expect(await item({ ...edit, expected: 3, source: source("Private revision") })).toMatchObject({ version: 4 });
    // Editors may still read the older revision they were viewing (history is theirs to read).
    expect((await read(preview)).status).toBe(200);
    const html = await (await read(link)).text();
    expect(html).toContain("Public copy");
    expect(html).not.toContain("private_block");
    expect((await read(link + "source.json")).status).toBe(404);
    await item({ op: "access", who, id, access: {} });
    expect((await read(preview)).status).toBe(404);
    expect(await run(head)).toEqual(missing);
    expect(await run({ ...edit, expected: 4 })).toEqual(missing);
  } finally {
    await app.stop();
  }
});

it("anchored document comments require a current role; revocation closes the thread and a live preview", async () => {
  const { app, ctx, service, run, item, read } = await fixture();
  try {
    const source = { kind: "document", format: 2, value: [{ type: "h1", id: "box", children: [{ text: "Poster headline 123456" }] }] };
    const { id } = await item({ op: "create", who, kind: "document", title: "Poster", source });
    const reader = "web:reviewer";
    const grant = { op: "access", who, id } as const;
    const readers = [reader];
    const anchor = { kind: "document", target: "box", quote: "Poster" } as const;
    const post = { op: "comment", id, who: reader, author: "Reviewer", text: "Make this larger", version: 1, anchor } as const;
    const thread = { op: "comments", id, who: reader } as const;
    await item({ ...grant, access: { readers } });
    expect(await run(post)).toEqual(forbidden);
    await item({ ...grant, access: { readers, readerRoles: { [reader]: "commenter" } } });
    expect(await run({ op: "source", who: reader, id })).toEqual(forbidden);
    expect(await run({ op: "update", who: reader, id, kind: "document", title: "Edit", source, expected: 1 })).toEqual(forbidden);
    const posted = await run(post);
    if (!("comment" in posted)) throw new Error("comment failed");
    expect(posted.comment).toMatchObject({ mine: true, anchor, text: post.text });
    await evictIndex();
    expect(await run(thread)).toEqual({ ok: true, comments: [posted.comment], canComment: true });
    const preview = await service.preview(reader, await item({ op: "get", who: reader, id }), ctx);
    expect(await (await read(preview)).text()).toContain("Poster headline 123456");
    await item({ ...grant, access: {} });
    expect((await read(preview)).status).toBe(404);
    expect(await run(thread)).toEqual(missing);
    expect(await run(post)).toEqual(missing);
    expect(await run({ op: "deleteComment", id, who: reader, commentId: posted.comment.id })).toEqual(missing);
    expect(await run({ ...thread, who })).toMatchObject({ comments: [{ ...posted.comment, mine: false }] });
  } finally {
    await app.stop();
  }
});

it("access requests on the Durable Object: one pending per person, decided by the owner across eviction", async () => {
  const { app, ctx, run, item } = await fixture();
  try {
    const source = { kind: "document", format: 2, value: [{ type: "p", id: "b1", children: [{ text: "Plan" }] }] };
    const { id } = await item({ op: "create", who, kind: "document", title: "Plan", source });
    const asker = "web:asker";
    const requested = { ok: true, requested: true };
    expect(await run({ op: "requestAccess", who: asker, id: "unknown" })).toEqual(requested);
    expect(await run({ op: "requestAccess", who: asker, id, message: "May I?" })).toEqual({ ...requested, notify: { owner: who, title: "Plan" } });
    expect(await run({ op: "requestAccess", who: asker, id })).toEqual(requested);
    await evictIndex();
    expect(await item({ op: "get", who, id })).toMatchObject({ pendingRequests: 1 });
    const listed = await run({ op: "requests", who, id });
    if (!("requests" in listed)) throw new Error(JSON.stringify(listed));
    expect(listed.requests).toMatchObject([{ principal: asker, message: "May I?" }]);
    expect(await run({ op: "decideRequest", who, id, requestId: listed.requests[0]!.id, approve: true, role: "commenter" }))
      .toMatchObject({ decided: { principal: asker, approved: true, role: "commenter" } });
    expect(await item({ op: "get", who: asker, id })).toMatchObject({ role: "commenter" });
    expect(await run({ op: "requestAccess", who: asker, id })).toEqual(requested);
    expect(await run({ op: "requests", who, id })).toEqual({ ok: true, requests: [] });
  } finally {
    await app.stop();
  }
});
