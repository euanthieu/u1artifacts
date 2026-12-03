#!/usr/bin/env node
// Manage artifacts.
//
//   npm run sync                                   import every .html in inbox/ (private)
//   npm run add -- file.html [--title "T"] [--desc "D"] [--slug s] [--public] [--assets dir]
//   npm run list                                   show all artifacts + share links
//   npm run rotate -- <slug>                       new code (old links stop working)
//   npm run visibility -- <slug> public|private
//   npm run remove -- <slug>
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, cpSync, rmSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, basename, extname, dirname } from 'node:path';
import { randomInt } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { buildGallery } from './build.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST = join(ROOT, 'artifacts.json');
const INBOX = join(ROOT, 'inbox');
const ART_DIR = join(ROOT, 'public', 'a');

const load = () => JSON.parse(readFileSync(MANIFEST, 'utf8'));
const save = (m) => writeFileSync(MANIFEST, JSON.stringify(m, null, 2) + '\n');

// 8 chars, no look-alikes (0/O, 1/I/L).
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const newCode = () => Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');

const slugify = (s) =>
  s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'artifact';

function titleFromHtml(html) {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? m[1].trim().replace(/\s+/g, ' ') : null;
}

function shareLink(m, slug) {
  const a = m.artifacts[slug];
  const base = `${m.siteUrl.replace(/\/$/, '')}/a/${slug}/`;
  return a.visibility === 'public' ? base : `${base}?code=${a.code}`;
}

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--public') out.public = true;
    else if (a.startsWith('--')) out[a.slice(2)] = argv[++i];
    else out._.push(a);
  }
  return out;
}

function addOne(m, file, opts = {}) {
  if (!existsSync(file) || extname(file).toLowerCase() !== '.html') {
    throw new Error(`Not an .html file: ${file}`);
  }
  const html = readFileSync(file, 'utf8');
  const title = opts.title || titleFromHtml(html) || basename(file, extname(file));
  let slug = slugify(opts.slug || basename(file, extname(file)));
  const existing = m.artifacts[slug];

  mkdirSync(join(ART_DIR, slug), { recursive: true });
  copyFileSync(file, join(ART_DIR, slug, 'index.html'));
  // Multi-file artifacts: copy images/scripts next to index.html, keeping their paths.
  if (opts.assets) {
    if (!existsSync(opts.assets) || !statSync(opts.assets).isDirectory()) throw new Error(`--assets is not a folder: ${opts.assets}`);
    cpSync(opts.assets, join(ART_DIR, slug), { recursive: true, filter: (src) => basename(src) !== 'index.html' });
  }

  // Re-adding the same slug updates the file but keeps its code, so links you
  // already sent keep working.
  m.artifacts[slug] = {
    title,
    description: opts.desc ?? existing?.description ?? '',
    visibility: opts.public ? 'public' : existing?.visibility ?? 'private',
    code: existing?.code ?? newCode(),
    added: existing?.added ?? new Date().toISOString().slice(0, 10),
    updated: new Date().toISOString().slice(0, 10),
  };
  console.log(`${existing ? 'Updated' : 'Added'}  ${slug}  (${m.artifacts[slug].visibility})`);
  console.log(`  ${shareLink(m, slug)}`);
  return slug;
}

const [cmd, ...rest] = process.argv.slice(2);
const args = parseArgs(rest);
const m = load();

switch (cmd) {
  case 'add': {
    if (!args._[0]) throw new Error('Usage: npm run add -- path/to/file.html [--title T] [--desc D] [--slug s] [--public]');
    addOne(m, args._[0], args);
    break;
  }
  case 'sync': {
    mkdirSync(INBOX, { recursive: true });
    const files = readdirSync(INBOX).filter((f) => f.toLowerCase().endsWith('.html') && statSync(join(INBOX, f)).isFile());
    if (!files.length) console.log('inbox/ is empty — drop .html files there first.');
    for (const f of files) {
      addOne(m, join(INBOX, f));
      rmSync(join(INBOX, f));
    }
    break;
  }
  case 'list': {
    const slugs = Object.keys(m.artifacts);
    if (!slugs.length) console.log('No artifacts yet.');
    for (const s of slugs) {
      const a = m.artifacts[s];
      console.log(`${a.visibility === 'public' ? 'PUBLIC ' : 'private'}  ${s}  — ${a.title}`);
      console.log(`         ${shareLink(m, s)}`);
    }
    break;
  }
  case 'rotate': {
    const s = args._[0];
    if (!m.artifacts[s]) throw new Error(`Unknown slug: ${s}`);
    // npm run rotate -- <slug> --code mycode   sets your own code; without --code, a random one.
    if (args.code !== undefined && !/^[A-Za-z0-9_-]{3,64}$/.test(args.code)) throw new Error('--code must be 3-64 letters, digits, - or _');
    m.artifacts[s].code = args.code ?? newCode();
    console.log(`New code for ${s}. Old links no longer work.\n  ${shareLink(m, s)}`);
    break;
  }
  case 'visibility': {
    const [s, v] = args._;
    if (!m.artifacts[s] || !['public', 'private'].includes(v)) throw new Error('Usage: npm run visibility -- <slug> public|private');
    m.artifacts[s].visibility = v;
    console.log(`${s} is now ${v}.\n  ${shareLink(m, s)}`);
    break;
  }
  case 'remove': {
    const s = args._[0];
    if (!m.artifacts[s]) throw new Error(`Unknown slug: ${s}`);
    delete m.artifacts[s];
    rmSync(join(ART_DIR, s), { recursive: true, force: true });
    console.log(`Removed ${s}.`);
    break;
  }
  default:
    console.log('Commands: add, sync, list, rotate, visibility, remove');
    process.exit(cmd ? 1 : 0);
}

save(m);
buildGallery(m);
if (['add', 'sync', 'rotate', 'visibility', 'remove'].includes(cmd)) {
  console.log('\nNext: git add -A && git commit -m "Update artifacts" && git push');
}
