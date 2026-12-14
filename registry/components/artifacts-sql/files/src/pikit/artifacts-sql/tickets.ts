/** Private previews are on a cookieless host. The URL grants temporary access to one revision;
 * every fetch, including subresources, also checks that the viewer still has access. No user ids in the URL. */
export const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");
type Viewer = { id: string; version: number } & ({ who: string } | { guest: string });
export type Tickets = Awaited<ReturnType<typeof createTickets>>;

export async function createTickets(secret: string, host: string) {
  if (secret.length < 32) throw new Error("artifacts-sql: preview signing secret too short");
  const utf8 = new TextEncoder();
  const digest = await crypto.subtle.digest("SHA-256", utf8.encode(`artifacts-sql:preview:v1:${host}:${secret}`));
  const key = await crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
  return {
    async seal(viewer: Viewer, now: number) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const data = utf8.encode(JSON.stringify({ ...viewer, expires: now + 3_600_000 }));
      const bytes = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, data);
      return btoa(String.fromCharCode(...iv, ...new Uint8Array(bytes))).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
    },
    async open(token: string, now: number): Promise<Viewer | undefined> {
      if (!/^[a-zA-Z0-9_-]{40,1024}$/.test(token)) return;
      try {
        const bytes = Uint8Array.from(atob(token.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
        const decoded = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(0, 12) }, key, bytes.slice(12));
        const { who, guest, id, version, expires } = JSON.parse(new TextDecoder().decode(decoded));
        if (expires > now) return guest === undefined ? { who, id, version } : { guest, id, version };
      } catch { /* Invalid or superseded key: same answer as a missing preview. */ }
      return;
    },
  };
}
