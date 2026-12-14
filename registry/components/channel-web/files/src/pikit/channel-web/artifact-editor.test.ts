import { expect, test } from "bun:test";
import { defineComponent } from "@pikit/core";
import type { ArtifactAction, Artifacts } from "@pikit/contracts";
import { CHAT_CLIENT_HEADER } from "./api.ts";
import { testDirectory } from "./directory.test-support.ts";
import { FakeAccounts, secretsOf, serve } from "./runtime.test-support.ts";
import { createChannelWebWorker } from "./worker.ts";

test("editable routes take identity from the session and forward source, never files, grants or keys", async () => {
  const accounts = new FakeAccounts();
  accounts.add("ana");
  const calls: ArtifactAction[] = [];
  const source = { kind: "document", blocks: [{ id: "1", type: "paragraph", text: "hello" }] };
  const draft = { title: "Notes", source, kind: "document" } as const;
  const artifact = { title: draft.title, kind: draft.kind, version: 1, id: "doc", entry: "index.html", owned: true, createdAt: 1, updatedAt: 1 };
  const service: Artifacts = {
    domains: [],
    async run(action) {
      calls.push(action);
      if (action.op === "update" && action.expected !== 1) return { ok: false, error: "conflict" };
      return { ok: true, artifact, source };
    },
    async preview() { throw new Error("no preview needed"); },
  };
  const unexpected = async () => { throw new Error("unexpected mailbox call"); };
  const provider = defineComponent({ name: "test-services", setup(pikit) {
    pikit.provide("actor.mailbox", { send: unexpected, call: unexpected, stream: unexpected });
    pikit.provide("artifacts", service);
  } });
  const worker = await serve([secretsOf(), provider, testDirectory().provider(), createChannelWebWorker(accounts.wiring())], {}, "durable");
  const root = "/chat/api/artifacts";
  const path = "/doc/source";
  const send = (suffix: string, body?: unknown, user = "ana") => worker.fetch(root + suffix, {
    method: body === undefined ? "GET" : "POST", headers: { ...FakeAccounts.session(user), [CHAT_CLIENT_HEADER]: "1", "content-type": "application/json" },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  try {
    expect((await send(path, undefined, "unknown")).status).toBe(401);
    expect((await worker.fetch(root, { method: "POST", headers: FakeAccounts.session("ana") })).status).toBe(400);
    for (const extra of [{ who: "web:ben" }, { role: "editor" }, { id: "spoof" }, { files: [] }, { kind: "html" }, { expected: 3 }]) {
      expect((await send("", { ...draft, ...extra })).status).toBe(400);
    }
    expect((await send(path, draft)).status).toBe(400);
    expect((await send(path, { ...draft, expected: 1.2 })).status).toBe(400);
    expect((await send("", { ...draft, title: "x".repeat(270 * 1024) })).status).toBe(413);
    expect(calls).toHaveLength(0);
    const created = await send("", draft);
    expect(created.status).toBe(201);
    expect(await created.json()).not.toHaveProperty("source");
    const read = await send(path);
    expect(read.headers.get("cache-control")).toBe("no-store");
    expect(await read.json()).toMatchObject({ source, artifact: { id: "doc", version: 1 } });
    expect((await send(path, { ...draft, expected: 1 })).status).toBe(200);
    expect(calls).toEqual([
      { op: "create", who: "web:ana", ...draft }, { op: "source", who: "web:ana", id: "doc" },
      { op: "update", who: "web:ana", id: "doc", expected: 1, ...draft },
    ]);
    expect((await send(path, { ...draft, expected: 2 })).status).toBe(409);
  } finally { await worker.app.stop(); }
});
