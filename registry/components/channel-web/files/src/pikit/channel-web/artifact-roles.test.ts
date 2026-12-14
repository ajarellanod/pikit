import { expect, test } from "bun:test";
import { defineComponent } from "@pikit/core";
import type { ArtifactInfo, Artifacts } from "@pikit/contracts";
import { CHAT_CLIENT_HEADER } from "./api.ts";
import { testDirectory } from "./directory.test-support.ts";
import { FakeAccounts, secretsOf, serve } from "./runtime.test-support.ts";
import { createChannelWebWorker } from "./worker.ts";

test("roles follow verified grants; details expose only the authenticated user's role or the owner's email assignments", async () => {
  const accounts = new FakeAccounts();
  for (const id of ["ana", "ben", "cy"]) accounts.add(id);
  const item = { id: "a", title: "Site", kind: "html" as const, version: 2, updatedAt: 20 };
  let access: NonNullable<ArtifactInfo["access"]> = {};
  let writes = 0;
  const service: Artifacts = {
    domains: ["preview.example.org"],
    async run(action) {
      const owned = action.who === "web:ana";
      if (action.op === "access") {
        writes++;
        access = action.access;
      }
      const artifact: ArtifactInfo = { ...item, entry: "index.html", createdAt: 1, owned, access,
        ...(!owned && { role: access.readerRoles?.[action.who] ?? "viewer" }) };
      return action.op === "list" ? { ok: true, artifacts: [artifact] } : { ok: true, artifact };
    },
    async preview(who) { return `preview:${who}`; },
  };
  const unexpected = async () => { throw new Error("unexpected mailbox call"); };
  const provider = defineComponent({ name: "artifacts-test", setup(pikit) {
    pikit.provide("actor.mailbox", { send: unexpected, call: unexpected, stream: unexpected });
    pikit.provide("artifacts", service);
  } });
  const worker = await serve([secretsOf(), provider, testDirectory().provider(), createChannelWebWorker(accounts.wiring())], {}, "durable");
  const send = (user: string, body?: unknown) => worker.fetch(`/chat/api/artifacts/a${body ? "/access" : ""}`, {
    headers: { ...FakeAccounts.session(user), [CHAT_CLIENT_HEADER]: "1", "content-type": "application/json" },
    ...(body !== undefined && { method: "POST", body: JSON.stringify(body) }),
  });
  try {
    const readerRoles = { "ben@example.com": "editor", "cy@example.com": "commenter" };
    const emails = Object.keys(readerRoles);
    expect((await send("ana", { emails: [" BEN@example.com ", "cy@example.com"], readerRoles })).status).toBe(200);
    expect(access).toEqual({ readers: ["web:ben", "web:cy"], readerRoles: { "web:ben": "editor", "web:cy": "commenter" } });
    expect(await (await send("ana")).json()).toMatchObject({ artifact: { owner: true, emails, readerRoles } });
    for (const [user, role] of [["ben", "editor"], ["cy", "commenter"]] as const) {
      expect(await (await send(user)).json()).toEqual({ artifact: { ...item, owner: false, role }, preview: `preview:web:${user}`, domains: service.domains });
      expect((await send(user, { emails: [] })).status).toBe(403);
    }
    for (const body of [
      { emails: [], readerRoles }, { emails: [emails[0]], readerRoles }, { emails, projectRole: "editor" },
      { emails, readerRoles: { "ben@example.com": "owner" } }, { emails, readerRoles: { "web:ben": "editor" } },
      { project: "team", readerRoles }, { project: "team", projectRole: "admin" }, { emails, role: "editor" },
    ]) expect((await send("ana", body)).status).toBe(400);
    expect(writes).toBe(1);
    const project = { project: "team", projectRole: "commenter" } as const;
    expect((await send("ana", project)).status).toBe(200);
    expect(access).toEqual(project);
    expect(await (await send("ana")).json()).toMatchObject({ artifact: { owner: true, ...project, emails: [] } });
  } finally { await worker.app.stop(); }
}, 15_000);
