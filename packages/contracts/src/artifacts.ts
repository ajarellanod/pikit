/** A trusted channel identifies the caller. A page never chooses `who`, reader ids or storage keys.
 * A link to the object grants nothing; a public link names only its pinned revision on its host.
 * An agent saves drafts; only the owner's management routes change access or publication. */
import type { AppContext } from "@pikit/core";

export type ArtifactInfo = {
  id: string;
  title: string;
  kind: "html" | "gallery";
  entry: string;
  version: number;
  createdAt: number;
  updatedAt: number;
  owned: boolean;
  access?: { readers?: string[]; project?: string };
  publication?: { host: string; token: string; version: number; expiresAt?: number };
};

/** Immutable revision metadata. Older saves may lack an exact timestamp or author. */
export type ArtifactRevision = Pick<ArtifactInfo, "version" | "title" | "entry" | "kind"> & {
  createdAt: number | null;
  author?: string;
};

export type ArtifactAction = { who: string } & (
  | { op: "list"; limit?: number; offset?: number }
  | { op: "get" | "unpublish" | "remove"; id: string }
  /** Owner only. Newest first, `before` exclusive. `revision` includes a temporary private preview. */
  | { op: "history"; id: string; before?: number; limit?: number }
  | { op: "revision"; id: string; version: number }
  /** Owner only. Copy an older revision to expected + 1 without changing access or publication. */
  | { op: "restore"; id: string; version: number; expected: number }
  | { op: "access"; id: string; access: NonNullable<ArtifactInfo["access"]> }
  | { op: "publish"; id: string; host: string; version: number; expiresAt?: number; rotate?: boolean }
);

export type ArtifactResult =
  | { ok: false; error: "invalid" | "not_found" | "forbidden" | "conflict" }
  | { ok: true; artifact: ArtifactInfo }
  | { ok: true; artifacts: ArtifactInfo[]; nextOffset?: number }
  | { ok: true; history: ArtifactRevision[]; nextBefore?: number }
  | { ok: true; revision: ArtifactRevision; preview: string }
  | { ok: true; restored: number }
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
