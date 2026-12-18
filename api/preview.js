// GET /api/preview?url=https://...
//
// Returns what a public post or article link contains, for link previews in
// artifacts (e.g. MapVot's "Add a claim"):
//   { ok, kind, url, title, author, desc, image, site }
// YouTube, TikTok and X use their public oEmbed endpoints; everything else is
// read from the page's Open Graph / Twitter meta tags. Only the extracted
// fields are returned, never the page itself. No env vars needed.
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      // previews rarely change: let the CDN keep them for a day
      'Cache-Control': status === 200 ? 'public, s-maxage=86400, stale-while-revalidate=604800' : 'no-store',
    },
  });

const kindOf = (u) =>
  /(^|\.)tiktok\.com$/i.test(u.hostname) ? 'tt'
  : /(^|\.)(youtube\.com|youtu\.be)$/i.test(u.hostname) ? 'yt'
  : /(^|\.)(facebook\.com|fb\.com|fb\.watch)$/i.test(u.hostname) ? 'fb'
  : /(^|\.)(x\.com|twitter\.com)$/i.test(u.hostname) ? 'x'
  : 'news';

// Refuse anything that points back into a private network.
function privateIp(ip) {
  if (isIP(ip) === 6) {
    const v = ip.toLowerCase();
    if (v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80')) return true;
    const m = v.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    return m ? privateIp(m[1]) : false;
  }
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}

async function safeUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { return null; }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) return null;
  if (u.port && !['80', '443'].includes(u.port)) return null;
  const host = u.hostname.toLowerCase();
  if (isIP(host) || host === 'localhost' || /\.(local|internal|localhost|lan|home|corp)$/.test(host) || !host.includes('.')) return null;
  try {
    const addrs = await lookup(host, { all: true });
    if (!addrs.length || addrs.some((a) => privateIp(a.address))) return null;
  } catch { return null; }
  return u;
}

async function get(url, accept, max = 400_000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 6000);
  try {
    const res = await fetch(url, {
      signal: ctl.signal,
      redirect: 'follow',
      headers: {
        Accept: accept,
        'Accept-Language': 'en',
        // many sites only serve meta tags to link-preview bots
        'User-Agent': 'Mozilla/5.0 (compatible; LinkPreviewBot/1.0; +https://u1artifacts.vercel.app)',
      },
    });
    if (!res.ok || !res.body) return null;
    // read at most `max` bytes: the <head> is all we need
    const reader = res.body.getReader();
    const chunks = [];
    let size = 0;
    while (size < max) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.length;
    }
    reader.cancel().catch(() => {});
    return { text: Buffer.concat(chunks).toString('utf8'), finalUrl: res.url };
  } catch { return null; } finally { clearTimeout(t); }
}

const decode = (s) => String(s || '')
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
  .replace(/\s+/g, ' ').trim();

const clip = (s, n) => (s && s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s || '');

function metaTags(html) {
  const head = html.split(/<\/head>/i)[0];
  const out = {};
  for (const m of head.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0];
    const key = (tag.match(/\b(?:property|name|itemprop)\s*=\s*["']([^"']+)["']/i) || [])[1];
    const val = (tag.match(/\bcontent\s*=\s*["']([^"']*)["']/i) || tag.match(/\bcontent\s*=\s*([^\s>]+)/i) || [])[1];
    if (key && val != null && !(key.toLowerCase() in out)) out[key.toLowerCase()] = decode(val);
  }
  out._title = decode((head.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]);
  return out;
}

const absolute = (src, base) => { try { const u = new URL(src, base); return /^https?:$/.test(u.protocol) ? u.href : ''; } catch { return ''; } };

async function oembed(kind, url) {
  const ep = kind === 'yt' ? 'https://www.youtube.com/oembed?format=json&url='
    : kind === 'tt' ? 'https://www.tiktok.com/oembed?url='
    : kind === 'x' ? 'https://publish.twitter.com/oembed?omit_script=1&dnt=1&url='
    : null;
  if (!ep) return null;
  const r = await get(ep + encodeURIComponent(url), 'application/json', 200_000);
  if (!r) return null;
  let o;
  try { o = JSON.parse(r.text); } catch { return null; }
  let desc = '';
  let title = o.title || '';
  if (kind === 'x' && o.html) {
    // the tweet text sits in the first <p> of the embed blockquote
    desc = decode((o.html.match(/<p[^>]*>([\s\S]*?)<\/p>/i) || [])[1]?.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, ''));
    title = title || clip(desc, 120);
  }
  return {
    title: decode(title),
    author: decode(o.author_name || ''),
    desc,
    image: o.thumbnail_url || '',
    site: o.provider_name || '',
  };
}

export async function GET(request) {
  const raw = new URL(request.url).searchParams.get('url') || '';
  if (raw.length > 2000) return json({ ok: false, error: 'too-long' }, 400);
  const u = await safeUrl(raw.trim());
  if (!u) return json({ ok: false, error: 'bad-url' }, 400);
  const kind = kindOf(u);

  let data = await oembed(kind, u.href);
  if (!data || !data.title) {
    const page = await get(u.href, 'text/html,application/xhtml+xml');
    if (page) {
      const m = metaTags(page.text);
      data = {
        title: m['og:title'] || m['twitter:title'] || m._title || data?.title || '',
        author: m['author'] || m['article:author'] || m['twitter:creator'] || data?.author || '',
        desc: m['og:description'] || m['twitter:description'] || m['description'] || '',
        image: absolute(m['og:image'] || m['og:image:url'] || m['twitter:image'] || m['twitter:image:src'] || '', page.finalUrl || u.href),
        site: m['og:site_name'] || data?.site || u.hostname.replace(/^www\./, ''),
      };
    }
  }
  if (!data || !data.title) return json({ ok: false, kind, error: 'no-preview' }, 404);
  return json({
    ok: true,
    kind,
    url: u.href,
    title: clip(data.title, 200),
    author: clip(data.author, 80),
    desc: clip(data.desc, 400),
    image: data.image && /^https?:\/\//.test(data.image) ? data.image : '',
    site: clip(data.site, 60),
  });
}
