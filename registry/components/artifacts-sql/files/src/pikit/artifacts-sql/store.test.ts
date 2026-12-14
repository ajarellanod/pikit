import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { openSqliteDatabase } from "@pikit/pi-adapter/testing";
import { createArtifactStore } from "./store.ts";
import type { Action, Artifact, Manifest, Result } from "./types.ts";

const who = "web:alice";
const reader = "web:bob";
const host = "art.example.org";
const first = { path: "site/index.html", key: "a", size: 13, type: "text/html; charset=utf-8" };
const image = { path: "site/100% ?#:.png", key: "b", size: 25, type: "image/png" };
const original: Manifest = { title: "Site", entry: first.path, kind: "html", files: [first, image] };
const next: Manifest = { title: "Pictures", entry: image.path, kind: "gallery", files: [image] };
const missing = { ok: false, error: "not_found" } as const;
const forbidden = { ok: false, error: "forbidden" } as const;
const invalid = { ok: false, error: "invalid" } as const;
let db: ReturnType<typeof openSqliteDatabase>;
let run: (a: Action) => Promise<Result>;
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
const create = (manifest = original) => item({ op: "create", who, manifest });

test("private by default; exact principals and their verified aliases get read-only access, never the ACL or token", async () => {
  const owner = await create();
  const { id } = owner;
  expect(owner).toMatchObject({ owned: true, access: {}, version: 1, title: original.title });
  expect(owner).not.toHaveProperty("files");
  expect(await run({ op: "get", who: reader, id })).toEqual(missing);
  expect(await run({ op: "list", who: reader })).toEqual({ ok: true, artifacts: [] });
  await item({ op: "access", id, who, access: { readers: [reader, "tg:42"] } });
  const publish = { op: "publish", id, host, version: 1 } as const;
  await item({ ...publish, who });
  const alias = { who: "web:other", also: [reader] };
  const summary = await item({ op: "get", ...alias, id });
  expect(summary.owned).toBe(false);
  expect(summary).not.toHaveProperty("access");
  expect(summary).not.toHaveProperty("publication");
  expect(await run({ op: "list", who: "tg:42" })).toEqual({ ok: true, artifacts: [summary] });
  expect(await run({ op: "files", who: reader, id, version: 1 })).toEqual({ ok: true, manifest: original });
  const read = { op: "resolve", id, version: 1, path: image.path } as const;
  expect(await run({ ...read, ...alias })).toEqual({ ok: true, file: image });
  for (const stranger of ["web:bobby", "tg:bob", "web:Bob", "web:b%", "web:b_b", "web:' OR 1=1"]) {
    expect(await run({ ...read, who: stranger })).toEqual(missing);
  }
  const writes: Action[] = [
    { op: "revise", ...alias, id, expected: 1, manifest: next }, { op: "access", ...alias, id, access: {} },
    { ...publish, ...alias, rotate: true }, { op: "unpublish", ...alias, id }, { op: "remove", ...alias, id },
  ];
  for (const action of writes) expect(await run(action)).toEqual(forbidden);
  await item({ op: "access", id, who: "web:new", also: [who], access: {} });
  expect(await run({ ...read, ...alias })).toEqual(missing);
  expect(await run({ op: "files", who: reader, id, version: 1 })).toEqual(missing);
  expect(await run({ op: "list", ...alias })).toEqual({ ok: true, artifacts: [] });
});

test("project access replaces readers, requires current membership and exposes only the project id for rechecks", async () => {
  const { id } = await create();
  const project = "p1";
  const lookup = { op: "project", id } as const;
  const share = { op: "access", who, id, access: { project } } as const;
  await item({ ...share, access: { readers: [reader] } });
  expect(await run(lookup)).toEqual({ ok: true });
  expect(await run({ ...share, projects: ["p10"] })).toEqual(forbidden);
  expect(await run({ ...share, projects: [project], access: { project, readers: [reader, reader] } })).toEqual(invalid);
  expect((await item({ op: "get", who: reader, id })).owned).toBe(false);
  await item({ ...share, projects: [project] });
  expect(await run(lookup)).toEqual({ ok: true, project });
  const member = { who: reader, projects: [project] };
  const summary = await item({ op: "get", id, ...member });
  expect(summary).toMatchObject({ owned: false, access: { project } });
  expect(await run({ op: "list", ...member })).toEqual({ ok: true, artifacts: [summary] });
  expect(await run({ op: "remove", ...member, id })).toEqual(forbidden);
  expect(await run({ op: "get", id, who: reader })).toEqual(missing);
  expect(await run({ op: "resolve", id, who: reader, version: 1, projects: ["p10"] })).toEqual(missing);
  await item({ ...share, access: {} });
  expect(await run(lookup)).toEqual({ ok: true });
  expect(await run({ op: "get", ...member, id })).toEqual(missing);
});

test("a host-bound token pins an immutable version, moves only on publish, rotates and revokes immediately", async () => {
  const { id } = await create();
  const publish = { op: "publish", who, id, host, version: 1 } as const;
  const { publication } = await item(publish);
  if (!publication) throw new Error("missing publication");
  const link = { op: "resolve", host, token: publication.token } as const;
  const entry = { ok: true, file: first } as const;
  expect(await run(link)).toEqual(entry);
  expect(await run({ ...link, path: image.path })).toEqual({ ok: true, file: image });
  expect(await run({ ...link, host: "other.example.org" })).toEqual(missing);
  expect(await run({ ...link, token: "other" })).toEqual(missing);
  expect(await run({ ...link, path: "unlisted" })).toEqual(missing);
  expect(await run({ ...link, who, id, version: 1 })).toEqual(invalid);
  expect(await run({ ...publish, version: 2 })).toEqual(missing);
  expect(await run({ ...publish, host: "example.org@evil.org" })).toEqual(invalid);
  const revised = await item({ op: "revise", who, id, expected: 1, manifest: next });
  expect(revised).toMatchObject({ publication, title: next.title, version: 2, kind: next.kind });
  run = createArtifactStore(db.database).run;
  expect(await run({ ...link, path: "" })).toEqual(entry);
  for (const [i, manifest] of [original, next].entries()) {
    expect(await run({ op: "files", id, who, version: i + 1 })).toEqual({ ok: true, manifest });
    expect(await run({ op: "resolve", id, who, version: i + 1 })).toEqual({ ok: true, file: manifest.files[0] });
  }
  expect(await run({ op: "files", id, who, version: 3 })).toEqual(missing);
  expect((await item({ ...publish, version: 2 })).publication?.token).toBe(link.token);
  expect(await run(link)).toEqual({ ok: true, file: image });
  expect(await run({ ...link, path: first.path })).toEqual(missing);
  const rotated = (await item({ ...publish, rotate: true })).publication!;
  expect(await run(link)).toEqual(missing);
  expect(await run({ op: "resolve", host, token: rotated.token })).toEqual(entry);
  const moved = (await item({ ...publish, host: "other.example.org" })).publication!;
  expect(await run({ op: "resolve", host, token: rotated.token })).toEqual(missing);
  expect(await run({ op: "resolve", host: moved.host, token: rotated.token })).toEqual(missing);
  const publicFile = { op: "resolve", host: moved.host, token: moved.token } as const;
  expect(await run(publicFile)).toEqual(entry);
  await item({ op: "unpublish", who, id });
  expect(await run(publicFile)).toEqual(missing);
  const again = (await item({ ...publish, host: moved.host })).publication!;
  expect(again.token).not.toBe(moved.token);
  expect(await run({ op: "remove", who, id })).toEqual({ ok: true, removed: true });
  expect(await run({ ...publicFile, token: again.token })).toEqual(missing);
  expect(await run({ op: "files", who, id, version: 1 })).toEqual(missing);
  expect(await run({ op: "list", who })).toEqual({ ok: true, artifacts: [] });
});

test("expiry takes effect at the exact millisecond and republishing does not revive an expired token", async () => {
  const { id } = await create();
  const expiresAt = Date.now() + 60_000;
  const clock = spyOn(Date, "now").mockReturnValue(expiresAt - 1);
  try {
    const publish = { op: "publish", who, id, host, version: 1, expiresAt } as const;
    const { token } = (await item(publish)).publication!;
    const link = { op: "resolve", host, token } as const;
    expect(await run(link)).toEqual({ ok: true, file: first });
    clock.mockReturnValue(expiresAt);
    expect(await run(link)).toEqual(missing);
    expect(await run(publish)).toEqual(invalid);
    expect((await item({ op: "get", who, id })).publication).toBeUndefined();
    expect((await item({ ...publish, expiresAt: expiresAt + 1 })).publication?.token).not.toBe(token);
  } finally {
    clock.mockRestore();
  }
});

test("malformed RPC, traversal, duplicate paths, missing entry and invalid bounds never move the head", async () => {
  const { id } = await create();
  const revise = { op: "revise", who, id, expected: 1 } as const;
  for (const path of ["", "/a", "a/", "a//b", ".", "..", ".env", "a/.b", "a/../b", "a/./b", "a\\b", "a\nb", "x".repeat(513)]) {
    const manifest = { ...original, entry: path, files: [{ ...first, path }] };
    expect(await run({ ...revise, manifest })).toEqual(invalid);
    if (path) expect(await run({ op: "resolve", who, id, version: 1, path })).toEqual(invalid);
  }
  for (const bad of [
    { files: [] }, { files: [first, first] }, { files: [image] }, { files: [null] }, { files: [{}] }, { files: null },
    { title: "" }, { title: "a".repeat(257) }, { kind: "zip" }, { files: Array(3001).fill(first) },
    { files: [{ ...first, size: 500 * 1024 * 1024 }, image] },
    ...[{ key: "../private" }, { size: -1 }, { size: 1.1 }, { type: "text/html\r\nx: y" }, { type: "mime" }].map((change) => ({ files: [{ ...first, ...change }] })),
  ]) expect(await run({ ...revise, manifest: { ...original, ...bad } as Manifest })).toEqual(invalid);
  for (const action of [
    null, {}, { op: "files", id, version: 1 }, { op: "get", who: "", id }, { op: "list", who, also: who },
    { op: "list", who, projects: [null] }, { op: "list", who, limit: 101 }, { op: "list", who, offset: -1 },
    { op: "access", who, id, access: { readers: [reader, reader] } }, { op: "access", who, id, access: { public: true } },
    { op: "resolve", who, id }, { op: "publish", who, id, host, version: 1, rotate: "no" },
  ]) expect(await run(action as Action)).toEqual(invalid);
  expect((await item({ op: "get", who, id })).version).toBe(1);
});

test("a failed batch rolls back the entire revision; concurrent writes at the same version have one winner", async () => {
  const { id } = await create();
  const revise = { op: "revise", who, id, expected: 1, manifest: next } as const;
  const files = Array.from({ length: 15 }, (_, n) => ({ ...image, path: `${n}` }));
  const failing = createArtifactStore({
    ...db.database,
    transaction: (work) => db.database.transaction((tx) => work({
      ...tx,
      async run(sql, params) {
        if (sql.startsWith("INSERT INTO artifacts_sql_files") && params?.[2] === 14) return { changes: 0 };
        return tx.run(sql, params);
      },
    })),
  });
  await expect(failing.run({ ...revise, manifest: { ...next, entry: "0", files } })).rejects.toThrow("incomplete file batch");
  expect((await item({ op: "get", who, id })).version).toBe(1);
  expect(await run({ op: "files", who, id, version: 2 })).toEqual(missing);
  const results = await Promise.all([run(revise), run(revise)]);
  expect(results.filter((r) => r.ok)).toHaveLength(1);
  expect(results).toContainEqual({ ok: false, error: "conflict" });
  expect(await run({ op: "files", who, id, version: 2 })).toEqual({ ok: true, manifest: next });
});

test("a 3000-file manifest larger than a DO row fits, in original order, at the exact 500 MiB limit", async () => {
  const files = Array.from({ length: 3000 }, (_, n) => ({ ...image, key: `${n}`.padStart(512, "k"), path: `${n}`.padStart(512, "p"), size: n ? 0 : 500 * 1024 * 1024 }));
  const manifest = { ...next, files, entry: files[0]!.path };
  const { id } = await create(manifest);
  expect(await run({ op: "files", id, who, version: 1 })).toEqual({ ok: true, manifest });
  expect(await run({ op: "create", who, manifest: { ...manifest, files: [...files, image] } })).toEqual(invalid);
});

test("large memberships obey the DO binding limit and page after filtering unrelated projects", async () => {
  const projects = Array.from({ length: 500 }, (_, i) => `p${i}`);
  const also = Array.from({ length: 15 }, (_, i) => `web:${i}`);
  const member = { who: reader, projects, also };
  const visible = [];
  for (let i = 0; i < 103; i++) {
    const { id } = await create();
    const project = i < 2 ? "p499" : "unrelated";
    await item({ op: "access", who, projects: [project], id, access: { project } });
    if (i < 2) visible.push(id);
    else expect(await run({ op: "get", ...member, id })).toEqual(missing);
  }
  const result = await run({ op: "list", ...member });
  if (!("artifacts" in result)) throw new Error("expected list");
  expect(result.artifacts.map((a) => a.id).sort()).toEqual(visible.sort());
  expect(await run({ op: "list", ...member, limit: 1, offset: 1 })).toEqual({ ok: true, artifacts: result.artifacts.slice(1) });
  expect(await run({ op: "list", ...member, projects: projects.slice(0, 64) })).toEqual({ ok: true, artifacts: [] });
});
