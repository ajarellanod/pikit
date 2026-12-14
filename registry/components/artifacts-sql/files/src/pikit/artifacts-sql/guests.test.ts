import { afterEach, expect, test } from "bun:test";
import type { AppContext } from "@pikit/core";
import type { BlobStore, EmailMessage, EmailSender } from "@pikit/contracts";
import { openSqliteDatabase } from "@pikit/pi-adapter/testing";
import { contentRoute } from "./content.ts";
import { guestClient, handleGuest, type GuestCall } from "./guests.ts";
import { createArtifactStore } from "./store.ts";
import { createTickets } from "./tickets.ts";
import type { Manifest } from "./types.ts";

const host = "preview.example.org";
const who = "web:owner";
const manifest: Manifest = { title: "Draft", entry: "site/index.html", kind: "html", files: [
  { path: "site/index.html", key: "one", size: 3, type: "text/html" },
  { path: "site/image.png", key: "png", size: 3, type: "image/png" },
] };
const denied = { ok: false, error: "not_found" } as const;
const closed: (() => void)[] = [];
afterEach(() => { for (const close of closed.splice(0)) close(); });

async function fixture() {
  const db = openSqliteDatabase(":memory:", { durableObjectLimits: true });
  closed.push(() => db.close());
  const store = createArtifactStore(db.database);
  async function create() {
    const item = await store.run({ op: "create", who, manifest });
    if (!("artifact" in item)) throw new Error("missing item");
    return item.artifact.id;
  }
  const id = await create();
  const tickets = await createTickets("x".repeat(32), host);
  let now = Date.now();
  const ctx = { clock: { now: () => now } } as AppContext;
  const sent: EmailMessage[] = [];
  const calls: GuestCall[] = [];
  const mail = { sender: { async send(message) { sent.push(message); return { id: "fake" }; } } as EmailSender | undefined };
  const guests = guestClient(async (action, ctx) => {
    calls.push(action);
    return handleGuest(store.transaction, "https://chat.example.org", mail.sender, action, ctx);
  }, () => tickets, host);
  const invite = { op: "invite", who, id, version: 1, email: "guest@example.org" } as const;
  const run = (action: Parameters<typeof guests>[0]) => guests(action, ctx);
  const credentials = () => {
    const text = sent.at(-1)!.text;
    const invitation = /https:\/\/chat.example.org\/chat\/#\/guest\/([a-f0-9]{32})/.exec(text)?.[1];
    const code = /One-time code: ([a-f0-9]{32})/.exec(text)?.[1];
    if (!invitation || !code || text.split("\n")[0]!.includes(code)) throw new Error("bad invitation");
    return { op: "redeem", invitation, code } as const;
  };
  const list = () => run({ op: "guests", who, id });
  const route = contentRoute({ domains: [host], ask: store.run, tickets: () => tickets,
    audience: async () => { throw new Error("guest cannot use project access"); },
    blob: () => ({ getStream: async (key: string) => ({ body: new Response(key).body, size: 3 }) } as BlobStore),
  });
  const get = (url: string) => route(new Request(`https://${host}/artifact-content/read`, { headers: { "x-artifact-path": new URL(url).pathname.slice(3) } }), ctx);
  return { db, calls, id, create, store, run, invite, mail, sent, credentials, list, get, advance: (ms: number) => { now += ms; } };
}

test("only the emailed code opens a single pinned bundle once; each asset rechecks revocation", async () => {
  const f = await fixture();
  const { run, invite, id, store, get } = f;
  expect(await run({ ...invite, who: "web:reader" })).toEqual(denied);
  expect(await run({ op: "guests", who: "web:reader", id })).toEqual(denied);
  expect(await run({ ...invite, version: 2 })).toMatchObject({ error: "conflict" });
  expect(await run({ ...invite, email: "a@example.org,b@example.org" })).toMatchObject({ error: "invalid" });
  expect(f.sent).toHaveLength(0);
  expect(await run(invite)).toEqual({ ok: true, changed: true });
  expect(f.sent[0]!.to).toBe(invite.email);
  const credential = f.credentials();
  const { invitation, code } = credential;
  expect(JSON.stringify([await f.list(), await f.db.database.query("SELECT * FROM artifacts_sql_guests")])).not.toContain(code);
  await store.run({ op: "revise", id, who, expected: 1, manifest: { ...manifest, files: [{ ...manifest.files[0]!, key: "two" }] } });
  const results = await Promise.all([run(credential), run(credential)]);
  expect(results.filter((r) => r.ok)).toHaveLength(1);
  const opened = results.find((r) => "preview" in r)!;
  expect(JSON.stringify(f.calls)).not.toContain(code);
  expect(await run(credential)).toEqual(denied);
  const url = opened.preview;
  const image = new URL("image.png", url).href;
  expect(await (await get(url)).text()).toBe("one");
  expect(await (await get(image)).text()).toBe("png");
  const other = await f.create();
  expect(await store.run({ op: "resolve", guest: invitation, id: other, version: 1 })).toEqual(denied);
  expect(await store.run({ op: "resolve", guest: invitation, id, version: 2 })).toEqual(denied);
  expect(await store.run({ op: "get", who: invitation, id })).toEqual(denied);
  const revoke = { op: "revoke", id, who, invitation } as const;
  expect(await run({ ...revoke, who: "web:reader" })).toEqual(denied);
  await run({ ...revoke, id: other });
  expect((await get(image)).status).toBe(200);
  await run(revoke);
  expect((await get(url)).status).toBe(404);
  expect((await get(image)).status).toBe(404);
  expect(await f.list()).toEqual({ ok: true, available: true, guests: [] });
});

test("attempts, delivery cooldown and rolling recipient limit survive closure; both deadlines are exclusive", async () => {
  const { run, invite, credentials, advance, get } = await fixture();
  await run(invite);
  const first = credentials();
  for (let i = 0; i < 5; i++) expect(await run({ ...first, code: "guess" })).toEqual(denied);
  expect(await run(first)).toEqual(denied);
  expect(await run(invite)).toMatchObject({ error: "rate_limited" });
  advance(60_000);
  await run(invite);
  const second = credentials();
  advance(15 * 60_000);
  expect(await run(second)).toEqual(denied);
  await run(invite);
  const open = await run(credentials());
  if (!("preview" in open)) throw new Error("no preview");
  advance(60_000);
  expect(await run({ ...invite, email: invite.email.toUpperCase() })).toMatchObject({ error: "rate_limited" });
  advance(59 * 60_000);
  expect((await get(open.preview)).status).toBe(404);
});

test("missing provider, rejected mail and revocation during delivery never activate a code", async () => {
  const { run, mail, sent, invite, list, credentials, advance, id } = await fixture();
  mail.sender = undefined;
  expect(await list()).toEqual({ ok: true, available: false, guests: [] });
  expect(await run(invite)).toEqual({ ok: false, error: "unavailable" });
  mail.sender = { async send(message) { sent.push(message); throw new Error(message.text); } };
  expect(await run(invite)).toEqual({ ok: false, error: "unavailable" });
  expect(await run(credentials())).toEqual(denied);
  advance(60_000);
  mail.sender = { async send(message) {
    sent.push(message);
    const { invitation } = credentials();
    await run({ op: "revoke", invitation, who, id });
    return { id: "fake" };
  } };
  expect(await run(invite)).toEqual(denied);
  expect(await run(credentials())).toEqual(denied);
});
