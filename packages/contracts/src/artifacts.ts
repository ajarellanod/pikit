/** A trusted channel identifies the caller. A page never chooses `who`, reader ids or storage keys.
 * A link to the object grants nothing; a public link names only its pinned revision on its host.
 * An agent saves drafts; only the owner's management routes change access or publication. */
import type { AppContext } from "@pikit/core";
import type { JsonValue } from "./json.ts";

type Structured = { kind: "document" | "design"; title: string; source: JsonValue };

export type ArtifactInfo = {
  id: string;
  title: string;
  kind: "html" | "gallery" | Structured["kind"];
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
  /** Only editors and owners may fetch the editable head. Source never enters the published bundle. */
  | { op: "source"; id: string }
  | ({ op: "create"; id?: never } & Structured)
  /** Atomically append a rendered revision iff the head is still `expected` and the kind matches. */
  | ({ op: "update"; id: string; expected: number } & Structured)
  | { op: "get" | "unpublish" | "remove"; id: string }
  | { op: "access"; id: string; access: NonNullable<ArtifactInfo["access"]> }
  | { op: "publish"; id: string; host: string; version: number; expiresAt?: number; rotate?: boolean }
);

export type ArtifactResult =
  | { ok: false; error: "invalid" | "not_found" | "forbidden" | "conflict" }
  | { ok: true; artifact: ArtifactInfo; source?: JsonValue }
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
