/** A bundle-root `thumbnail.jpg|png|webp` (at most 512 KiB) of the head, for the library grid.
 * Same access as a preview of the head; only the three image types, checked against the stored record. */
import type { AppContext } from "@pikit/core";
import type { ArtifactFileResult } from "@pikit/contracts";
import { headOf, type Reads } from "./downloads.ts";
import { MAX_THUMBNAIL_BYTES, THUMBNAILS } from "./list-query.ts";

export function createThumbnails(reads: Reads) {
  return async function thumbnail(who: string, id: string, ctx: AppContext): Promise<ArtifactFileResult> {
    const head = await headOf(reads, who, id, ctx);
    if (!("artifact" in head)) return head;
    const { artifact, projects } = head;
    if (!artifact.thumbnail) return { ok: false, error: "not_found" };
    for (const { path, type } of THUMBNAILS) {
      const result = await reads.ask({ op: "resolve", who, projects, id, version: artifact.version, path }, ctx);
      if (!result.ok || !("file" in result)) continue;
      const { file } = result;
      if (file.type !== type || file.size > MAX_THUMBNAIL_BYTES) continue;
      const value = await reads.blob().getStream(file.key).catch(() => undefined);
      if (!value) continue;
      if (value.size !== file.size) {
        await value.body.cancel();
        continue;
      }
      return { ok: true, filename: path, name: path, type, size: file.size, body: value.body };
    }
    return { ok: false, error: "not_found" };
  };
}
