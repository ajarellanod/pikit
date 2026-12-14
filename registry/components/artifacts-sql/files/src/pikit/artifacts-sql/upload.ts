import type { BlobStore, Principals, ProjectStore } from "@pikit/contracts";
import type { AppContext, Context } from "@pikit/core";
import { type BinaryReader, type ExecutionEnv, getOrThrow } from "@pikit/pi-adapter/execution";
import { defineTool } from "@pikit/pi-adapter/tools";
import Type from "typebox";
import { artifactCaller, artifactLink } from "./caller.ts";
import type { Action, ArtifactFile } from "./types.ts";

const MAX_FILES = 3000;
const MAX_BYTES = 500 * 1024 * 1024;
const CHUNK = 1024 * 1024;

export type ArtifactUpload = Extract<Action, { op: "create" | "revise" }>;

/** A lost acknowledgement may hide a committed version: deleting its blobs would corrupt it. */
export class ArtifactSaveUncertain extends Error {}

const parameters = Type.Object({
  path: Type.String({ minLength: 1, maxLength: 4096, description: "A directory inside your workspace, e.g. dist." }),
  title: Type.String({ minLength: 1, maxLength: 256 }),
  kind: Type.Optional(Type.Union([Type.Literal("html"), Type.Literal("gallery")], { description: "Default html." })),
  entry: Type.Optional(Type.String({ minLength: 1, maxLength: 512, description: "Relative file path. Default index.html, or the first file for a gallery without index.html." })),
  id: Type.Optional(Type.String({ minLength: 1, maxLength: 256, description: "Only for a revision: the existing artifact's id." })),
  version: Type.Optional(Type.Integer({ minimum: 1, description: "Only for a revision: its current version, not the new one." })),
}, { additionalProperties: false });

// The execution environment supplies bytes and names, never blob keys or HTTP headers.
const media: Record<string, string> = {
  html: "text/html", htm: "text/html", css: "text/css", js: "text/javascript", mjs: "text/javascript",
  json: "application/json", webmanifest: "application/manifest+json", wasm: "application/wasm", xml: "application/xml",
  csv: "text/csv", txt: "text/plain", md: "text/markdown", pdf: "application/pdf", zip: "application/zip",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", avif: "image/avif",
  svg: "image/svg+xml", ico: "image/x-icon", bmp: "image/bmp", apng: "image/apng",
  woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", otf: "font/otf",
  mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime", ogv: "video/ogg", vtt: "text/vtt",
  mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav", ogg: "audio/ogg", flac: "audio/flac",
  gltf: "model/gltf+json", glb: "model/gltf-binary",
};

function typeOf(path: string): string {
  const extension = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase();
  const type = extension && Object.hasOwn(media, extension) ? media[extension]! : "application/octet-stream";
  return type.startsWith("text/") ? `${type}; charset=utf-8` : type;
}

const invalidName = (name: string) => !name || name.startsWith(".") || /[\\/\p{Cc}\p{Cs}]/u.test(name);

/** Use absolute paths built here, not FileInfo.path, or a name interpreted as ~ or a file: URL. */
async function directory(env: ExecutionEnv, path: string, ctx: Context) {
  const cwd = getOrThrow(await env.absolutePath(".", ctx)).replace(/\/$/, "");
  const relative = (path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path).replace(/^\.\//, "").replace(/\/$/, "");
  if (!relative || relative.split("/").some(invalidName)) throw new Error("artifact_save needs a visible directory inside the workspace");
  const real = getOrThrow(await env.canonicalPath(cwd || "/", ctx)).replace(/\/$/, "");
  const root = `${cwd}/${relative}`;
  // canonicalPath also checks ancestors: noFollow covers only the final component.
  async function check(path: string) {
    if (getOrThrow(await env.canonicalPath(path, ctx)) !== real + path.slice(cwd.length)) throw new Error("artifact_save refuses symbolic links");
  }
  return { root, check };
}

/** Validate the complete listing before writing. Page one directory at a time, including on deep trees. */
async function scan(env: ExecutionEnv, dir: Awaited<ReturnType<typeof directory>>, ctx: Context): Promise<ArtifactFile[]> {
  const pending = [""];
  const seen = new Set<string>();
  const files: ArtifactFile[] = [];
  let total = 0;
  let visited = 0;
  while (pending.length) {
    const prefix = pending.pop()!;
    const absolute = prefix ? `${dir.root}/${prefix}` : dir.root;
    await dir.check(absolute);
    const reader = getOrThrow(await env.openDirReader(absolute, ctx));
    try {
      for (;;) {
        ctx.abortSignal?.throwIfAborted();
        const { entries, done } = getOrThrow(await reader.next(256, ctx));
        // Bound even a listing of empty directories, hidden entries or non-progressing pages.
        visited += Math.max(1, entries.length);
        if (visited > 20_000) throw new Error("artifact_save: too many directory entries");
        for (const { name, kind, size } of entries) {
          if (name.startsWith(".")) continue;
          const path = prefix ? `${prefix}/${name}` : name;
          if (invalidName(name) || path.length > 512 || seen.has(path)) throw new Error("artifact_save: invalid or duplicate path");
          seen.add(path);
          if (kind === "directory") {
            pending.push(path);
            continue;
          }
          if (kind !== "file") throw new Error("artifact_save refuses symbolic links and non-regular files");
          if (files.length === MAX_FILES) throw new Error("artifact_save: at most 3000 files");
          if (!Number.isSafeInteger(size) || size < 0 || total + size > MAX_BYTES) throw new Error("artifact_save: invalid file size or more than 500 MiB");
          total += size;
          files.push({ path, size, type: typeOf(path), key: crypto.randomUUID() });
        }
        if (done) break;
      }
    } finally {
      await reader.close(ctx);
    }
  }
  return files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

/** Demand exactly the listed bytes and EOF. A short or oversized read aborts the blob before commit. */
async function* chunks(reader: BinaryReader, size: number, ctx: Context) {
  for (let offset = 0; offset <= size; offset += CHUNK) {
    ctx.abortSignal?.throwIfAborted();
    const remaining = size - offset;
    const bytes = getOrThrow(await reader.read(offset, Math.min(CHUNK, remaining + 1), ctx));
    if (bytes.byteLength !== Math.min(CHUNK, remaining)) throw new Error("artifact_save: workspace file changed during upload");
    if (bytes.byteLength) yield bytes;
  }
}

export function createArtifactTool(deps: {
  origin(): string;
  blob(): BlobStore;
  within(context: Context): AppContext;
  /** The optional `principals` directory: maps a non-web sender to their web account. */
  principals?: (() => Principals | undefined) | undefined;
  /** The optional `projects` store: the project a conversation is in. */
  projects?: (() => ProjectStore | undefined) | undefined;
  audience(who: string, id: string, ctx: AppContext): Promise<string[]>;
  /** `[project]` while `who` is a current member of it, else `[]`: the store refuses a project create without it. */
  membership(who: string, project: string, ctx: AppContext): Promise<string[]>;
  save(action: ArtifactUpload, context: AppContext): Promise<{ id: string; version: number }>;
}) {
  return defineTool({
    name: "artifact_save",
    description: "Save a dedicated workspace directory as an HTML artifact or gallery and return its Neural Chat or dashboard link. A new artifact is private to the person you act for or, in a project's conversation, shared with the project's members (they can edit); someone who lacks access can request it from the link. Never publishes. Include only intended assets, never secrets. Hidden files and directories are skipped; symlinks are refused. Up to 3000 files and 500 MiB total. To revise, supply both id and current version.",
    parameters,
    replay: "unsafe",
    async execute(args, api, context) {
      const ctx = deps.within(context);
      const caller = await artifactCaller(ctx, "artifact_save", deps.principals, deps.projects);
      const { who, assistant, project } = caller;
      const { env } = api;
      if (!env) throw new Error("artifact_save needs a workspace");
      const { id, version, kind = "html" } = args;
      const title = args.title.trim();
      if (!title || title.length > 256 || /[\p{Cc}\p{Cs}]/u.test(title)) throw new Error("artifact_save needs a title of 1 to 256 characters");
      if ((id === undefined) !== (version === undefined) || (version !== undefined && (!Number.isSafeInteger(version) || version < 1))) {
        throw new Error("artifact_save needs both id and current version for a revision");
      }
      const origin = deps.origin();
      const dir = await directory(env, args.path, ctx);
      const files = await scan(env, dir, ctx);
      const entry = args.entry ?? (kind === "gallery" && !files.some(f => f.path === "index.html") ? files[0]?.path : "index.html");
      if (!entry || !files.some(f => f.path === entry)) throw new Error("artifact_save: entry must name a visible file in the directory");
      const blobs = deps.blob();
      const attempted: string[] = [];
      let saved;
      try {
        for (const file of files) {
          const path = `${dir.root}/${file.path}`;
          const reader = getOrThrow(await env.openBinaryReader(path, { noFollow: true }, ctx));
          try {
            // Detect directories replaced by links since listing, before streaming the opened file.
            await dir.check(path);
            attempted.push(file.key);
            const stored = await blobs.putStream(file.key, chunks(reader, file.size, ctx), { contentType: file.type }).catch(() => {
              // Storage errors may include private object keys. Never pass them back to the model.
              ctx.abortSignal?.throwIfAborted();
              throw new Error("artifact_save: workspace file changed or storage failed");
            });
            if (stored.size !== file.size) throw new Error("artifact_save: incomplete blob");
          } finally {
            await reader.close(ctx);
          }
        }
        const manifest = { title, kind, entry, files };
        // A project's conversation: shared with its members from the first version, only while the caller is one.
        const action: ArtifactUpload = id === undefined ? {
          op: "create", who, ...(assistant && { assistant }), manifest,
          ...(project && { project, projects: await deps.membership(who, project, ctx) }),
        } : {
          op: "revise", who, id, expected: version!, manifest, projects: await deps.audience(who, id, ctx),
        };
        // Staging and project membership checks take time. Never commit for a different or mixed sender.
        const again = await artifactCaller(ctx, "artifact_save", deps.principals, deps.projects);
        if (again.who !== who || again.project !== project) throw new Error("artifact_save: sender changed");
        ctx.abortSignal?.throwIfAborted();
        saved = await deps.save(action, ctx);
      } catch (error) {
        if (!(error instanceof ArtifactSaveUncertain)) {
          let failed = 0;
          for (const key of attempted) {
            try { await blobs.delete(key); } catch { failed++; }
          }
          if (failed) ctx.logger.warn("artifact_save: could not remove all uncommitted blobs", { failed });
        }
        throw error;
      }
      const link = artifactLink(origin, who, saved.id);
      return { output: [{ type: "text", text: `Saved artifact ${saved.id} (version ${saved.version}).\n${link}` }] };
    },
  });
}
