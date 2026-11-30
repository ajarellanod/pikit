/**
 * Where a secret's value may go: only the request headers named for it (`headers`, default
 * `authorization`).
 *
 * Gondolin 0.13 replaces a secret's placeholder in every header of a request to the secret's hosts (and
 * in the Basic credentials of `Authorization` and `Proxy-Authorization`, decoded). Unchecked, a guest
 * could put `$GITHUB_TOKEN` in a `User-Agent` or an `X-Anything` that the API stores or echoes (an audit
 * log, an error message) and read the value back from the same allowed host. `secretHeadersHook` runs
 * first in Gondolin's `onRequest` chain, which runs before Gondolin substitutes: a request with a
 * secret's placeholder in a header not named for it is answered here, `403`, and never leaves the
 * host, whatever its host. Its text names the secret and the headers, never a value.
 *
 * It finds a placeholder as Gondolin replaces it (`collectMarkerSecretReferenceRanges`, shared mode):
 * the placeholder not followed by an identifier character (so `$GH`'s is not found inside
 * `$GH_TOKEN`'s), in each header's value, and in the base64-decoded credentials of a `Basic`
 * `Authorization` or `Proxy-Authorization`, the only encoding Gondolin decodes. Base64 or any other
 * encoding of a placeholder elsewhere is never replaced by Gondolin, so it leaks nothing.
 */

/** The headers a secret's placeholder is replaced in when its config names none. */
export const DEFAULT_SECRET_HEADERS: readonly string[] = ["authorization"];

/** A secret's placeholder (the guest's `$NAME`) and the lowercase header names it may be replaced in. */
export type SecretHeaders = { name: string; placeholder: string; headers: readonly string[] };

/** What continues an identifier in Gondolin's placeholders (`<marker>.<identifier>`). */
const IDENTIFIER_CHAR = /[A-Za-z0-9_-]/;

/** Gondolin's test for Basic credentials (`replaceBasicAuthSecretPlaceholders`). */
const BASIC = /^(Basic)(\s+)(\S+)(\s*)$/i;

/** Whether `text` holds `placeholder` where Gondolin would replace it: not followed by an identifier character. */
export function holdsPlaceholder(text: string, placeholder: string): boolean {
  for (let at = text.indexOf(placeholder); at !== -1; at = text.indexOf(placeholder, at + 1)) {
    const next = text[at + placeholder.length];
    if (next === undefined || !IDENTIFIER_CHAR.test(next)) return true;
  }
  return false;
}

/** The decoded Basic credentials of an `Authorization` or `Proxy-Authorization` value, decoded as Gondolin does; else `undefined`. */
function basicCredentials(header: string, value: string): string | undefined {
  if (header !== "authorization" && header !== "proxy-authorization") return undefined;
  const token = BASIC.exec(value)?.[3];
  return token === undefined ? undefined : Buffer.from(token, "base64").toString("utf8");
}

/**
 * The first hook of a VM's `onRequest`: `403` for a request with a secret's placeholder in a header
 * not in that secret's `headers` (any host), else `undefined` (Gondolin goes on: its host policy, then
 * the substitution).
 */
export function secretHeadersHook(secrets: readonly SecretHeaders[]): (request: Request) => Response | undefined {
  return (request) => {
    for (const [header, value] of request.headers) {
      const basic = basicCredentials(header, value);
      for (const secret of secrets) {
        if (secret.headers.includes(header)) continue;
        if (holdsPlaceholder(value, secret.placeholder) || (basic !== undefined && holdsPlaceholder(basic, secret.placeholder))) {
          const allowed = `${secret.headers.length === 1 ? "header" : "headers"} ${secret.headers.join(", ")}`;
          return new Response(`execution-gondolin: the secret ${secret.name} goes only in the ${allowed}, and this request has it in ${header}: refused, nothing was sent\n`, {
            status: 403,
          });
        }
      }
    }
    return undefined;
  };
}
