/** Invitations live in the index actor, not the accounts database. The random invitation id is
 * a public locator, not a credential. Only a digest of the private code ever crosses an actor. */
import type { AppContext } from "@pikit/core";
import { isEmailAddress, isJsonObject, type Artifacts, type EmailSender, type SqlStatements } from "@pikit/contracts";
import { encodePath, type Tickets } from "./tickets.ts";

export const GUESTS = "artifacts_sql_guests";
export const guestSchema = [
  `CREATE TABLE IF NOT EXISTS ${GUESTS} (invitation TEXT PRIMARY KEY, id TEXT NOT NULL, version INTEGER NOT NULL,
    owner TEXT NOT NULL, email TEXT NOT NULL, created_at BIGINT NOT NULL, expires_at BIGINT NOT NULL,
    state TEXT NOT NULL, digest TEXT, attempts INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS ${GUESTS}_owner ON ${GUESTS} (owner, created_at)`,
  `CREATE INDEX IF NOT EXISTS ${GUESTS}_email ON ${GUESTS} (email, created_at)`,
  `CREATE INDEX IF NOT EXISTS ${GUESTS}_created ON ${GUESTS} (created_at)`,
];
const HOUR = 3_600_000;
const invalid = { ok: false, error: "invalid" } as const;
const missing = { ok: false, error: "not_found" } as const;
const unavailable = { ok: false, error: "unavailable" } as const;
const changed = { ok: true, changed: true } as const;
const random = () => crypto.randomUUID().replaceAll("-", "");
const locator = (id: string) => typeof id === "string" && /^[a-f0-9]{32}$/.test(id);
type Guests = NonNullable<Artifacts["guests"]>;
type Action = Parameters<Guests>[0];
type Result = Awaited<ReturnType<Guests>>;
export type GuestCall = Exclude<Action, { op: "redeem" }> | { op: "redeem"; invitation: string; digest: string };
export type GuestAnswer = Exclude<Result, { preview: string }> | { ok: true; guest: string; id: string; version: number; entry: string; expiresAt: number };
type Transaction = <T>(work: (tx: SqlStatements) => Promise<T>) => Promise<T>;

async function hash(invitation: string, code: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${invitation}:${code}`));
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

export function guestClient(ask: (action: GuestCall, ctx: AppContext) => Promise<GuestAnswer>, tickets: () => Tickets, host: string): Guests {
  return async (action, ctx) => {
    if (action.op !== "redeem") {
      const result = await ask(action, ctx);
      return "guest" in result ? missing : result;
    }
    const { invitation, code } = action;
    if (!locator(invitation) || typeof code !== "string" || !code.length || code.length > 128) return missing;
    const result = await ask({ op: "redeem", invitation, digest: await hash(invitation, code) }, ctx);
    if (!("guest" in result)) return result.ok ? missing : result;
    const { guest, id, version, entry, expiresAt } = result;
    const ticket = await tickets().seal({ guest, id, version }, ctx.clock.now());
    return { ok: true, preview: `https://${host}/a/v/${ticket}/${encodePath(entry)}`, expiresAt };
  };
}

export async function handleGuest(transaction: Transaction, origin: string, email: EmailSender | undefined, action: GuestCall, ctx: AppContext): Promise<GuestAnswer> {
  if (!isJsonObject(action)) return invalid;
  const available = !!email && origin.startsWith("https://");
  if (action.op === "redeem") {
    const { invitation, digest } = action;
    if (!available || !locator(invitation) || typeof digest !== "string" || digest.length !== 44) return missing;
    return transaction(async (tx) => {
      const now = ctx.clock.now();
      const [row] = await tx.query<{ id: string; version: number; entry: string; digest: string }>(
        `SELECT g.id, g.version, v.entry, g.digest FROM ${GUESTS} g JOIN artifacts_sql_items a ON a.id = g.id AND a.owner = g.owner
         JOIN artifacts_sql_versions v ON v.id = g.id AND v.version = g.version
         WHERE g.invitation = ? AND g.state = 'pending' AND g.expires_at > ? AND g.attempts < 5`, [invitation, now],
      );
      if (!row) return missing;
      if (row.digest !== digest) {
        await tx.run(`UPDATE ${GUESTS} SET attempts = attempts + 1 WHERE invitation = ?`, [invitation]);
        return missing;
      }
      const expiresAt = now + HOUR;
      const { changes } = await tx.run(`UPDATE ${GUESTS} SET state = 'open', digest = NULL, expires_at = ?
        WHERE invitation = ? AND state = 'pending' AND attempts < 5`, [expiresAt, invitation]);
      if (changes !== 1) return missing;
      return { ok: true, guest: invitation, id: row.id, version: row.version, entry: row.entry, expiresAt };
    });
  }
  const { who, id } = action;
  if (typeof who !== "string" || !who.startsWith("web:") || who.length <= 4 || typeof id !== "string") return invalid;
  const invitation = random();
  const result = await transaction<GuestAnswer>(async (tx) => {
    const now = ctx.clock.now();
    const [item] = await tx.query<{ version: number }>("SELECT version FROM artifacts_sql_items WHERE id = ? AND owner = ?", [id, who]);
    if (!item) return missing;
    if (action.op === "guests") {
      const rows = await tx.query<{ invitation: string; email: string; version: number; expires_at: number; state: string }>(
        `SELECT invitation, email, version, expires_at, state FROM ${GUESTS} WHERE id = ? AND owner = ? AND expires_at > ?
         AND state != 'closed' AND attempts < 5 ORDER BY created_at DESC`, [id, who, now],
      );
      return { ok: true, available, guests: rows.map(({ invitation, email, version, expires_at, state }) => ({ invitation, email, version, expiresAt: expires_at, opened: state === "open" })) };
    }
    if (action.op === "revoke") {
      if (!locator(action.invitation)) return invalid;
      await tx.run(`UPDATE ${GUESTS} SET state = 'closed', digest = NULL WHERE invitation = ? AND id = ? AND owner = ?`, [action.invitation, id, who]);
      return changed;
    }
    if (action.op !== "invite" || !isEmailAddress(action.email) || /\p{Cc}/u.test(action.email)) return invalid;
    if (!available) return unavailable;
    if (item.version !== action.version) return { ok: false, error: "conflict" };
    // Keep closed/failed attempts through the rate window. Deleting a grant cannot reset the budget.
    await tx.run(`DELETE FROM ${GUESTS} WHERE created_at <= ? AND expires_at <= ?`, [now - HOUR, now]);
    const sent = await tx.query(`SELECT 1 FROM ${GUESTS} WHERE owner = ? AND created_at > ? LIMIT 20`, [who, now - HOUR]);
    const received = await tx.query<{ created_at: number }>(`SELECT created_at FROM ${GUESTS} WHERE email = ? AND created_at > ? ORDER BY created_at DESC LIMIT 3`, [action.email.toLowerCase(), now - HOUR]);
    if (sent.length >= 20 || received.length >= 3 || (received[0] && received[0].created_at > now - 60_000)) return { ok: false, error: "rate_limited" };
    // A replacement also revokes an already opened preview, even if the new delivery fails.
    await tx.run(`UPDATE ${GUESTS} SET state = 'closed', digest = NULL WHERE id = ? AND email = ?`, [id, action.email.toLowerCase()]);
    await tx.run(`INSERT INTO ${GUESTS} (invitation, id, version, owner, email, created_at, expires_at, state, attempts)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'sending', 0)`, [invitation, id, item.version, who, action.email.toLowerCase(), now, now + 15 * 60_000]);
    return changed;
  });
  if (!result.ok || action.op !== "invite" || !email) return result;
  // Never await an external side effect in a SQL transaction. A crash or ambiguous failure leaves
  // no usable code. A concurrent revocation wins over the provider's eventual acknowledgement.
  const code = random();
  const digest = await hash(invitation, code);
  try {
    await email.send({
      to: action.email, subject: "Private artifact invitation",
      text: `Open ${origin}/chat/#/guest/${invitation}\n\nOne-time code: ${code}\n\nUse within 15 minutes. This opens a read-only preview for one hour. Do not forward this email.`,
    }, ctx);
  } catch {
    await transaction((tx) => tx.run(`UPDATE ${GUESTS} SET state = 'closed' WHERE invitation = ?`, [invitation]));
    return unavailable;
  }
  const { changes } = await transaction((tx) => tx.run(`UPDATE ${GUESTS} SET digest = ?, state = 'pending'
    WHERE invitation = ? AND state = 'sending' AND expires_at > ?`, [digest, invitation, ctx.clock.now()]));
  return changes === 1 ? changed : missing;
}
