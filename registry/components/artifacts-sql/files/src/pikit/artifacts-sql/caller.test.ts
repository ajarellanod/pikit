import { expect, test } from "bun:test";
import { type Caller, type ConversationRef, CONVERSATION, type Principal, type Principals, type Project, ProjectError, type ProjectStore, RUN_REQUESTS, type RunRequest } from "@pikit/contracts";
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
  expect(await artifactCaller(runContext(space, one()), "artifact_save", () => principals)).toEqual({ who: "web:ana", assistant: "writer", private: false });
  expect(calls).toEqual([chat]);
  expect(await artifactCaller(runContext(space, one(), "Direct message"), "artifact_edit", () => linked)).toEqual({ who: "web:ana", assistant: "writer", private: true });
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

test("without projects, artifact_edit needs a direct message in Google Chat; group spaces and unknown conversations are refused before the directory", async () => {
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
  expect(await artifactCaller(runContext(personal, one(web)), "artifact_edit")).toEqual({ who: "web:ana", assistant: "a", private: true });
  expect(await artifactCaller(runContext({ ...personal, space: "project:p" }, one(web)), "artifact_save")).toEqual({ who: "web:ana", assistant: "a", private: false });
  await expect(artifactCaller(runContext({ ...personal, space: "project:p" }, one(web)), "artifact_edit")).rejects.toThrow("personal Neural Chat");
  const operator = { channel: "dashboard", id: "ops" };
  const own = { ...personal, channel: "dashboard", space: "dashboard:operator:ops" };
  const requests = [{ requestId: "dashboard:1", sender: operator }];
  expect(await artifactCaller(runContext(own, requests), "artifact_edit")).toEqual({ who: "dashboard:ops", assistant: "a", private: true });
  await expect(artifactCaller(runContext({ ...own, space: "dashboard:operator:other" }, requests), "artifact_save")).rejects.toThrow("own dashboard");
  await expect(artifactCaller(runContext(personal, requests), "artifact_save")).rejects.toThrow("own dashboard");
});

const P = "a".repeat(32);
/** A project store holding one project of `space`, for its members (people callers holding one of `members`). */
function projectStore(space: string, members: Principal[], change: Partial<Project> = {}, asked: Caller[] = []): ProjectStore {
  const project = { id: P, space, name: "P", description: "", agents: [], owner: members[0]!, members: members.length, createdAt: 1, updatedAt: 1, version: 1, coreTokens: 1, ...change };
  return {
    async get(at: string, caller: Caller) {
      asked.push(caller);
      if (at === "broken") throw new Error("secret");
      if (at !== space || caller.kind !== "people" || !caller.principals.some(p => members.some(m => m.channel === p.channel && m.id === p.id))) return undefined;
      return project;
    },
  } as unknown as ProjectStore;
}

test("a web project chat: the project whose space it is, as a current member sees it; edit allowed only there", async () => {
  const web = { channel: "web", id: "ana" };
  const chat = { key: "web:ana:1", conversationId: "c", agent: "a", channel: "web", space: `project:${P}` };
  const asked: Caller[] = [];
  const store = () => projectStore(`project:${P}`, [web], {}, asked);
  for (const tool of ["artifact_save", "artifact_edit", "artifact_share"] as const) {
    expect(await artifactCaller(runContext(chat, one(web)), tool, undefined, store)).toEqual({ who: "web:ana", assistant: "a", private: false, project: P });
  }
  expect(asked[0]).toEqual({ kind: "people", principals: [web] });
  // A linked identity counts: the caller is every identity of the person.
  const viaChat = () => projectStore(`project:${P}`, [{ channel: "googlechat", id: "users/1" }]);
  const links = directory({ "web:ana": [chat as unknown as Principal, { channel: "googlechat", id: "users/1" }] });
  expect((await artifactCaller(runContext(chat, one(web)), "artifact_edit", () => links, viaChat)).project).toBe(P);
  // Not a member, archived, removed, another space, an outage: no project; edit refused.
  for (const other of [
    () => projectStore(`project:${P}`, [{ channel: "web", id: "bob" }]),
    () => projectStore(`project:${P}`, [web], { archivedAt: 2 }),
    () => projectStore(`project:${P}`, [web], { removedAt: 2 }),
    () => projectStore(`project:${P}`, [web], { space: "project:other" }),
    () => ({ async get() { throw new ProjectError("not_found", "x"); } }) as unknown as ProjectStore,
  ]) {
    expect(await artifactCaller(runContext(chat, one(web)), "artifact_save", undefined, other)).toEqual({ who: "web:ana", assistant: "a", private: false });
    await expect(artifactCaller(runContext(chat, one(web)), "artifact_edit", undefined, other)).rejects.toThrow("a project you are in");
  }
  const broken = () => projectStore("x", [web]);
  await expect(artifactCaller(runContext({ ...chat, space: "broken" }, one(web)), "artifact_save", undefined, broken)).rejects.toThrow("projects are unavailable");
  // The personal chat never asks the store; a dashboard chat neither.
  const never = () => { throw new Error("unexpected projects"); };
  expect(await artifactCaller(runContext({ ...chat, space: "web:ana" }, one(web)), "artifact_edit", undefined, never)).toEqual({ who: "web:ana", assistant: "a", private: true });
  const operator = { channel: "dashboard", id: "ops" };
  const own = { ...chat, channel: "dashboard", space: "dashboard:operator:ops" };
  expect(await artifactCaller(runContext(own, [{ requestId: "dashboard:1", sender: operator }]), "artifact_share", undefined, never)).toEqual({ who: "dashboard:ops", assistant: "a", private: true });
});

test("a Google Chat space that is a project's: edit allowed for members as their web account; mixed senders and delegation still refused", async () => {
  const principals = () => linked;
  const store = () => projectStore(space.space, [chat]);
  expect(await artifactCaller(runContext(space, one(), "Space"), "artifact_edit", principals, store)).toEqual({ who: "web:ana", assistant: "writer", private: false, project: P });
  // A direct message stays private, without asking for a project.
  const never = () => { throw new Error("unexpected projects"); };
  expect(await artifactCaller(runContext(space, one(), "Direct message"), "artifact_edit", principals, () => ({ get: never }) as unknown as ProjectStore))
    .toEqual({ who: "web:ana", assistant: "writer", private: true });
  // A group space without a project, or one the sender is not a member of.
  await expect(artifactCaller(runContext(space, one(), "Space"), "artifact_edit", principals, () => projectStore("googlechat:spaces/B", [chat]))).rejects.toThrow("direct message");
  await expect(artifactCaller(runContext(space, one({ ...chat, id: "users/2" }), "Space"), "artifact_edit", () => directory({ "googlechat:users/2": [{ channel: "web", id: "bo" }] }), store)).rejects.toThrow("direct message");
  for (const ctx of [
    runContext(space, [{ requestId: "m1", sender: chat }, { requestId: "m2", sender: { ...chat, id: "users/2" } }], "Space"),
    runContext({ ...space, origin: space }, one(), "Space"),
  ]) await expect(artifactCaller(ctx, "artifact_edit", principals, store)).rejects.toThrow();
});
