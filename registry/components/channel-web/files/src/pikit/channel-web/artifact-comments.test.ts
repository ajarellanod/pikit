import { expect, test } from "bun:test";
import { defineComponent } from "@pikit/core";
import type { ArtifactAction, Artifacts } from "@pikit/contracts";
import { CHAT_CLIENT_HEADER } from "./api.ts";
import { testDirectory } from "./directory.test-support.ts";
import { FakeAccounts, secretsOf, serve } from "./runtime.test-support.ts";
import { createChannelWebWorker } from "./worker.ts";

test("comments require the chat session and write header, validate bounds and take identity only from that session", async () => {
  const accounts = new FakeAccounts();
  accounts.add("ben").name = "Ben";
  const calls: ArtifactAction[] = [];
  const unexpected = async () => { throw new Error("unexpected call"); };
  const service: Artifacts = {
    domains: [], preview: unexpected,
    async run(action) {
      calls.push(action);
      if (action.op === "comments") return { ok: true, comments: [], canComment: true };
      if (action.op === "comment") return { ok: true, comment: { id: "msg", threadId: "msg", version: action.version, author: action.author, text: action.text, mine: true, createdAt: 1, resolved: false } };
      if (action.op === "deleteComment") return { ok: true, removed: true };
      return { ok: false, error: "forbidden" };
    },
  };
  const mailbox = defineComponent({ name: "mailbox-test", setup: (pikit) => pikit.provide("actor.mailbox", { send: unexpected, call: unexpected, stream: unexpected }) });
  const provider = defineComponent({ name: "artifacts-test", setup: (pikit) => pikit.provide("artifacts", service) });
  const worker = await serve([secretsOf(), mailbox, testDirectory().provider(), provider, createChannelWebWorker(accounts.wiring())], {}, "durable");
  const root = "/chat/api/artifacts/draft/comments";
  const headers = { ...FakeAccounts.session("ben"), [CHAT_CLIENT_HEADER]: "1", "content-type": "application/json" };
  const post = (body: unknown, suffix = "") => worker.fetch(root + suffix, { headers, method: "POST", body: JSON.stringify(body) });
  try {
    for (const [method, suffix] of [["GET", ""], ["POST", ""], ["DELETE", "/msg"], ["POST", "/msg/resolve"]] as const) {
      expect((await worker.fetch(root + suffix, { method, headers: { [CHAT_CLIENT_HEADER]: "1" } })).status).toBe(401);
      if (method !== "GET") expect((await worker.fetch(root + suffix, { method, headers: FakeAccounts.session("ben") })).status).toBe(400);
    }
    const anchor = { kind: "gallery", target: "header", x: 0.2, y: 0.5 } as const;
    const page = { kind: "page", target: "page", x: 0.1, y: 0.9, w: 1440, sy: 0.25 } as const;
    const create = { version: 1, text: "Feedback", anchor };
    for (const bad of [
      { text: " " }, { text: "x".repeat(2001) }, { version: 0 }, { who: "web:ana" }, { author: "Ana" }, { role: "editor" }, { threadId: "other" },
      { anchor: { ...anchor, x: -1 } }, { anchor: { ...anchor, y: undefined } }, { anchor: { ...anchor, extra: "field" } },
      { anchor: { ...anchor, kind: "design" } }, { anchor: { ...page, target: "frame" } }, { anchor: { ...page, y: undefined } },
      { anchor: { ...page, w: 0 } }, { anchor: { ...page, sy: 2 } }, { anchor: { ...page, quote: "x" } },
    ]) expect((await post({ ...create, ...bad })).status).toBe(400);
    expect((await post({ text: "a".repeat(65 * 1024) })).status).toBe(413);
    expect((await post({ resolved: "yes" }, "/msg/resolve")).status).toBe(400);
    expect(calls).toEqual([]);
    const list = await worker.fetch(root + "?who=web:ana", { headers });
    expect(list.headers.get("cache-control")).toBe("no-store");
    expect(await list.json()).toEqual({ comments: [], canComment: true });
    expect((await post(create)).status).toBe(201);
    expect((await post({ ...create, anchor: page })).status).toBe(201);
    expect((await post({ resolved: true }, "/msg/resolve")).status).toBe(403);
    expect((await worker.fetch(root + "/msg", { method: "DELETE", headers })).status).toBe(200);
    const base = { id: "draft", who: "web:ben" };
    expect(calls).toEqual([
      { ...base, op: "comments" }, { ...base, op: "comment", ...create, author: "Ben" }, { ...base, op: "comment", ...create, anchor: page, author: "Ben" },
      { ...base, op: "resolveComment", commentId: "msg", resolved: true }, { ...base, op: "deleteComment", commentId: "msg" },
    ]);
  } finally {
    await worker.app.stop();
  }
});
