/** Internal JSON RPC only. The caller authenticates identities and project membership,
 * chooses a configured host, and supplies private blob keys from completed uploads. */
import type { ArtifactAction, ArtifactInfo, ArtifactResult, JsonValue } from "@pikit/contracts";

export type CommentAction = Extract<ArtifactAction, { op: "comments" | "comment" | "resolveComment" | "deleteComment" }>;
/** Reserved for the authenticated dashboard routes and the dashboard's own operator runs. */
export const isOperator = (who: string): boolean => who.startsWith("dashboard:") && who.length > 10;
export type Identity = { who: string; also?: string[]; projects?: string[] };
export type ArtifactFile = { path: string; key: string; size: number; type: string };
export type Manifest = { title: string; kind: ArtifactInfo["kind"]; entry: string; files: ArtifactFile[]; source?: JsonValue };
/** Replace the whole audience. {} means private; readers and project are mutually exclusive. */
export type Access = NonNullable<ArtifactInfo["access"]>;
export type Role = NonNullable<ArtifactInfo["role"]>;
/** expiresAt and other timestamps are epoch milliseconds. */
export type Publication = { host: string; token: string; version: number; expiresAt?: number };
export type Artifact = Omit<Manifest, "files" | "source"> & {
  id: string;
  version: number;
  createdAt: number;
  updatedAt: number;
  owned: boolean;
  operator?: true;
  role?: Role;
  /** Only an owner sees readers or publication. Project readers see { project } for rechecks. */
  access?: Access;
  publication?: Publication;
  /** Set by the service on a gallery's get, never stored. */
  items?: NonNullable<ArtifactInfo["items"]>;
};

export type Revision = Pick<Artifact, "version" | "title" | "entry" | "kind"> & { createdAt: number | null; author?: string };

export type Action =
  | (Identity & Extract<ArtifactAction, { op: "inventory" }>)
  | (Identity & CommentAction)
  // Internal membership lookup only. Never forward this action or its answer to a client.
  | { op: "project"; id: string }
  | (Identity & { op: "create"; manifest: Manifest; assistant?: string })
  | (Identity & { op: "revise"; id: string; expected: number; manifest: Manifest })
  | (Identity & { op: "get" | "source" | "unpublish" | "remove"; id: string })
  | (Identity & { op: "list"; limit?: number; offset?: number })
  | (Identity & { op: "access"; id: string; access: Access })
  | (Identity & { op: "publish"; id: string; host: string; version: number; expiresAt?: number; rotate?: boolean })
  | (Identity & { op: "history"; id: string; before?: number; limit?: number })
  | (Identity & { op: "revision"; id: string; version: number })
  | (Identity & { op: "restore"; id: string; version: number; expected: number })
  | (Identity & { op: "files"; id: string; version: number })
  // No path (or "") means the pinned version's entry. Never return the key to the browser.
  | (Identity & { op: "resolve"; id: string; version: number; path?: string })
  | { op: "resolve"; guest: string; id: string; version: number; path?: string }
  | { op: "resolve"; host: string; token: string; path?: string };

export type Result =
  | Extract<ArtifactResult, { inventory: unknown }>
  | Extract<ArtifactResult, { comments: unknown } | { comment: unknown } | { resolved: boolean }>
  | { ok: false; error: "invalid" | "not_found" | "forbidden" | "conflict" }
  | { ok: true; artifact: Artifact; source?: JsonValue } // source only on the private source action
  | { ok: true; artifacts: Artifact[] } // list
  | { ok: true; project?: string } // project
  | { ok: true; removed: true }
  | { ok: true; history: Revision[]; nextBefore?: number }
  | { ok: true; revision: Revision }
  | { ok: true; restored: number }
  | { ok: true; manifest: Manifest } // files
  | { ok: true; file: ArtifactFile }; // resolve
