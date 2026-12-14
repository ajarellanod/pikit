import type { AppContext } from "@pikit/core";
import type { BlobStore, HttpRoute } from "@pikit/contracts";
import type { Ask } from "./service.ts";
import { encodePath, type Tickets } from "./tickets.ts";

const missing = () => new Response(null, { status: 404, headers: { "cache-control": "no-store" } });

/** Never serve uploaded HTML on the app origin. A content gateway forwards /a/... to this
 * internal route preserving its configured hostname, without credentials or redirects. */
export function contentRoute(options: {
  domains: readonly string[];
  ask: Ask;
  blob(): BlobStore;
  tickets(): Tickets;
  audience(who: string, id: string, ctx: AppContext): Promise<string[]>;
}): HttpRoute {
  return async (request, ctx) => {
    const url = new URL(request.url);
    // The gateway builds this header from the URL; never forward a client-supplied header.
    // Keep capabilities out of invocation logs on the application Worker.
    const host = url.host;
    const [mode, token, ...segments] = (request.headers.get("x-artifact-path") ?? "").split("/");
    if (url.pathname !== "/artifact-content/read" || !options.domains.includes(host) || url.protocol !== "https:" ||
        (mode !== "p" && mode !== "v") || !token || !/^[a-zA-Z0-9_-]{16,1024}$/.test(token) || !segments.length) return missing();
    let path: string;
    try {
      const parts = segments.map(decodeURIComponent);
      if (parts.some((part) => /[\\/]/.test(part))) return missing();
      path = parts.join("/");
    } catch { return missing(); }
    const viewer = mode === "v" && host === options.domains[0] ? await options.tickets().open(token, ctx.clock.now()) : undefined;
    if (mode === "v" && !viewer) return missing();
    const result = viewer
      ? await options.ask({ op: "resolve", ...viewer, path, ...("who" in viewer && { projects: await options.audience(viewer.who, viewer.id, ctx) }) }, ctx)
      : await options.ask({ op: "resolve", host, token, path }, ctx);
    if (!result.ok || !("file" in result)) return missing();
    const file = result.file;
    const base = `/a/${mode}/${token}/`;
    if (!path && file.path.includes("/")) {
      return new Response(null, { status: 302, headers: { location: base + encodePath(file.path), "cache-control": "no-store", "referrer-policy": "no-referrer" } });
    }
    const blob = await options.blob().getStream(file.key);
    if (!blob) return missing();
    if (blob.size !== file.size) {
      await blob.body.cancel();
      return missing();
    }
    // Opaque origins: even an artifact with arbitrary JavaScript cannot read another gallery's
    // storage or a chat cookie. Only public previews may embed external assets.
    const source = viewer ? `https://${host}${base}` : "https:";
    const csp = [
      "sandbox allow-scripts allow-downloads", "default-src 'none'", "base-uri 'none'", "form-action 'none'",
      `script-src 'unsafe-inline' ${source}`, `style-src 'unsafe-inline' ${source}`,
      `img-src data: blob: ${source}`, `font-src data: ${source}`, `media-src blob: ${source}`,
      `frame-src ${source}`, `connect-src ${source}`,
    ].join("; ");
    // A server may legally ignore Range and return a complete 200; never advertise partial bytes we cannot seek to.
    return new Response(blob.body, { headers: {
      "content-type": file.type, "content-length": String(file.size), "x-content-type-options": "nosniff",
      "cache-control": "private, no-store", "referrer-policy": "no-referrer", "content-security-policy": csp,
      "access-control-allow-origin": "*", "permissions-policy": "camera=(), microphone=(), geolocation=()",
    } });
  };
}
