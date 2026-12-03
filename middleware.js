// Vercel Routing Middleware — guards the gallery and private artifacts.
//
// Env vars (set in Vercel → Project → Settings → Environment Variables):
//   GALLERY_PASSWORD  password for the gallery (sees everything)
//   SESSION_SECRET    long random string used to sign cookies
//
// artifacts.json lives at the repo root, NOT in /public, so it is bundled into
// this middleware but never served as a file.
import { next } from '@vercel/functions';
import manifest from './artifacts.json' with { type: 'json' };

export const config = {
  runtime: 'nodejs',
  matcher: ['/', '/index.html', '/login', '/logout', '/a/:path*'],
};

const GALLERY_COOKIE = 'u1_gallery';
const MAX_AGE = 60 * 60 * 24 * 30; // 30 days
const enc = new TextEncoder();

async function sign(value) {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error('SESSION_SECRET is not set');
  const key = await crypto.subtle.importKey(
    'raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(value));
  return Buffer.from(sig).toString('base64url');
}

// Compare via HMAC so timing doesn't leak how many characters matched.
async function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const [x, y] = await Promise.all([sign('cmp:' + a), sign('cmp:' + b)]);
  return x === y;
}

function getCookie(request, name) {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

function cookie(name, value, path, maxAge = MAX_AGE) {
  return `${name}=${encodeURIComponent(value)}; Path=${path}; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

function redirect(url, setCookie) {
  const headers = { Location: url, 'Cache-Control': 'no-store' };
  if (setCookie) headers['Set-Cookie'] = setCookie;
  return new Response(null, { status: 303, headers });
}

async function hasGalleryAccess(request) {
  const c = getCookie(request, GALLERY_COOKIE);
  return c !== null && c === (await sign('gallery'));
}

const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);

function page(title, body, status = 200) {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(title)}</title>
<style>
:root{--bg:#f6f5f2;--card:#fff;--fg:#1c1b19;--muted:#6b6862;--line:#e4e1da;--accent:#c96442}
@media (prefers-color-scheme:dark){:root{--bg:#1a1917;--card:#24231f;--fg:#eeece6;--muted:#a19d94;--line:#36342f;--accent:#e08a6a}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;padding:16px}
form{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:28px;width:100%;max-width:360px}
h1{font-size:20px;margin:0 0 4px}p{color:var(--muted);margin:0 0 18px;font-size:14px}
input{width:100%;padding:11px 12px;border:1px solid var(--line);border-radius:9px;background:var(--bg);color:var(--fg);font:inherit;margin-bottom:12px}
button{width:100%;padding:11px;border:0;border-radius:9px;background:var(--accent);color:#fff;font:inherit;font-weight:600;cursor:pointer}
.err{color:#d14343;font-size:14px;margin:-4px 0 12px}
</style></head><body>${body}</body></html>`,
    { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } },
  );
}

function loginPage(nextPath, error) {
  return page('Sign in', `<form method="post" action="/login">
<h1>Artifacts</h1><p>Enter the gallery password.</p>
${error ? '<div class="err">Wrong password.</div>' : ''}
<input type="hidden" name="next" value="${esc(nextPath)}">
<input type="password" name="password" placeholder="Password" autofocus required autocomplete="current-password">
<button>Open gallery</button></form>`, error ? 401 : 200);
}

function codePage(slug, title, error) {
  return page(title, `<form method="get" action="/a/${esc(slug)}/">
<h1>${esc(title)}</h1><p>This artifact is private. Enter the access code you were given.</p>
${error ? '<div class="err">That code is not valid.</div>' : ''}
<input name="code" placeholder="Access code" autofocus required autocomplete="off">
<button>View</button></form>`, error ? 401 : 200);
}

const safeNext = (p) => (typeof p === 'string' && p.startsWith('/') && !p.startsWith('//') ? p : '/');

export default async function middleware(request) {
  const url = new URL(request.url);
  const path = url.pathname;

  // ---- gallery login / logout ----
  if (path === '/login') {
    if (request.method === 'POST') {
      const form = await request.formData();
      const pw = form.get('password');
      const dest = safeNext(form.get('next'));
      const expected = process.env.GALLERY_PASSWORD;
      if (expected && (await safeEqual(pw, expected))) {
        return redirect(dest, cookie(GALLERY_COOKIE, await sign('gallery'), '/'));
      }
      return loginPage(dest, true);
    }
    return loginPage(safeNext(url.searchParams.get('next')), false);
  }
  if (path === '/logout') {
    return redirect('/login', cookie(GALLERY_COOKIE, '', '/', 0));
  }

  // ---- gallery (always private) ----
  if (path === '/' || path === '/index.html') {
    if (await hasGalleryAccess(request)) return next();
    return redirect('/login?next=/');
  }

  // ---- artifacts: /a/<slug>[/...] ----
  const m = path.match(/^\/a\/([a-z0-9-]+)(\/.*)?$/);
  const entry = m && manifest.artifacts[m[1]];
  if (!entry) return page('Not found', '<form><h1>Not found</h1><p>No artifact at this address.</p></form>', 404);
  const slug = m[1];

  // /a/<slug> -> /a/<slug>/ so the page's relative asset paths (photos/x.jpg) resolve.
  if (!m[2]) return redirect(`/a/${slug}/${url.search}`);

  if (entry.visibility === 'public') return next();
  if (await hasGalleryAccess(request)) return next();

  const artCookie = `u1_a_${slug}`;
  const expectedToken = await sign(`artifact:${slug}:${entry.code}`);

  const code = url.searchParams.get('code');
  if (code !== null) {
    // Case-insensitive, so "FORHU" and "forhu" both work.
    if (await safeEqual(code.trim().toLowerCase(), entry.code.toLowerCase())) {
      url.searchParams.delete('code');
      // Drop the code from the address bar so it isn't left in history/screenshots.
      return redirect(url.pathname + url.search, cookie(artCookie, expectedToken, `/a/${slug}/`));
    }
    return codePage(slug, entry.title, true);
  }

  if (getCookie(request, artCookie) === expectedToken) return next();
  return codePage(slug, entry.title, false);
}
