/** Internal JSON RPC only. The caller authenticates identities and project membership,
 * chooses a configured host, and supplies private blob keys from completed uploads. */
import type { ArtifactAction, ArtifactResult } from "@pikit/contracts";

export type CommentAction = Extract<ArtifactAction, { op: "comments" | "comment" | "resolveComment" | "deleteComment" }>;
export type Identity = { who: string; also?: string[]; projects?: string[] };
export type ArtifactFile = { path: string; key: string; size: number; type: string };
export type Manifest = { title: string; kind: "html" | "gallery"; entry: string; files: ArtifactFile[] };
/** Replace the whole audience. {} means private; readers and project are mutually exclusive. */
export type Access = { readers?: string[]; project?: string };
/** expiresAt and other timestamps are epoch milliseconds. */
export type Publication = { host: string; token: string; version: number; expiresAt?: number };
export type Artifact = Omit<Manifest, "files"> & {
  id: string;
  version: number;
  createdAt: number;
  updatedAt: number;
  owned: boolean;
  /** Only an owner sees readers or publication. Project readers see { project } for rechecks. */
  access?: Access;
  publication?: Publication;
};

export type Action =
  | (Identity & CommentAction)
  // Internal membership lookup only. Never forward this action or its answer to a client.
  | { op: "project"; id: string }
  | (Identity & { op: "create"; manifest: Manifest })
  | (Identity & { op: "revise"; id: string; expected: number; manifest: Manifest })
  | (Identity & { op: "get" | "unpublish" | "remove"; id: string })
  | (Identity & { op: "list"; limit?: number; offset?: number })
  | (Identity & { op: "access"; id: string; access: Access })
  | (Identity & { op: "publish"; id: string; host: string; version: number; expiresAt?: number; rotate?: boolean })
  | (Identity & { op: "files"; id: string; version: number })
  // No path (or "") means the pinned version's entry. Never return the key to the browser.
  | (Identity & { op: "resolve"; id: string; version: number; path?: string })
  | { op: "resolve"; host: string; token: string; path?: string };

export type Result =
  | Extract<ArtifactResult, { comments: unknown } | { comment: unknown } | { resolved: boolean }>
  | { ok: false; error: "invalid" | "not_found" | "forbidden" | "conflict" }
  | { ok: true; artifact: Artifact } // create, revise, get, access, publish, unpublish
  | { ok: true; artifacts: Artifact[] } // list
  | { ok: true; project?: string } // project
  | { ok: true; removed: true }
  | { ok: true; manifest: Manifest } // files
  | { ok: true; file: ArtifactFile }; // resolve
