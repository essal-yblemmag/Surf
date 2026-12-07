import type { SyncDoc } from './sync';

/**
 * Sync store backed by a private GitHub repository — one JSON document plus
 * one file per attached photo.
 *
 * Why GitHub and not OneDrive: Microsoft has deprecated app registrations
 * for personal accounts without a directory (verified 2026-12-07), so the
 * OAuth route needs a paid Azure sign-up. GitHub needs only a fine-grained
 * personal access token scoped to this one repository's Contents.
 *
 * The token is stored in this browser alone and never leaves it except as
 * the Authorization header on api.github.com requests.
 */

const API = 'https://api.github.com';
const DOC_PATH = 'surfspots.json';
const PHOTO_DIR = 'photos';

const K_TOKEN = 'sv.gh.token';
const K_REPO = 'sv.gh.repo';

export function getToken(): string {
  try {
    return localStorage.getItem(K_TOKEN) ?? '';
  } catch {
    return '';
  }
}

export function setToken(t: string): void {
  try {
    if (t.trim()) localStorage.setItem(K_TOKEN, t.trim());
    else localStorage.removeItem(K_TOKEN);
  } catch {
    /* convenience only */
  }
}

/** "owner/repo" holding the sync document. */
export function getRepo(): string {
  try {
    return localStorage.getItem(K_REPO) ?? '';
  } catch {
    return '';
  }
}

export function setRepo(r: string): void {
  try {
    const clean = r.trim().replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/+$/, '');
    if (clean) localStorage.setItem(K_REPO, clean);
    else localStorage.removeItem(K_REPO);
  } catch {
    /* convenience only */
  }
}

export function syncConfigured(): boolean {
  return !!getToken() && !!getRepo();
}

export class SyncError extends Error {
  constructor(message: string, readonly kind: 'auth' | 'repo' | 'conflict' | 'network' | 'http') {
    super(message);
    this.name = 'SyncError';
  }
}

async function api(path: string, init?: RequestInit): Promise<Response> {
  const token = getToken();
  if (!token) throw new SyncError('No GitHub token saved.', 'auth');
  let res: Response;
  try {
    res = await fetch(API + path, {
      ...init,
      headers: {
        ...(init?.headers ?? {}),
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    });
  } catch (e) {
    throw new SyncError(`Could not reach GitHub (${e instanceof Error ? e.message : e}).`, 'network');
  }
  if (res.status === 401) throw new SyncError('GitHub rejected the token — generate a new one.', 'auth');
  if (res.status === 403) {
    throw new SyncError("The token lacks 'Contents: Read and write' on this repository.", 'auth');
  }
  if (res.status === 409 || res.status === 422) {
    throw new SyncError('The file changed on GitHub while saving — syncing again.', 'conflict');
  }
  return res;
}

/** Base64 that survives non-ASCII (notes with ° or å). */
function encodeUtf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function decodeUtf8(b64: string): string {
  const bin = atob(b64.replace(/\s/g, ''));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

interface ContentFile {
  content?: string;
  sha: string;
  encoding?: string;
  download_url?: string | null;
}

/** Does the repository exist and does the token work? Returns its full name. */
export async function checkAccess(): Promise<string> {
  const repo = getRepo();
  if (!repo) throw new SyncError('No repository set (owner/name).', 'repo');
  const res = await api(`/repos/${repo}`);
  if (res.status === 404) {
    throw new SyncError(`Repository "${repo}" not found, or the token does not cover it.`, 'repo');
  }
  if (!res.ok) throw new SyncError(`GitHub: HTTP ${res.status}`, 'http');
  const data = (await res.json()) as { full_name: string; private: boolean };
  return data.full_name + (data.private ? ' (private)' : ' (PUBLIC — your spots would be visible!)');
}

export interface RemoteDoc {
  doc: SyncDoc | null;
  /** Blob sha, needed to update the file without clobbering a newer version. */
  sha: string | null;
}

export async function readDoc(): Promise<RemoteDoc> {
  const res = await api(`/repos/${getRepo()}/contents/${DOC_PATH}`);
  if (res.status === 404) return { doc: null, sha: null }; // first ever sync
  if (!res.ok) throw new SyncError(`GitHub: HTTP ${res.status} reading the sync file`, 'http');
  const file = (await res.json()) as ContentFile;
  // Files over 1 MB come back without inline content.
  const text = file.content
    ? decodeUtf8(file.content)
    : await (await fetch(file.download_url!)).text();
  return { doc: JSON.parse(text) as SyncDoc, sha: file.sha };
}

export async function writeDoc(doc: SyncDoc, sha: string | null): Promise<string> {
  const res = await api(`/repos/${getRepo()}/contents/${DOC_PATH}`, {
    method: 'PUT',
    body: JSON.stringify({
      message: `sync ${new Date().toISOString()}`,
      content: encodeUtf8(JSON.stringify(doc, null, 1)),
      ...(sha ? { sha } : {}),
    }),
  });
  if (!res.ok) throw new SyncError(`GitHub: HTTP ${res.status} saving the sync file`, 'http');
  const out = (await res.json()) as { content: { sha: string } };
  return out.content.sha;
}

const photoPath = (spotId: string, itemId: string) => `${PHOTO_DIR}/${spotId}__${itemId}.jpg`;

export async function photoExists(spotId: string, itemId: string): Promise<boolean> {
  const res = await api(`/repos/${getRepo()}/contents/${photoPath(spotId, itemId)}`);
  return res.ok;
}

export async function uploadPhoto(spotId: string, itemId: string, blob: Blob): Promise<void> {
  // Already there? Photos never change once attached, so skip the upload.
  if (await photoExists(spotId, itemId)) return;
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (const b of buf) bin += String.fromCharCode(b);
  const res = await api(`/repos/${getRepo()}/contents/${photoPath(spotId, itemId)}`, {
    method: 'PUT',
    body: JSON.stringify({ message: `photo ${itemId}`, content: btoa(bin) }),
  });
  if (!res.ok && res.status !== 422) {
    throw new SyncError(`GitHub: HTTP ${res.status} uploading a photo`, 'http');
  }
}

export async function downloadPhoto(spotId: string, itemId: string): Promise<Blob | null> {
  const res = await api(`/repos/${getRepo()}/contents/${photoPath(spotId, itemId)}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new SyncError(`GitHub: HTTP ${res.status} fetching a photo`, 'http');
  const file = (await res.json()) as ContentFile;
  if (file.content) {
    const bin = atob(file.content.replace(/\s/g, ''));
    return new Blob([Uint8Array.from(bin, (c) => c.charCodeAt(0))], { type: 'image/jpeg' });
  }
  if (file.download_url) return (await fetch(file.download_url)).blob();
  return null;
}
