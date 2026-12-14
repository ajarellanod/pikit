/** Downloads and thumbnails on the chat origin: session auth only, never a bearer URL. Bodies are
 * attachments or images with `nosniff`, so uploaded HTML never renders on this origin. */
import type { AppContext } from "@pikit/core";
import type { ArtifactFileResult, Artifacts } from "@pikit/contracts";
import { Refused, type UserRoute } from "./routes.ts";

const ROOT = "/chat/api/artifacts";
const FORMATS = ["zip", "md", "html"] as const;

/** RFC 5987/6266: an ASCII fallback and the UTF-8 name. */
export function dispositionOf(kind: "attachment" | "inline", filename: string, name: string): string {
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${kind}; filename="${filename.replace(/["\\]/g, "")}"; filename*=UTF-8''${encoded}`;
}

function served(result: ArtifactFileResult): Extract<ArtifactFileResult, { ok: true }> {
  if (result.ok) return result;
  switch (result.error) {
    case "invalid": throw new Refused(400, "invalid_request", "invalid artifact request");
    case "forbidden": throw new Refused(403, "forbidden", "not allowed to download this");
    default: throw new Refused(404, "not_found", "no such artifact");
  }
}

export function provideArtifactDownloads(user: UserRoute, options: {
  forUser(userId: string): { service: Artifacts; who: string };
  idOf(request: Request): string;
}): void {
  user(`GET ${ROOT}/:id/download`, async (request, ctx: AppContext, me) => {
    const { service, who } = options.forUser(me.id);
    const id = options.idOf(request);
    const params = new URL(request.url).searchParams;
    const format = params.get("format") ?? "zip";
    const raw = params.get("version");
    if (!(FORMATS as readonly string[]).includes(format) || (raw !== null && !/^[1-9][0-9]{0,9}$/.test(raw)) || Number(raw) > 2_147_483_647) {
      throw new Refused(400, "invalid_request", "format is zip, md or html; version a positive integer");
    }
    if (!service.download) throw new Refused(404, "not_found", "downloads are not available here");
    const file = served(await service.download(who, id, { format: format as (typeof FORMATS)[number], ...(raw !== null && { version: Number(raw) }) }, ctx));
    return new Response(file.body, { headers: {
      "content-type": file.type, "content-length": String(file.size), "content-disposition": dispositionOf("attachment", file.filename, file.name),
      "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox",
      "referrer-policy": "no-referrer",
    } });
  });

  user(`GET ${ROOT}/:id/thumbnail`, async (request, ctx: AppContext, me) => {
    const { service, who } = options.forUser(me.id);
    const id = options.idOf(request);
    if (!service.thumbnail) throw new Refused(404, "not_found", "thumbnails are not available here");
    const file = served(await service.thumbnail(who, id, ctx));
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      await file.body.cancel();
      throw new Refused(404, "not_found", "no thumbnail");
    }
    return new Response(file.body, { headers: {
      "content-type": file.type, "content-length": String(file.size), "content-disposition": dispositionOf("inline", file.filename, file.name),
      "cache-control": "private, max-age=300", "vary": "cookie", "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox", "cross-origin-resource-policy": "same-origin",
    } });
  });
}
