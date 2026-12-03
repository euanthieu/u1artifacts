// POST /api/visibility  {slug, visibility: "public"|"private"}
//
// Flips an artifact between public and private from the gallery toggle by
// committing artifacts.json to GitHub; Vercel redeploys in about a minute.
// Uses the same env vars as api/upload.js (SESSION_SECRET, GITHUB_TOKEN, ...).
const enc = new TextEncoder();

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

async function gh(path, init = {}) {
  const repo = process.env.GITHUB_REPO || 'euanthieu/u1artifacts';
  const res = await fetch(`https://api.github.com/repos/${repo}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'u1artifacts-visibility',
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

async function setVisibility(slug, visibility) {
  const branch = process.env.GITHUB_BRANCH || 'main';
  const file = await gh(`/contents/artifacts.json?ref=${encodeURIComponent(branch)}`);
  const manifest = JSON.parse(Buffer.from(file.content, 'base64').toString('utf8'));
  const a = manifest.artifacts[slug];
  if (!a) return { notFound: true };

  if (a.visibility !== visibility) {
    a.visibility = visibility;
    // `sha` makes GitHub reject the write (409) if artifacts.json changed meanwhile.
    await gh('/contents/artifacts.json', {
      method: 'PUT',
      body: JSON.stringify({
        message: `Make ${a.title} ${visibility}\n\nChanged from the gallery page.`,
        content: Buffer.from(JSON.stringify(manifest, null, 2) + '\n').toString('base64'),
        sha: file.sha,
        branch,
      }),
    });
  }
  const base = `${manifest.siteUrl.replace(/\/$/, '')}/a/${slug}/`;
  return { slug, visibility, code: a.code, link: visibility === 'public' ? base : `${base}?code=${a.code}` };
}

export async function POST(request) {
  if (!process.env.SESSION_SECRET) return json({ error: 'SESSION_SECRET is not set in Vercel.' }, 500);
  if (getCookie(request, 'u1_gallery') !== (await sign('gallery'))) return json({ error: 'Sign in to the gallery first.' }, 401);

  const origin = request.headers.get('origin');
  if (origin && new URL(origin).host !== new URL(request.url).host) return json({ error: 'Bad origin.' }, 403);

  if (!process.env.GITHUB_TOKEN) {
    return json({ error: 'Not set up yet: add a GITHUB_TOKEN environment variable in Vercel, then redeploy.' }, 500);
  }

  let body;
  try { body = await request.json(); } catch { return json({ error: 'Invalid request.' }, 400); }
  const slug = String(body.slug || '');
  const visibility = body.visibility;
  if (!/^[a-z0-9-]{1,60}$/.test(slug) || !['public', 'private'].includes(visibility)) {
    return json({ error: 'Invalid request.' }, 400);
  }

  const run = async () => {
    const out = await setVisibility(slug, visibility);
    return out.notFound ? json({ error: 'No such artifact.' }, 404) : json(out);
  };
  try {
    return await run();
  } catch (e) {
    if (e.status === 409) {
      try { return await run(); } catch (e2) { return json({ error: e2.message }, 502); }
    }
    return json({ error: e.status === 401 || e.status === 403 ? 'GitHub refused the token. Check GITHUB_TOKEN has Contents: write on this repo.' : e.message }, 502);
  }
}
