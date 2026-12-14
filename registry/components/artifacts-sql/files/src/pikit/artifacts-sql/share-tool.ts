import type { ArtifactInfo, Artifacts, Principals, ProjectStore } from "@pikit/contracts";
import type { AppContext, Context } from "@pikit/core";
import { defineTool } from "@pikit/pi-adapter/tools";
import Type from "typebox";
import { artifactCaller, artifactLink } from "./caller.ts";

type Role = "viewer" | "commenter" | "editor";
type Access = NonNullable<ArtifactInfo["access"]>;

const MAX_PEOPLE = 20;
const EMAIL = /^[^\s@]+@[^\s@]+$/;

const parameters = Type.Object({
  id: Type.String({ minLength: 1, maxLength: 256, description: "The artifact's id." }),
  people: Type.Optional(Type.Array(Type.Object({
    email: Type.String({ minLength: 3, maxLength: 254, description: "The person's verified Neural Chat email address, exactly as the user gave it." }),
    role: Type.Union([Type.Literal("viewer"), Type.Literal("commenter"), Type.Literal("editor")]),
  }, { additionalProperties: false }), { maxItems: MAX_PEOPLE, description: "People to add, or whose role to change. Others keep their access." })),
  project: Type.Optional(Type.Union([Type.Literal("this"), Type.Literal("none")], {
    description: "this: share with the project of this conversation (members can edit); none: stop sharing with any project.",
  })),
}, { additionalProperties: false });

const fail = (message: string): never => { throw new Error(`artifact_share: ${message}`); };

/**
 * The owner (or an operator in their own dashboard chat) adds people by verified email, changes their role, or
 * shares with the conversation's project or stops sharing with one. Never publishes, removes a named person or
 * changes ownership. Emails become accounts through `principals.find` (a verified email's identities; the kit's
 * accounts live in the channel, so without the directory only projects can be shared with). The whole audience
 * is replaced from the owner's fresh `get`, so a concurrent change between the two calls may be overwritten.
 */
export function createShareTool(deps: {
  service: Artifacts;
  origin(): string;
  within(context: Context): AppContext;
  principals?: (() => Principals | undefined) | undefined;
  projects?: (() => ProjectStore | undefined) | undefined;
}) {
  return defineTool({
    name: "artifact_share",
    description: "Share an artifact the person you act for owns, when they ask: add people by their Neural Chat email with a role (viewer, commenter or editor), or share it with this conversation's project (members can edit) or stop sharing with a project. Never publishes, removes people or changes the owner. Ask before sharing if the request is unclear. People who still lack access can request it from the link.",
    parameters,
    replay: "unsafe",
    async execute(args, _api, context) {
      const ctx = deps.within(context);
      const caller = await artifactCaller(ctx, "artifact_share", deps.principals, deps.projects);
      const { who } = caller;
      const { id, project } = args;
      const wanted = (args.people ?? []).map(({ email, role }) => ({ email: String(email).trim().toLowerCase(), role }));
      if (typeof id !== "string" || !id || id.length > 256) fail("give the artifact's id");
      if (!wanted.length && project === undefined) fail("give people to add or a project choice");
      if (wanted.length > MAX_PEOPLE || wanted.some(({ email, role }) => email.length > 254 || !EMAIL.test(email) || !["viewer", "commenter", "editor"].includes(role))) {
        fail("give each person's email and a role of viewer, commenter or editor");
      }
      if (new Set(wanted.map(each => each.email)).size !== wanted.length) fail("name each person once");
      if (project !== undefined && project !== "this" && project !== "none") fail('project is "this" or "none"');
      if (project === "this" && !caller.project) fail("this conversation is not in a project you are a member of");

      const service = async <T>(action: Parameters<Artifacts["run"]>[0]) => {
        const result = await deps.service.run(action, ctx).catch(() => {
          ctx.abortSignal?.throwIfAborted();
          return fail("service unavailable; try again later");
        });
        if (!result.ok) {
          if (result.error === "forbidden") fail("not allowed: only the owner shares it, with a project they are a member of");
          fail("artifact not available");
        }
        return result as T;
      };
      type WithArtifact = { artifact: ArtifactInfo };
      const { artifact } = await service<WithArtifact>({ op: "get", who, id });
      if (!artifact.owned && !artifact.operator) fail("only the owner can share it");
      const owner = artifact.owned ? who : artifact.ownedBy;

      // Every email must name exactly one verified account; nothing changes otherwise.
      const added: { email: string; reader: string; role: Role }[] = [];
      if (wanted.length) {
        const directory = deps.principals?.();
        if (!directory) fail("people can be added only from the artifact's page here");
        const unknown: string[] = [];
        for (const { email, role } of wanted) {
          const found = await directory!.find(email, ctx).catch(() => {
            ctx.abortSignal?.throwIfAborted();
            return fail("the people directory is unavailable; try again later");
          });
          const accounts = [...new Set(found.filter(each => each.channel === "web" && /^[A-Za-z0-9_-]{1,128}$/.test(each.id)).map(each => `web:${each.id}`))];
          if (accounts.length > 1) fail(`${email} matches more than one Neural Chat account`);
          if (!accounts.length) { unknown.push(email); continue; }
          if (accounts[0] === owner) fail(`${email} is the owner`);
          added.push({ email, reader: accounts[0]!, role });
        }
        if (unknown.length) fail(`no Neural Chat account with a verified email: ${unknown.join(", ")}. They can sign in to Neural Chat, open the link and request access.`);
      }

      const current: Access = artifact.access ?? {};
      const readers = [...current.readers ?? []];
      const readerRoles: Record<string, Role> = { ...current.readerRoles };
      for (const { reader, role } of added) {
        if (!readers.includes(reader)) readers.push(reader);
        if (role === "viewer") delete readerRoles[reader];
        else readerRoles[reader] = role;
      }
      const target = project === "this" ? caller.project : project === "none" ? undefined : current.project;
      const access: Access = {
        ...(readers.length && { readers, ...(Object.keys(readerRoles).length && { readerRoles }) }),
        ...(target && { project: target, projectRole: target === current.project ? current.projectRole ?? "editor" : "editor" }),
      };
      // Sharing takes time: never change access for a different or mixed sender.
      const again = await artifactCaller(ctx, "artifact_share", deps.principals, deps.projects);
      if (again.who !== who || again.project !== caller.project) fail("sender changed");
      ctx.abortSignal?.throwIfAborted();
      const saved = (await service<WithArtifact>({ op: "access", who, id, access })).artifact.access ?? access;

      const lines = [`Shared ${JSON.stringify(artifact.title)} (${id}). It is not public.`];
      for (const { email, role } of added) lines.push(`- ${email}: ${role}`);
      const others = (saved.readers ?? []).filter(reader => !added.some(each => each.reader === reader)).length;
      if (others) lines.push(`- ${others} other ${others === 1 ? "person" : "people"} named before, unchanged`);
      if (saved.project) lines.push(`- members of ${saved.project === caller.project ? "this conversation's project" : "another project"}: ${saved.projectRole ?? "viewer"}`);
      else if (project === "none") lines.push("- no project");
      lines.push(artifactLink(deps.origin(), who, id));
      return { output: [{ type: "text", text: lines.join("\n") }] };
    },
  });
}
