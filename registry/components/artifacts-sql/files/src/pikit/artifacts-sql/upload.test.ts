import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { blobStreamChunks, type BlobStore, type Caller, checkBlobKey, CONVERSATION, type Principals, type ProjectStore, RUN_REQUESTS } from "@pikit/contracts";
import { type AppContext, BACKGROUND_CONTEXT, type Context, withContextValue } from "@pikit/core";
import { type FileInfo, ok } from "@pikit/pi-adapter/execution";
import { createLocalExecution } from "@pikit/pi-adapter/node";
import type { ToolExecutionApi } from "@pikit/pi-adapter/tools";
import { ArtifactSaveUncertain, type ArtifactUpload, createArtifactTool } from "./upload.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const web = (...ids: string[]) => withContextValue(RUN_REQUESTS, {
  list: async () => ids.map((id, i) => ({ requestId: String(i), sender: { channel: "web", id } })),
}, BACKGROUND_CONTEXT);
const id = "a".repeat(48);
const args = { path: "out", title: "A report" };

function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), "pikit-upload-"));
  roots.push(cwd);
  const root = join(cwd, args.path);
  mkdirSync(root);
  const env = createLocalExecution({ cwd, env: {} });
  const saved: ArtifactUpload[] = [];
  const blobs = new Map<string, { sha256: string; lengths: number[]; type: string | undefined }>();
  const removed: string[] = [];
  const store: Pick<BlobStore, "putStream" | "delete"> = {
    async putStream(key, body, options) {
      checkBlobKey(key);
      expect(blobs.has(key)).toBe(false);
      const { chunks, stored } = blobStreamChunks(body, { maxStreamBytes: 500 * 1024 * 1024 });
      const lengths = [];
      for await (const chunk of chunks) lengths.push(chunk.length);
      blobs.set(key, { lengths, sha256: stored().sha256, type: options?.contentType });
      return stored();
    },
    async delete(key) {
      removed.push(key);
      blobs.delete(key);
    },
  };
  const deps = {
    origin: () => "https://chat.example/",
    blob: () => store as BlobStore,
    within: (ctx: Context) => ctx as AppContext,
    principals: undefined as (() => Principals | undefined) | undefined,
    projects: undefined as (() => ProjectStore | undefined) | undefined,
    async audience(_who: string, _id: string, _ctx: AppContext): Promise<string[]> { return []; },
    async membership(_who: string, _project: string, _ctx: AppContext): Promise<string[]> { throw new Error("unexpected membership"); },
    async save(action: ArtifactUpload, ctx: AppContext) {
      expect(ctx.value(RUN_REQUESTS)).toBeDefined();
      expect(action.manifest.files.every(f => blobs.has(f.key))).toBe(true);
      saved.push(action);
      return { id, version: action.op === "revise" ? action.expected + 1 : 1 };
    },
  };
  const tool = createArtifactTool(deps);
  const run = (input: Parameters<typeof tool.execute>[0] = args, ctx = web("ana")) => tool.execute(input, { env } as ToolExecutionApi, ctx);
  const listing = (items: FileInfo[]) => {
    env.openDirReader = async () => ok({
      async next(n) { const entries = items.splice(0, n); return ok({ entries, done: !items.length }); },
      async close() {},
    });
  };
  return { env, root, saved, blobs, removed, store, deps, tool, run, listing };
}

test("artifact_save streams the directory under fresh keys and returns the revision and private link", async () => {
  const { root, run, tool, saved, blobs } = fixture();
  expect([tool.name, tool.replay]).toEqual(["artifact_save", "unsafe"]);
  const path = "Gráficas 🎨/成本 #?: 90%.PNG";
  mkdirSync(join(root, "Gráficas 🎨"));
  const bytes = new Uint8Array(2 * 1024 * 1024 + 13).fill(251);
  writeFileSync(join(root, path), bytes);
  writeFileSync(join(root, "index.html"), "Hello");
  writeFileSync(join(root, "empty.constructor"), "");
  writeFileSync(join(root, ".artifact-gallery.json"), "{}");
  mkdirSync(join(root, ".private"));
  writeFileSync(join(root, ".private", "secret"), "skip");
  const result = await run({ ...args, path: "./out/" }, web("ana", "ana"));
  expect(result).toEqual({ output: [{ type: "text", text: `Saved artifact ${id} (version 1).\nhttps://chat.example/chat/#/artifacts/${id}` }] });
  expect(saved[0]).not.toHaveProperty("assistant");
  const first = saved[0]!.manifest;
  expect(first).toMatchObject({ title: args.title, entry: "index.html", kind: "html" });
  expect(first.files.map(f => [f.path, f.size, f.type])).toEqual([
    [path, bytes.length, "image/png"], ["empty.constructor", 0, "application/octet-stream"], ["index.html", 5, "text/html; charset=utf-8"],
  ]);
  expect(blobs.get(first.files[0]!.key)).toEqual({
    type: "image/png", lengths: [1024 * 1024, 1024 * 1024, 13], sha256: new Bun.CryptoHasher("sha256").update(bytes).digest("hex"),
  });
  await run({ ...args, id, version: 1, path: root, kind: "gallery" });
  expect(saved[1]).toMatchObject({ op: "revise", who: "web:ana", id, expected: 1, manifest: { entry: "index.html", kind: "gallery" } });
  expect(blobs.size).toBe(6);
});

test("a gallery can use the first sorted asset or a specific entry; HTML requires its entry", async () => {
  const { run, saved, root, blobs } = fixture();
  writeFileSync(join(root, "b.jpg"), "b");
  writeFileSync(join(root, "a.jpg"), "a");
  await expect(run()).rejects.toThrow("entry");
  await expect(run({ ...args, entry: "../a.jpg" })).rejects.toThrow("entry");
  expect(blobs.size).toBe(0);
  await run({ ...args, kind: "gallery" });
  await run({ ...args, kind: "gallery", entry: "b.jpg" });
  expect(saved.map(m => m.manifest.entry)).toEqual(["a.jpg", "b.jpg"]);
});

const dashboard = { key: "opaque", conversationId: "c", channel: "dashboard", space: "dashboard:operator:ops", agent: "builder" };
const operator = { requestId: "dashboard:1", sender: { channel: "dashboard", id: "ops" } };

test("dashboard saves and revisions bind the operator, return the dashboard link and credit only creation", async () => {
  const { root, run, saved } = fixture();
  writeFileSync(join(root, "index.html"), "ok");
  const ctx = withContextValue(CONVERSATION, dashboard, withContextValue(RUN_REQUESTS, {
    list: async () => [operator, { ...operator, requestId: "dashboard:2" }],
  }, BACKGROUND_CONTEXT));
  const forged = { ...args, assistant: "fake", who: "web:bob", projects: ["elsewhere"] };
  const result = await run(forged, ctx);
  expect(result.output).toEqual([{ type: "text", text: `Saved artifact ${id} (version 1).\nhttps://chat.example/admin/artifacts-sql/${id}` }]);
  expect(saved[0]).toEqual({ op: "create", who: "dashboard:ops", assistant: "builder", manifest: saved[0]!.manifest });
  expect(saved[0]!.manifest).not.toHaveProperty("assistant");
  await run({ ...forged, id, version: 7 }, ctx);
  expect(saved[1]).toEqual({ op: "revise", who: "dashboard:ops", id, expected: 7, projects: [], manifest: saved[1]!.manifest });
  expect(saved[1]!.manifest).not.toHaveProperty("assistant");
});

test("dashboard follow-ups, delegation, missing space or mixed senders fail before workspace access", async () => {
  const { run, env } = fixture();
  env.absolutePath = async () => { throw new Error("unexpected workspace access"); };
  const requests = withContextValue(RUN_REQUESTS, { list: async () => [operator] }, BACKGROUND_CONTEXT);
  for (const ctx of [requests,
    withContextValue(CONVERSATION, { ...dashboard, channel: "web" }, requests),
    withContextValue(CONVERSATION, { ...dashboard, space: "dashboard:operator:other" }, requests),
    withContextValue(CONVERSATION, { ...dashboard, origin: dashboard }, requests),
    withContextValue(CONVERSATION, dashboard, withContextValue(RUN_REQUESTS, { list: async () => [operator, { requestId: "2", sender: { channel: "web", id: "ops" } }] }, BACKGROUND_CONTEXT)),
  ]) await expect(run(args, ctx)).rejects.toThrow("artifact_save");
});

const space = { key: "googlechat:spaces/A", conversationId: "c", channel: "googlechat", space: "googlechat:spaces/A", agent: "builder" };
const member = { requestId: "spaces/A/messages/1", sender: { channel: "googlechat", id: "users/1" } };
const linked = (...web: string[]): Principals => ({
  async of(principal) { return [principal, ...web.map(id => ({ channel: "web", id }))]; },
  async find() { return []; },
});

test("a Google Chat sender saves as their linked web account, even in a group space, and gets the chat link", async () => {
  const { root, run, saved, deps } = fixture();
  writeFileSync(join(root, "index.html"), "ok");
  deps.principals = () => linked("ana");
  const ctx = withContextValue(CONVERSATION, space, withContextValue(RUN_REQUESTS, { list: async () => [member] }, BACKGROUND_CONTEXT));
  const result = await run({ ...args, who: "web:bob" } as typeof args, ctx);
  expect(result.output).toEqual([{ type: "text", text: `Saved artifact ${id} (version 1).\nhttps://chat.example/chat/#/artifacts/${id}` }]);
  expect(saved[0]).toEqual({ op: "create", who: "web:ana", assistant: "builder", manifest: saved[0]!.manifest });
});

test("a Google Chat sender with no linked web account is told to sign in once, before workspace access", async () => {
  const { run, env, deps } = fixture();
  env.absolutePath = async () => { throw new Error("unexpected workspace access"); };
  const ctx = withContextValue(CONVERSATION, space, withContextValue(RUN_REQUESTS, { list: async () => [member] }, BACKGROUND_CONTEXT));
  await expect(run(args, ctx)).rejects.toThrow("sign in to Neural Chat once with the same email");
  deps.principals = () => linked();
  await expect(run(args, ctx)).rejects.toThrow("sign in to Neural Chat once with the same email");
  deps.principals = () => linked("ana");
  const mixed = withContextValue(CONVERSATION, space, withContextValue(RUN_REQUESTS, {
    list: async () => [member, { ...member, requestId: "m2", sender: { channel: "googlechat", id: "users/2" } }],
  }, BACKGROUND_CONTEXT));
  await expect(run(args, mixed)).rejects.toThrow("one signed-in sender");
});

test("sender substitution during staging or a steer during the final membership lookup rolls back the staged blobs", async () => {
  const { root, run, deps, removed, blobs, saved } = fixture();
  writeFileSync(join(root, "index.html"), "ok");
  const changed = withContextValue(RUN_REQUESTS, {
    list: async () => [{ requestId: "1", sender: { channel: "web", id: blobs.size ? "bob" : "ana" } }],
  }, BACKGROUND_CONTEXT);
  await expect(run(args, changed)).rejects.toThrow("sender changed");
  const requests = [operator];
  const ctx = withContextValue(CONVERSATION, dashboard, withContextValue(RUN_REQUESTS, { list: async () => requests }, BACKGROUND_CONTEXT));
  deps.audience = async () => {
    requests.push({ requestId: "dashboard:2", sender: { channel: "dashboard", id: "other" } });
    return [];
  };
  await expect(run({ ...args, id, version: 1 }, ctx)).rejects.toThrow("one signed-in");
  expect([saved.length, blobs.size, removed.length]).toEqual([0, 0, 2]);
});

test("preflight requires one authenticated caller and a complete revision pair", async () => {
  const { run, env } = fixture();
  env.absolutePath = async () => { throw new Error("unexpected workspace access"); };
  for (const ctx of [BACKGROUND_CONTEXT, web(), web("ana", "bob")]) await expect(run(args, ctx)).rejects.toThrow("one signed-in sender");
  await expect(run({ ...args, id })).rejects.toThrow("version");
  await expect(run({ ...args, version: 1 })).rejects.toThrow("id");
  await expect(run({ ...args, id, version: 0 })).rejects.toThrow("version");
});

test("no traversal, hidden roots, outside paths, or symlinks at any level", async () => {
  const { run, root, env, blobs } = fixture();
  writeFileSync(join(root, "index.html"), "ok");
  for (const path of ["../out", "../x/../out", "out/..", ".hidden/output", "a\\out", `${env.cwd}-other/out`, "file:///tmp"]) {
    await expect(run({ ...args, path })).rejects.toThrow("workspace");
  }
  symlinkSync(root, join(env.cwd, "link"));
  mkdirSync(join(root, "inner"));
  await expect(run({ ...args, path: "link" })).rejects.toThrow("symbolic");
  await expect(run({ ...args, path: "link/inner" })).rejects.toThrow("symbolic");
  symlinkSync(join(root, "index.html"), join(root, "inner", "alias"));
  await expect(run()).rejects.toThrow("symbolic");
  expect(blobs.size).toBe(0);
});

test("a parent replaced with a symlink between listing and opening never reaches blob storage", async () => {
  const { run, root, env, removed, blobs } = fixture();
  writeFileSync(join(root, "index.html"), "ok");
  const open = env.openBinaryReader.bind(env);
  env.openBinaryReader = async (path, options, ctx) => {
    expect(options?.noFollow).toBe(true);
    renameSync(root, `${root}-moved`);
    symlinkSync(`${root}-moved`, root);
    return open(path, options, ctx);
  };
  await expect(run()).rejects.toThrow("symbolic");
  expect([removed.length, blobs.size]).toEqual([0, 0]);
});

test("rejects invalid or oversized listings before reading, and ignores supplied paths, keys and MIME", async () => {
  const { root, run, saved, blobs, listing } = fixture();
  writeFileSync(join(root, "index.html"), "ok");
  const info = { kind: "file", name: "index.html", size: 2, path: "/outside", key: "evil", type: "image/png", mtimeMs: 1 } as const;
  for (const item of [{ name: "x/../../bad" }, { name: "n".repeat(513) }, { name: "bad\nname" }, { name: "neg", size: -1 }, { name: "frac", size: 1.5 }, {}]) {
    listing([info, { ...info, ...item }]);
    await expect(run()).rejects.toThrow("invalid");
  }
  listing([info, { ...info, name: "huge", size: 500 * 1024 * 1024 }]);
  await expect(run()).rejects.toThrow("500 MiB");
  listing([info, ...Array.from({ length: 3000 }, (_, i) => ({ ...info, name: `file${i}` }))]);
  await expect(run()).rejects.toThrow("3000 files");
  expect(blobs.size).toBe(0);
  listing([info]);
  await run();
  const file = saved[0]!.manifest.files[0]!;
  expect(file.key).not.toBe(info.key);
  expect(file.type).toBe("text/html; charset=utf-8");
});

test("the full 3000-file, 500 MiB budget needs only one reader and bounded positional reads", async () => {
  const { listing, env, store, saved, blobs, run } = fixture();
  const block = new Uint8Array(1024 * 1024);
  const info: FileInfo = { kind: "file", name: "index.html", size: 500 * block.length, path: "", mtimeMs: 1 };
  listing([info, ...Array.from({ length: 2999 }, (_, i) => ({ ...info, name: `f${i}`, size: 0 }))]);
  env.canonicalPath = async path => ok(path);
  let opened = 0;
  let peak = 0;
  let received = 0;
  env.openBinaryReader = async path => {
    peak = Math.max(peak, ++opened);
    const size = path.endsWith("index.html") ? info.size : 0;
    return ok({
      async info() { return ok({ ...info, size }); },
      async scanLines() { throw new Error("unexpected text read"); },
      async read(offset, length) {
        if (length > block.length || offset > size) throw new Error("unbounded read");
        return ok(block.subarray(0, Math.min(length, size - offset)));
      },
      async close() { opened--; },
    });
  };
  store.putStream = async (key, body) => {
    let size = 0;
    for await (const chunk of body) size += chunk.length;
    received += size;
    blobs.set(key, { lengths: [], sha256: "", type: undefined });
    return { size, sha256: "" };
  };
  await run();
  expect([peak, opened, received, saved[0]?.manifest.files.length]).toEqual([1, 0, info.size, 3000]);
});

test("missing or excess bytes abort streaming, close readers and remove already written keys", async () => {
  for (const size of [0, 3]) {
    const { env, root, run, saved, blobs, removed } = fixture();
    writeFileSync(join(root, "a.css"), "ok");
    writeFileSync(join(root, "index.html"), "ok");
    let closed = 0;
    const open = env.openBinaryReader.bind(env);
    env.openBinaryReader = async (path, options, ctx) => {
      if (path.endsWith("index.html")) truncateSync(path, size);
      const opened = await open(path, options, ctx);
      if (opened.ok) {
        const close = opened.value.close.bind(opened.value);
        opened.value.close = async c => { closed++; await close(c); };
      }
      return opened;
    };
    await expect(run()).rejects.toThrow("changed");
    expect([saved.length, blobs.size, removed.length, closed]).toEqual([0, 0, 2, 2]);
  }
});

test("an uncertain metadata commit preserves the blobs the new version may reference", async () => {
  const { run, root, deps, blobs, removed } = fixture();
  writeFileSync(join(root, "index.html"), "ok");
  deps.save = async () => { throw new ArtifactSaveUncertain("lost reply"); };
  await expect(run()).rejects.toThrow("lost reply");
  expect([blobs.size, removed.length]).toEqual([1, 0]);
});

test("failed metadata or blob writes roll back only the new immutable keys", async () => {
  const { run, root, deps, store, blobs } = fixture();
  writeFileSync(join(root, "index.html"), "ok");
  await run();
  const original = [...blobs.keys()];
  deps.save = async () => { throw new Error("conflict"); };
  await expect(run({ ...args, id, version: 1 })).rejects.toThrow("conflict");
  expect([...blobs.keys()]).toEqual(original);
  const put = store.putStream;
  store.putStream = async (...args) => { await put(...args); throw new Error(`failed put of private key ${args[0]}`); };
  await expect(run()).rejects.toThrow(/^artifact_save: workspace file changed or storage failed$/);
  expect([...blobs.keys()]).toEqual(original);
});

const P = "d".repeat(32);
const projectOf = (space: string): ProjectStore => ({
  async get(at: string, caller: Caller) {
    const ana = caller.kind === "people" && caller.principals.some(p => p.channel === "web" && p.id === "ana");
    return at === space && ana ? { id: P, space, name: "P", description: "", agents: [], owner: { channel: "web", id: "ana" }, members: 1, createdAt: 1, updatedAt: 1, version: 1, coreTokens: 1 } : undefined;
  },
}) as unknown as ProjectStore;

test("in a project's chat a new artifact names the project with the membership the store requires; revisions and other chats do not", async () => {
  const { root, run, saved, deps } = fixture();
  writeFileSync(join(root, "index.html"), "ok");
  deps.projects = () => projectOf(`project:${P}`);
  const checked: string[] = [];
  deps.membership = async (who, project) => { checked.push(`${who} ${project}`); return [project]; };
  const chat = { key: "web:ana:1", conversationId: "c", agent: "builder", channel: "web", space: `project:${P}` };
  const ctx = withContextValue(CONVERSATION, chat, web("ana"));
  await run({ ...args, project: "elsewhere", projects: ["x"] } as typeof args, ctx);
  expect(saved[0]).toEqual({ op: "create", who: "web:ana", assistant: "builder", project: P, projects: [P], manifest: saved[0]!.manifest });
  expect(checked).toEqual([`web:ana ${P}`]);
  await run({ ...args, id, version: 2 }, ctx);
  expect(saved[1]).toEqual({ op: "revise", who: "web:ana", id, expected: 2, projects: [], manifest: saved[1]!.manifest });
  // Personal chat, and a chat whose project the sender is not in: private as before.
  await run(args, withContextValue(CONVERSATION, { ...chat, space: "web:ana" }, web("ana")));
  deps.projects = () => projectOf("project:other");
  await run(args, ctx);
  expect(saved.slice(2).map(a => "project" in a)).toEqual([false, false]);
  // A steer that changes the project during staging rolls back.
  let calls = 0;
  deps.projects = () => calls++ ? projectOf("project:other") : projectOf(`project:${P}`);
  await expect(run(args, ctx)).rejects.toThrow("sender changed");
  expect(saved).toHaveLength(4);
});
