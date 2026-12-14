import { expect, test } from "bun:test";
import type { AppContext } from "@pikit/core";
import type { BlobStore, ProjectStore } from "@pikit/contracts";
import { openSqliteDatabase } from "@pikit/pi-adapter/testing";
import { contentRoute } from "./content.ts";
import { createService } from "./service.ts";
import { createArtifactStore } from "./store.ts";
import { createTickets } from "./tickets.ts";
import type { Manifest } from "./types.ts";

const owner = "web:owner";
const who = "web:viewer";
const host = "preview.example.org";
const other = "client.example.org";
const manifest: Manifest = { title: "Sample", kind: "gallery", entry: "index.html", files: [
  { path: "index.html", key: "one", size: 3, type: "text/html" },
  { path: "folder/a b#.png", key: "png", size: 3, type: "image/png" },
] };

async function fixture() {
  const sqlite = openSqliteDatabase(":memory:", { durableObjectLimits: true });
  const store = createArtifactStore(sqlite.database);
  const created = await store.run({ who: owner, op: "create", manifest });
  if (!created.ok || !("artifact" in created)) throw new Error("create failed");
  const tickets = await createTickets("x".repeat(32), host);
  let member = true;
  let now = Date.now();
  const ctx = { clock: { now: () => now } } as AppContext;
  const projects = {
    locate: async () => "space", get: async () => member ? { id: "team" } : undefined,
    list: async () => ({ items: [{ id: "team" }] }), // stale directory after removal
  } as unknown as ProjectStore;
  const blob = { getStream: async (key: string) => ({ body: new Response(key).body, size: key.length }) } as BlobStore;
  const deps = { domains: [host, other], ask: store.run, blob: () => blob, tickets: () => tickets };
  const { service, audience } = createService({ ...deps, projects: () => projects, principals: () => undefined });
  const route = contentRoute({ ...deps, audience });
  const get = async (url: string, gateway = new URL(url).host) => route(new Request(`https://${gateway}/artifact-content/read`, {
    headers: { "x-artifact-path": new URL(url).pathname.slice(3) },
  }), ctx);
  return { get, ctx, service, store, id: created.artifact.id, artifact: created.artifact, leave: () => { member = false; }, expire: () => { now += 3_600_000; } };
}

test("private preview only on its content origin, named reader revoked also on media, ticket expires", async () => {
  const { get, ctx, service, id, artifact, expire } = await fixture();
  const grant = (readers: string[]) => service.run({ op: "access", who: owner, id, access: { readers } }, ctx);
  const url = await service.preview(who, artifact, ctx);
  const image = new URL("folder/a%20b%23.png", url).href;
  expect((await get(url)).status).toBe(404);
  await grant([who]);
  const response = await get(url);
  expect(await response.text()).toBe("one");
  expect(response.headers.get("content-security-policy")).toContain("sandbox allow-scripts");
  expect(response.headers.get("content-security-policy")).not.toContain("allow-same-origin");
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(await (await get(image)).text()).toBe("png");
  expect((await get(url.replace(host, "chat.example.org"))).status).toBe(404);
  expect((await get(url.replace(host, other), other)).status).toBe(404);
  expect((await get(url.replace("/v/", "/v/x"))).status).toBe(404);
  await grant([]);
  expect((await get(image)).status).toBe(404);
  await grant([who]);
  expire();
  expect((await get(url)).status).toBe(404);
});

test("membership changes trump a stale directory and a previously issued preview", async () => {
  const { get, ctx, service, id, artifact, leave } = await fixture();
  const access = () => service.run({ op: "access", who: owner, id, access: { project: "team" } }, ctx);
  expect((await access()).ok).toBe(true);
  const url = await service.preview(who, artifact, ctx);
  expect((await get(url)).status).toBe(200);
  leave();
  expect(await service.run({ op: "list", who }, ctx)).toMatchObject({ artifacts: [] });
  expect((await service.run({ op: "get", who, id }, ctx)).ok).toBe(false);
  expect((await get(url)).status).toBe(404);
  expect((await access()).ok).toBe(false);
});

test("publishing is explicit, host-bound, pinned across revisions and revocable on every path", async () => {
  const { get, ctx, service, id, store } = await fixture();
  const publish = (domain: string, version: number) => service.run({ op: "publish", host: domain, id, version, who: owner }, ctx);
  expect((await publish("other.example.org", 1)).ok).toBe(false);
  const result = await publish(host, 1);
  if (!result.ok || !("artifact" in result) || !result.artifact.publication) throw new Error("publish failed");
  const root = `https://${host}/a/p/${result.artifact.publication.token}/`;
  expect((await get(root.replace(host, other), other)).status).toBe(404);
  await store.run({ op: "revise", who: owner, id, expected: 1, manifest: { ...manifest, files: [{ ...manifest.files[0]!, key: "two" }] } });
  expect(await (await get(root)).text()).toBe("one");
  expect((await publish(host, 2)).ok).toBe(true);
  expect(await (await get(root)).text()).toBe("two");
  expect((await get(`${root}folder/a%20b%23.png`)).status).toBe(404);
  await service.run({ op: "unpublish", id, who: owner }, ctx);
  expect((await get(root)).status).toBe(404);
});
