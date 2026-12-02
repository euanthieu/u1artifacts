// Generates public/index.html (the password-protected gallery) from artifacts.json.
// Runs on Vercel as the build command, and locally after every art.mjs change.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);

export function buildGallery(m = JSON.parse(readFileSync(join(ROOT, 'artifacts.json'), 'utf8'))) {
  const base = m.siteUrl.replace(/\/$/, '');
  const entries = Object.entries(m.artifacts)
    .sort(([, a], [, b]) => (b.updated || '').localeCompare(a.updated || ''));

  // Warn about manifest entries whose file is missing (would 404 after auth).
  for (const [slug] of entries) {
    if (!existsSync(join(ROOT, 'public', 'a', slug, 'index.html'))) {
      console.warn(`warning: artifacts.json lists "${slug}" but public/a/${slug}/index.html is missing`);
    }
  }

  const cards = entries.map(([slug, a]) => {
    const link = a.visibility === 'public' ? `${base}/a/${slug}/` : `${base}/a/${slug}/?code=${a.code}`;
    return `<article class="card">
  <a class="open" href="/a/${esc(slug)}/" target="_blank" rel="noopener">
    <div class="thumb"><iframe src="/a/${esc(slug)}/"loading="lazy" tabindex="-1" sandbox="allow-scripts allow-same-origin" title=""></iframe></div>
  </a>
  <div class="body">
    <div class="row"><h2>${esc(a.title)}</h2><span class="tag ${a.visibility}">${a.visibility}</span></div>
    ${a.description ? `<p>${esc(a.description)}</p>` : ''}
    <div class="meta">Updated ${esc(a.updated || a.added)}${a.visibility === 'private' ? ` · code <code>${esc(a.code)}</code>` : ''}</div>
    <button class="copy" data-link="${esc(link)}">Copy share link</button>
  </div>
</article>`;
  }).join('\n');

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>Artifacts</title>
<style>
:root{--bg:#f6f5f2;--card:#fff;--fg:#1c1b19;--muted:#6b6862;--line:#e4e1da;--accent:#c96442;--pub:#2f7d4f;--priv:#7a6a3a}
@media (prefers-color-scheme:dark){:root{--bg:#1a1917;--card:#24231f;--fg:#eeece6;--muted:#a19d94;--line:#36342f;--accent:#e08a6a;--pub:#6cc28f;--priv:#d6bf7a}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif}
header{max-width:1200px;margin:0 auto;padding:32px 16px 8px;display:flex;justify-content:space-between;align-items:end;gap:16px}
h1{margin:0;font-size:26px}header p{margin:4px 0 0;color:var(--muted)}header a{color:var(--muted);font-size:14px}
main{max-width:1200px;margin:0 auto;padding:16px;display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:18px}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;overflow:hidden;display:flex;flex-direction:column}
.thumb{aspect-ratio:16/10;overflow:hidden;border-bottom:1px solid var(--line);background:#fff;position:relative}
.thumb iframe{width:400%;height:400%;border:0;transform:scale(.25);transform-origin:0 0;pointer-events:none}
.body{padding:14px 16px 16px;display:flex;flex-direction:column;gap:6px;flex:1}
.row{display:flex;justify-content:space-between;align-items:start;gap:8px}
h2{margin:0;font-size:16px}.body p{margin:0;color:var(--muted);font-size:14px}
.meta{color:var(--muted);font-size:13px;margin-top:auto}code{font-size:12px}
.tag{font-size:11px;text-transform:uppercase;letter-spacing:.04em;padding:2px 7px;border-radius:99px;border:1px solid currentColor;white-space:nowrap}
.tag.public{color:var(--pub)}.tag.private{color:var(--priv)}
.copy{margin-top:6px;padding:8px;border:1px solid var(--line);border-radius:8px;background:transparent;color:var(--fg);font:inherit;font-size:14px;cursor:pointer}
.copy:hover{border-color:var(--accent);color:var(--accent)}
.empty{color:var(--muted);grid-column:1/-1;text-align:center;padding:60px 0}
</style></head><body>
<header><div><h1>Artifacts</h1><p>${entries.length} artifact${entries.length === 1 ? '' : 's'}</p></div><a href="/logout">Sign out</a></header>
<main>${cards || '<div class="empty">No artifacts yet. Drop .html files in inbox/ and run <code>npm run sync</code>.</div>'}</main>
<script>
document.querySelectorAll('.copy').forEach(b=>b.addEventListener('click',async()=>{
  try{await navigator.clipboard.writeText(b.dataset.link);b.textContent='Copied!'}catch{prompt('Copy this link:',b.dataset.link)}
  setTimeout(()=>b.textContent='Copy share link',1500)}));
</script>
</body></html>
`;
  mkdirSync(join(ROOT, 'public'), { recursive: true });
  writeFileSync(join(ROOT, 'public', 'index.html'), html);
  return entries.length;
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('build.mjs')) {
  const n = buildGallery();
  console.log(`Gallery built with ${n} artifact(s).`);
}
