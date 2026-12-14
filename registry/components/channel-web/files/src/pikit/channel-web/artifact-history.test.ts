import { expect, test } from "bun:test";
import { defineComponent } from "@pikit/core";
import type { ArtifactAction, Artifacts } from "@pikit/contracts";
import { CHAT_CLIENT_HEADER } from "./api.ts";
import { testDirectory } from "./directory.test-support.ts";
import { FakeAccounts, secretsOf, serve } from "./runtime.test-support.ts";
import { createChannelWebWorker } from "./worker.ts";

test("history uses the session, strips secrets and only restores against a checked version with CSRF protection", async () => {
  const accounts = new FakeAccounts();
  accounts.add("ana");
  accounts.add("ben");
  const calls: ArtifactAction[] = [];
  const meta = { version: 2, title: "Old", entry: "old.html", kind: "html" as const, author: "web:ana", createdAt: 17 };
  const revision = { ...meta, key: "secret", token: "secret", files: [], source: "private" };
  const preview = "https://preview.example.org/a/v/ticket/old.html";
  const service: Artifacts = {
    domains: ["preview.example.org"],
    async preview() { throw new Error("unexpected head preview"); },
    async run(action) {
      calls.push(action);
      if (action.who !== "web:ana") return { ok: false, error: "forbidden" };
      if (action.op === "history") return { ok: true, history: [revision], nextBefore: 2 };
      if (action.op === "revision") return { ok: true, revision, preview };
      if (action.op === "restore") return action.expected === 3 ? { ok: true, restored: 4 } : { ok: false, error: "conflict" };
      throw new Error("unexpected action");
    },
  };
  const unexpected = async () => { throw new Error("unexpected mailbox call"); };
  const mailbox = defineComponent({ name: "mailbox-test", setup: (pikit) => pikit.provide("actor.mailbox", { send: unexpected, call: unexpected, stream: unexpected }) });
  const provider = defineComponent({ name: "artifacts-test", setup: (pikit) => pikit.provide("artifacts", service) });
  const worker = await serve([secretsOf(), mailbox, testDirectory().provider(), provider, createChannelWebWorker(accounts.wiring())], {}, "durable");
  try {
    const root = "/chat/api/artifacts/draft/";
    const send = (path: string, body?: unknown, user = "ana") => worker.fetch(root + path, {
      method: body ? "POST" : "GET", headers: { ...FakeAccounts.session(user), [CHAT_CLIENT_HEADER]: "1", "content-type": "application/json" },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const restore = { version: 2, expected: 3 };
    for (const path of ["history", "history/2", "restore"]) {
      const body = path === "restore" ? restore : undefined;
      expect((await send(path, body, "unknown")).status).toBe(401);
      expect((await send(path + "?who=web:ana", body, "ben")).status).toBe(403);
    }
    calls.length = 0;
    expect((await worker.fetch(root + "restore", { method: "POST", headers: FakeAccounts.session("ana") })).status).toBe(400);
    for (const body of [{ version: 2 }, { ...restore, who: "web:ana" }, { ...restore, key: "key" }, { ...restore, token: "token" }, { ...restore, expected: 0 }]) {
      expect((await send("restore", body)).status).toBe(400);
    }
    for (const path of ["history?before=0", "history?limit=101", "history/1.1", "history/2147483648"]) expect((await send(path)).status).toBe(400);
    expect(calls).toEqual([]);
    const page = await send("history?before=3&limit=1");
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(await page.json()).toEqual({ items: [meta], nextBefore: 2 });
    expect(await (await send("history/2")).json()).toEqual({ revision: meta, preview });
    expect(await (await send("restore", restore)).json()).toEqual({ ok: true, version: 4 });
    const base = { who: "web:ana", id: "draft" };
    expect(calls).toEqual([{ ...base, op: "history", before: 3, limit: 1 }, { ...base, op: "revision", version: 2 }, { ...base, op: "restore", ...restore }]);
    expect((await send("restore", { ...restore, expected: 2 })).status).toBe(409);
  } finally {
    await worker.app.stop();
  }
});
