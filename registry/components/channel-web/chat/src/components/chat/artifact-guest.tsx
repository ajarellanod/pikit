import { useEffect, useState } from "react";
import { Button } from "@/components/bui/Button";
import { Field } from "@/components/bui/Field";
import { FormNote } from "@/components/chat/field";
import { artifactPath } from "@/lib/artifacts";
import { API, request, useGet } from "@/lib/client";
import { asError } from "@/lib/errors";
import { CHAT_CLIENT_HEADER } from "@/lib/chat-api";

type Guests = { available: boolean; guests: { invitation: string; email: string; version: number; expiresAt: number; opened: boolean }[] };
type Preview = { preview: string; expiresAt: number };
const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

export function ArtifactGuestShare({ id, version }: { id: string; version: number }) {
  const path = `${artifactPath(id)}/guests`;
  const { data, loading, error, reload } = useGet<Guests>(path);
  const [email, setEmail] = useState("");
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [status, setStatus] = useState<string>();
  const busy = loading || saving;
  async function change(invitation?: string) {
    if (busy) return;
    setSaving(true);
    setProblem(undefined);
    setStatus(undefined);
    try {
      if (invitation) {
        await request("DELETE", path, { invitation });
        setStatus("Guest access revoked.");
      } else {
        await request("POST", path, { version, email: email.trim() });
        setEmail("");
        setStatus("One-time code sent by email.");
      }
    } catch (error) {
      setProblem(asError(error).message);
    } finally {
      setSaving(false);
      reload();
    }
  }
  return (
    <section className="flex flex-col gap-3 border-t border-line pt-4">
      <h3 className="text-[14px] font-semibold">Guest access</h3>
      {error ? <FormNote>Could not load guest access. <button type="button" className="underline" onClick={reload}>Retry</button></FormNote>
        : !data ? <p role="status">Loading guest access</p>
        : !data.available ? <p className="text-[13px] text-ink-2">Guest invitations require email delivery and a secure chat URL.</p>
        : <form className="flex flex-col gap-2" onSubmit={(event) => { event.preventDefault(); void change(); }}>
          <p className="text-[13px] text-ink-2">No account needed. A code valid for 15 minutes opens all files in v{version} read-only for one hour. Inviting the same address replaces its previous access.</p>
          <Field label="Guest email">
            {(control) => <input {...control} type="email" required maxLength={254} className="control" value={email} disabled={busy} onChange={(event) => setEmail(event.target.value)} placeholder="guest@example.com" />}
          </Field>
          <Button type="submit" className="self-end" disabled={busy || !email.trim()}>Invite guest</Button>
        </form>}
      {data?.guests.map((guest) => (
        <div key={guest.invitation} className="flex items-center justify-between gap-2 text-[13px]">
          <div className="min-w-0"><p className="truncate">{guest.email}</p><p className="text-ink-2">v{guest.version} · {guest.opened ? "Access" : "Code"} expires at {time(guest.expiresAt)}</p></div>
          <Button variant="ghost" className="text-red" aria-label={`Revoke access for ${guest.email}`} disabled={busy} onClick={() => void change(guest.invitation)}>Revoke</Button>
        </div>
      ))}
      {problem && <FormNote>{problem}</FormNote>}
      {status && <p className="text-[13px] text-ink-2" role="status">{status}</p>}
    </section>
  );
}

/** Neither a chat session nor a persistent guest cookie. A reload needs another invitation. */
export function ArtifactGuest({ invitation }: { invitation: string }) {
  const [opened, setOpened] = useState<Preview>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  useEffect(() => {
    if (!opened) return;
    const timer = window.setTimeout(() => {
      setOpened(undefined);
      setProblem("This preview expired. Ask the owner for a new invitation.");
    }, Math.max(0, opened.expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [opened]);
  async function open(code: string) {
    if (busy) return;
    setBusy(true);
    setProblem(undefined);
    try {
      const response = await fetch(`${API}/artifact-guests/redeem`, {
        method: "POST", credentials: "omit", redirect: "error", headers: { [CHAT_CLIENT_HEADER]: "1", "content-type": "application/json" },
        body: JSON.stringify({ invitation, code }),
      });
      if (response.status === 429) setProblem("Too many attempts. Wait a minute before trying again.");
      else if (!response.ok) setProblem("Check the code or ask the owner for a new invitation. Codes expire and work only once.");
      else setOpened(await response.json());
    } catch {
      setProblem("Could not reach the preview. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }
  if (opened) return (
    <main className="flex h-dvh flex-col bg-page text-ink">
      <header className="border-b border-line px-4 py-3 text-[13px] font-medium">Guest preview · Read-only until {time(opened.expiresAt)}</header>
      <iframe className="min-h-0 w-full flex-1 border-0 bg-white" src={opened.preview} title="Guest artifact preview" sandbox="allow-scripts allow-downloads" referrerPolicy="no-referrer" />
    </main>
  );
  return (
    <main className="flex min-h-svh items-center justify-center bg-canvas p-6 text-ink">
      <form className="flex w-full max-w-sm flex-col gap-4" onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const code = String(new FormData(form).get("code") ?? "").trim();
        form.reset();
        void open(code);
      }}>
        <h1 className="text-xl font-semibold">Private artifact</h1>
        <p className="text-[14px] text-ink-2">Paste the one-time code from your invitation email. This read-only preview lasts one hour. Reloading or closing the page ends your visit.</p>
        <Field label="One-time code">
          {(control) => <input {...control} name="code" className="control" autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} maxLength={128} required disabled={busy} />}
        </Field>
        {problem && <FormNote>{problem}</FormNote>}
        <Button type="submit" variant="primary" disabled={busy}>{busy ? "Opening..." : "Open preview"}</Button>
      </form>
    </main>
  );
}
