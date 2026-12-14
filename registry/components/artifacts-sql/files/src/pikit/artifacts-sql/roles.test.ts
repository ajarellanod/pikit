import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AppContext, BACKGROUND_CONTEXT, defineApp, defineComponent, silentLogger, withContextValue } from "@pikit/core";
import { type Artifacts, type ProjectStore, RUN_REQUESTS } from "@pikit/contracts";
import { createMemoryBlobStorage, createMemoryMailbox } from "@pikit/contracts/testing";
import { createLocalExecution } from "@pikit/pi-adapter/node";
import { openSqliteDatabase, sqliteStorage } from "@pikit/pi-adapter/testing";
import type { ToolExecutionApi } from "@pikit/pi-adapter/tools";
import component from "./index.ts";
import { createArtifactStore } from "./store.ts";
import type { Action, Manifest } from "./types.ts";
import type { createArtifactTool } from "./upload.ts";

const owner = "web:ana";
const editor = "web:ben";
const commenter = "web:cy";
const viewer = "web:dee";
const host = "preview.example.org";
const manifest: Manifest = { title: "Draft", kind: "html", entry: "index.html", files: [{ path: "index.html", key: "draft", size: 1, type: "text/html" }] };
const forbidden = { ok: false, error: "forbidden" } as const;
const missing = { ok: false, error: "not_found" } as const;
const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

function fixture() {
  const db = openSqliteDatabase(":memory:", { durableObjectLimits: true });
  cleanup.push(() => db.close());
  const { run } = createArtifactStore(db.database);
  async function item(action: Action) {
    const result = await run(action);
    if (!("artifact" in result)) throw new Error(JSON.stringify(result));
    return result.artifact;
  }
  return { db: db.database, run, item };
}

test("v1 named and project grants upgrade to viewer in place; another cold start preserves changes and pins", async () => {
  const { db, item, run } = fixture();
  await db.run(`CREATE TABLE artifacts_sql_items (id TEXT PRIMARY KEY, owner TEXT NOT NULL, version INTEGER NOT NULL,
    created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL, project TEXT, host TEXT, token TEXT UNIQUE, pinned INTEGER, expires_at BIGINT)`);
  await db.run(`CREATE TABLE artifacts_sql_readers (id TEXT NOT NULL, principal TEXT NOT NULL, PRIMARY KEY (id, principal))`);
  await db.run(`CREATE TABLE artifacts_sql_versions (id TEXT NOT NULL, version INTEGER NOT NULL, title TEXT NOT NULL,
    kind TEXT NOT NULL, entry TEXT NOT NULL, PRIMARY KEY (id, version))`);
  await db.run(`INSERT INTO artifacts_sql_items VALUES ('a', ?, 1, 2, 3, NULL, ?, 'pin', 1, NULL), ('b', ?, 1, 2, 3, 'team', NULL, NULL, NULL, NULL)`, [owner, host, owner]);
  await db.run(`INSERT INTO artifacts_sql_readers VALUES ('a', ?)`, [editor]);
  await db.run(`INSERT INTO artifacts_sql_versions VALUES ('a', 1, 'A', 'html', 'a'), ('b', 1, 'B', 'html', 'b')`);
  for (const id of ["a", "b"]) {
    const identity = { who: editor, id, projects: ["team"] };
    expect(await item({ op: "get", ...identity })).toMatchObject({ owned: false, role: "viewer" });
    expect(await run({ op: "revise", ...identity, expected: 1, manifest })).toEqual(forbidden);
  }
  await item({ op: "access", who: owner, id: "a", access: { readers: [editor], readerRoles: { [editor]: "editor" } } });
  const reopened = createArtifactStore(db).run;
  expect(await reopened({ op: "get", id: "a", who: editor })).toMatchObject({ artifact: { role: "editor" } });
  expect(await reopened({ op: "get", id: "a", who: owner })).toMatchObject({ artifact: { title: "A", publication: { token: "pin", version: 1 } } });
});

test("only the explicitly granted editor can append, once per version, never manage; viewers never read history", async () => {
  const { item, run } = fixture();
  const { id } = await item({ op: "create", who: owner, manifest });
  const revise = { op: "revise", id, expected: 1, manifest } as const;
  await item({ ...revise, who: owner });
  const grant = { op: "access", who: owner, id } as const;
  const readers = [viewer, commenter, editor];
  const readerRoles = { [commenter]: "commenter", [editor]: "editor" } as const;
  await item({ ...grant, access: { readers, readerRoles } });
  for (const who of readers) {
    const role = who === editor ? "editor" : who === commenter ? "commenter" : "viewer";
    const detail = await item({ op: "get", id, who });
    expect(detail).toMatchObject({ owned: false, role });
    expect(detail.access).toBeUndefined();
    expect(await run({ op: "list", who })).toEqual({ ok: true, artifacts: [detail] });
    // Editors and commenters read older revisions (without source); viewers only the head.
    if (who === viewer) {
      expect(await run({ op: "resolve", who, id, version: 1 })).toEqual(missing);
      expect(await run({ op: "files", who, id, version: 1 })).toEqual(missing);
      expect(await run({ op: "history", who, id })).toEqual(forbidden);
      expect(await run({ op: "revision", who, id, version: 1 })).toEqual(forbidden);
    } else {
      expect(await run({ op: "resolve", who, id, version: 1 })).toMatchObject({ ok: true, file: { path: manifest.entry } });
      expect(await run({ op: "files", who, id, version: 1 })).not.toHaveProperty("manifest.source");
      const history = await run({ op: "history", who, id });
      expect(history).toMatchObject({ ok: true, history: [{ version: 2 }, { version: 1 }] });
      expect(JSON.stringify(history)).not.toContain(owner);
      expect(await run({ op: "revision", who, id, version: 1 })).toMatchObject({ ok: true, revision: { version: 1 } });
      expect(await run({ op: "restore", who, id, version: 1, expected: 2 })).toEqual(forbidden);
    }
    if (who !== editor) expect(await run({ ...revise, who, expected: 2 })).toEqual(forbidden);
  }
  for (const action of [
    { op: "access", access: {} }, { op: "publish", host, version: 2 }, { op: "unpublish" }, { op: "remove" },
  ] as const) expect(await run({ ...action, id, who: editor })).toEqual(forbidden);
  for (const access of [
    { readerRoles }, { readers: [viewer], readerRoles }, { readers, readerRoles: { [editor]: "owner" } },
    { readers, projectRole: "editor" }, { projectRole: "editor" }, { project: "team", projectRole: "admin" },
  ]) expect(await run({ ...grant, access } as Action)).toEqual({ ok: false, error: "invalid" });
  expect(await run({ op: "get", who: "web:other", id })).toEqual(missing);
  const edit = { ...revise, who: editor, expected: 2 };
  const results = await Promise.all([run(edit), run(edit)]);
  expect(results.filter((result) => result.ok)).toHaveLength(1);
  expect(results).toContainEqual({ ok: false, error: "conflict" });
  expect(await item({ op: "get", who: owner, id })).toMatchObject({ owned: true, version: 3, access: { readerRoles } });
  await item({ ...grant, access: { readers } });
  expect(await run({ ...edit, expected: 3 })).toEqual(forbidden);
  await item({ ...grant, access: {} });
  expect(await run({ ...edit, expected: 3 })).toEqual(missing);
});

test("artifact_save rechecks project membership and grant after upload, ignoring stale list entries", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "pikit-roles-"));
  cleanup.push(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, "dist"));
  writeFileSync(join(cwd, "dist/index.html"), "a");
  const env = createLocalExecution({ cwd, env: {} });
  let active = true;
  const projects = {
    locate: async () => "space", list: async () => ({ items: [{ id: "team" }] }),
    get: async () => active ? { id: "team" } : undefined,
  } as unknown as ProjectStore;
  const deps = defineComponent({ name: "test-deps", setup(pikit) {
    pikit.provide("storage.blob", createMemoryBlobStorage());
    pikit.provide("execution", env);
    pikit.provide("projects", projects);
    pikit.provide("secrets", { get: async (name) => name === "CHANNEL_WEB_AUTH_SECRET" ? "x".repeat(32) : "https://chat.example.org" });
  } });
  let service!: Artifacts;
  let tool!: ReturnType<typeof createArtifactTool>;
  let ctx!: AppContext;
  const probe = defineComponent({ name: "probe", setup(pikit) {
    const artifacts = pikit.use("artifacts");
    const tools = pikit.useKeyed("agent.tool");
    return { start(context) {
      service = artifacts.get();
      tool = tools.get("artifact_save") as typeof tool;
      ctx = context.derive(() => BACKGROUND_CONTEXT);
    } };
  } });
  const app = await defineApp({ components: [sqliteStorage(), createMemoryMailbox(), deps, component, probe],
    config: { "artifacts-sql": { domains: [host] } }, logger: silentLogger }).create();
  await app.start();
  cleanup.push(() => app.stop());
  const save = (user: string, revision?: { id: string; version: number }) => tool.execute({ path: "dist", title: "A", ...revision }, { env } as ToolExecutionApi,
    withContextValue(RUN_REQUESTS, { list: async () => [{ requestId: "r", sender: { channel: "web", id: user } }] }, BACKGROUND_CONTEXT));
  await save("ana");
  const list = await service.run({ op: "list", who: owner }, ctx);
  if (!("artifacts" in list)) throw new Error("missing draft");
  const { id } = list.artifacts[0]!;
  expect((await service.run({ op: "access", who: owner, id, access: { project: "team", projectRole: "editor" } }, ctx)).ok).toBe(true);
  await save("ben", { id, version: 1 });
  await expect(save("ben", { id, version: 1 })).rejects.toThrow("conflict");
  active = false;
  expect(await service.run({ op: "list", who: editor }, ctx)).toMatchObject({ artifacts: [] });
  await expect(save("ben", { id, version: 2 })).rejects.toThrow("not_found");
  active = true;
  await service.run({ op: "access", who: owner, id, access: { project: "team" } }, ctx);
  await expect(save("ben", { id, version: 2 })).rejects.toThrow("forbidden");
  expect(await service.run({ op: "get", who: owner, id }, ctx)).toMatchObject({ artifact: { version: 2 } });
}, 20_000);
