/**
 * SkyFi archive-search proxy — the one piece the static host can't do itself.
 *
 * SkyFi's platform API sends no CORS headers, so a browser page cannot call
 * it directly; the Vite dev server proxies it locally, and this Worker does
 * the same job for the hosted app. It forwards the request body and the
 * caller's own X-Skyfi-Api-Key and returns the answer with CORS headers.
 *
 * It holds NO secrets: the API key travels from the user's browser per
 * request, so a leaked Worker URL grants nothing. ALLOWED_ORIGINS still
 * limits which pages may use it.
 *
 * Deploy (free tier): Cloudflare dashboard → Workers & Pages → Create →
 * Worker → paste this file → Deploy. Then put the Worker's URL into the app
 * (Account → SkyFi → proxy URL), with no trailing slash.
 */

const ALLOWED_ORIGINS = [
  'http://localhost:5173',
  'http://localhost:4173',
  // Add your GitHub Pages origin, e.g.:
  // 'https://essal-yblemmag.github.io',
];

const UPSTREAM = 'https://app.skyfi.com/platform-api';

function corsHeaders(origin) {
  const allowed = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    'Access-Control-Allow-Origin': allowed,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Skyfi-Api-Key',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

export default {
  async fetch(request) {
    const origin = request.headers.get('Origin') ?? '';
    const cors = corsHeaders(origin);

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

    if (origin && !ALLOWED_ORIGINS.includes(origin)) {
      return new Response('Origin not allowed', { status: 403, headers: cors });
    }

    const key = request.headers.get('X-Skyfi-Api-Key');
    if (!key) return new Response('Missing X-Skyfi-Api-Key', { status: 401, headers: cors });

    const url = new URL(request.url);
    const target = UPSTREAM + url.pathname + url.search;

    const upstream = await fetch(target, {
      method: request.method,
      headers: {
        'Content-Type': request.headers.get('Content-Type') ?? 'application/json',
        'X-Skyfi-Api-Key': key,
      },
      body: request.method === 'GET' ? undefined : await request.text(),
    });

    const body = await upstream.text();
    return new Response(body, {
      status: upstream.status,
      headers: { ...cors, 'Content-Type': upstream.headers.get('Content-Type') ?? 'application/json' },
    });
  },
};
