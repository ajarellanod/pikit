/** A trusted channel identifies the caller. A page never chooses `who`, reader ids or storage keys.
 * A link to the object grants nothing; a public link names only its pinned revision on its host.
 * An agent saves drafts; only the owner's management routes change access or publication. */
import type { AppContext } from "@pikit/core";
import type { JsonValue } from "./json.ts";

type Structured = { kind: "document" | "design"; title: string; source: JsonValue };

type ArtifactRole = "viewer" | "commenter" | "editor";

export type ArtifactInfo = {
  id: string;
  title: string;
  kind: "html" | "gallery" | Structured["kind"];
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

/** Immutable revision metadata. Older saves may lack an exact timestamp or author. */
export type ArtifactRevision = Pick<ArtifactInfo, "version" | "title" | "entry" | "kind"> & {
  createdAt: number | null;
  author?: string;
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
  /** Only editors and owners may fetch the editable head. Source never enters the published bundle. */
  | { op: "source"; id: string }
  | ({ op: "create"; id?: never } & Structured)
  /** Atomically append a rendered revision iff the head is still `expected` and the kind matches. */
  | ({ op: "update"; id: string; expected: number } & Structured)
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
  | { ok: true; comments: ArtifactComment[]; canComment: boolean }
  | { ok: true; comment: ArtifactComment }
  | { ok: true; resolved: boolean }
  | { ok: false; error: "invalid" | "not_found" | "forbidden" | "conflict" }
  | { ok: true; artifact: ArtifactInfo; source?: JsonValue }
  | { ok: true; artifacts: ArtifactInfo[]; nextOffset?: number }
  | { ok: true; history: ArtifactRevision[]; nextBefore?: number }
  | { ok: true; revision: ArtifactRevision; preview: string }
  | { ok: true; restored: number }
  | { ok: true; removed: true };

type GuestAction =
  | { op: "guests"; who: string; id: string }
  | { op: "invite"; who: string; id: string; version: number; email: string }
  | { op: "revoke"; who: string; id: string; invitation: string }
  | { op: "redeem"; invitation: string; code: string };

type GuestResult =
  | { ok: false; error: "invalid" | "not_found" | "unavailable" | "rate_limited" | "conflict" }
  | { ok: true; available: boolean; guests: { invitation: string; email: string; version: number; expiresAt: number; opened: boolean }[] }
  | { ok: true; changed: true }
  | { ok: true; preview: string; expiresAt: number };

export interface Artifacts {
  /** Verified content hosts; never the application origin. First host serves private previews. */
  readonly domains: readonly string[];
  /** Owner-only invitations, independent of account access and publication. Only direct email
   * delivers the single-use code. Redeeming it grants only a revocable, expiring preview of
   * that revision, never an account or a session. No delivery provider means no guest access. */
  guests?(action: GuestAction, ctx: AppContext): Promise<GuestResult>;
  run(action: ArtifactAction, ctx: AppContext): Promise<ArtifactResult>;
  /** Short-lived bearer URL; only for the viewer, never a share link. Access checked again on every file. */
  preview(who: string, artifact: ArtifactInfo, ctx: AppContext): Promise<string>;
}

declare module "@pikit/core" {
  interface AppCapabilities {
    artifacts: Artifacts;
  }
}
