import { expect, spyOn, test } from "bun:test";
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
    const shown = { ...meta, author: { id: "web:ana", name: "ana", mine: true } };
    expect(await page.json()).toEqual({ items: [shown], nextBefore: 2 });
    expect(await (await send("history/2")).json()).toEqual({ revision: shown, preview });
    expect(await (await send("restore", restore)).json()).toEqual({ ok: true, version: 4 });
    const base = { who: "web:ana", id: "draft" };
    expect(calls).toEqual([{ ...base, op: "history", before: 3, limit: 1 }, { ...base, op: "revision", version: 2 }, { ...base, op: "restore", ...restore }]);
    expect((await send("restore", { ...restore, expected: 2 })).status).toBe(409);
  } finally {
    await worker.app.stop();
  }
});

test("revision authors are display names from the accounts, each looked up once per page; never an email or a raw principal as a name", async () => {
  const accounts = new FakeAccounts();
  accounts.add("ana").name = "Ana";
  accounts.add("ben").name = "ben@example.com";
  accounts.add("cy").name = "Cy";
  await accounts.ban("cy", true);
  const lookup = spyOn(accounts, "list");
  const at = (version: number, author?: string) => ({ version, title: "T", entry: "index.html", kind: "document" as const, createdAt: version, ...(author && { author }) });
  const history = [at(7, "web:ana"), at(6, "web:ana"), at(5, "dashboard:ops"), at(4, "web:ben"), at(3, "web:cy"), at(2, "web:gone"), at(1)];
  const service: Artifacts = {
    domains: [],
    async preview() { throw new Error("unexpected head preview"); },
    // Only the owner (ana) sees authors, as the provider strips them for everyone else.
    async run(action) {
      const owner = action.who === "web:ana";
      const strip = <T extends { author?: string }>({ author, ...rest }: T) => (owner && author ? { ...rest, author } : rest);
      if (action.op === "history") return { ok: true, history: history.map(strip) };
      if (action.op === "revision") return { ok: true, revision: strip(history.find((each) => each.version === action.version)!), preview: "https://p/x" };
      throw new Error("unexpected action");
    },
  };
  const unexpected = async () => { throw new Error("unexpected mailbox call"); };
  const mailbox = defineComponent({ name: "mailbox-test", setup: (pikit) => pikit.provide("actor.mailbox", { send: unexpected, call: unexpected, stream: unexpected }) });
  const provider = defineComponent({ name: "artifacts-test", setup: (pikit) => pikit.provide("artifacts", service) });
  const worker = await serve([secretsOf(), mailbox, testDirectory().provider(), provider, createChannelWebWorker(accounts.wiring())], {}, "durable");
  try {
    type Page = { items: { author?: unknown }[]; revision: { author?: unknown } };
    const send = async (path: string, user = "ana"): Promise<Page> => (await worker.fetch(`/chat/api/artifacts/draft/${path}`, { headers: FakeAccounts.session(user) })).json() as Promise<Page>;
    lookup.mockClear();
    const { items } = await send("history");
    expect(items.map((each) => each.author)).toEqual([
      { id: "web:ana", name: "Ana", mine: true }, { id: "web:ana", name: "Ana", mine: true },
      { id: "dashboard:ops", name: "Operator", mine: false }, { id: "web:ben", name: "Collaborator", mine: false },
      { id: "web:cy", name: "Collaborator", mine: false }, { id: "web:gone", name: "Collaborator", mine: false }, undefined,
    ]);
    // ana, ben, cy and gone once each; never the operator.
    expect(lookup.mock.calls.map(([query]) => query.q).sort()).toEqual(["ana", "ben", "cy", "gone"]);
    expect((await send("history/5")).revision.author).toEqual({ id: "dashboard:ops", name: "Operator", mine: false });
    lookup.mockClear();
    // A commenter's page has no authors, and asks the accounts nothing.
    expect((await send("history", "ben")).items.every((each) => !("author" in each))).toBe(true);
    expect(lookup).not.toHaveBeenCalled();
  } finally {
    await worker.app.stop();
  }
});
