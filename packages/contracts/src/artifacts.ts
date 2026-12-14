/** A trusted channel identifies the caller. A page never chooses `who`, reader ids or storage keys.
 * A link to the object grants nothing; a public link names only its pinned revision on its host.
 * Agents save drafts. Only owner and authenticated operator routes change access or publication.
 * `web:<id>` and `dashboard:<operator>` are distinct; only trusted dashboard ingress may issue the latter. */
import type { AppContext } from "@pikit/core";
import type { JsonValue } from "./json.ts";

/** Only documents are structured. A document source is `{ kind: "document", format: 2, value }`, a Plate
 * value restricted to an allowlist; older format 1 sources are returned migrated. Stored designs became html. */
type Structured = { kind: "document"; title: string; source: JsonValue };

type ArtifactRole = "viewer" | "commenter" | "editor";

export type ArtifactInfo = {
  id: string;
  title: string;
  kind: "html" | "gallery" | Structured["kind"];
  entry: string;
  version: number;
  createdAt: number;
  updatedAt: number;
  /** Actual ownership, never transferred by an edit. */
  owned: boolean;
  /** The caller is operating through the dashboard. May manage and restore, not delete. */
  operator?: true;
  /** Operator reads only: the owner's principal (`web:<id>` or `dashboard:<operator>`), for showing who owns it. */
  ownedBy?: string;
  /** Authenticated non-owner's grant on the current revision. Editors may append with an expected version. */
  role?: ArtifactRole;
  /** Owner or operator. Replace with named readers, a project, or both (a reader who leaves the project keeps
   * their own grant). Roles never grant access by themselves; readerRoles is keyed by granted principal, and
   * omitted roles mean viewer. A caller holding both grants gets the higher role. */
  access?: { readers?: string[]; readerRoles?: Record<string, ArtifactRole>; project?: string; projectRole?: ArtifactRole };
  publication?: { host: string; token: string; version: number; expiresAt?: number };
  /** Galleries only, on `get`: the validated `artifact.json` items of the current revision. Inert data;
   * `src` is a file path within that revision, never markup or a URL. */
  items?: ArtifactGalleryItem[];
  /** `list` only. Documents: plain text from the head's start, at most about 160 characters. */
  excerpt?: string;
  /** `list` only. Galleries with a valid `artifact.json`: its item count. */
  count?: number;
  /** The head has `thumbnail.png|jpg|webp` (at most 512 KiB) at its bundle root; see `Artifacts.thumbnail`. */
  thumbnail?: true;
  /** The assistant (agent name) whose tool created it, trusted run data; any reader sees it. */
  assistant?: string;
  /** Owner or operator `get` only, when there are any: access requests awaiting a decision. */
  pendingRequests?: number;
};

/** A pending access request, for its artifact's owner and operators. `message` is the requester's plain text. */
export type ArtifactAccessRequest = { id: string; principal: string; message?: string; createdAt: number };

export type ArtifactGalleryItem = { id: string; title: string; src: string; width?: number; height?: number; group?: string };

/** Immutable revision metadata. Older saves may lack an exact timestamp or author. */
export type ArtifactRevision = Pick<ArtifactInfo, "version" | "title" | "entry" | "kind"> & {
  /** The last save of this revision: a coalesced autosave moves it forward. */
  createdAt: number | null;
  author?: string;
  /** Set when the revision was written by `restore` from that older version. */
  restoredFrom?: number;
};

/** An opaque item or block identifier within one revision. Coordinates are a pair of fractions of
 * the target, measured from top left. All fields are inert plain text or numbers. A page pin is relative
 * to the page frame: `w` is the frame's viewport width in CSS pixels, `sy` the page's scroll fraction
 * when known. `design` anchors are only returned from older comments; new ones are refused. */
export type ArtifactAnchor =
  | { kind: "gallery" | "document" | "design"; target: string; x?: number; y?: number; quote?: string }
  | { kind: "page"; target: "page"; x: number; y: number; w?: number; sy?: number };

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
  /** People with access when the comment was written; `name` is a display name the channel supplied. */
  mentions?: ArtifactMention[];
  /** A proposed replacement (Markdown) for the anchored document block; `appliedVersion` once applied. */
  suggestion?: { target: string; markdown: string; appliedVersion?: number };
};

/** A web principal (`web:<id>`), never an email address. */
export type ArtifactMention = { principal: string; name?: string };

/** Administrative summary across all current objects. Bytes and files count distinct retained
 * blob keys across revisions, not orphaned bytes, physical storage billing or page views. */
export type ArtifactInventoryFilter = {
  limit?: number; offset?: number; q?: string; owner?: string; assistant?: string; project?: string;
  kind?: ArtifactInfo["kind"]; from?: number; to?: number; visibility?: "private" | "shared" | "public";
};
export type ArtifactInventory = {
  items: (Pick<ArtifactInfo, "id" | "title" | "kind" | "version" | "createdAt" | "updatedAt"> & {
    owner: string; assistant?: string; project?: string; shared: boolean; bytes: number; files: number; comments: number;
    publication?: { host: string; version: number; expiresAt?: number };
  })[];
  nextOffset?: number; total: number;
  stats: { bytes: number; files: number; versions: number; published: number; shared: number; comments: number };
};

export type ArtifactAction = { who: string } & (
  | { op: "inventory"; filter: ArtifactInventoryFilter }
  | { op: "comments"; id: string }
  // The channel supplies author from the session. A reply inherits its thread's anchor and version.
  // Resolving or reopening a thread: its author (while they may comment), the owner or an operator.
  // `mentions`: at most 10 web principals with display names from the channel's accounts. Only those
  // with access now (owner, named readers, current project members) are kept, never the author.
  // `suggestion`: a new thread only, with a document anchor on the same block; Markdown, at most 16 KiB.
  | { op: "comment"; id: string; author: string; text: string; version: number; anchor?: ArtifactAnchor; threadId?: string;
      mentions?: ArtifactMention[]; suggestion?: { target: string; markdown: string } }
  /** Owner, editor or operator: replace the suggestion's block in head `expected` (one structured
   * update, coalescing as any save), resolve the thread and record `appliedVersion`. */
  | { op: "applySuggestion"; id: string; commentId: string; expected: number }
  /** Any reader: web principals who may be mentioned now (owner, named readers, project members), bounded. */
  | { op: "people"; id: string }
  | { op: "resolveComment"; id: string; commentId: string; resolved: boolean }
  | { op: "deleteComment"; id: string; commentId: string }
  /** `q`: case-insensitive (ASCII) literal title substring. `owner`: `me` owned, `shared` shared with the caller.
   * `sort`: `updated` (default) and `created` newest first, `title` A to Z. `project`: only those shared with
   * that project that the caller may read (owned, named, or as a current member). Filters apply before paging. */
  | { op: "list"; limit?: number; offset?: number; q?: string; kind?: ArtifactInfo["kind"]; owner?: "me" | "shared"; sort?: "updated" | "created" | "title"; project?: string }
  /** Only editors and owners may fetch the editable head. Source never enters the published bundle. */
  | { op: "source"; id: string }
  /** `project`: trusted, from the conversation (never a model or a page). The caller must be a current
   * member; the artifact is created shared with it as editor (`access = { project, projectRole: "editor" }`). */
  | ({ op: "create"; id?: never; assistant?: string; project?: string } & Structured)
  /** A signed-in web person who cannot read `id` asks its owner for access. Never an existence oracle:
   * an unknown id, one already readable, a duplicate pending request or a rate-limited one (20 stored
   * per principal per hour) all answer `{ ok: true, requested: true }`; only real requests are stored,
   * one pending per artifact and principal. `message`: at most 500 characters. */
  | { op: "requestAccess"; id: string; message?: string }
  /** Owner or operator: the pending requests, oldest first (at most 100). */
  | { op: "requests"; id: string }
  /** Owner or operator: approve (add or update the requester's named grant with `role`, default viewer;
   * project and other grants unchanged) or deny a pending request. `conflict` once decided or with 64 named readers. */
  | { op: "decideRequest"; id: string; requestId: string; approve: boolean; role?: ArtifactRole }
  /** Atomically append a rendered revision iff the head is still `expected` and the kind matches.
   * A save by the head's author within 10 minutes of that revision's first save replaces it in place
   * (`coalesced`, same version) unless it is v1, a restore, publicly pinned, invited or commented on. */
  | ({ op: "update"; id: string; expected: number } & Structured)
  | { op: "get" | "unpublish" | "remove"; id: string }
  /** Owner, operator, editor or commenter (read-only; viewers none). Newest first, `before` exclusive.
   * `revision` includes a temporary private preview. Only owners and operators see `author` and a document
   * revision's `source`. */
  | { op: "history"; id: string; before?: number; limit?: number }
  | { op: "revision"; id: string; version: number }
  /** Owner or operator. Copy an older revision to expected + 1 without changing access or publication. */
  | { op: "restore"; id: string; version: number; expected: number }
  | { op: "access"; id: string; access: NonNullable<ArtifactInfo["access"]> }
  | { op: "publish"; id: string; host: string; version: number; expiresAt?: number; rotate?: boolean }
);

export type ArtifactResult =
  | { ok: true; inventory: ArtifactInventory }
  | { ok: true; comments: ArtifactComment[]; canComment: boolean }
  /** `mentioned`: the principals kept from `mentions`, for the channel to notify. */
  | { ok: true; comment: ArtifactComment; mentioned?: string[] }
  | { ok: true; people: string[] }
  /** `notify` only when a request was stored: for the channel to tell the owner, never for the requester. */
  | { ok: true; requested: true; notify?: { owner: string; title: string } }
  | { ok: true; requests: ArtifactAccessRequest[] }
  /** The decided request; the channel may tell the requester. */
  | { ok: true; decided: { id: string; principal: string; approved: boolean; role?: ArtifactRole } }
  | { ok: true; resolved: boolean }
  | { ok: false; error: "invalid" | "not_found" | "forbidden" | "conflict" }
  | { ok: true; artifact: ArtifactInfo; source?: JsonValue; coalesced?: boolean }
  | { ok: true; artifacts: ArtifactInfo[]; nextOffset?: number }
  | { ok: true; history: ArtifactRevision[]; nextBefore?: number }
  /** `source` for structured kinds (owner or operator only), for "Show changes". */
  | { ok: true; revision: ArtifactRevision; preview: string; source?: JsonValue }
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
  /** For an authenticated reader of the head: a ZIP of its files (stored, uncompressed), or a document as
   * `md` (callers allowed its source: owner, operator, editor) or its rendered `html`. `version` other than
   * the head: owner or operator only. Never a bearer URL; the channel serves it to its own session. */
  download?(who: string, id: string, options: { version?: number; format?: "zip" | "md" | "html" }, ctx: AppContext): Promise<ArtifactFileResult>;
  /** The head's bundle-root thumbnail, same access as a preview: image/png, image/jpeg or image/webp, at most 512 KiB. */
  thumbnail?(who: string, id: string, ctx: AppContext): Promise<ArtifactFileResult>;
}

/** `filename` is plain ASCII, safe in a quoted header; `name` the readable (Unicode) one. The body is read once. */
export type ArtifactFileResult =
  | { ok: true; filename: string; name: string; type: string; size: number; body: ReadableStream<Uint8Array> }
  | { ok: false; error: "invalid" | "not_found" | "forbidden" };

declare module "@pikit/core" {
  interface AppCapabilities {
    artifacts: Artifacts;
  }
}
