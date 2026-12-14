/** The Worker and the index actor share a private blob provider, never SQL or an in-memory ACL. */
import { BACKGROUND_CONTEXT, defineApp, defineComponent, silentLogger, withContextValue } from "@pikit/core";
import type { ActorMailbox, Artifacts, HttpRoute } from "@pikit/contracts";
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

it("one committed revision crosses a real index actor; a revoked link cannot read its entry", async () => {
  const blobs = createMemoryBlobStorage();
  const host = "preview.example.org";
  const config = { domains: [host] };
  const secrets = defineComponent({ name: "secrets-test", setup: (pikit) => pikit.provide("secrets", {
    get: async (name) => name === "CHANNEL_WEB_AUTH_SECRET" ? "test-only-web-secret-of-at-least-32-characters" : "https://chat.example.org",
  }) });
  composeObjects([storageDo, actorsDo, executionDo, secrets, memoryBlob(blobs), artifactsSql], { "artifacts-sql": config });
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
  try {
    const ctx = app.context();
    const who = "web:owner";
    await blobs.namespace("artifacts-sql").put("site", new TextEncoder().encode("Hello"));
    const { artifact: { id } } = await mailbox.call("artifacts-sql:index", "artifacts-sql.run", {
      op: "create", who, manifest: { title: "One", kind: "html", entry: "index.html", files: [{ key: "site", path: "index.html", type: "text/html", size: 5 }] },
    }, ctx) as { artifact: { id: string } };
    expect(await service.run({ op: "get", id, who: "web:other" }, ctx)).toEqual({ ok: false, error: "not_found" });
    const result = await service.run({ op: "publish", who, id, version: 1, host }, ctx);
    if (!result.ok || !("artifact" in result) || !result.artifact.publication) throw new Error("publication failed");
    const read = () => route(new Request(`https://${host}/artifact-content/read`, { headers: { "x-artifact-path": `p/${result.artifact.publication!.token}/` } }), ctx);
    expect(await (await read()).text()).toBe("Hello");
    expect((await service.run({ op: "unpublish", who, id }, ctx)).ok).toBe(true);
    expect((await read()).status).toBe(404);
  } finally {
    await app.stop();
  }
});
