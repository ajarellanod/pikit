import { afterEach, expect, spyOn, test } from "bun:test";
import type { AppContext } from "@pikit/core";
import type { ArtifactAction, ArtifactResult, BlobStore, ProjectStore } from "@pikit/contracts";
import { openSqliteDatabase } from "@pikit/pi-adapter/testing";
import { audienceCovers, createService } from "./service.ts";
import { createArtifactStore } from "./store.ts";
import { MAX_REQUESTS_PER_HOUR } from "./requests.ts";
import type { Manifest, Result } from "./types.ts";

const ana = "web:ana";
const ben = "web:ben";
const cy = "web:cy";
const ops = "dashboard:ops";
const requested = { ok: true, requested: true } as const;
const doc = { kind: "document", format: 2, value: [{ type: "p", id: "b1", children: [{ text: "Hello" }] }] };
const html: Manifest = { title: "Page", kind: "html", entry: "index.html", files: [{ path: "index.html", key: "page", size: 1, type: "text/html" }] };
const close: (() => void)[] = [];
afterEach(() => { for (const release of close.splice(0)) release(); });

function fixture(members = new Set<string>([ana])) {
  const sqlite = openSqliteDatabase(":memory:", { durableObjectLimits: true });
  close.push(() => sqlite.close());
  const store = createArtifactStore(sqlite.database);
  const blob = { async put() {}, async delete() {} } as unknown as BlobStore;
  type Caller = { kind: string; principals?: { channel: string; id: string }[] };
  const inProject = (caller: Caller) => caller.kind === "operator" || !!caller.principals?.some((p) => members.has(`${p.channel}:${p.id}`));
  const projects = {
    locate: async (id: string) => id === "team" ? "space" : undefined,
    get: async (_space: string, caller: Caller) => inProject(caller) ? { id: "team" } : undefined,
    list: async () => ({ items: [{ id: "team" }] }),
    members: async () => ({ items: [] }),
  } as unknown as ProjectStore;
  const { service, membership } = createService({
    domains: ["preview.example.org"], ask: store.run, blob: () => blob, tickets: () => { throw new Error("no preview"); },
    principals: () => undefined, projects: () => projects,
  });
  const ctx = { clock: { now: () => Date.now() }, logger: { warn() {} } } as unknown as AppContext;
  const run = (action: ArtifactAction) => service.run(action, ctx);
  return { sqlite, store, run, membership: (who: string, project: string) => membership(who, project, ctx), members };
}

const artifactOf = (result: ArtifactResult | Result) => {
  if (!("artifact" in result)) throw new Error(JSON.stringify(result));
  return result.artifact;
};

test("asking never reveals whether an artifact exists or is readable; only real requests are stored, once", async () => {
  const { run, sqlite, store } = fixture();
  const { id } = artifactOf(await run({ op: "create", who: ana, kind: "document", title: "Brief", source: doc }));
  const stored = async () => (await sqlite.database.query<{ n: number }>("SELECT COUNT(*) AS n FROM artifacts_sql_requests"))[0]!.n;
  // Unknown ids, the owner, and a reader who can already read it: the same answer, nothing stored.
  expect(await run({ op: "requestAccess", who: ben, id: "nope" })).toEqual(requested);
  expect(await run({ op: "requestAccess", who: ana, id })).toEqual(requested);
  await run({ op: "access", who: ana, id, access: { readers: [cy] } });
  expect(await run({ op: "requestAccess", who: cy, id })).toEqual(requested);
  expect(await stored()).toBe(0);
  // A real request tells the channel whom to notify; a repeat while pending does not.
  expect(await run({ op: "requestAccess", who: ben, id, message: "Please,\nthanks" })).toEqual({ ...requested, notify: { owner: ana, title: "Brief" } });
  expect(await run({ op: "requestAccess", who: ben, id, message: "again" })).toEqual(requested);
  expect(await stored()).toBe(1);
  // Bad input is refused before any lookup, the same for every id; operators never ask.
  for (const message of ["", "x".repeat(501), "a\u0000b", 3]) {
    expect(await run({ op: "requestAccess", who: ben, id, message } as unknown as ArtifactAction)).toEqual({ ok: false, error: "invalid" });
    expect(await run({ op: "requestAccess", who: ben, id: "nope", message } as unknown as ArtifactAction)).toEqual({ ok: false, error: "invalid" });
  }
  expect(await run({ op: "requestAccess", who: ops, id })).toEqual({ ok: false, error: "invalid" });
  expect(await store.run({ op: "requestAccess", who: ops, id })).toEqual({ ok: false, error: "invalid" });
  expect(await stored()).toBe(1);
  // The requester still cannot read it.
  expect(await run({ op: "get", who: ben, id })).toEqual({ ok: false, error: "not_found" });
});

test("owners and operators list and decide; approval adds or updates the named grant, denial only decides", async () => {
  const { run } = fixture();
  const { id } = artifactOf(await run({ op: "create", who: ana, kind: "document", title: "Brief", source: doc }));
  await run({ op: "access", who: ana, id, access: { readers: ["web:dee"], readerRoles: { "web:dee": "commenter" } } });
  await run({ op: "requestAccess", who: ben, id, message: "hi" });
  await run({ op: "requestAccess", who: cy, id });
  expect(artifactOf(await run({ op: "get", who: ana, id })).pendingRequests).toBe(2);
  expect(artifactOf(await run({ op: "get", who: ops, id })).pendingRequests).toBe(2);
  // Readers and strangers never see requests.
  expect(await run({ op: "requests", who: "web:dee", id })).toEqual({ ok: false, error: "forbidden" });
  expect(await run({ op: "requests", who: ben, id })).toEqual({ ok: false, error: "not_found" });
  expect(artifactOf(await run({ op: "get", who: "web:dee", id }))).not.toHaveProperty("pendingRequests");
  const listed = await run({ op: "requests", who: ana, id });
  if (!("requests" in listed)) throw new Error(JSON.stringify(listed));
  expect(listed.requests).toMatchObject([{ principal: ben, message: "hi" }, { principal: cy }]);
  expect(listed.requests[1]).not.toHaveProperty("message");
  const [first, second] = listed.requests;
  expect(await run({ op: "decideRequest", who: "web:dee", id, requestId: first!.id, approve: true })).toEqual({ ok: false, error: "forbidden" });
  expect(await run({ op: "decideRequest", who: ana, id, requestId: first!.id, approve: false, role: "editor" })).toEqual({ ok: false, error: "invalid" });
  expect(await run({ op: "decideRequest", who: ana, id, requestId: "f".repeat(48), approve: true })).toEqual({ ok: false, error: "not_found" });
  expect(await run({ op: "decideRequest", who: ana, id, requestId: first!.id, approve: true, role: "editor" }))
    .toEqual({ ok: true, decided: { id: first!.id, principal: ben, approved: true, role: "editor" } });
  expect(await run({ op: "decideRequest", who: ana, id, requestId: first!.id, approve: false })).toEqual({ ok: false, error: "conflict" });
  expect(await run({ op: "decideRequest", who: ops, id, requestId: second!.id, approve: false }))
    .toEqual({ ok: true, decided: { id: second!.id, principal: cy, approved: false } });
  expect(artifactOf(await run({ op: "get", who: ben, id }))).toMatchObject({ role: "editor" });
  expect(await run({ op: "get", who: cy, id })).toEqual({ ok: false, error: "not_found" });
  // Existing grants are kept.
  expect(artifactOf(await run({ op: "get", who: ana, id })).access).toEqual({
    readers: [ben, "web:dee"], readerRoles: { [ben]: "editor", "web:dee": "commenter" },
  });
  expect(artifactOf(await run({ op: "get", who: ana, id }))).not.toHaveProperty("pendingRequests");
  // Denied, they may ask again; a grant through `access` settles the request.
  await run({ op: "requestAccess", who: cy, id });
  await run({ op: "access", who: ana, id, access: { readers: [ben, cy] } });
  expect(await run({ op: "requests", who: ana, id })).toEqual({ ok: true, requests: [] });
});

test("at most 20 stored requests per principal per hour across artifacts; dropped ones answer the same", async () => {
  const { run, store, sqlite } = fixture();
  let now = 1_800_000_000_000;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  try {
    const ids: string[] = [];
    for (let i = 0; i < MAX_REQUESTS_PER_HOUR + 2; i++) ids.push(artifactOf(await store.run({ op: "create", who: ana, manifest: html })).id);
    for (const [i, id] of ids.entries()) {
      const result = await run({ op: "requestAccess", who: ben, id });
      expect(result).toEqual(i < MAX_REQUESTS_PER_HOUR ? { ...requested, notify: { owner: ana, title: "Page" } } : requested);
    }
    // Another person is not limited by ben.
    expect(await run({ op: "requestAccess", who: cy, id: ids.at(-1)! })).toMatchObject({ notify: { owner: ana } });
    now += 3_600_001;
    expect(await run({ op: "requestAccess", who: ben, id: ids.at(-1)! })).toMatchObject({ notify: { owner: ana } });
    // Removing an artifact removes its requests.
    await run({ op: "remove", who: ana, id: ids[0]! });
    expect((await sqlite.database.query("SELECT 1 FROM artifacts_sql_requests WHERE id = ?", [ids[0]!])).length).toBe(0);
  } finally {
    clock.mockRestore();
  }
});

test("a trusted project on create shares it with the project as editor, only for a current member", async () => {
  const { run, store, membership, members } = fixture(new Set([ana, ben]));
  const created = artifactOf(await run({ op: "create", who: ana, kind: "document", title: "Plan", source: doc, project: "team", assistant: "helper" }));
  expect(created.access).toEqual({ project: "team", projectRole: "editor" });
  expect(audienceCovers(created, { project: "team" })).toBe(true);
  expect(audienceCovers(created, { project: "other" })).toBe(false);
  expect(audienceCovers(created, {})).toBe(false);
  expect(audienceCovers({}, { project: "team" })).toBe(false);
  // Members read and edit it; any reader sees the creating assistant, also in lists.
  const detail = artifactOf(await run({ op: "get", who: ben, id: created.id }));
  expect(detail).toMatchObject({ role: "editor", assistant: "helper" });
  expect(await run({ op: "list", who: ben })).toMatchObject({ artifacts: [{ id: created.id, assistant: "helper", role: "editor" }] });
  // A revision never changes access.
  const saved = artifactOf(await run({ op: "update", who: ben, id: created.id, expected: 1, kind: "document", title: "Plan 2", source: doc }));
  expect(artifactOf(await run({ op: "get", who: ana, id: saved.id })).access).toEqual({ project: "team", projectRole: "editor" });
  // Not a member, or no such project: nothing is created.
  expect(await run({ op: "create", who: cy, kind: "document", title: "X", source: doc, project: "team" })).toEqual({ ok: false, error: "forbidden" });
  expect(await run({ op: "create", who: ana, kind: "document", title: "X", source: doc, project: "nope" })).toEqual({ ok: false, error: "forbidden" });
  // Uploads: the store requires the project among the checked `projects`.
  expect(await membership(ana, "team")).toEqual(["team"]);
  expect(await membership(cy, "team")).toEqual([]);
  expect(await store.run({ op: "create", who: cy, manifest: html, project: "team", projects: await membership(cy, "team") })).toEqual({ ok: false, error: "forbidden" });
  expect(await store.run({ op: "create", who: cy, manifest: html, project: "team" })).toEqual({ ok: false, error: "forbidden" });
  const upload = artifactOf(await store.run({ op: "create", who: ana, manifest: html, project: "team", projects: await membership(ana, "team") }));
  expect(upload.access).toEqual({ project: "team", projectRole: "editor" });
  expect(await run({ op: "list", who: cy })).toEqual({ ok: true, artifacts: [] });
  members.delete(ben);
  expect(await run({ op: "get", who: ben, id: upload.id })).toEqual({ ok: false, error: "not_found" });
});
