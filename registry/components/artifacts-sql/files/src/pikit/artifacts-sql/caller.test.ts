import { expect, test } from "bun:test";
import { type ConversationRef, CONVERSATION, type Principal, type Principals, RUN_REQUESTS, type RunRequest } from "@pikit/contracts";
import { type AppContext, BACKGROUND_CONTEXT, type Context, withContextValue } from "@pikit/core";
import { artifactCaller, artifactLink } from "./caller.ts";

const chat = { channel: "googlechat", id: "users/1" };
const space = { key: "googlechat:spaces/A", conversationId: "c", agent: "writer", channel: "googlechat", space: "googlechat:spaces/A" };

/** A run's context; `detail` is what the channel's `conversation.describe` stage says of the conversation. */
function runContext(ref: ConversationRef | undefined, requests: RunRequest[], detail?: string): AppContext {
  let ctx: Context = withContextValue(RUN_REQUESTS, { list: async () => requests }, BACKGROUND_CONTEXT);
  if (ref) ctx = withContextValue(CONVERSATION, ref, ctx);
  return Object.assign(Object.create(ctx), {
    async run(name: string, value: { key: string }) {
      if (name !== "conversation.describe") throw new Error(`unexpected pipeline ${name}`);
      return detail === undefined || value.key !== ref?.key ? value : { ...value, party: { detail, ids: [] } };
    },
  }) as AppContext;
}

function directory(links: Record<string, Principal[]>, calls: Principal[] = []): Principals {
  return {
    async of(principal) { calls.push(principal); return [principal, ...(links[`${principal.channel}:${principal.id}`] ?? [])]; },
    async find() { return []; },
  };
}

const linked = directory({ "googlechat:users/1": [{ channel: "telegram", id: "9" }, { channel: "web", id: "ana" }] });
const one = (sender = chat) => [{ requestId: "m1", sender }, { requestId: "m2", sender }];

test("a Google Chat sender acts as the web account linked by verified email, in any of their conversations for saves", async () => {
  const calls: Principal[] = [];
  const principals = directory({ "googlechat:users/1": [{ channel: "web", id: "ana" }] }, calls);
  expect(await artifactCaller(runContext(space, one()), "artifact_save", () => principals)).toEqual({ who: "web:ana", assistant: "writer" });
  expect(calls).toEqual([chat]);
  expect(await artifactCaller(runContext(space, one(), "Direct message"), "artifact_edit", () => linked)).toEqual({ who: "web:ana", assistant: "writer" });
  expect(artifactLink("https://chat.example/", "web:ana", "x y")).toBe("https://chat.example/chat/#/artifacts/x%20y");
  expect(artifactLink("https://chat.example", "dashboard:ops", "x")).toBe("https://chat.example/admin/artifacts-sql/x");
});

test("an unlinked chat account, a missing directory or an ambiguous link is refused with a way forward", async () => {
  const ctx = runContext(space, one());
  await expect(artifactCaller(ctx, "artifact_save", () => directory({}))).rejects.toThrow("sign in to Neural Chat once with the same email");
  await expect(artifactCaller(ctx, "artifact_save", () => undefined)).rejects.toThrow("sign in to Neural Chat once");
  await expect(artifactCaller(ctx, "artifact_save")).rejects.toThrow("sign in to Neural Chat once");
  const two = directory({ "googlechat:users/1": [{ channel: "web", id: "ana" }, { channel: "web", id: "ana2" }] });
  await expect(artifactCaller(ctx, "artifact_save", () => two)).rejects.toThrow("more than one");
  const broken: Principals = { async of() { throw new Error("secret"); }, async find() { return []; } };
  await expect(artifactCaller(ctx, "artifact_save", () => broken)).rejects.toThrow("people directory is unavailable");
});

test("mixed senders, delegation, another channel's conversation or forged dashboard request ids are refused", async () => {
  const principals = () => linked;
  for (const ctx of [
    runContext(space, [{ requestId: "m1", sender: chat }, { requestId: "m2", sender: { ...chat, id: "users/2" } }]),
    runContext(space, [{ requestId: "m1", sender: chat }, { requestId: "m2" }]),
    runContext(space, []),
    runContext(undefined, one()),
    runContext({ ...space, origin: space }, one()),
    runContext({ ...space, channel: "web", space: "web:ana" }, one()),
    runContext(space, [{ requestId: "dashboard:1", sender: chat }]),
    runContext({ ...space, channel: "dashboard", space: "dashboard:operator:ops" }, [{ requestId: "1", sender: { channel: "dashboard", id: "ops" } }]),
  ]) await expect(artifactCaller(ctx, "artifact_save", principals)).rejects.toThrow();
});

test("artifact_edit needs a direct message in Google Chat; group spaces and unknown conversations are refused before the directory", async () => {
  const calls: Principal[] = [];
  const principals = directory({ "googlechat:users/1": [{ channel: "web", id: "ana" }] }, calls);
  for (const detail of [undefined, "Space", "Group chat", "Ana, direct message"]) {
    await expect(artifactCaller(runContext(space, one(), detail), "artifact_edit", () => principals)).rejects.toThrow("direct message");
  }
  expect(calls).toHaveLength(0);
});

test("web and dashboard callers keep their own rules", async () => {
  const web = { channel: "web", id: "ana" };
  const personal = { key: "web:ana:1", conversationId: "c", agent: "a", channel: "web", space: "web:ana" };
  expect(await artifactCaller(runContext(personal, one(web)), "artifact_edit")).toEqual({ who: "web:ana", assistant: "a" });
  expect(await artifactCaller(runContext({ ...personal, space: "project:p" }, one(web)), "artifact_save")).toEqual({ who: "web:ana", assistant: "a" });
  await expect(artifactCaller(runContext({ ...personal, space: "project:p" }, one(web)), "artifact_edit")).rejects.toThrow("personal Neural Chat");
  const operator = { channel: "dashboard", id: "ops" };
  const own = { ...personal, channel: "dashboard", space: "dashboard:operator:ops" };
  const requests = [{ requestId: "dashboard:1", sender: operator }];
  expect(await artifactCaller(runContext(own, requests), "artifact_edit")).toEqual({ who: "dashboard:ops", assistant: "a" });
  await expect(artifactCaller(runContext({ ...own, space: "dashboard:operator:other" }, requests), "artifact_save")).rejects.toThrow("own dashboard");
  await expect(artifactCaller(runContext(personal, requests), "artifact_save")).rejects.toThrow("own dashboard");
});
