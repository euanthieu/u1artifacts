// Generates public/index.html (the password-protected gallery) from artifacts.json.
// Runs on Vercel as the build command, and locally after every art.mjs change.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);

const UPLOAD_PANEL = `<section class="up" aria-labelledby="up-h"><div class="up-box">
  <div class="up-head"><h2 id="up-h">Add an artifact</h2><span class="hint">Live about a minute after publishing</span></div>
  <div class="up-grid">
    <label class="drop" id="drop" tabindex="0">
      <input type="file" id="fileIn" multiple hidden>
      <input type="file" id="dirIn" webkitdirectory hidden>
      <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/></svg>
      <b id="dropT">Drop an .html file here</b>
      <span id="dropS">or <u>choose a file</u> · <button type="button" class="lnk" id="dirBtn">choose a folder</button> for pages with images</span>
    </label>
    <div class="or"><span>or</span></div>
    <div class="linkbox">
      <label for="linkIn">Claude artifact link</label>
      <input id="linkIn" type="url" placeholder="https://claude.ai/artifact/…" autocomplete="off">
      <div class="linkres" id="linkRes" hidden>
        <p>This site can't download Claude links, because they need your Claude login. Paste this command into Claude Code and it will publish the artifact for you:</p>
        <div class="cmd"><code id="cmd"></code><button type="button" class="copy sm" id="cmdCopy">Copy</button></div>
      </div>
    </div>
  </div>
  <form class="meta-f" id="metaF" hidden>
    <div class="f2">
      <label>Title<input id="tIn" required maxlength="120"></label>
      <label>Code <small>blank = random</small><input id="cIn" maxlength="64" pattern="[A-Za-z0-9_-]{3,64}" autocomplete="off"></label>
    </div>
    <label>Description <small>optional, e.g. what changed</small><input id="dIn" maxlength="300"></label>
    <div class="f-row">
      <div class="seg" role="radiogroup" aria-label="Visibility">
        <button type="button" role="radio" aria-checked="true" data-v="private">Private (needs code)</button>
        <button type="button" role="radio" aria-checked="false" data-v="public">Public</button>
      </div>
      <span class="f-btns"><button type="button" class="ghost" id="cancel">Cancel</button><button class="primary" id="pub">Publish</button></span>
    </div>
  </form>
  <div class="status" id="status" role="status" hidden></div>
</div></section>`;

const UPLOAD_SCRIPT = `
(()=>{
const $=id=>document.getElementById(id), MAX=4*1024*1024;
const drop=$('drop'), fileIn=$('fileIn'), dirIn=$('dirIn'), form=$('metaF'), status=$('status');
let files=null, vis='private';
try{ $('cIn').value=localStorage.getItem('u1code')||''; }catch{}

const show=(html,kind)=>{ status.hidden=false; status.className='status '+(kind||''); status.innerHTML=html; };
const escH=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

// Turn a list of {path, file} into the artifact's files: the page becomes index.html,
// everything else keeps its path relative to the page's folder.
async function take(list){
  status.hidden=true;
  list=list.filter(x=>!x.path.split('/').some(p=>p.startsWith('.')));
  const pages=list.filter(x=>/\\.html?$/i.test(x.path));
  if(!pages.length){ show('No .html file found in what you dropped.','err'); return; }
  pages.sort((a,b)=>a.path.split('/').length-b.path.split('/').length || (/index\\.html?$/i.test(b.path)-/index\\.html?$/i.test(a.path)));
  const page=pages[0], dir=page.path.includes('/')?page.path.slice(0,page.path.lastIndexOf('/')+1):'';
  const keep=list.filter(x=>x===page || (x.path.startsWith(dir) && !/\\.html?$/i.test(x.path)));
  const size=keep.reduce((n,x)=>n+x.file.size,0);
  if(size>MAX){ show('That is '+(size/1048576).toFixed(1)+' MB; uploads from this page are limited to 4 MB. Use <code>/publish-artifact</code> in Claude Code for big ones.','err'); return; }
  files=keep.map(x=>({path:x===page?'index.html':x.path.slice(dir.length), file:x.file}));
  const text=await page.file.text();
  const t=(text.match(/<title[^>]*>([\\s\\S]*?)<\\/title>/i)||[])[1];
  $('tIn').value=(t||page.file.name.replace(/\\.html?$/i,'')).trim().replace(/\\s+/g,' ');
  $('dropT').textContent=page.file.name+(files.length>1?' + '+(files.length-1)+' file'+(files.length>2?'s':''):'');
  $('dropS').textContent=(size/1024).toFixed(0)+' KB · drop again to replace';
  drop.classList.add('has'); form.hidden=false; $('tIn').focus();
}

async function walk(entry,prefix){
  if(entry.isFile) return [{path:prefix+entry.name,file:await new Promise((r,j)=>entry.file(r,j))}];
  const reader=entry.createReader(), out=[];
  for(;;){ const batch=await new Promise((r,j)=>reader.readEntries(r,j)); if(!batch.length) break;
    for(const e of batch) out.push(...await walk(e,prefix+entry.name+'/')); }
  return out;
}

['dragenter','dragover'].forEach(ev=>drop.addEventListener(ev,e=>{e.preventDefault();drop.classList.add('over');}));
['dragleave','drop'].forEach(ev=>drop.addEventListener(ev,()=>drop.classList.remove('over')));
drop.addEventListener('drop',async e=>{
  e.preventDefault();
  const items=[...e.dataTransfer.items].map(i=>i.webkitGetAsEntry&&i.webkitGetAsEntry()).filter(Boolean);
  if(items.length){ const all=[]; for(const it of items) all.push(...await walk(it,'')); take(all); }
  else take([...e.dataTransfer.files].map(f=>({path:f.name,file:f})));
});
drop.addEventListener('keydown',e=>{ if(e.key==='Enter'||e.key===' '){ e.preventDefault(); fileIn.click(); }});
$('dirBtn').addEventListener('click',e=>{ e.preventDefault(); e.stopPropagation(); dirIn.click(); });
fileIn.addEventListener('change',()=>take([...fileIn.files].map(f=>({path:f.name,file:f}))));
dirIn.addEventListener('change',()=>take([...dirIn.files].map(f=>({path:f.webkitRelativePath||f.name,file:f}))));

document.querySelectorAll('.seg button').forEach(b=>b.addEventListener('click',()=>{
  vis=b.dataset.v; document.querySelectorAll('.seg button').forEach(x=>x.setAttribute('aria-checked',x===b));
  $('cIn').disabled=vis==='public';
}));
$('cancel').addEventListener('click',()=>{ files=null; form.hidden=true; drop.classList.remove('has'); $('dropT').textContent='Drop an .html file here'; $('dropS').innerHTML='or <u>choose a file</u> · <button type="button" class="lnk" id="dirBtn2">choose a folder</button> for pages with images'; $('dirBtn2').onclick=e=>{e.preventDefault();e.stopPropagation();dirIn.click();}; fileIn.value=''; dirIn.value=''; });

const b64=f=>new Promise((r,j)=>{ const fr=new FileReader(); fr.onload=()=>r(String(fr.result).split(',')[1]||''); fr.onerror=j; fr.readAsDataURL(f); });

form.addEventListener('submit',async e=>{
  e.preventDefault(); if(!files) return;
  const pub=$('pub'); pub.disabled=true; pub.textContent='Publishing…';
  try{
    const code=$('cIn').value.trim();
    try{ if(code) localStorage.setItem('u1code',code); }catch{}
    const payload={title:$('tIn').value.trim(), description:$('dIn').value.trim(), visibility:vis, code:vis==='private'?code:'',
      files:await Promise.all(files.map(async f=>({path:f.path,data:await b64(f.file)})))};
    const res=await fetch('/api/upload',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
    const out=await res.json().catch(()=>({error:'Unexpected response ('+res.status+').'}));
    if(!res.ok) throw new Error(out.error||('Error '+res.status));
    show('<b>'+(out.updated?'Updated':'Published')+'.</b> It will be live in about a minute, then refresh this page to see it in the list.'
      +'<div class="cmd"><code>'+escH(out.link)+'</code><button type="button" class="copy sm" data-link="'+escH(out.link)+'">Copy link</button></div>','ok');
    $('cancel').click();
  }catch(err){ show(escH(err.message),'err'); }
  finally{ pub.disabled=false; pub.textContent='Publish'; }
});

$('linkIn').addEventListener('input',()=>{
  const v=$('linkIn').value.trim(), ok=/^https:\\/\\/claude\\.ai\\/(code\\/)?artifact\\/[A-Za-z0-9-]+/.test(v);
  $('linkRes').hidden=!ok; if(ok) $('cmd').textContent='/publish-artifact '+v;
});
$('cmdCopy').addEventListener('click',()=>copy($('cmdCopy'),$('cmd').textContent,'Copy'));
status.addEventListener('click',e=>{ const b=e.target.closest('[data-link]'); if(b) copy(b,b.dataset.link,'Copy link'); });
})();`;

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
    const pub = a.visibility === 'public';
    const pubLink = `${base}/a/${slug}/`, privLink = `${pubLink}?code=${a.code}`;
    return `<article class="card" data-pub="${esc(pubLink)}" data-priv="${esc(privLink)}">
  <a class="open" href="/a/${esc(slug)}/" target="_blank" rel="noopener">
    <div class="thumb"><iframe src="/a/${esc(slug)}/" loading="lazy" tabindex="-1" sandbox="allow-scripts allow-same-origin" title=""></iframe></div>
  </a>
  <div class="body">
    <div class="row"><h2>${esc(a.title)}</h2><span class="tag ${a.visibility}">${a.visibility}</span></div>
    ${a.description ? `<p>${esc(a.description)}</p>` : ''}
    <div class="meta">Updated ${esc(a.updated || a.added)}<span class="codeinfo"${pub ? ' hidden' : ''}> · code <code>${esc(a.code)}</code></span></div>
    <div class="actions">
      <label class="sw" title="Public: anyone with the link can open it, no code needed"><input type="checkbox" class="vis" data-slug="${esc(slug)}"${pub ? ' checked' : ''}><span class="knob" aria-hidden="true"></span>Public link</label>
      <button class="copy" data-link="${esc(pub ? pubLink : privLink)}">Copy share link</button>
    </div>
    <div class="vmsg" role="status" hidden></div>
  </div>
</article>`;
  }).join('\n');

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>Artifacts</title>
<style>
:root{--bg:#f6f5f2;--card:#fff;--fg:#1c1b19;--muted:#6b6862;--line:#e4e1da;--accent:#c96442;--pub:#2f7d4f;--priv:#7a6a3a;--ok:#2f7d4f;--err:#b8432f;--soft:#efece6}
@media (prefers-color-scheme:dark){:root{--bg:#1a1917;--card:#24231f;--fg:#eeece6;--muted:#a19d94;--line:#36342f;--accent:#e08a6a;--pub:#6cc28f;--priv:#d6bf7a;--ok:#6cc28f;--err:#ef8a74;--soft:#2c2a26}}
*{box-sizing:border-box}[hidden]{display:none!important}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif}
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
.copy.sm{margin:0;padding:6px 10px;font-size:13px;flex:none}
.actions{display:flex;align-items:center;gap:12px;margin-top:6px}.actions .copy{margin:0;flex:1}
.sw{position:relative;display:inline-flex;align-items:center;gap:8px;font-size:13px;font-weight:600;cursor:pointer;user-select:none;white-space:nowrap}
.sw input[type=checkbox]{position:absolute;left:0;top:0;opacity:0;width:1px;height:1px;margin:0;padding:0}
.knob{width:34px;height:20px;border-radius:99px;background:var(--line);position:relative;transition:background .15s;flex:none}
.knob::after{content:"";position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.25);transition:transform .15s}
.sw input:checked+.knob{background:var(--pub)}.sw input:checked+.knob::after{transform:translateX(14px)}
.sw input:focus-visible+.knob{outline:2px solid var(--accent);outline-offset:2px}
.sw input:disabled+.knob{opacity:.5;cursor:wait}
.vmsg{font-size:13px;color:var(--muted)}.vmsg.err{color:var(--err)}
.empty{color:var(--muted);grid-column:1/-1;text-align:center;padding:60px 0}
/* upload panel */
.up{max-width:1200px;margin:8px auto 0;padding:0 16px}
.up-box{background:var(--card);border:1px solid var(--line);border-radius:14px;overflow:hidden}
.up-head,.up-grid,.meta-f,.status{padding:14px 16px}
.up-grid,.meta-f,.status{border-top:1px solid var(--line)}
.up-head{display:flex;justify-content:space-between;align-items:baseline;gap:12px;flex-wrap:wrap}
.up-head h2{font-size:16px}.hint{color:var(--muted);font-size:13px}
.up-grid{display:grid;grid-template-columns:minmax(0,1.2fr) auto minmax(0,1fr);gap:16px;align-items:stretch}
.drop{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;text-align:center;padding:22px 14px;border:1.5px dashed var(--line);border-radius:12px;color:var(--muted);cursor:pointer;transition:border-color .15s,background .15s;min-height:132px}
.drop b{color:var(--fg);font-size:15px;word-break:break-all}.drop span{font-size:13px}.drop u{color:var(--accent)}
.drop:hover,.drop:focus-visible,.drop.over{border-color:var(--accent);background:var(--soft);outline:none}
.drop.has{border-style:solid;border-color:var(--accent)}
.lnk{background:none;border:0;padding:0;font:inherit;color:var(--accent);text-decoration:underline;cursor:pointer}
.or{display:flex;align-items:center;color:var(--muted);font-size:13px}
.linkbox{display:flex;flex-direction:column;gap:6px;justify-content:center}
.linkbox label,.meta-f label{font-size:13px;font-weight:600;display:flex;flex-direction:column;gap:5px}
.meta-f small{font-weight:400;color:var(--muted)}
input:not([type=file]){width:100%;padding:9px 11px;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--fg);font:inherit;font-size:14px}
input:focus{outline:2px solid var(--accent);outline-offset:-1px}input:disabled{opacity:.5}
.linkres p{margin:0 0 6px;font-size:13px;color:var(--muted)}
.cmd{display:flex;gap:8px;align-items:center;margin-top:8px;padding:6px 6px 6px 10px;border:1px solid var(--line);border-radius:8px;background:var(--bg)}
.cmd code{flex:1;min-width:0;overflow-wrap:anywhere;font-size:12.5px}
.meta-f{display:flex;flex-direction:column;gap:12px}
.f2{display:grid;grid-template-columns:2fr 1fr;gap:12px}
.f-row{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}
.seg{display:inline-flex;padding:3px;border-radius:9px;background:var(--soft)}
.seg button{border:0;background:none;color:var(--muted);font:inherit;font-size:13px;font-weight:600;padding:7px 12px;border-radius:7px;cursor:pointer}
.seg button[aria-checked=true]{background:var(--card);color:var(--fg);box-shadow:0 1px 3px rgba(0,0,0,.12)}
.f-btns{display:flex;gap:8px}
.primary,.ghost{font:inherit;font-size:14px;font-weight:600;padding:9px 18px;border-radius:8px;cursor:pointer}
.primary{border:0;background:var(--accent);color:#fff}.primary:disabled{opacity:.6;cursor:wait}
.ghost{border:1px solid var(--line);background:transparent;color:var(--fg)}
.status{font-size:14px}.status.ok{color:var(--fg);box-shadow:inset 3px 0 0 var(--ok)}.status.err{color:var(--err);box-shadow:inset 3px 0 0 var(--err)}
@media (max-width:760px){.up-grid{grid-template-columns:1fr}.or{justify-content:center}.f2{grid-template-columns:1fr}}
</style></head><body>
<header><div><h1>Artifacts</h1><p>${entries.length} artifact${entries.length === 1 ? '' : 's'}</p></div><a href="/logout">Sign out</a></header>
${UPLOAD_PANEL}
<main>${cards || '<div class="empty">No artifacts yet. Drop an .html file above to add the first one.</div>'}</main>
<script>
async function copy(b,text,label){
  try{await navigator.clipboard.writeText(text);b.textContent='Copied!'}catch{prompt('Copy this:',text)}
  setTimeout(()=>b.textContent=label,1500)}
document.querySelectorAll('main .copy').forEach(b=>b.addEventListener('click',()=>copy(b,b.dataset.link,'Copy share link')));
// Public/private toggle on each card.
function applyVis(card,v){
  const tag=card.querySelector('.tag'); tag.className='tag '+v; tag.textContent=v;
  card.querySelector('.codeinfo').hidden=v==='public';
  card.querySelector('.copy').dataset.link=v==='public'?card.dataset.pub:card.dataset.priv;
}
document.querySelectorAll('main .vis').forEach(cb=>cb.addEventListener('change',async()=>{
  const card=cb.closest('.card'), msg=card.querySelector('.vmsg'), want=cb.checked?'public':'private';
  cb.disabled=true; msg.hidden=false; msg.className='vmsg'; msg.textContent='Saving…';
  try{
    const res=await fetch('/api/visibility',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({slug:cb.dataset.slug,visibility:want})});
    const out=await res.json().catch(()=>({error:'Unexpected response ('+res.status+').'}));
    if(!res.ok) throw new Error(out.error||('Error '+res.status));
    applyVis(card,want);
    msg.textContent=want==='public'?'Public: the link works without a code. Live in about a minute.':'Private: the link needs the code again. Live in about a minute.';
  }catch(err){ cb.checked=!cb.checked; msg.className='vmsg err'; msg.textContent=err.message; }
  finally{ cb.disabled=false; }
}));
${UPLOAD_SCRIPT}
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
