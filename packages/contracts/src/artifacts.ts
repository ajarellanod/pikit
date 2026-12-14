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

/** An opaque item, layer or block identifier within one revision. Coordinates are a pair
 * of fractions of the target, measured from top left. All fields are inert plain text or numbers. */
export type ArtifactAnchor = {
  kind: "gallery" | "design" | "document";
  target: string;
  x?: number;
  y?: number;
  quote?: string;
};

/** Private to the current audience; author is a display name, never the principal used for `mine`.
 * Deleting a message does not delete other authors' replies. Resolution applies to the thread. */
export type ArtifactComment = {
  id: string;
  threadId: string;
  version: number;
  anchor?: ArtifactAnchor;
  text: string;
  author: string;
  mine: boolean;
  createdAt: number;
  resolved: boolean;
};

export type ArtifactAction = { who: string } & (
  | { op: "comments"; id: string }
  // The channel supplies author from the session. A reply inherits its thread's anchor and version.
  | { op: "comment"; id: string; author: string; text: string; version: number; anchor?: ArtifactAnchor; threadId?: string }
  | { op: "resolveComment"; id: string; commentId: string; resolved: boolean }
  | { op: "deleteComment"; id: string; commentId: string }
  | { op: "list"; limit?: number; offset?: number }
  | { op: "get" | "unpublish" | "remove"; id: string }
  | { op: "access"; id: string; access: NonNullable<ArtifactInfo["access"]> }
  | { op: "publish"; id: string; host: string; version: number; expiresAt?: number; rotate?: boolean }
);

export type ArtifactResult =
  | { ok: true; comments: ArtifactComment[]; canComment: boolean }
  | { ok: true; comment: ArtifactComment }
  | { ok: true; resolved: boolean }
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
