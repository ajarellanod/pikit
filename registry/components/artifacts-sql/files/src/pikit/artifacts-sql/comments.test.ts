import { afterEach, beforeEach, expect, test } from "bun:test";
import type { AppContext } from "@pikit/core";
import type { ArtifactAction, ProjectStore } from "@pikit/contracts";
import { openSqliteDatabase } from "@pikit/pi-adapter/testing";
import { handleComments } from "./comments.ts";
import { createService } from "./service.ts";
import { createArtifactStore } from "./store.ts";
import type { Action, Artifact, Manifest } from "./types.ts";

const who = "web:ana";
const ben = "web:ben";
const missing = { ok: false, error: "not_found" } as const;
const forbidden = { ok: false, error: "forbidden" } as const;
const invalid = { ok: false, error: "invalid" } as const;
const manifest: Manifest = { title: "Gallery", kind: "gallery", entry: "index.html", files: [{ path: "index.html", key: "blob", size: 1, type: "text/html" }] };
const post = { op: "comment", who, version: 1, author: "Ana", text: "Review this" } as const;
const anchor = { kind: "gallery", target: "hero", x: 0, y: 1, quote: "detail" } as const;
let db: ReturnType<typeof openSqliteDatabase>;
let store: ReturnType<typeof createArtifactStore>;
let artifact: Artifact;
let id: string;
beforeEach(async () => {
  db = openSqliteDatabase(":memory:", { durableObjectLimits: true });
  store = createArtifactStore(db.database);
  const result = await store.run({ op: "create", who, manifest });
  if (!("artifact" in result)) throw new Error("create failed");
  artifact = result.artifact;
  id = artifact.id;
});
afterEach(() => db.close());

async function start() {
  const result = await store.run({ ...post, id, anchor });
  if (!("comment" in result)) throw new Error("comment failed");
  return result.comment;
}

test("thread survives reopening, hides principals, resolves together; author deletion never removes a reply", async () => {
  const first = await start();
  const { threadId } = first;
  await store.run({ op: "access", who, id, access: { readers: [ben] } });
  store = createArtifactStore(db.database);
  const reader = { op: "comments", who: ben, id } as const;
  expect(await store.run(reader)).toEqual({ ok: true, comments: [{ ...first, mine: false }], canComment: false });
  const reply = { ...post, id, who: ben, author: "Ben", threadId };
  expect(await store.run(reply)).toEqual(forbidden);
  const grant = (role: "commenter" | "editor") => db.database.transaction((tx) => handleComments(tx, { ...artifact, owned: false, role }, reply, Date.now()));
  const result = await grant("commenter");
  if (!("comment" in result)) throw new Error("reply failed");
  expect(result.comment).toMatchObject({ threadId, anchor, author: "Ben" });
  const resolve = { op: "resolveComment", id, who, commentId: first.id, resolved: true } as const;
  const remove = { op: "deleteComment", id, who, commentId: first.id } as const;
  expect(await store.run({ ...resolve, who: ben })).toEqual(forbidden);
  expect(await store.run({ ...remove, who: ben })).toEqual(forbidden);
  expect(await store.run(resolve)).toEqual({ ok: true, resolved: true });
  expect(await grant("editor")).toEqual({ ok: false, error: "conflict" });
  expect(await store.run(remove)).toEqual({ ok: true, removed: true });
  expect(await store.run(reader)).toEqual({ ok: true, comments: [{ ...result.comment, resolved: true }], canComment: false });
  expect(await store.run({ ...resolve, commentId: result.comment.id, resolved: false })).toEqual({ ok: true, resolved: false });
  expect((await grant("editor")).ok).toBe(true);
  expect(await store.run({ ...remove, who: ben, commentId: result.comment.id })).toEqual({ ok: true, removed: true });
  await store.run({ op: "access", id, who, access: {} });
  expect(await store.run(reader)).toEqual(missing);
  expect(await store.run({ ...remove, who: ben, commentId: result.comment.id })).toEqual(missing);
  await store.run({ op: "remove", id, who });
  expect(await db.database.query("SELECT id FROM artifacts_sql_comments")).toEqual([]);
});

test("current project membership is checked on every operation and old revisions stay owner-only", async () => {
  const first = await start();
  let member = true;
  const projects = { locate: async () => "space", get: async () => member ? { id: "team" } : undefined } as unknown as ProjectStore;
  const { service } = createService({ ask: store.run, domains: [], blob: () => { throw new Error("unexpected blob access"); }, projects: () => projects, principals: () => undefined, tickets: () => { throw new Error("no preview"); } });
  const run = (action: ArtifactAction) => service.run(action, {} as AppContext);
  expect((await run({ op: "access", id, who, access: { project: "team" } })).ok).toBe(true);
  const reader = { op: "comments", id, who: ben } as const;
  expect(await run(reader)).toMatchObject({ comments: [{ ...first, mine: false }], canComment: false });
  member = false;
  const commentId = first.id;
  expect(await run(reader)).toEqual(missing);
  expect(await run({ ...post, id, who: ben })).toEqual(missing);
  expect(await run({ op: "deleteComment", id, who: ben, commentId })).toEqual(missing);
  expect(await run({ op: "resolveComment", id, who: ben, commentId, resolved: true })).toEqual(missing);
  member = true;
  await store.run({ op: "revise", who, id, manifest, expected: 1 });
  expect(await run(reader)).toMatchObject({ comments: [] });
  expect(await run({ ...reader, who })).toMatchObject({ comments: [first] });
  expect(await run({ op: "deleteComment", id, who: ben, commentId })).toEqual(missing);
  expect(await run({ ...post, id, threadId: first.threadId, version: 2 })).toEqual(missing);
});

test("body and anchor bounds; neither forged thread ids nor extra anchor fields are stored", async () => {
  for (const bad of [
    { text: " \t" }, { text: "x".repeat(2001) }, { text: "bad" + String.fromCharCode(0) }, { author: "" }, { version: -1 },
    ...[null, {}, { ...anchor, target: " " }, { ...anchor, kind: "html" }, { ...anchor, quote: "x".repeat(513) },
      { ...anchor, target: "x".repeat(257) }, { ...anchor, x: -1 }, { ...anchor, y: 1.1 }, { ...anchor, y: undefined },
      { ...anchor, url: "https://example.org" }, { ...anchor, kind: "design" },
      ...[{ target: "frame" }, { x: undefined }, { y: 2 }, { w: 0 }, { w: 20000 }, { w: Number.NaN }, { sy: -0.1 }, { quote: "q" }]
        .map((change) => ({ kind: "page", target: "page", x: 0.5, y: 0.5, ...change }))].map((anchor) => ({ anchor })),
  ]) expect(await store.run({ ...post, id, ...bad } as Action)).toEqual(invalid);
  expect(await store.run({ ...post, id, version: 2 })).toEqual(missing);
  expect(await store.run({ ...post, id, threadId: "missing" })).toEqual(missing);
  expect((await store.run({ ...post, id, text: "x".repeat(2000), anchor: { kind: "document", target: "x".repeat(256), quote: "y".repeat(512) } })).ok).toBe(true);
  const page = { kind: "page", target: "page", x: 0.25, y: 1, w: 1440, sy: 0.5 } as const;
  expect(await store.run({ ...post, id, anchor: page })).toMatchObject({ ok: true, comment: { anchor: page } });
  expect((await store.run({ ...post, id, anchor: { kind: "page", target: "page", x: 0, y: 0 } })).ok).toBe(true);
  for (let n = 3; n < 200; n++) expect((await store.run({ ...post, id })).ok).toBe(true);
  expect(await store.run({ ...post, id })).toEqual(invalid);
});

test("stored design anchors stay readable; a thread's author, the owner and operators resolve and reopen it", async () => {
  const legacy = { kind: "design", target: "box", x: 0.5, y: 0.5 };
  await db.database.query(`INSERT INTO artifacts_sql_comments (id, comment_id, thread_id, version, anchor, principal, author, body, created_at, resolved)
    VALUES (?, 'old', 'old', 1, ?, ?, 'Ana', 'Legacy', 1, 0)`, [id, JSON.stringify(legacy), who]);
  expect(await store.run({ op: "comments", who, id })).toMatchObject({ comments: [{ id: "old", anchor: legacy }] });
  await store.run({ op: "access", who, id, access: { readers: [ben, "web:cy"], readerRoles: { [ben]: "commenter", "web:cy": "commenter" } } });
  const mine = await store.run({ ...post, id, who: ben, author: "Ben" });
  if (!("comment" in mine)) throw new Error("comment failed");
  const reply = await store.run({ ...post, id, who: "web:cy", author: "Cy", threadId: mine.comment.threadId });
  if (!("comment" in reply)) throw new Error("reply failed");
  const resolve = (actor: string, commentId: string, resolved = true) => store.run({ op: "resolveComment", id, who: actor, commentId, resolved });
  // Only the thread's author, even when naming a reply of someone else's thread.
  expect(await resolve("web:cy", mine.comment.id)).toEqual(forbidden);
  expect(await resolve("web:cy", reply.comment.id)).toEqual(forbidden);
  expect(await resolve(ben, "old")).toEqual(forbidden);
  expect(await resolve(ben, reply.comment.id)).toEqual({ ok: true, resolved: true });
  expect(await resolve(ben, mine.comment.id, false)).toEqual({ ok: true, resolved: false });
  expect(await resolve("dashboard:ops", mine.comment.id)).toEqual({ ok: true, resolved: true });
  expect(await resolve(who, mine.comment.id, false)).toEqual({ ok: true, resolved: false });
  expect(await resolve("dashboard:ops", "old")).toEqual({ ok: true, resolved: true });
  // Downgraded to viewer: no longer resolves. Deleting the first message leaves the thread to managers.
  await store.run({ op: "access", who, id, access: { readers: [ben, "web:cy"], readerRoles: { "web:cy": "commenter" } } });
  expect(await resolve(ben, mine.comment.id)).toEqual(forbidden);
  await store.run({ op: "access", who, id, access: { readers: [ben, "web:cy"], readerRoles: { [ben]: "commenter", "web:cy": "commenter" } } });
  expect((await store.run({ op: "deleteComment", id, who: ben, commentId: mine.comment.id })).ok).toBe(true);
  expect(await resolve(ben, reply.comment.id)).toEqual(forbidden);
  expect(await resolve(who, reply.comment.id)).toEqual({ ok: true, resolved: true });
  // Earlier revisions' threads stay out of a non-manager's reach.
  const own = await store.run({ ...post, id, who: ben, author: "Ben" });
  if (!("comment" in own)) throw new Error("comment failed");
  await store.run({ op: "revise", who, id, manifest, expected: 1 });
  expect(await resolve(ben, own.comment.id)).toEqual(missing);
});
