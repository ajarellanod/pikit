// The chat's private artifact routes. A message can name an id, never the preview URL.
export const ARTIFACTS_PATH = "/artifacts";
export const artifactPath = (id: string) => `${ARTIFACTS_PATH}/${encodeURIComponent(id)}`;
export const artifactIdOf = (path: string) => /^\/artifacts\/([a-zA-Z0-9_-]+)\/?$/.exec(path)?.[1];

/** Only the chat page's own artifact links open beside a conversation. */
export function linkedArtifact(href: string, origin: string): string | undefined {
  const base = `${origin}/chat/`;
  if (!URL.canParse(href, base)) return undefined;
  const url = new URL(href, base);
  if (url.origin !== origin || url.pathname !== "/chat/" || url.username || url.password || url.search) return undefined;
  return artifactIdOf(url.hash.slice(1));
}

export type ArtifactRole = "viewer" | "commenter" | "editor";

export interface Artifact {
  id: string;
  title: string;
  kind: "html" | "gallery" | "document" | "design";
  version: number;
  updatedAt: number;
  owner: boolean;
  role?: ArtifactRole;
  shared?: boolean;
  emails?: string[];
  readerRoles?: Record<string, ArtifactRole>;
  project?: string;
  projectRole?: ArtifactRole;
  publication?: { url: string; version: number; expiresAt?: number };
}

export type ArtifactRevision = Pick<Artifact, "version" | "title" | "kind"> & {
  createdAt: number | null;
  entry: string;
  author?: string;
};

export interface ArtifactDetail {
  artifact: Artifact;
  preview: string;
  domains: string[];
}

/** The access endpoint replaces the entire audience. Never send a hidden field from another choice. */
export function accessOf(audience: string, emails: string, project: string, roles: Record<string, ArtifactRole> = {}, projectRole: ArtifactRole = "viewer") {
  if (audience === "project") return { project, ...(projectRole !== "viewer" && { projectRole }) };
  if (audience === "people") {
    const addresses = [...new Set(emails.split(",").map((email) => email.trim().toLowerCase()).filter(Boolean))];
    const grants = addresses.filter((email) => Object.hasOwn(roles, email) && roles[email] !== "viewer");
    return { emails: addresses, ...(grants.length > 0 && { readerRoles: Object.fromEntries(grants.map((email) => [email, roles[email]])) }) };
  }
  return { emails: [] };
}

export function visibilityOf(artifact: Artifact, now = Date.now()): string {
  const published = artifact.publication;
  if (published && (published.expiresAt === undefined || published.expiresAt > now)) return `Public v${published.version}`;
  if (!artifact.owner) return `Shared with you · ${artifact.role ?? "viewer"}`;
  return artifact.shared || artifact.project || artifact.emails?.length ? "Shared privately" : "Private";
}
