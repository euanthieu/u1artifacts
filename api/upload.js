// POST /api/upload — publish an artifact from the gallery page.
//
// Commits the files to GitHub (public/a/<slug>/...) and updates artifacts.json in
// one commit; Vercel then redeploys on its own (about a minute).
//
// Env vars (Vercel → Settings → Environment Variables):
//   SESSION_SECRET   same as the middleware; the gallery cookie must be valid
//   GITHUB_TOKEN     fine-grained token, this repo only, "Contents: Read and write"
//   GITHUB_REPO      optional, defaults to euanthieu/u1artifacts
//   GITHUB_BRANCH    optional, defaults to main
import { randomInt } from 'node:crypto';

const enc = new TextEncoder();
const MAX_BYTES = 4 * 1024 * 1024; // Vercel caps request bodies at 4.5 MB
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

async function sign(value) {
  const key = await crypto.subtle.importKey(
    'raw', enc.encode(process.env.SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  return Buffer.from(await crypto.subtle.sign('HMAC', key, enc.encode(value))).toString('base64url');
}

function getCookie(request, name) {
  for (const part of (request.headers.get('cookie') || '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

const slugify = (s) =>
  String(s).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'artifact';

const today = () => new Date().toISOString().slice(0, 10);

// Only plain relative paths inside the artifact folder.
function cleanPath(p) {
  const parts = String(p).replace(/\\/g, '/').split('/').filter((x) => x && x !== '.');
  if (!parts.length || parts.some((x) => x === '..' || x.startsWith('.'))) return null;
  if (!parts.every((x) => /^[A-Za-z0-9._ -]+$/.test(x))) return null;
  return parts.join('/');
}

async function gh(path, init = {}) {
  const repo = process.env.GITHUB_REPO || 'euanthieu/u1artifacts';
  const res = await fetch(`https://api.github.com/repos/${repo}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'u1artifacts-upload',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(`GitHub ${init.method || 'GET'} ${path}: ${res.status} ${body.message || ''}`.trim());
    err.status = res.status;
    throw err;
  }
  return body;
}

async function commitOnce(input) {
  const branch = process.env.GITHUB_BRANCH || 'main';
  const ref = await gh(`/git/ref/heads/${branch}`);
  const head = ref.object.sha;
  const commit = await gh(`/git/commits/${head}`);
  const file = await gh(`/contents/artifacts.json?ref=${head}`);
  const manifest = JSON.parse(Buffer.from(file.content, 'base64').toString('utf8'));

  const slug = input.slug;
  const existing = manifest.artifacts[slug];
  manifest.artifacts[slug] = {
    title: input.title,
    description: input.description ?? existing?.description ?? '',
    visibility: input.visibility,
    // Updating keeps the old code (so sent links keep working) unless a new one is given.
    code: input.code || existing?.code || Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join(''),
    added: existing?.added ?? today(),
    updated: today(),
  };

  const entries = [];
  for (const f of input.files) {
    const blob = await gh('/git/blobs', { method: 'POST', body: JSON.stringify({ content: f.data, encoding: 'base64' }) });
    entries.push({ path: `public/a/${slug}/${f.path}`, mode: '100644', type: 'blob', sha: blob.sha });
  }
  const mblob = await gh('/git/blobs', {
    method: 'POST',
    body: JSON.stringify({ content: JSON.stringify(manifest, null, 2) + '\n', encoding: 'utf-8' }),
  });
  entries.push({ path: 'artifacts.json', mode: '100644', type: 'blob', sha: mblob.sha });

  const tree = await gh('/git/trees', { method: 'POST', body: JSON.stringify({ base_tree: commit.tree.sha, tree: entries }) });
  const next = await gh('/git/commits', {
    method: 'POST',
    body: JSON.stringify({
      message: `${existing ? 'Update' : 'Add'} artifact: ${input.title}\n\nUploaded from the gallery page.`,
      tree: tree.sha,
      parents: [head],
    }),
  });
  // Not forced: if someone pushed meanwhile this fails with 422 and we retry once.
  await gh(`/git/refs/heads/${branch}`, { method: 'PATCH', body: JSON.stringify({ sha: next.sha, force: false }) });

  const a = manifest.artifacts[slug];
  const base = `${manifest.siteUrl.replace(/\/$/, '')}/a/${slug}/`;
  return { slug, updated: Boolean(existing), visibility: a.visibility, code: a.code, link: a.visibility === 'public' ? base : `${base}?code=${a.code}` };
}

export async function POST(request) {
  if (!process.env.SESSION_SECRET) return json({ error: 'SESSION_SECRET is not set in Vercel.' }, 500);
  if (getCookie(request, 'u1_gallery') !== (await sign('gallery'))) return json({ error: 'Sign in to the gallery first.' }, 401);

  const origin = request.headers.get('origin');
  if (origin && new URL(origin).host !== new URL(request.url).host) return json({ error: 'Bad origin.' }, 403);

  if (!process.env.GITHUB_TOKEN) {
    return json({ error: 'Uploading is not set up yet: add a GITHUB_TOKEN environment variable in Vercel, then redeploy.' }, 500);
  }

  const len = Number(request.headers.get('content-length') || 0);
  if (len > MAX_BYTES * 1.4) return json({ error: 'Too big for upload from the page (limit about 4 MB). Use /publish-artifact in Claude instead.' }, 413);

  let body;
  try { body = await request.json(); } catch { return json({ error: 'Invalid request.' }, 400); }

  const files = [];
  let total = 0;
  for (const f of Array.isArray(body.files) ? body.files : []) {
    const path = cleanPath(f.path);
    if (!path || typeof f.data !== 'string') return json({ error: `Bad file name: ${f.path}` }, 400);
    total += Math.floor((f.data.length * 3) / 4);
    files.push({ path, data: f.data });
  }
  if (!files.some((f) => f.path === 'index.html')) return json({ error: 'No HTML page in the upload.' }, 400);
  if (total > MAX_BYTES) return json({ error: 'Too big for upload from the page (limit about 4 MB). Use /publish-artifact in Claude instead.' }, 413);

  const html = Buffer.from(files.find((f) => f.path === 'index.html').data, 'base64').toString('utf8');
  const titleTag = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim().replace(/\s+/g, ' ');
  const title = String(body.title || titleTag || body.name || 'Untitled').slice(0, 120);
  const code = String(body.code || '').trim();
  if (code && !/^[A-Za-z0-9_-]{3,64}$/.test(code)) return json({ error: 'Code must be 3–64 letters, digits, - or _.' }, 400);

  const input = {
    slug: slugify(body.slug || title),
    title,
    description: body.description ? String(body.description).slice(0, 300) : undefined,
    visibility: body.visibility === 'public' ? 'public' : 'private',
    code,
    files,
  };

  try {
    return json(await commitOnce(input));
  } catch (e) {
    if (e.status === 422) {
      try { return json(await commitOnce(input)); } catch (e2) { return json({ error: e2.message }, 502); }
    }
    return json({ error: e.status === 401 || e.status === 403 ? 'GitHub refused the token. Check GITHUB_TOKEN has Contents: write on this repo.' : e.message }, 502);
  }
}
