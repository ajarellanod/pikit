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
