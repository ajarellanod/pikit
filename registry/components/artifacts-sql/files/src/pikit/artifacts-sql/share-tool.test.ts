import { expect, test } from "bun:test";
import { type ArtifactAction, type ArtifactInfo, type Artifacts, type Caller, CONVERSATION, type ConversationRef, type Principal, type Principals, type ProjectStore, RUN_REQUESTS, type RunRequest } from "@pikit/contracts";
import { type AppContext, BACKGROUND_CONTEXT, type Context, withContextValue } from "@pikit/core";
import type { ToolExecutionApi } from "@pikit/pi-adapter/tools";
import { createShareTool } from "./share-tool.ts";

const id = "a".repeat(48);
const P = "e".repeat(32);
const Q = "f".repeat(32);

function runContext(ref: ConversationRef | undefined, requests: RunRequest[] | (() => RunRequest[]), detail?: string): AppContext {
  let ctx: Context = withContextValue(RUN_REQUESTS, { list: async () => typeof requests === "function" ? requests() : requests }, BACKGROUND_CONTEXT);
  if (ref) ctx = withContextValue(CONVERSATION, ref, ctx);
  return Object.assign(Object.create(ctx), {
    async run(_name: string, value: { key: string }) { return detail === undefined ? value : { ...value, party: { detail, ids: [] } }; },
  }) as AppContext;
}
const chat = { key: "web:ana:1", conversationId: "c", agent: "a", channel: "web", space: `project:${P}` };
const ana = [{ requestId: "1", sender: { channel: "web", id: "ana" } }];
const people: Record<string, Principal[]> = {
  "bo@example.com": [{ channel: "googlechat", id: "users/2" }, { channel: "web", id: "bo" }],
  "cy@example.com": [{ channel: "web", id: "cy" }],
  "ana@example.com": [{ channel: "web", id: "ana" }],
  "two@example.com": [{ channel: "web", id: "t1" }, { channel: "web", id: "t2" }],
};
const directory: Principals = {
  async of(p) { return [p]; },
  async find(email) { return people[email] ?? []; },
};
function projectsOf(space: string): ProjectStore {
  return {
    async get(at: string, caller: Caller) {
      const member = caller.kind === "people" && caller.principals.some(p => p.channel === "web" && p.id === "ana");
      return at === space && member ? { id: P, space, name: "P", description: "", agents: [], owner: { channel: "web", id: "ana" }, members: 1, createdAt: 1, updatedAt: 1, version: 1, coreTokens: 1 } : undefined;
    },
  } as unknown as ProjectStore;
}

function fixture(initial: Partial<ArtifactInfo> = {}) {
  const calls: ArtifactAction[] = [];
  let artifact: ArtifactInfo = {
    id, title: "Plan", owned: true, entry: "index.html", kind: "document", createdAt: 1, updatedAt: 2, version: 3,
    access: { readers: ["web:old"], readerRoles: { "web:old": "commenter" } }, ...initial,
  };
  const service: Artifacts = {
    domains: [],
    async preview() { throw new Error("unexpected preview"); },
    async run(action) {
      calls.push(action);
      if (action.op === "access") artifact = { ...artifact, access: action.access };
      return { ok: true, artifact: structuredClone(artifact) } as Awaited<ReturnType<Artifacts["run"]>>;
    },
  };
  const deps = {
    service, origin: () => "https://chat.example", within: (ctx: Context) => ctx as AppContext,
    principals: (() => directory) as (() => Principals | undefined) | undefined,
    projects: (() => projectsOf(`project:${P}`)) as (() => ProjectStore | undefined) | undefined,
  };
  const tool = createShareTool(deps);
  const run = (args: Record<string, unknown>, ctx: Context = runContext(chat, ana)) => tool.execute(args as Parameters<typeof tool.execute>[0], {} as ToolExecutionApi, ctx);
  const text = async (args: Record<string, unknown>, ctx?: Context) => ((await run(args, ctx)).output?.[0] as { text: string }).text;
  return { calls, run, text, deps, service, tool, current: () => artifact };
}
const accessOf = (calls: ArtifactAction[]) => calls.filter(a => a.op === "access") as Extract<ArtifactAction, { op: "access" }>[];

test("schema: no publication, ownership or principal fields; replay unsafe", () => {
  const { tool } = fixture();
  expect([tool.name, tool.replay]).toEqual(["artifact_share", "unsafe"]);
  expect(Object.keys((tool.parameters as { properties: object }).properties).sort()).toEqual(["id", "people", "project"]);
  expect(JSON.stringify(tool.parameters)).not.toMatch(/publish|owner|host|"who"/i);
  expect(tool.description).toContain("request it from the link");
});

test("the owner adds people by verified email and shares with this chat's project; earlier readers keep their access", async () => {
  const { calls, text } = fixture();
  const out = await text({ id, people: [{ email: " Bo@Example.com ", role: "editor" }, { email: "cy@example.com", role: "viewer" }], project: "this", who: "web:bob", publish: true });
  expect(accessOf(calls)).toEqual([{ op: "access", who: "web:ana", id, access: {
    readers: ["web:old", "web:bo", "web:cy"], readerRoles: { "web:old": "commenter", "web:bo": "editor" }, project: P, projectRole: "editor",
  } }]);
  expect(calls[0]).toEqual({ op: "get", who: "web:ana", id });
  expect(out).toBe([
    `Shared "Plan" (${id}). It is not public.`, "- bo@example.com: editor", "- cy@example.com: viewer",
    "- 1 other person named before, unchanged", "- members of this conversation's project: editor", `https://chat.example/chat/#/artifacts/${id}`,
  ].join("\n"));
});

test("a role change, keeping or removing the project, and an operator in their dashboard chat", async () => {
  const { calls, run } = fixture({ access: { readers: ["web:bo"], readerRoles: { "web:bo": "editor" }, project: Q, projectRole: "commenter" } });
  await run({ id, people: [{ email: "bo@example.com", role: "viewer" }] });
  expect(accessOf(calls)[0]!.access).toEqual({ readers: ["web:bo"], project: Q, projectRole: "commenter" });
  await run({ id, project: "none" });
  expect(accessOf(calls)[1]!.access).toEqual({ readers: ["web:bo"] });
  const operator = fixture({ owned: false, operator: true, ownedBy: "web:ana", access: {} });
  const dashboard = { ...chat, channel: "dashboard", space: "dashboard:operator:ops" };
  const out = await (async () => ((await operator.run({ id, people: [{ email: "cy@example.com", role: "commenter" }] },
    runContext(dashboard, [{ requestId: "dashboard:1", sender: { channel: "dashboard", id: "ops" } }]))).output?.[0] as { text: string }).text)();
  expect(accessOf(operator.calls)).toEqual([{ op: "access", who: "dashboard:ops", id, access: { readers: ["web:cy"], readerRoles: { "web:cy": "commenter" } } }]);
  expect(out).toContain(`https://chat.example/admin/artifacts-sql/${id}`);
  // An operator cannot add the owner as a reader.
  await expect(operator.run({ id, people: [{ email: "ana@example.com", role: "editor" }] },
    runContext(dashboard, [{ requestId: "dashboard:1", sender: { channel: "dashboard", id: "ops" } }]))).rejects.toThrow("is the owner");
});

test("non-owners, unknown or ambiguous emails, no directory, no project here: nothing changes", async () => {
  const editor = fixture({ owned: false, role: "editor", access: {} });
  await expect(editor.run({ id, project: "this" })).rejects.toThrow("only the owner");
  expect(accessOf(editor.calls)).toHaveLength(0);
  const { calls, run, deps } = fixture();
  await expect(run({ id, people: [{ email: "bo@example.com", role: "editor" }, { email: "nobody@example.com", role: "viewer" }] }))
    .rejects.toThrow("no Neural Chat account with a verified email: nobody@example.com. They can sign in to Neural Chat, open the link and request access.");
  await expect(run({ id, people: [{ email: "two@example.com", role: "viewer" }] })).rejects.toThrow("more than one");
  await expect(run({ id, people: [{ email: "ana@example.com", role: "viewer" }] })).rejects.toThrow("is the owner");
  await expect(run({ id, people: [{ email: "bo@example.com", role: "viewer" }, { email: "BO@example.com", role: "editor" }] })).rejects.toThrow("once");
  for (const bad of [{ id }, { id, people: [] }, { id, people: [{ email: "x", role: "viewer" }] }, { id, people: [{ email: "bo@example.com", role: "owner" }] }, { id, project: "other" }]) {
    await expect(run(bad)).rejects.toThrow("artifact_share");
  }
  // Personal chat: no project to share with.
  await expect(run({ id, project: "this" }, runContext({ ...chat, space: "web:ana" }, ana))).rejects.toThrow("not in a project");
  deps.principals = undefined;
  await expect(run({ id, people: [{ email: "bo@example.com", role: "viewer" }] })).rejects.toThrow("artifact's page");
  const broken: Principals = { async of(p) { return [p]; }, async find() { throw new Error("secret"); } };
  deps.principals = () => broken;
  await expect(run({ id, people: [{ email: "bo@example.com", role: "viewer" }] })).rejects.toThrow("directory is unavailable");
  expect(accessOf(calls)).toHaveLength(0);
});

test("mixed senders, delegation, a sender joining before the change, and service refusals never change access", async () => {
  const { calls, run, service } = fixture();
  const bob = { requestId: "2", sender: { channel: "web", id: "bob" } };
  await expect(run({ id, project: "this" }, runContext(chat, [...ana, bob]))).rejects.toThrow("one signed-in sender");
  await expect(run({ id, project: "this" }, runContext({ ...chat, origin: chat }, ana))).rejects.toThrow("one signed-in sender");
  const requests = [...ana];
  const original = service.run;
  service.run = async (action, ctx) => { requests.push(bob); return original(action, ctx); };
  await expect(run({ id, project: "this" }, runContext(chat, () => requests))).rejects.toThrow("one signed-in sender");
  expect(accessOf(calls)).toHaveLength(0);
  service.run = async (action) => action.op === "get" ? original(action, BACKGROUND_CONTEXT as AppContext) : { ok: false, error: "forbidden" };
  await expect(run({ id, project: "this" })).rejects.toThrow("not allowed");
  service.run = async () => ({ ok: false, error: "not_found" });
  await expect(run({ id, project: "this" })).rejects.toThrow("artifact not available");
  service.run = async () => { throw new Error("secret key"); };
  await expect(run({ id, project: "this" })).rejects.toThrow("service unavailable");
});
