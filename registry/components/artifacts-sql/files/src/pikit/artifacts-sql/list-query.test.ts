import { afterEach, beforeEach, expect, test } from "bun:test";
import type { AppContext } from "@pikit/core";
import type { ArtifactAction, ArtifactInfo, BlobStore, ProjectStore } from "@pikit/contracts";
import { openSqliteDatabase } from "@pikit/pi-adapter/testing";
import { excerptOf } from "./list-query.ts";
import { createService } from "./service.ts";
import { createArtifactStore } from "./store.ts";
import type { Action, Artifact, Manifest, Result } from "./types.ts";

const ana = "web:ana";
const ben = "web:ben";
const html = (title: string, extra: Manifest["files"] = []): Manifest => ({
  title, kind: "html", entry: "index.html", files: [{ path: "index.html", key: `k-${title.replace(/[^a-z0-9]/gi, "")}`, size: 1, type: "text/html" }, ...extra],
});
const doc = (title: string, text: string): Manifest => ({
  title, kind: "document", entry: "index.html", files: [{ path: "index.html", key: `d-${title.replace(/[^a-z0-9]/gi, "")}`, size: 1, type: "text/html; charset=utf-8" }],
  source: { kind: "document", format: 2, value: [{ type: "h1", id: "h", children: [{ text: "Heading" }] }, { type: "p", id: "p", children: [{ text }] }] },
});
let db: ReturnType<typeof openSqliteDatabase>;
let run: (a: Action) => Promise<Result>;
let clock = 1_000;
beforeEach(() => {
  db = openSqliteDatabase(":memory:", { durableObjectLimits: true });
  run = createArtifactStore(db.database).run;
});
afterEach(() => db.close());
async function item(action: Action): Promise<Artifact> {
  const result = await run(action);
  if (!("artifact" in result)) throw new Error(`expected artifact, got ${JSON.stringify(result)}`);
  return result.artifact;
}
async function list(action: Omit<Extract<Action, { op: "list" }>, "op">) {
  const result = await run({ op: "list", ...action });
  if (!("artifacts" in result)) throw new Error(`expected list, got ${JSON.stringify(result)}`);
  return result.artifacts;
}
/** Saves at distinct, increasing times so the default order is deterministic. */
async function create(who: string, manifest: Manifest) {
  const real = Date.now;
  Date.now = () => (clock += 10);
  try { return await item({ op: "create", who, manifest }); } finally { Date.now = real; }
}

test("q is a case-insensitive literal title substring; kind, owner and sort filter before paging", async () => {
  const a = await create(ana, html("Brief 100% Q1"));
  const b = await create(ana, doc("brief_q2", "Hello"));
  const c = await create(ben, html("Banners"));
  await item({ op: "access", who: ben, id: c.id, access: { readers: [ana] } });
  const ids = (items: Artifact[]) => items.map((each) => each.title);
  expect(ids(await list({ who: ana }))).toEqual(["Banners", "brief_q2", "Brief 100% Q1"]);
  expect(ids(await list({ who: ana, q: "BRIEF" }))).toEqual(["brief_q2", "Brief 100% Q1"]);
  // LIKE wildcards are plain characters.
  expect(ids(await list({ who: ana, q: "%" }))).toEqual(["Brief 100% Q1"]);
  expect(ids(await list({ who: ana, q: "_" }))).toEqual(["brief_q2"]);
  expect(ids(await list({ who: ana, q: "f_q" }))).toEqual(["brief_q2"]);
  expect(ids(await list({ who: ana, q: "f%q" }))).toEqual([]);
  expect(ids(await list({ who: ana, kind: "document" }))).toEqual(["brief_q2"]);
  expect(ids(await list({ who: ana, owner: "me" }))).toEqual(["brief_q2", "Brief 100% Q1"]);
  expect(ids(await list({ who: ana, owner: "shared" }))).toEqual(["Banners"]);
  expect(ids(await list({ who: ana, sort: "title" }))).toEqual(["Banners", "Brief 100% Q1", "brief_q2"]);
  // Access changes move updated_at, never created_at.
  await item({ op: "access", who: ana, id: a.id, access: {} });
  expect(ids(await list({ who: ana }))[0]).toBe("Brief 100% Q1");
  expect(ids(await list({ who: ana, sort: "created" }))).toEqual(["Banners", "brief_q2", "Brief 100% Q1"]);
  // Paging counts only matching rows.
  expect(ids(await list({ who: ana, q: "brief", limit: 1, offset: 1 }))).toEqual(["brief_q2"]);
  expect(ids(await list({ who: ben, owner: "shared" }))).toEqual([]);
  for (const bad of [{ q: "" }, { q: "x".repeat(257) }, { q: "a\u0000" }, { kind: "design" }, { owner: "all" }, { sort: "size" }]) {
    expect(await run({ op: "list", who: ana, ...bad } as Action)).toEqual({ ok: false, error: "invalid" });
  }
  expect(b.kind).toBe("document");
});

test("excerpts come from the head's source, are refreshed by a revision and removed with the artifact", async () => {
  const long = "word ".repeat(100).trim();
  const d = await create(ana, doc("Notes", long));
  const [first] = await list({ who: ana });
  expect(first!.excerpt!.startsWith("Heading word word")).toBe(true);
  expect(first!.excerpt!.length).toBeLessThanOrEqual(161);
  expect(first!.excerpt!.endsWith("…")).toBe(true);
  // Single reads carry no summaries.
  expect(await item({ op: "get", who: ana, id: d.id })).not.toHaveProperty("excerpt");
  await item({ op: "revise", who: ana, id: d.id, expected: 1, manifest: doc("Notes", "Short now") });
  expect((await list({ who: ana }))[0]!.excerpt).toBe("Heading Short now");
  const rows = () => db.database.transaction(async (tx) => tx.query("SELECT id FROM artifacts_sql_summaries"));
  expect(await rows()).toHaveLength(1);
  await run({ op: "remove", who: ana, id: d.id });
  expect(await rows()).toEqual([]);
  expect(excerptOf({ kind: "document", blocks: [{ id: "a", type: "paragraph", text: " old  format " }] })).toBe("old format");
  expect(excerptOf({ kind: "document", format: 2, value: [] })).toBeUndefined();
  expect(excerptOf("<p>no</p>")).toBeUndefined();
});

test("a bundle-root thumbnail of an allowed type and size is flagged on list and detail; others are not", async () => {
  const png = { path: "thumbnail.png", key: "t", size: 512 * 1024, type: "image/png" };
  const a = await create(ana, html("A", [png]));
  const big = await create(ana, html("B", [{ ...png, size: 512 * 1024 + 1 }]));
  const nested = await create(ana, html("C", [{ ...png, path: "x/thumbnail.png" }]));
  const svg = await create(ana, html("D", [{ path: "thumbnail.png", key: "s", size: 10, type: "image/svg+xml" }]));
  const flagged = (await list({ who: ana })).filter((each) => each.thumbnail).map((each) => each.id);
  expect(flagged).toEqual([a.id]);
  expect(await item({ op: "get", who: ana, id: a.id })).toMatchObject({ thumbnail: true });
  for (const each of [big, nested, svg]) expect(each).not.toHaveProperty("thumbnail");
});

test("named readers and a project coexist: the higher role wins and a named grant survives leaving the project", async () => {
  const a = await create(ana, html("Shared"));
  const access: NonNullable<Artifact["access"]> = { project: "p1", projectRole: "editor", readers: [ben], readerRoles: { [ben]: "commenter" } };
  expect(await run({ op: "access", who: ana, id: a.id, access })).toMatchObject({ ok: false, error: "forbidden" });
  const owner = await item({ op: "access", who: ana, projects: ["p1"], id: a.id, access });
  expect(owner.access).toEqual(access);
  expect(await item({ op: "get", who: ben, projects: ["p1"], id: a.id })).toMatchObject({ role: "editor", direct: "commenter", access: { project: "p1" } });
  expect(await item({ op: "get", who: ben, id: a.id })).toMatchObject({ role: "commenter" });
  expect(await item({ op: "get", who: "web:cy", projects: ["p1"], id: a.id })).toMatchObject({ role: "editor" });
  expect(await item({ op: "get", who: "web:cy", projects: ["p1"], id: a.id })).not.toHaveProperty("direct");
  expect(await run({ op: "get", who: "web:cy", id: a.id })).toEqual({ ok: false, error: "not_found" });

  // The service rechecks membership: a non-member keeps only the named grant, others lose the item.
  let members = ["web:cy"];
  const projects = {
    async locate(id: string) { return id === "p1" ? "space" : undefined; },
    async get(_space: string, caller: { kind: string; principals?: { channel: string; id: string }[] }) {
      const id = caller.principals?.[0] ? `web:${caller.principals[0].id}` : "";
      return members.includes(id) ? { id: "p1" } : undefined;
    },
    async list() { return { items: [{ id: "p1" }] }; },
  } as unknown as ProjectStore;
  const { service } = createService({
    domains: ["preview.example.org"], ask: run, blob: () => ({}) as BlobStore, tickets: () => { throw new Error("no preview"); },
    projects: () => projects, principals: () => undefined,
  });
  const call = (action: ArtifactAction) => service.run(action, {} as AppContext);
  const listed = async (who: string) => {
    const result = await call({ op: "list", who });
    return "artifacts" in result ? result.artifacts : [];
  };
  expect(await listed(ben)).toEqual([expect.objectContaining({ role: "commenter" })]);
  expect((await listed(ben))[0]).not.toHaveProperty("direct");
  expect((await listed(ben))[0]).not.toHaveProperty("access");
  expect(await listed("web:cy")).toEqual([expect.objectContaining({ role: "editor" })]);
  members = [ben];
  expect(await listed(ben)).toEqual([expect.objectContaining({ role: "editor" })]);
  expect(await listed("web:cy")).toEqual([]);
  expect(await call({ op: "get", who: ben, id: a.id })).toMatchObject({ artifact: { role: "editor" } });
  expect(await call({ op: "get", who: "web:cy", id: a.id })).toEqual({ ok: false, error: "not_found" });
  // Internal ops are never accepted from a caller.
  expect(await call({ op: "count", who: ana, id: a.id, version: 1, updatedAt: 0, count: 9 } as unknown as ArtifactAction)).toEqual({ ok: false, error: "invalid" });
  // Removing the people leaves the project alone, and the reverse.
  expect((await item({ op: "access", who: ana, projects: ["p1"], id: a.id, access: { project: "p1" } })).access).toEqual({ project: "p1", projectRole: "viewer" });
  expect((await item({ op: "access", who: ana, id: a.id, access: { readers: [ben] } })).access).toEqual({ readers: [ben], readerRoles: { [ben]: "viewer" } });
});

test("gallery counts are read once per head through the reader's own checks and recorded", async () => {
  const bytes = new Map<string, Uint8Array>();
  let reads = 0;
  const blob = { async get(key: string) { reads++; const value = bytes.get(key); return value && { bytes: value }; } } as BlobStore;
  const { service } = createService({
    domains: ["preview.example.org"], ask: run, blob: () => blob, tickets: () => { throw new Error("no preview"); },
    projects: () => undefined, principals: () => undefined,
  });
  const json = new TextEncoder().encode(JSON.stringify({ items: [{ id: "a", title: "A", src: "a.png" }, { id: "b", title: "B", src: "a.png" }] }));
  bytes.set("json", json);
  const files = [
    { path: "a.png", key: "png", size: 1, type: "image/png" },
    { path: "artifact.json", key: "json", size: json.length, type: "application/json" },
  ];
  const counted = await create(ana, { title: "With", kind: "gallery", entry: "a.png", files });
  const bare = await create(ana, { title: "Without", kind: "gallery", entry: "a.png", files: [files[0]!] });
  const page = async () => {
    const result = await service.run({ op: "list", who: ana }, {} as AppContext);
    return "artifacts" in result ? result.artifacts : [];
  };
  const byId = (items: ArtifactInfo[], id: string) => items.find((each) => each.id === id)!;
  let items = await page();
  expect(byId(items, counted.id).count).toBe(2);
  expect(byId(items, bare.id)).not.toHaveProperty("count");
  expect(byId(items, counted.id)).not.toHaveProperty("uncounted");
  expect(reads).toBe(1);
  items = await page();
  expect(byId(items, counted.id).count).toBe(2);
  expect(reads).toBe(1);
  // An invalid artifact.json means no count, recorded too.
  bytes.set("bad", new TextEncoder().encode("{}"));
  await item({ op: "revise", who: ana, id: counted.id, expected: 1, manifest: { title: "With", kind: "gallery", entry: "a.png", files: [files[0]!, { ...files[1]!, key: "bad", size: 2 }] } });
  expect(byId(await page(), counted.id)).not.toHaveProperty("count");
  expect(byId(await page(), counted.id)).not.toHaveProperty("count");
  expect(reads).toBe(2);
});

test("filters and summaries stay within 100 bindings with many aliases and projects", async () => {
  const also = Array.from({ length: 15 }, (_, i) => `tg:${i}`);
  const projects = Array.from({ length: 500 }, (_, i) => `p${i}`);
  const mine = await create(ana, doc("Mine", "text"));
  const theirs = await create(ben, html("Theirs"));
  await item({ op: "access", who: ben, projects: ["p499"], id: theirs.id, access: { project: "p499", readers: ["tg:3"] } });
  for (const count of [0, 40, 64, 70, 500]) {
    const caller = { who: ana, also, projects: projects.slice(0, count) };
    const titles = (await list({ ...caller, q: "i", kind: "html", owner: "shared", sort: "title" })).map((each) => each.title);
    expect(titles).toEqual(["Theirs"]);
    expect((await list({ ...caller, owner: "me", q: "m" })).map((each) => each.id)).toEqual([mine.id]);
  }
  const other = await create("web:zed", html("Hidden"));
  await item({ op: "access", who: "web:zed", projects: ["p7"], id: other.id, access: { project: "p7" } });
  expect((await list({ who: ana, also, projects: projects.slice(100), q: "hidden" }))).toEqual([]);
  expect((await list({ who: ana, also, projects: projects.slice(0, 100), q: "hidden" })).map((each) => each.id)).toEqual([other.id]);
});

test("project: only that project's artifacts the caller may read, filtered before paging, the service asking membership in it alone", async () => {
  const titles = (items: Artifact[]) => items.map((each) => each.title);
  const a = await create(ana, html("A p1"));
  const b = await create(ana, html("B p2"));
  await create(ana, html("C none"));
  const d = await create(ben, html("D p1"));
  const e = await create(ben, html("E p2"));
  await item({ op: "access", who: ana, projects: ["p1"], id: a.id, access: { project: "p1" } });
  await item({ op: "access", who: ana, projects: ["p2"], id: b.id, access: { project: "p2" } });
  await item({ op: "access", who: ben, projects: ["p1"], id: d.id, access: { project: "p1" } });
  await item({ op: "access", who: ben, projects: ["p2"], id: e.id, access: { project: "p2", readers: [ana] } });
  expect(titles(await list({ who: ana, projects: ["p1"], project: "p1" }))).toEqual(["D p1", "A p1"]);
  expect(titles(await list({ who: ana, projects: ["p1"], project: "p1", limit: 1 }))).toEqual(["D p1"]);
  expect(titles(await list({ who: ana, projects: ["p1"], project: "p1", limit: 1, offset: 1 }))).toEqual(["A p1"]);
  // Not a member: only what is owned or named.
  expect(titles(await list({ who: ana, project: "p1" }))).toEqual(["A p1"]);
  expect(titles(await list({ who: ana, project: "p2" }))).toEqual(["E p2", "B p2"]);
  expect(titles(await list({ who: "web:cy", project: "p2" }))).toEqual([]);
  expect(titles(await list({ who: ana, projects: ["p1"], project: "p1", owner: "shared" }))).toEqual(["D p1"]);
  for (const project of ["", "a b", "x".repeat(129), 7 as unknown as string]) {
    expect(await run({ op: "list", who: ana, project })).toEqual({ ok: false, error: "invalid" });
  }
  // Within 100 bindings with many aliases and projects.
  const also = Array.from({ length: 15 }, (_, i) => `tg:${i}`);
  const many = Array.from({ length: 500 }, (_, i) => `p${i}`);
  expect(titles(await list({ who: ana, also, projects: many, project: "p1", q: "p" }))).toEqual(["D p1", "A p1"]);
  expect(titles(await list({ who: ana, also, projects: many.slice(0, 60), project: "p1", q: "p", kind: "html", sort: "title" }))).toEqual(["A p1", "D p1"]);

  let members = ["web:cy"];
  const asked: string[] = [];
  const projects = {
    async locate(id: string) { asked.push(id); return id === "p1" || id === "p2" ? id : undefined; },
    async get(space: string, caller: { principals?: { id: string }[] }) {
      return members.includes(`web:${caller.principals?.[0]?.id}`) ? { id: space } : undefined;
    },
    async list() { throw new Error("a project's page needs no project list"); },
  } as unknown as ProjectStore;
  const { service } = createService({
    domains: ["preview.example.org"], ask: run, blob: () => ({}) as BlobStore, tickets: () => { throw new Error("no preview"); },
    projects: () => projects, principals: () => undefined,
  });
  const listed = async (who: string, project: string) => {
    const result = await service.run({ op: "list", who, project }, {} as AppContext);
    return "artifacts" in result ? result.artifacts.map((each) => each.title) : result;
  };
  expect(await listed("web:cy", "p1")).toEqual(["D p1", "A p1"]);
  expect(asked).toEqual(["p1"]);
  members = [];
  expect(await listed("web:cy", "p1")).toEqual([]);
  expect(await listed(ana, "p1")).toEqual(["A p1"]);
  expect(await listed(ana, "p2")).toEqual(["E p2", "B p2"]);
  expect(await listed(ana, "bad id")).toEqual({ ok: false, error: "invalid" });
});
