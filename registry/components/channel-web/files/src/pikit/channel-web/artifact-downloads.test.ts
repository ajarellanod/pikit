import { afterEach, expect, test } from "bun:test";
import { defineComponent } from "@pikit/core";
import type { ArtifactAction, ArtifactFileResult, Artifacts } from "@pikit/contracts";
import { CHAT_CLIENT_HEADER } from "./api.ts";
import { dispositionOf } from "./artifact-downloads.ts";
import { testDirectory } from "./directory.test-support.ts";
import { FakeAccounts, secretsOf, serve } from "./runtime.test-support.ts";
import { createChannelWebWorker } from "./worker.ts";

const ROOT = "/chat/api/artifacts";
const opened: (() => Promise<void>)[] = [];
afterEach(async () => { for (const stop of opened.splice(0)) await stop(); });
const stream = (text: string) => new Blob([text]).stream();

async function fixture(withFiles = true) {
  const accounts = new FakeAccounts();
  accounts.add("ana");
  accounts.add("ben");
  const calls: unknown[] = [];
  const service: Artifacts = {
    domains: ["preview.example.org"],
    async preview() { throw new Error("unexpected preview"); },
    async run(action: ArtifactAction) {
      calls.push(action);
      if (action.op !== "list") throw new Error("unexpected action");
      return { ok: true, artifacts: [{
        id: "d", title: "Doc", kind: "document", entry: "index.html", version: 2, createdAt: 1, updatedAt: 2, owned: false, role: "viewer",
        excerpt: "Hello world", thumbnail: true, access: { project: "secret" },
      }, {
        id: "g", title: "Gallery", kind: "gallery", entry: "index.html", version: 1, createdAt: 1, updatedAt: 2, owned: true, count: 24, access: {},
      }] };
    },
    ...(withFiles && {
      async download(who, id, options): Promise<ArtifactFileResult> {
        calls.push({ download: { who, id, options } });
        if (who !== "web:ana") return { ok: false, error: who === "web:ben" ? "forbidden" : "not_found" };
        return { ok: true, filename: "Brief Q1.zip", name: "Brief \"Q1\" ✓.zip", type: "application/zip", size: 4, body: stream("PK..") };
      },
      async thumbnail(who, id): Promise<ArtifactFileResult> {
        calls.push({ thumbnail: { who, id } });
        if (id === "svg") return { ok: true, filename: "x", name: "x", type: "image/svg+xml", size: 5, body: stream("<svg>") };
        return who === "web:ana" ? { ok: true, filename: "thumbnail.png", name: "thumbnail.png", type: "image/png", size: 3, body: stream("png") } : { ok: false, error: "not_found" };
      },
    }),
  };
  const unexpected = async () => { throw new Error("unexpected mailbox call"); };
  const mailbox = defineComponent({ name: "mailbox-test", setup: (pikit) => pikit.provide("actor.mailbox", { send: unexpected, call: unexpected, stream: unexpected }) });
  const provider = defineComponent({ name: "artifacts-test", setup: (pikit) => pikit.provide("artifacts", service) });
  const worker = await serve([secretsOf(), mailbox, testDirectory().provider(), provider, createChannelWebWorker(accounts.wiring())], {}, "durable");
  opened.push(() => worker.app.stop());
  const send = (path: string, user = "ana") => worker.fetch(ROOT + path, { headers: { ...FakeAccounts.session(user), [CHAT_CLIENT_HEADER]: "1" } });
  return { send, calls };
}

test("the library list passes validated filters and shows excerpt, count and thumbnail, never a reader's project", async () => {
  const { send, calls } = await fixture();
  const page = await send("?q=%20Brief%25_%20&kind=document&owner=shared&sort=title&who=web:ben");
  expect(await page.json()).toEqual({
    items: [
      { id: "d", title: "Doc", kind: "document", version: 2, updatedAt: 2, owner: false, role: "viewer", excerpt: "Hello world", thumbnail: true },
      { id: "g", title: "Gallery", kind: "gallery", version: 1, updatedAt: 2, owner: true, count: 24, shared: false },
    ],
    domains: ["preview.example.org"],
  });
  expect(calls).toEqual([{ op: "list", who: "web:ana", limit: 50, offset: 0, q: "Brief%_", kind: "document", owner: "shared", sort: "title" }]);
  calls.length = 0;
  expect((await send("?q=%20%20")).status).toBe(200);
  expect(calls).toEqual([{ op: "list", who: "web:ana", limit: 50, offset: 0 }]);
  calls.length = 0;
  expect((await send("?project=team_1&owner=me")).status).toBe(200);
  expect(calls).toEqual([{ op: "list", who: "web:ana", limit: 50, offset: 0, owner: "me", project: "team_1" }]);
  for (const query of ["kind=design", "owner=all", "sort=size", `q=${"x".repeat(257)}`, "q=a%00b", "project=", "project=a%20b", `project=${"p".repeat(129)}`]) expect((await send(`?${query}`)).status).toBe(400);
});

test("downloads need a session, validate their query and are private attachments with a safe filename", async () => {
  const { send, calls } = await fixture();
  expect((await send("/d/download", "unknown")).status).toBe(401);
  for (const query of ["?format=pdf", "?version=0", "?version=1.5", "?version=2147483648", "?format="]) expect((await send(`/d/download${query}`)).status).toBe(400);
  expect(calls).toEqual([]);
  const response = await send("/d/download?version=3&format=md");
  expect(response.status).toBe(200);
  expect(Object.fromEntries(response.headers)).toMatchObject({
    "content-type": "application/zip", "content-length": "4", "cache-control": "no-store", "x-content-type-options": "nosniff",
    "content-disposition": "attachment; filename=\"Brief Q1.zip\"; filename*=UTF-8''Brief%20%22Q1%22%20%E2%9C%93.zip",
  });
  expect(await response.text()).toBe("PK..");
  expect((await send("/d/download", "ben")).status).toBe(403);
  expect(calls).toEqual([
    { download: { who: "web:ana", id: "d", options: { format: "md", version: 3 } } },
    { download: { who: "web:ben", id: "d", options: { format: "zip" } } },
  ]);
  expect((await send("/bad%20id/download")).status).toBe(404);
});

test("thumbnails are session-only images with nosniff and a short private cache", async () => {
  const { send } = await fixture();
  expect((await send("/d/thumbnail", "unknown")).status).toBe(401);
  const image = await send("/d/thumbnail");
  expect(Object.fromEntries(image.headers)).toMatchObject({
    "content-type": "image/png", "cache-control": "private, max-age=300", "x-content-type-options": "nosniff",
  });
  expect(await image.text()).toBe("png");
  expect((await send("/d/thumbnail", "ben")).status).toBe(404);
  expect((await send("/svg/thumbnail")).status).toBe(404);
  const without = await fixture(false);
  expect((await without.send("/d/thumbnail")).status).toBe(404);
  expect((await without.send("/d/download")).status).toBe(404);
});

test("content-disposition never carries quotes or raw non-ASCII", () => {
  expect(dispositionOf("attachment", "a\"b\\.zip", "naïve (1)'s.zip")).toBe("attachment; filename=\"ab.zip\"; filename*=UTF-8''na%C3%AFve%20%281%29%27s.zip");
});
