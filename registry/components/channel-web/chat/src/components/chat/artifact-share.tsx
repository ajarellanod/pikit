// Internal access follows the artifact. The independent public link stays on the version the owner chose.
import { Copy, Globe, Lock } from "iconoir-react";
import { useRef, useState } from "react";
import { Button } from "@/components/bui/Button";
import { Field } from "@/components/bui/Field";
import { Dialog } from "@/components/chat/dialog";
import { ArtifactGuestShare } from "./artifact-guest";
import { FormNote } from "@/components/chat/field";
import { type ArtifactDetail, type ArtifactRole, accessOf, artifactPath } from "@/lib/artifacts";
import { request } from "@/lib/client";
import { asError } from "@/lib/errors";
import { useProjects } from "@/lib/projects";

function RolePicker({ label, role, disabled, change }: { label: string; role: ArtifactRole; disabled: boolean; change: (value: ArtifactRole) => void }) {
  return (
    <label className="flex min-w-0 items-center gap-2 text-[13px]">
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{label}</span>
      <select className="control w-auto appearance-auto" value={role} disabled={disabled} onChange={(event) => change(event.target.value as ArtifactRole)}>
        <option value="viewer">Viewer</option>
        <option value="commenter">Commenter</option>
        <option value="editor">Editor</option>
      </select>
    </label>
  );
}

function CopyLink({ label, url }: { label: string; url: string }) {
  const field = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex min-w-0 items-center gap-2">
      <input ref={field} readOnly aria-label={label} value={url} className="control min-w-0 flex-1 text-[13px]" onFocus={(event) => event.currentTarget.select()} />
      <Button aria-label={`Copy ${label}`} onClick={async () => {
        try {
          await navigator.clipboard.writeText(url);
          setCopied(true);
        } catch {
          field.current?.select();
        }
      }}>
        <Copy width={15} height={15} aria-hidden /> {copied ? "Copied" : "Copy"}
      </Button>
    </div>
  );
}

export function ArtifactShare({ detail, loading, reload, close }: { detail: ArtifactDetail; loading: boolean; reload: () => void; close: () => void }) {
  const { artifact, domains } = detail;
  const { publication } = artifact;
  const path = artifactPath(artifact.id);
  const projects = useProjects();
  const choices = (projects.items ?? []).filter((item) => !item.archived);
  const saved = artifact.project ? "project" : artifact.emails?.length ? "people" : "private";
  const [audience, setAudience] = useState(saved);
  const [emails, setEmails] = useState(artifact.emails?.join(",") ?? "");
  const [roles, setRoles] = useState(artifact.readerRoles ?? {});
  const [project, setProject] = useState(artifact.project ?? "");
  const [projectRole, setProjectRole] = useState<ArtifactRole>(artifact.projectRole ?? "viewer");
  const [domain, setDomain] = useState("");
  const [days, setDays] = useState(publication?.expiresAt ? "7" : "");
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [status, setStatus] = useState<string>();
  const busy = loading || saving;
  const access = accessOf(audience, emails, project, roles, projectRole);
  const recipients = "emails" in access ? access.emails : [];
  const changed = audience !== saved ||
    (audience === "project" && (project !== artifact.project || projectRole !== (artifact.projectRole ?? "viewer"))) ||
    (audience === "people" && (recipients.length !== artifact.emails?.length || recipients.some((email) =>
      !artifact.emails?.includes(email) || (roles[email] ?? "viewer") !== (artifact.readerRoles?.[email] ?? "viewer"))));
  const member = choices.some((item) => item.id === project);
  const expired = publication?.expiresAt !== undefined && publication.expiresAt <= Date.now();

  async function save(action: "access" | "publish" | "revoke") {
    if (busy || (action === "access" && !changed)) return;
    setSaving(true);
    setProblem(undefined);
    setStatus(undefined);
    try {
      if (action === "access") {
        await request("POST", `${path}/access`, access);
        if ("emails" in access) setEmails(access.emails.join(","));
        setStatus("Chat access saved.");
      } else if (action === "publish") {
        await request("POST", `${path}/publish`, { domain, version: artifact.version, ...(days && { expiresDays: Number(days) }) });
        setStatus(`Version ${artifact.version} published.`);
        setDomain("");
      } else {
        await request("DELETE", `${path}/publish`);
        setStatus("Public link revoked.");
      }
      reload();
    } catch (error) {
      setProblem(asError(error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open title="Share artifact" description={<span className="block truncate">{artifact.title}</span>} onClose={close}>
      <form className="flex flex-col gap-3" onChange={() => { setStatus(undefined); setProblem(undefined); }} onSubmit={(event) => { event.preventDefault(); void save("access"); }}>
        <h3 className="flex items-center gap-2 text-[14px] font-semibold"><Lock width={16} height={16} aria-hidden /> Chat access</h3>
        <Field label="Who can open the latest version?">
          {(control) => (
            <select {...control} className="control appearance-auto" value={audience} disabled={busy} onChange={(event) => setAudience(event.target.value)}>
              <option value="private">Only me</option>
              <option value="people">Specific people</option>
              {(projects.enabled || artifact.project) && <option value="project">Members of a project</option>}
            </select>
          )}
        </Field>
        {audience === "people" && (
          <Field label="Email addresses" hint="Use verified chat accounts, separated by commas.">
            {(control) => <input {...control} type="email" multiple required className="control" disabled={busy} value={emails} onChange={(event) => setEmails(event.target.value)} placeholder="name@example.com" />}
          </Field>
        )}
        {recipients.map((email) => email.includes("@") && (
          <RolePicker key={email} label={email} role={roles[email] ?? "viewer"} disabled={busy} change={(role) => setRoles({ ...roles, [email]: role })} />
        ))}
        {audience === "project" && (
          <Field label="Project" hint={projects.error?.message ?? (projects.items && choices.length === 0 ? "You have no active projects." : "Every member of this project can open the artifact.")}>
            {(control) => (
              <select {...control} required className="control appearance-auto" value={project} disabled={busy} onChange={(event) => {
                setProject(event.target.value);
                setProjectRole(event.target.value === artifact.project ? artifact.projectRole ?? "viewer" : "viewer");
              }}>
                <option value="">Select a project</option>
                {project && !member && <option value={project} disabled>{projects.items ? "Project unavailable" : "Loading…"}</option>}
                {choices.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
            )}
          </Field>
        )}
        {audience === "project" && project && <RolePicker label="Project members" role={projectRole} disabled={busy || !member} change={setProjectRole} />}
        {audience !== "private" && <p className="text-[12px] text-ink-3">Commenters can leave feedback. Editors can also save new versions. Only you can share, publish or delete.</p>}
        <CopyLink label="Chat link" url={`${window.location.origin}/chat/#${path}`} />
        <div className="flex items-center justify-end gap-3">
          {changed && !busy && <span className="text-[12px] text-ink-3">Unsaved changes</span>}
          <Button type="submit" variant="primary" disabled={busy || !changed || (audience === "project" && !member)}>Save access</Button>
        </div>
      </form>
      <ArtifactGuestShare id={artifact.id} version={artifact.version} />
      <section className="flex flex-col gap-3 border-t border-line pt-4">
        <h3 className="flex items-center gap-2 text-[14px] font-semibold"><Globe width={16} height={16} aria-hidden /> Public link</h3>
        <p className="text-[13px] text-ink-2">Anyone with the link can view the published version without signing in. Later edits and chat access changes don’t affect it.</p>
        {publication && (
          <>
            <div className="flex items-center justify-between gap-2 text-[13px] font-medium">
              <span>{expired ? "Expired" : "Public"} · v{publication.version}{!expired && publication.expiresAt !== undefined && ` · Expires ${new Date(publication.expiresAt).toLocaleDateString()}`}</span>
              <Button variant="ghost" className="text-red" disabled={busy} onClick={() => void save("revoke")}>Revoke link</Button>
            </div>
            {!expired && <CopyLink key={publication.url} label="Public link" url={publication.url} />}
          </>
        )}
        {domains.length > 0 && (
          <select aria-label="Public link expiry" className="control appearance-auto" value={days} disabled={busy} onChange={(event) => setDays(event.target.value)}>
            <option value="">No expiration</option>
            {[1, 7, 30, 90].map((n) => <option key={n} value={n}>Expires in {n} {n === 1 ? "day" : "days"}</option>)}
          </select>
        )}
        {publication && domain && new URL(publication.url).origin !== `https://${domain}` && <p className="text-[13px] text-ink-2">Changing domain revokes the previous public link.</p>}
        {domains.length === 0 ? <p className="text-[12px] text-ink-3">No publishing domains configured.</p> : (
          <div className="flex items-center gap-2">
            <select aria-label="Publishing domain" className="control min-w-0 flex-1 appearance-auto" value={domain} disabled={busy} onChange={(event) => setDomain(event.target.value)}>
              <option value="">Select a domain</option>
              {domains.map((host) => <option key={host} value={host}>https://{host}</option>)}
            </select>
            <Button disabled={busy || !domains.includes(domain)} onClick={() => void save("publish")}>Publish v{artifact.version}</Button>
          </div>
        )}
      </section>
      {problem && <FormNote>{problem}</FormNote>}
      <div className="flex items-center justify-between gap-2">
        <span role="status" className="text-[13px] text-ink-2">{status}</span>
        <Button variant="ghost" onClick={close}>Done</Button>
      </div>
    </Dialog>
  );
}
