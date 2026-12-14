/** A trusted channel identifies the caller. A page never chooses `who`, reader ids or storage keys.
 * A link to the object grants nothing; a public link names only its pinned revision on its host.
 * An agent saves drafts; only the owner's management routes change access or publication. */
import type { AppContext } from "@pikit/core";

type ArtifactRole = "viewer" | "commenter" | "editor";

export type ArtifactInfo = {
  id: string;
  title: string;
  kind: "html" | "gallery";
  entry: string;
  version: number;
  createdAt: number;
  updatedAt: number;
  /** Only the owner can replace grants, delete or publish. */
  owned: boolean;
  /** Authenticated non-owner's grant on the current revision. Editors may append with an expected version. */
  role?: ArtifactRole;
  /** Owner only. Replace with named readers OR a project. Roles never grant access by themselves;
   * readerRoles is keyed by granted principal, and omitted roles mean viewer. */
  access?: { readers?: string[]; readerRoles?: Record<string, ArtifactRole>; project?: string; projectRole?: ArtifactRole };
  publication?: { host: string; token: string; version: number; expiresAt?: number };
};

export type ArtifactAction = { who: string } & (
  | { op: "list"; limit?: number; offset?: number }
  | { op: "get" | "unpublish" | "remove"; id: string }
  | { op: "access"; id: string; access: NonNullable<ArtifactInfo["access"]> }
  | { op: "publish"; id: string; host: string; version: number; expiresAt?: number; rotate?: boolean }
);

export type ArtifactResult =
  | { ok: false; error: "invalid" | "not_found" | "forbidden" | "conflict" }
  | { ok: true; artifact: ArtifactInfo }
  | { ok: true; artifacts: ArtifactInfo[]; nextOffset?: number }
  | { ok: true; removed: true };

export interface Artifacts {
  /** Verified content hosts; never the application origin. First host serves private previews. */
  readonly domains: readonly string[];
  run(action: ArtifactAction, ctx: AppContext): Promise<ArtifactResult>;
  /** Short-lived bearer URL; only for the viewer, never a share link. Access checked again on every file. */
  preview(who: string, artifact: ArtifactInfo, ctx: AppContext): Promise<string>;
}

declare module "@pikit/core" {
  interface AppCapabilities {
    artifacts: Artifacts;
  }
}
