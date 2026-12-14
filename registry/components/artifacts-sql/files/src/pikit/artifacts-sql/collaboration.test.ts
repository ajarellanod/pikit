import { afterEach, expect, spyOn, test } from "bun:test";
import type { AppContext } from "@pikit/core";
import type { ArtifactAction, ArtifactResult, BlobStore, ProjectStore } from "@pikit/contracts";
import { openSqliteDatabase } from "@pikit/pi-adapter/testing";
import { type DocumentV2, markdownOfDocument, replaceBlock } from "./document.ts";
import { createService } from "./service.ts";
import { COALESCE_WINDOW, createArtifactStore } from "./store.ts";
import { createTickets } from "./tickets.ts";

const ana = "web:ana";
const ben = "web:ben";
const cy = "web:cy";
const host = "preview.example.org";
const MINUTE = 60_000;
const doc = (...texts: string[]): DocumentV2 => ({
  kind: "document", format: 2, value: texts.map((text, i) => ({ type: "p", id: `b${i + 1}`, children: [{ text }] })),
});
const close: (() => void)[] = [];
afterEach(() => { for (const release of close.splice(0)) release(); });

async function fixture(options: { members?: Set<string>; project?: string } = {}) {
  const sqlite = openSqliteDatabase(":memory:", { durableObjectLimits: true });
  close.push(() => sqlite.close());
  const store = createArtifactStore(sqlite.database);
  const bytes = new Map<string, string>();
  const blob = {
    async put(key: string, value: Uint8Array) { bytes.set(key, new TextDecoder().decode(value)); },
    async delete(key: string) { bytes.delete(key); },
  } as BlobStore;
  const members = options.members ?? new Set<string>();
  type Caller = { kind: string; principals?: { channel: string; id: string }[] };
  const inProject = (caller: Caller) => caller.kind === "operator" || !!caller.principals?.some((p) => members.has(`${p.channel}:${p.id}`));
  const projects = {
    locate: async (id: string) => id === "team" ? "space" : undefined,
    get: async (_space: string, caller: Caller) => inProject(caller) ? { id: "team" } : undefined,
    list: async () => ({ items: [{ id: "team" }] }),
    members: async (_space: string, _page: unknown, caller: Caller) => {
      if (!inProject(caller)) throw new Error("forbidden");
      return { items: [...members, "tg:9"].map((p) => ({ principal: { channel: p.split(":")[0], id: p.split(":")[1] } })) };
    },
  } as unknown as ProjectStore;
  const tickets = await createTickets("x".repeat(32), host);
  const { service } = createService({
    domains: [host], ask: store.run, blob: () => blob, tickets: () => tickets,
    principals: () => undefined, projects: () => options.members ? projects : undefined,
  });
  const ctx = { clock: { now: () => Date.now() } } as AppContext;
  const run = (action: ArtifactAction) => service.run(action, ctx);
  const created = await run({ op: "create", who: ana, kind: "document", title: "Brief", source: doc("One", "Two") });
  if (!("artifact" in created)) throw new Error("create failed");
  const { id } = created.artifact;
  const save = async (who: string, expected: number, ...texts: string[]) =>
    await run({ op: "update", who, id, expected, kind: "document", title: "Brief", source: doc(...texts) });
  const keys = async () => (await sqlite.database.query<{ version: number; key: string }>(
    "SELECT version, key FROM artifacts_sql_files WHERE id = ? ORDER BY version", [id]));
  return { sqlite, store, run, id, save, keys, bytes };
}

const saved = (result: ArtifactResult) => {
  if (!("artifact" in result)) throw new Error(`expected an artifact, got ${JSON.stringify(result)}`);
  return { version: result.artifact.version, coalesced: result.coalesced };
};

test("a same-author save within ten minutes of a revision's first save replaces it in place", async () => {
  let now = Date.now();
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  try {
    const { run, id, save, keys, store } = await fixture();
    // Version 1 is never replaced.
    expect(saved(await save(ana, 1, "v2"))).toEqual({ version: 2, coalesced: false });
    const [, before] = await keys();
    now += 9 * MINUTE;
    expect(saved(await save(ana, 2, "v2 again"))).toEqual({ version: 2, coalesced: true });
    const after = await keys();
    expect(after).toHaveLength(2);
    expect(after[1]!.key).not.toBe(before!.key);
    expect(await store.run({ op: "source", who: ana, id })).toMatchObject({ source: doc("v2 again"), artifact: { version: 2, updatedAt: now } });
    expect(await store.run({ op: "history", who: ana, id })).toMatchObject({ history: [{ version: 2, createdAt: now, author: ana }, { version: 1 }] });
    // Optimistic concurrency is unchanged: the head is still version 2.
    expect(await save(ana, 1, "stale")).toEqual({ ok: false, error: "conflict" });
    expect(await save(ana, 3, "ahead")).toEqual({ ok: false, error: "conflict" });
    // The window runs from the revision's first save, not from the last coalesced one.
    now += 2 * MINUTE;
    expect(saved(await save(ana, 2, "v3"))).toEqual({ version: 3, coalesced: false });
    now += COALESCE_WINDOW + 1;
    expect(saved(await save(ana, 3, "v4"))).toEqual({ version: 4, coalesced: false });
    // Another author's head is never replaced, nor is theirs by the owner.
    await run({ op: "access", who: ana, id, access: { readers: [ben], readerRoles: { [ben]: "editor" } } });
    expect(saved(await save(ben, 4, "ben"))).toEqual({ version: 5, coalesced: false });
    expect(saved(await save(ana, 5, "ana"))).toEqual({ version: 6, coalesced: false });
    expect(saved(await save(ana, 6, "ana again"))).toEqual({ version: 6, coalesced: true });
  } finally {
    clock.mockRestore();
  }
});

test("publication pins, guest invitations, comments and restores keep a revision from being replaced", async () => {
  const { run, id, save, sqlite } = await fixture();
  expect(saved(await save(ana, 1, "v2"))).toEqual({ version: 2, coalesced: false });
  await run({ op: "publish", who: ana, id, host, version: 2 });
  expect(saved(await save(ana, 2, "v3"))).toEqual({ version: 3, coalesced: false });
  // An expired publication pins nothing.
  await run({ op: "publish", who: ana, id, host, version: 3, expiresAt: Date.now() + 1 });
  await Bun.sleep(5);
  expect(saved(await save(ana, 3, "v3 again"))).toEqual({ version: 3, coalesced: true });
  await run({ op: "unpublish", who: ana, id });
  await sqlite.database.run(`INSERT INTO artifacts_sql_guests (invitation, id, version, owner, email, created_at, expires_at, state, attempts)
    VALUES ('inv', ?, 3, ?, 'guest@example.org', 0, ?, 'pending', 0)`, [id, ana, Date.now() + MINUTE]);
  expect(saved(await save(ana, 3, "v4"))).toEqual({ version: 4, coalesced: false });
  expect((await run({ op: "comment", who: ana, id, version: 4, author: "Ana", text: "Check" })).ok).toBe(true);
  expect(saved(await save(ana, 4, "v5"))).toEqual({ version: 5, coalesced: false });
  expect(await run({ op: "restore", who: ana, id, version: 1, expected: 5 })).toEqual({ ok: true, restored: 6 });
  expect(saved(await save(ana, 6, "v7"))).toEqual({ version: 7, coalesced: false });
  expect(await run({ op: "history", who: ana, id, limit: 2 })).toMatchObject({ history: [{ version: 7 }, { version: 6, restoredFrom: 1 }] });
  expect((await run({ op: "history", who: ana, id, limit: 1 }) as { history: object[] }).history[0]).not.toHaveProperty("restoredFrom");
});

test("owners and operators get a revision's source for comparing; readers never do; uploads have none", async () => {
  const { run, id, save, store } = await fixture();
  await save(ana, 1, "Second");
  await run({ op: "access", who: ana, id, access: { readers: [ben], readerRoles: { [ben]: "editor" } } });
  for (const who of [ana, "dashboard:ops"]) {
    expect(await run({ op: "revision", who, id, version: 1 })).toMatchObject({ revision: { version: 1 }, source: doc("One", "Two") });
  }
  // Editors may preview an older revision (B10), never its source or author.
  const preview = await run({ op: "revision", who: ben, id, version: 1 });
  expect(preview).toMatchObject({ ok: true, revision: { version: 1 } });
  expect(preview).not.toHaveProperty("source");
  expect(preview).not.toHaveProperty("revision.author");
  await run({ op: "access", who: ana, id, access: { readers: [ben] } });
  expect(await run({ op: "revision", who: ben, id, version: 1 })).toEqual({ ok: false, error: "forbidden" });
  const html = await store.run({ op: "create", who: ana, manifest: { title: "Site", kind: "html", entry: "index.html", files: [{ path: "index.html", key: "k", size: 1, type: "text/html" }] } });
  if (!("artifact" in html)) throw new Error("create failed");
  expect(await run({ op: "revision", who: ana, id: html.artifact.id, version: 1 })).not.toHaveProperty("source");
});

test("mentions keep only people with access now, once each and never the author; any reader lists them", async () => {
  const { run, id } = await fixture();
  await run({ op: "access", who: ana, id, access: { readers: [ben, cy, "tg:1"], readerRoles: { [ben]: "commenter" } } });
  const post = { op: "comment", id, who: ben, version: 1, author: "Ben", text: "@Ana @Cy look" } as const;
  const mentions = [{ principal: ana, name: "Ana" }, { principal: cy }, { principal: "web:dan", name: "Dan" }, { principal: ben }, { principal: ana, name: "Other" }];
  const result = await run({ ...post, mentions });
  expect(result).toMatchObject({ ok: true, mentioned: [ana, cy], comment: { mentions: [{ principal: ana, name: "Ana" }, { principal: cy }] } });
  expect(await run({ op: "comments", id, who: cy })).toMatchObject({ comments: [{ mentions: [{ principal: ana, name: "Ana" }, { principal: cy }] }] });
  expect(await run({ ...post, mentions: [{ principal: "web:dan" }] })).toMatchObject({ mentioned: [], comment: { text: post.text } });
  expect((await run({ ...post, mentions: [{ principal: "web:dan" }] }) as { comment: object }).comment).not.toHaveProperty("mentions");
  for (const bad of [
    Array.from({ length: 11 }, (_, i) => ({ principal: `web:p${i}` })), [{ principal: "tg:1" }], [{ principal: "web:a b" }],
    [{ principal: ana, name: "ana@example.org" }], [{ principal: ana, name: " Ana" }], [{ principal: ana, email: "x" }], ["web:ana"], {},
  ]) expect(await run({ ...post, mentions: bad } as never)).toEqual({ ok: false, error: "invalid" });
  expect(await run({ ...post, members: [cy] } as never)).toEqual({ ok: false, error: "invalid" });
  for (const who of [ana, ben, "dashboard:ops"]) expect(await run({ op: "people", who, id })).toEqual({ ok: true, people: [ana, ben, cy] });
  expect(await run({ op: "people", who: "web:dan", id })).toEqual({ ok: false, error: "not_found" });
});

test("project artifacts mention and list current members only", async () => {
  const members = new Set([ana, ben, cy]);
  const { run, id } = await fixture({ members });
  expect((await run({ op: "access", who: ana, id, access: { project: "team", projectRole: "commenter" } })).ok).toBe(true);
  members.delete(cy);
  const post: ArtifactAction = { op: "comment", id, who: ben, version: 1, author: "Ben", text: "hi", mentions: [{ principal: ana }, { principal: cy }, { principal: "web:dan" }] };
  expect(await run(post)).toMatchObject({ mentioned: [ana] });
  expect(await run({ op: "people", who: ben, id })).toEqual({ ok: true, people: [ana, ben] });
  members.delete(ben);
  expect(await run({ op: "people", who: ben, id })).toEqual({ ok: false, error: "not_found" });
});

test("suggestions: commenters propose a block's Markdown; editors apply it once, as one revision", async () => {
  let now = Date.now();
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  try {
    const { run, id, save, store } = await fixture();
    await run({ op: "access", who: ana, id, access: { readers: [ben, cy], readerRoles: { [ben]: "commenter", [cy]: "editor" } } });
    const anchor = { kind: "document", target: "b1", quote: "One" } as const;
    const post = { op: "comment", id, who: ben, version: 1, author: "Ben", text: "Better", anchor, suggestion: { target: "b1", markdown: "Uno **bold**\n\n- extra" } } as const;
    for (const bad of [
      { anchor: undefined }, { anchor: { ...anchor, target: "b2" } }, { anchor: { kind: "page", target: "page", x: 0, y: 0 } },
      { suggestion: { target: "b1", markdown: " " } }, { suggestion: { target: "b 1", markdown: "x" } }, { suggestion: { target: "b1", markdown: "x", extra: 1 } },
      { suggestion: { target: "b1", markdown: "é".repeat(8193) } }, { suggestion: { target: "b1", markdown: "a" + String.fromCharCode(0) } },
    ]) expect(await run({ ...post, ...bad } as never)).toEqual({ ok: false, error: "invalid" });
    const made = await run(post);
    if (!("comment" in made)) throw new Error("comment failed");
    expect(made.comment.suggestion).toEqual(post.suggestion);
    expect(await run({ ...post, threadId: made.comment.threadId, anchor: undefined } as never)).toEqual({ ok: false, error: "invalid" });
    const apply = { op: "applySuggestion", id, commentId: made.comment.id, expected: 1 } as const;
    expect(await run({ ...apply, who: ben })).toEqual({ ok: false, error: "forbidden" });
    expect(await run({ ...apply, who: "web:dan" })).toEqual({ ok: false, error: "not_found" });
    expect(await run({ ...apply, who: cy, expected: 2 })).toEqual({ ok: false, error: "conflict" });
    expect(await run({ ...apply, who: cy, commentId: "missing" })).toEqual({ ok: false, error: "not_found" });
    expect(saved(await run({ ...apply, who: cy }))).toEqual({ version: 2, coalesced: false });
    const head = await store.run({ op: "source", who: ana, id });
    if (!("source" in head)) throw new Error("no source");
    const value = (head.source as DocumentV2).value;
    expect(value.map((b) => b.id)).toEqual(["b1", value[1]!.id, "b2"]);
    expect(markdownOfDocument(head.source as DocumentV2)).toBe("Uno **bold**\n\n- extra\n\nTwo\n");
    expect(await run({ op: "comments", id, who: ana })).toMatchObject({ comments: [{ resolved: true, suggestion: { ...post.suggestion, appliedVersion: 2 } }] });
    expect(await run({ ...apply, who: ana, expected: 2 })).toEqual({ ok: false, error: "conflict" });
    // On an older revision now: managers still apply the next one, coalescing with their own fresh save.
    const second = await run({ ...post, who: ana, author: "Ana", version: 2, anchor: { kind: "document", target: "b2" }, suggestion: { target: "b2", markdown: "Dos" } });
    if (!("comment" in second)) throw new Error("comment failed");
    expect(saved(await save(ana, 2, "Uno", "Two"))).toEqual({ version: 3, coalesced: false });
    now += MINUTE;
    expect(saved(await save(ana, 3, "Uno", "Two!"))).toEqual({ version: 3, coalesced: true });
    expect(await run({ ...apply, who: cy, commentId: second.comment.id, expected: 3 })).toEqual({ ok: false, error: "not_found" });
    expect(saved(await run({ ...apply, who: ana, commentId: second.comment.id, expected: 3 }))).toEqual({ version: 3, coalesced: true });
    expect(await store.run({ op: "source", who: ana, id })).toMatchObject({ source: doc("Uno", "Dos") });
    // A removed block cannot take a suggestion.
    const third = await run({ ...post, who: ana, author: "Ana", version: 3, anchor: { kind: "document", target: "b2" }, suggestion: { target: "b2", markdown: "Tres" } });
    if (!("comment" in third)) throw new Error("comment failed");
    await save(ana, 3, "Only");
    expect(await run({ ...apply, who: ana, commentId: third.comment.id, expected: 4 })).toEqual({ ok: false, error: "conflict" });
  } finally {
    clock.mockRestore();
  }
});

test("replaceBlock keeps the target id, gives new blocks unused ids and refuses a missing block", () => {
  const source = doc("One", "Two");
  const next = replaceBlock(source, "b2", "# Title\n\npara")!;
  expect(next.value.map((b) => b.type)).toEqual(["p", "h1", "p"]);
  expect(next.value[1]!.id).toBe("b2");
  expect(new Set(next.value.map((b) => b.id)).size).toBe(3);
  expect(replaceBlock(source, "nope", "x")).toBeUndefined();
});

test("replaceBlock with plain text keeps the block's kind: a list item stays one, a heading too", () => {
  const source: DocumentV2 = { kind: "document", format: 2, value: [
    { type: "p", id: "l1", indent: 1, listStyleType: "disc", children: [{ text: "Young professionals, 25–40" }] },
    { type: "h2", id: "h1", children: [{ text: "Audience" }] },
  ] };
  const list = replaceBlock(source, "l1", "Young professionals, 25–45")!;
  expect(list.value[0]).toEqual({ type: "p", id: "l1", indent: 1, listStyleType: "disc", children: [{ text: "Young professionals, 25–45" }] });
  expect(replaceBlock(source, "h1", "Who")!.value[1]).toEqual({ type: "h2", id: "h1", children: [{ text: "Who" }] });
  // Markdown that names another kind still wins.
  expect(replaceBlock(source, "h1", "# Who")!.value[1]!.type).toBe("h1");
});
