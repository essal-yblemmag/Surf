/**
 * OneDrive access for syncing, via Microsoft Graph with the OAuth2
 * authorization-code + PKCE flow — the browser-only flow, so the app holds
 * no client secret and never sees the password.
 *
 * Scope is `Files.ReadWrite.AppFolder`: the app can read and write ONE
 * folder Microsoft creates for it (Apps/SurfSpots), nothing else in the
 * user's OneDrive. Tokens live in this browser only.
 */

const AUTHORITY = 'https://login.microsoftonline.com/consumers/oauth2/v2.0';
const GRAPH = 'https://graph.microsoft.com/v1.0';
const SCOPES = 'Files.ReadWrite.AppFolder offline_access User.Read';

const K_CLIENT = 'sv.od.client';
const K_TOKENS = 'sv.od.tokens';
const K_VERIFIER = 'sv.od.verifier';

interface Tokens {
  access: string;
  refresh?: string;
  /** Epoch ms when `access` stops being valid. */
  expiresAt: number;
  account?: string;
}

export function getClientId(): string {
  try {
    return localStorage.getItem(K_CLIENT) ?? '';
  } catch {
    return '';
  }
}

export function setClientId(id: string): void {
  try {
    if (id.trim()) localStorage.setItem(K_CLIENT, id.trim());
    else localStorage.removeItem(K_CLIENT);
  } catch {
    /* convenience only */
  }
}

function readTokens(): Tokens | null {
  try {
    const raw = localStorage.getItem(K_TOKENS);
    return raw ? (JSON.parse(raw) as Tokens) : null;
  } catch {
    return null;
  }
}

function writeTokens(t: Tokens | null): void {
  try {
    if (t) localStorage.setItem(K_TOKENS, JSON.stringify(t));
    else localStorage.removeItem(K_TOKENS);
  } catch {
    /* convenience only */
  }
}

export function isSignedIn(): boolean {
  return !!readTokens()?.refresh || (readTokens()?.expiresAt ?? 0) > Date.now();
}

export function signedInAs(): string | null {
  return readTokens()?.account ?? null;
}

export function signOut(): void {
  writeTokens(null);
}

/** This page's address, which must match a redirect URI on the registration. */
function redirectUri(): string {
  return window.location.origin + window.location.pathname;
}

// ---- PKCE ---------------------------------------------------------------

function randomString(bytes = 32): string {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return btoa(String.fromCharCode(...a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function challengeFor(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/** Send the browser to Microsoft's sign-in page. Returns via `completeSignIn`. */
export async function startSignIn(): Promise<void> {
  const clientId = getClientId();
  if (!clientId) throw new Error('No Azure client ID configured.');
  const verifier = randomString();
  sessionStorage.setItem(K_VERIFIER, verifier);
  const params = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirectUri(),
    scope: SCOPES,
    code_challenge: await challengeFor(verifier),
    code_challenge_method: 'S256',
    prompt: 'select_account',
  });
  window.location.assign(`${AUTHORITY}/authorize?${params}`);
}

async function exchange(body: Record<string, string>): Promise<Tokens> {
  const res = await fetch(`${AUTHORITY}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: getClientId(), ...body }),
  });
  const data = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error_description?: string;
  };
  if (!res.ok || !data.access_token) {
    throw new Error(data.error_description ?? `Microsoft sign-in failed (HTTP ${res.status})`);
  }
  const prev = readTokens();
  const tokens: Tokens = {
    access: data.access_token,
    refresh: data.refresh_token ?? prev?.refresh,
    expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000 - 60_000,
    account: prev?.account,
  };
  writeTokens(tokens);
  return tokens;
}

/**
 * If the page was loaded with `?code=…` from Microsoft, finish the sign-in
 * and clean the URL. Returns true when a sign-in was completed.
 */
export async function completeSignIn(): Promise<boolean> {
  const url = new URL(window.location.href);
  const code = url.searchParams.get('code');
  const error = url.searchParams.get('error_description') ?? url.searchParams.get('error');
  if (!code && !error) return false;

  // Strip the OAuth parameters whatever happens, so a reload can't replay them.
  url.searchParams.delete('code');
  url.searchParams.delete('error');
  url.searchParams.delete('error_description');
  url.searchParams.delete('state');
  url.searchParams.delete('session_state');
  window.history.replaceState(null, '', url.toString());

  if (error) throw new Error(error);
  const verifier = sessionStorage.getItem(K_VERIFIER);
  if (!verifier) throw new Error('Sign-in could not be completed (the browser lost the session).');
  sessionStorage.removeItem(K_VERIFIER);

  await exchange({
    grant_type: 'authorization_code',
    code: code!,
    redirect_uri: redirectUri(),
    code_verifier: verifier,
  });
  // Record which account, for the Account page.
  try {
    const me = (await graph('/me')) as { userPrincipalName?: string; displayName?: string };
    const t = readTokens();
    if (t) writeTokens({ ...t, account: me.userPrincipalName ?? me.displayName ?? 'OneDrive' });
  } catch {
    /* the name is cosmetic */
  }
  return true;
}

async function accessToken(): Promise<string> {
  const t = readTokens();
  if (!t) throw new Error('Not signed in to OneDrive.');
  if (t.expiresAt > Date.now()) return t.access;
  if (!t.refresh) throw new Error('OneDrive session expired — sign in again.');
  const fresh = await exchange({ grant_type: 'refresh_token', refresh_token: t.refresh });
  return fresh.access;
}

async function graph(path: string, init?: RequestInit): Promise<unknown> {
  const res = await fetch(GRAPH + path, {
    ...init,
    headers: { ...(init?.headers ?? {}), Authorization: `Bearer ${await accessToken()}` },
  });
  if (res.status === 404) return null; // "the file isn't there yet" is normal
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`OneDrive: HTTP ${res.status} ${text.slice(0, 160)}`);
  }
  return res.status === 204 ? null : res.json();
}

/** Everything lives under the app folder Microsoft gives us. */
const FILE = (name: string) => `/me/drive/special/approot:/${name}`;

export interface RemoteFile<T> {
  content: T;
  /** Changes on every write — used to detect "someone else saved meanwhile". */
  etag: string;
  modified: string;
}

export async function readJson<T>(name: string): Promise<RemoteFile<T> | null> {
  const meta = (await graph(FILE(name))) as { eTag?: string; lastModifiedDateTime?: string } | null;
  if (!meta) return null;
  const content = (await graph(`${FILE(name)}:/content`)) as T | null;
  if (content === null) return null;
  return { content, etag: meta.eTag ?? '', modified: meta.lastModifiedDateTime ?? '' };
}

export async function writeJson(name: string, content: unknown): Promise<void> {
  await graph(`${FILE(name)}:/content`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(content),
  });
}

/** Binary (a photo) — same app folder, one file per photo. */
export async function writeBlob(name: string, blob: Blob): Promise<void> {
  await graph(`${FILE(name)}:/content`, {
    method: 'PUT',
    headers: { 'Content-Type': blob.type || 'application/octet-stream' },
    body: blob,
  });
}

export async function readBlob(name: string): Promise<Blob | null> {
  const res = await fetch(`${GRAPH}${FILE(name)}:/content`, {
    headers: { Authorization: `Bearer ${await accessToken()}` },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`OneDrive: HTTP ${res.status} reading ${name}`);
  return res.blob();
}

export async function listFiles(): Promise<{ name: string; size: number }[]> {
  const res = (await graph('/me/drive/special/approot/children?$select=name,size&$top=999')) as {
    value?: { name: string; size: number }[];
  } | null;
  return res?.value ?? [];
}
