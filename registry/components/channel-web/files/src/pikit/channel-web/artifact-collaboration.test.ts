import { expect, test } from "bun:test";
import { defineComponent } from "@pikit/core";
import type { ArtifactAction, ArtifactInfo, Artifacts } from "@pikit/contracts";
import { CHAT_CLIENT_HEADER } from "./api.ts";
import { testDirectory } from "./directory.test-support.ts";
import { FakeAccounts, secretsOf, serve } from "./runtime.test-support.ts";
import { createChannelWebWorker } from "./worker.ts";

test("mentions get names from accounts, suggestions need their block's anchor, people show emails only to the owner", async () => {
  const accounts = new FakeAccounts();
  accounts.add("ana").name = "Ana";
  accounts.add("ben").name = "Ben";
  accounts.add("cy").name = "cy@example.com";
  accounts.add("gone");
  accounts.users.get("gone")!.banned = true;
  const calls: ArtifactAction[] = [];
  const info = (owned: boolean): ArtifactInfo => ({ id: "draft", title: "Brief", kind: "document", entry: "index.html", version: 3, createdAt: 1, updatedAt: 2, owned, ...(!owned && { role: "editor" as const }) });
  const source = { kind: "document", format: 2, value: [] };
  const service: Artifacts = {
    domains: ["preview.example.org"],
    async preview() { return "https://preview.example.org/a/v/t/index.html"; },
    async run(action) {
      calls.push(action);
      const owned = action.who === "web:ana";
      if (action.op === "get") return { ok: true, artifact: info(owned) };
      if (action.op === "people") return { ok: true, people: ["web:ana", "web:ben", "web:cy", "web:gone", "web:nobody"] };
      if (action.op === "comment") {
        const { mentions, suggestion, version, author, text } = action;
        return { ok: true, mentioned: (mentions ?? []).map((m) => m.principal), comment: { id: "msg", threadId: "msg", version, author, text, mine: true, createdAt: 1, resolved: false, ...(mentions && { mentions }), ...(suggestion && { suggestion }) } };
      }
      if (action.op === "applySuggestion") return action.expected === 3 ? { ok: true, artifact: { ...info(owned), version: 3 }, coalesced: true } : { ok: false, error: "conflict" };
      if (action.op === "update") return { ok: true, artifact: info(owned), coalesced: false };
      if (action.op === "revision") return { ok: true, revision: { version: 2, title: "Brief", kind: "document", entry: "index.html", createdAt: 5, restoredFrom: 1 }, preview: "https://p/x", source };
      return { ok: false, error: "forbidden" };
    },
  };
  const unexpected = async () => { throw new Error("unexpected"); };
  const mailbox = defineComponent({ name: "mailbox-test", setup: (pikit) => pikit.provide("actor.mailbox", { send: unexpected, call: unexpected, stream: unexpected }) });
  const provider = defineComponent({ name: "artifacts-test", setup: (pikit) => pikit.provide("artifacts", service) });
  const worker = await serve([secretsOf(), mailbox, testDirectory().provider(), provider, createChannelWebWorker(accounts.wiring())], {}, "durable");
  const root = "/chat/api/artifacts/draft";
  const send = (path: string, body?: unknown, user = "ben") => worker.fetch(root + path, {
    method: body === undefined ? "GET" : "POST", headers: { ...FakeAccounts.session(user), [CHAT_CLIENT_HEADER]: "1", "content-type": "application/json" },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  try {
    const anchor = { kind: "document", target: "b1", quote: "One" } as const;
    const comment = { version: 3, text: "Try this", anchor, suggestion: { target: "b1", markdown: "Uno" } };
    for (const bad of [
      { anchor: undefined }, { anchor: { ...anchor, target: "b2" } }, { anchor: { kind: "page", target: "page", x: 0, y: 0 } },
      { anchor: undefined, threadId: "msg" }, { suggestion: { target: "b1", markdown: "x".repeat(16 * 1024 + 1) } },
      { suggestion: { target: "b1", markdown: "  " } }, { suggestion: { target: "b 1", markdown: "x" } }, { suggestion: { ...comment.suggestion, extra: 1 } },
      { mentions: ["ana"] }, { mentions: ["web:a b"] }, { mentions: Array.from({ length: 11 }, (_, i) => `web:p${i}`) },
    ]) expect((await send("/comments", { ...comment, ...bad })).status).toBe(400);
    expect(calls).toEqual([]);
    const created = await send("/comments", { ...comment, mentions: ["web:ana", "web:cy", "web:ana", "web:gone", "web:nobody"] });
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({ mentioned: ["web:ana", "web:cy"], comment: { suggestion: comment.suggestion } });
    // Names come from the accounts; an email-like name is never shown; unknown or banned accounts are dropped.
    expect(calls.pop()).toEqual({ op: "comment", id: "draft", who: "web:ben", author: "Ben", ...comment, mentions: [{ principal: "web:ana", name: "Ana" }, { principal: "web:cy" }] });
    expect(await (await send("/comments", { version: 3, text: "plain" })).json()).toMatchObject({ mentioned: [] });
    expect(calls.pop()).not.toHaveProperty("mentions");

    const apply = await send("/comments/msg/apply", { expected: 3 });
    expect(await apply.json()).toEqual({ artifact: expect.objectContaining({ version: 3, role: "editor" }), coalesced: true });
    expect(calls.pop()).toEqual({ op: "applySuggestion", id: "draft", who: "web:ben", commentId: "msg", expected: 3 });
    expect((await send("/comments/msg/apply", { expected: 2 })).status).toBe(409);
    for (const bad of [{}, { expected: 0 }, { expected: 3, who: "web:ana" }]) expect((await send("/comments/msg/apply", bad)).status).toBe(400);

    expect(await (await send("/source", { kind: "document", title: "Brief", source: { kind: "document" }, expected: 3 })).json()).toMatchObject({ coalesced: false });

    expect(await (await send("/people")).json()).toEqual({ people: [{ id: "web:ana", name: "Ana" }, { id: "web:cy", name: "Collaborator" }] });
    expect(await (await send("/people", undefined, "ana")).json()).toEqual({ people: [
      { id: "web:ben", name: "Ben", email: "ben@example.com" }, { id: "web:cy", name: "Collaborator", email: "cy@example.com" },
    ] });
    expect((await send("/people", undefined, "unknown")).status).toBe(401);

    const revision = await (await send("/history/2", undefined, "ana")).json();
    expect(revision).toEqual({ revision: { version: 2, title: "Brief", kind: "document", entry: "index.html", createdAt: 5, restoredFrom: 1 }, preview: "https://p/x", source });
  } finally {
    await worker.app.stop();
  }
});
