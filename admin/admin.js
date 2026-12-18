// Site admin for ljubica.design.
//
// A static page: there is no server and no secret in this code. Everything it changes goes to the
// site's GitHub repository through GitHub's API as one commit per "Publish", signed in with an
// access key (a GitHub token limited to this one repository). The key is kept in this browser only,
// encrypted with a password; the password unlocks it for the open tab and is never stored.
// After a commit, the GitHub Action in .github/workflows/deploy.yml rebuilds and publishes the site.
'use strict';
(() => {

// ---------- settings ----------

const CFG = {
  owner: 'nirtusbro',
  repo: 'ljubica-portfolio',
  branch: 'main',
  projectsPath: 'data/projects.json',
  sitePath: 'data/site.json',
  playgroundPath: 'data/playground.json',
  cvPath: 'assets/Ljubica-Sijan-CV.pdf',
  portraitPath: 'assets/img/about-portrait.jpg',
  maxImageW: 2000,       // px; larger gallery / cover images are scaled down in the browser
  maxCardW: 1000,        // px; card thumbnail and hover artwork
  jpegQuality: 0.85,
  keepJpegUnderMB: 1.2,  // a JPG already small enough is uploaded untouched
  maxVideoMB: 50,
  bigVideoMB: 12,
  maxSvgMB: 3,
  maxPdfMB: 15,
  maxAudioMB: 3,
  albumSize: 6,          // photos the Playground page shows per camera-roll album (3 across, 2 down)
};

// On localhost, "?mock" points the page at a stand-in API (used for testing without GitHub).
const LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);
const MOCK = LOCAL && new URLSearchParams(location.search).has('mock');
const API = MOCK ? location.origin + '/__gh' : 'https://api.github.com';
const REPO = `/repos/${CFG.owner}/${CFG.repo}`;
const RAW = `https://raw.githubusercontent.com/${CFG.owner}/${CFG.repo}/${CFG.branch}/`;
const STORE_KEY = 'site-admin-key-v1';
const ROW_W = 1516, GAP = 10;     // gallery width and gap in the Figma layout; build.js uses the same numbers

// ---------- state ----------

let token = null;            // the access key, in memory only while unlocked
let base = null;             // what GitHub has: { head, treeSha, files: Map(path → sha), projectsRaw, siteRaw, playgroundRaw, projectsText, siteText, playgroundText }
let projects = [];           // working copy of data/projects.json
let site = {};               // working copy of data/site.json
let playground = null;       // working copy of data/playground.json; null when the site has no Playground page
const pending = new Map();   // repo path → { blob, url, kind, file }: files added here, not uploaded yet
const recent = new Map();    // repo path → object URL of files published in this session (the live site lags a minute)
const NEW = Symbol('new');   // marks a project that is not on GitHub yet
const SLUG_SET = Symbol('slugSet'); // the address of a new project was typed by hand: stop following the title
let view = { name: 'list' };
let deploy = null;           // { sha, state: 'building' | 'live' | 'failed' | 'unknown', url }
let drag = null;             // what is being dragged: { kind: 'card', index } | { kind: 'item', ri, ii }
let publishing = false;

const $app = document.getElementById('app');

// ---------- small helpers ----------

// h('div', { class: 'x', onclick: fn, style: { aspectRatio: '1/2', '--cols': 2 } }, child, 'text', [more])
// Styles go through the CSSOM, never a style="" attribute, so the page's Content-Security-Policy holds.
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') {
      for (const [p, val] of Object.entries(v)) {
        if (val == null) continue;
        if (p.startsWith('--')) el.style.setProperty(p, String(val)); else el.style[p] = val;
      }
    } else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (typeof v === 'boolean' && k in el) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mb = (bytes) => (bytes / 1048576).toFixed(1) + ' MB';
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function slugify(s) {
  return String(s).normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'dj').replace(/Đ/g, 'Dj').replace(/ß/g, 'ss')
    .toLowerCase().replace(/&/g, ' and ').replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
}
const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const rand = () => Math.random().toString(36).slice(2, 7).padEnd(5, '0');
const paragraphs = (text) => text.split(/\n[ \t]*\n+/).map((s) => s.trim()).filter(Boolean);
const lines = (text) => text.split('\n').map((s) => s.trim()).filter(Boolean);

// ---------- the access key at rest ----------
// AES-GCM with a key derived from the password (PBKDF2-SHA256, 600k rounds). Only the encrypted
// form is written to localStorage; a wrong password simply fails to decrypt.

const enc = new TextEncoder(), dec = new TextDecoder();
const toB64 = (buf) => { let s = ''; for (const b of new Uint8Array(buf)) s += String.fromCharCode(b); return btoa(s); };
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function deriveKey(password, salt, rounds) {
  const material = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: rounds, hash: 'SHA-256' },
    material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function sealKey(tok, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const rounds = 600000;
  const key = await deriveKey(password, salt, rounds);
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(tok));
  return { v: 1, rounds, salt: toB64(salt), iv: toB64(iv), data: toB64(data) };
}
async function openKey(box, password) {
  try {
    const key = await deriveKey(password, fromB64(box.salt), box.rounds);
    return dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(box.iv) }, key, fromB64(box.data)));
  } catch (e) { throw new Error('That password is not right.'); }
}
function storedKey() {
  try { const box = JSON.parse(localStorage.getItem(STORE_KEY)); return box && box.v === 1 && box.data ? box : null; }
  catch (e) { return null; }
}

// ---------- GitHub API ----------

class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function explain(status, msg) {
  if (status === 401) return 'GitHub did not accept the access key. It may have expired or been revoked; ask for a new one.';
  if (status === 403 && /rate limit|abuse|secondary/i.test(msg)) return 'GitHub is asking to slow down. Wait a minute and try again.';
  if (status === 403) return 'The access key is not allowed to do this.';
  if (status === 404) return 'GitHub could not find the site\'s repository with this access key.';
  if (status >= 500) return 'GitHub is having trouble right now. Try again in a minute.';
  return msg || `GitHub answered with an error (${status}).`;
}
async function gh(path, opt = {}) {
  const headers = { Accept: opt.raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json' };
  const tok = opt.anon ? null : (opt.token || token);
  if (tok) headers.Authorization = 'Bearer ' + tok;
  let body;
  if (opt.body) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(opt.body); }
  let res;
  try { res = await fetch(API + path, { method: opt.method || 'GET', headers, body, cache: 'no-store' }); }
  catch (e) { throw new ApiError(0, 'Could not reach GitHub. Check the internet connection and try again.'); }
  if (!res.ok) {
    let msg = '';
    try { msg = (await res.json()).message || ''; } catch (e) { /* no body */ }
    throw new ApiError(res.status, explain(res.status, msg));
  }
  if (opt.raw) return res.text();
  return res.status === 204 ? null : res.json();
}

async function fetchRepo() {
  const ref = await gh(`${REPO}/git/ref/heads/${CFG.branch}`);
  const head = ref.object.sha;
  const commit = await gh(`${REPO}/git/commits/${head}`);
  const tree = await gh(`${REPO}/git/trees/${commit.tree.sha}?recursive=1`);
  const files = new Map(tree.tree.filter((t) => t.type === 'blob').map((t) => [t.path, t.sha]));
  const [projectsRaw, siteRaw, playgroundRaw] = await Promise.all([
    gh(`${REPO}/contents/${CFG.projectsPath}?ref=${head}`, { raw: true }),
    gh(`${REPO}/contents/${CFG.sitePath}?ref=${head}`, { raw: true }),
    files.has(CFG.playgroundPath) ? gh(`${REPO}/contents/${CFG.playgroundPath}?ref=${head}`, { raw: true }) : null,
  ]);
  const parsedProjects = JSON.parse(projectsRaw), parsedSite = JSON.parse(siteRaw);
  if (!Array.isArray(parsedProjects)) throw new Error('The project list on GitHub is not in the expected format.');
  const parsedPlayground = parsePlayground(playgroundRaw);
  return {
    head, treeSha: commit.tree.sha, files, projectsRaw, siteRaw, playgroundRaw,
    projectsText: projectsJson(parsedProjects), siteText: siteJson(parsedSite),
    playgroundText: parsedPlayground ? playgroundJson(parsedPlayground) : null,
  };
}
function setBase(fresh) {
  base = fresh;
  base.bySlug = new Map(JSON.parse(base.projectsRaw).map((p) => [p.slug, p]));
}
async function loadRepo() {
  setBase(await fetchRepo());
  projects = JSON.parse(base.projectsRaw);
  site = JSON.parse(base.siteRaw);
  playground = parsePlayground(base.playgroundRaw);
}

// A key is only worth saving if it can write: creating a loose blob proves "Contents: write"
// without changing anything on the site (an unreferenced blob is never part of the repository's files).
async function verifyKey(tok) {
  await gh(REPO, { token: tok });
  try {
    await gh(`${REPO}/git/blobs`, { token: tok, method: 'POST', body: { content: 'site admin access check', encoding: 'utf-8' } });
  } catch (e) {
    if (e.status === 403 || e.status === 404) throw new Error('This access key can read the site but cannot change it. It needs "Contents: Read and write" for the site\'s repository.');
    throw e;
  }
}

// ---------- data: files a project refers to ----------

const rowItems = (row) => (Array.isArray(row) ? row : (row && row.items) ? row.items : [row]);
function allItems(p) {
  const out = [];
  for (const row of p.gallery || []) out.push(...rowItems(row));
  return out;
}
// Every file the projects (and the Playground page, when given) point at.
function referenced(list, pg) {
  const set = new Set();
  const add = (v) => { if (v) set.add(v); };
  for (const p of list) {
    add(p.thumb); add(p.hover && p.hover.src);
    add(p.thumbComposed && p.thumbComposed.src); add(p.hoverComposed && p.hoverComposed.src);
    add(p.hero && p.hero.src); add(p.hero && p.hero.poster);
    for (const it of allItems(p)) { add(it.src); add(it.poster); }
  }
  if (pg) {
    add(pg.name.audio);
    if (pg.collection.media) { add(pg.collection.media.src); add(pg.collection.media.poster); }
    for (const a of pg.cameraRoll.albums) for (const ph of a.photos) add(ph.src);
    for (const c of pg.motion.clips) { add(c.src); add(c.poster); }
  }
  return set;
}

function pathFor(kind, slug, file) {
  const s = slug || 'untitled';
  if (kind === 'video') return `assets/video/${s}/${file}`;
  if (kind === 'card') return `assets/img/card-${s}-${file}`;
  if (kind === 'hover') return `assets/img/hover/hover-${s}-${file}`;
  if (kind === 'pg-image') return `assets/img/playground/${file}`;
  if (kind === 'pg-video') return `assets/video/playground/${file}`;
  if (kind === 'pg-audio') return `assets/audio/${file}`;
  return `assets/img/projects/${s}/${file}`;
}
const stem = (name) => slugify(name.replace(/\.[^.]+$/, '')).slice(0, 40) || 'file';
function addPending(kind, slug, file, blob) {
  const path = kind === 'fixed' ? file : pathFor(kind, slug, file);
  const old = pending.get(path);
  if (old) URL.revokeObjectURL(old.url);
  pending.set(path, { blob, url: URL.createObjectURL(blob), kind, file });
  return path;
}
// A new project's address can still change after files were added: move its files to the final folder.
function rehome(p) {
  const fix = (obj, key) => {
    const cur = obj && obj[key], entry = cur && pending.get(cur);
    if (!entry || entry.kind === 'fixed') return;
    const want = pathFor(entry.kind, p.slug, entry.file);
    if (want === cur) return;
    pending.delete(cur); pending.set(want, entry); obj[key] = want;
  };
  fix(p, 'thumb'); fix(p.hover, 'src'); fix(p.hero, 'src'); fix(p.hero, 'poster');
  for (const it of allItems(p)) { fix(it, 'src'); fix(it, 'poster'); }
}

// ---------- data: text of the files ----------

const CANON = ['slug', 'title', 'tags', 'year', 'thumb', 'hover', 'hero', 'about', 'credits', 'gallery'];
function clean(p) {
  if (!p[NEW]) return p;
  const o = {};
  for (const k of CANON) {
    if (k === 'thumb' && !p.thumb) continue;
    if (k === 'hover' && !(p.hover && p.hover.src)) continue;
    if (p[k] !== undefined) o[k] = p[k];
  }
  return o;
}
function projectsJson(list) { return JSON.stringify(list.map(clean), null, 1) + '\n'; }
function siteJson(s) { return JSON.stringify(s, null, 2) + '\n'; }
function playgroundJson(pg) { return JSON.stringify(pg, null, 2) + '\n'; }
// The Playground file as the editor expects it: four cards, each with its lists in place.
function parsePlayground(raw) {
  if (!raw) return null;
  const pg = JSON.parse(raw);
  if (!pg || typeof pg !== 'object' || Array.isArray(pg)) throw new Error('The Playground page on GitHub is not in the expected format.');
  const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  const list = (v) => (Array.isArray(v) ? v : []);
  pg.name = obj(pg.name); pg.collection = obj(pg.collection); pg.cameraRoll = obj(pg.cameraRoll); pg.motion = obj(pg.motion);
  pg.name.facts = list(pg.name.facts);
  pg.collection.facts = list(pg.collection.facts);
  pg.cameraRoll.albums = list(pg.cameraRoll.albums).filter((a) => a && typeof a === 'object');
  for (const a of pg.cameraRoll.albums) a.photos = list(a.photos).filter((ph) => ph && typeof ph === 'object');
  pg.motion.clips = list(pg.motion.clips).filter((c) => c && typeof c === 'object');
  return pg;
}
const fixedPending = () => [...pending.entries()].filter(([, e]) => e.kind === 'fixed');
const playgroundChanged = () => !!playground && playgroundJson(playground) !== base.playgroundText;
function isDirty() {
  return !!base && (projectsJson(projects) !== base.projectsText || siteJson(site) !== base.siteText || playgroundChanged() || fixedPending().length > 0);
}

// ---------- data: gallery rows ----------
// In the file a row is one item, an array of items, or { mobileScroll, cols, items }. The editor
// works on { items, mobileScroll, cols } and writes the shortest form back.
// build.js turns a row into a sideways slider when its items' widths overflow the gallery width,
// so sizes (w/h, in the Figma layout's units) are recalculated whenever a row's contents change.

function getRows(p) {
  return (p.gallery || []).map((row) => (Array.isArray(row) ? { items: row.slice(), mobileScroll: false, cols: undefined }
    : (row && row.items) ? { items: row.items.slice(), mobileScroll: !!row.mobileScroll, cols: row.cols }
      : { items: [row], mobileScroll: false, cols: undefined }));
}
function setRows(p, rows) {
  p.gallery = rows.filter((r) => r.items.length).map((r) => {
    if (r.items.length === 1) return r.items[0];
    if (!r.mobileScroll && !r.cols) return r.items;
    const o = {};
    if (r.mobileScroll) o.mobileScroll = true;
    if (r.cols) o.cols = r.cols;
    o.items = r.items;
    return o;
  });
}
function isSlider(row) {
  const n = row.items.length;
  if (n < 2 || row.cols) return false;
  return row.items.reduce((s, it) => s + (it.w || 0), 0) + GAP * (n - 1) > ROW_W * 1.05;
}
function sizeItems(items, perLine) {
  const w = (ROW_W - GAP * (perLine - 1)) / perLine;
  for (const it of items) {
    const ratio = it.w && it.h ? it.h / it.w : (it.type === 'video' ? 9 / 16 : 0.75);
    it.w = Math.round(w); it.h = Math.round(w * ratio);
  }
}
const layoutOf = (row) => (isSlider(row) ? 'slider' : row.cols ? 'cols' + row.cols : 'fit');
function applyLayout(row, mode) {
  if (mode === 'slider') { row.cols = undefined; row.mobileScroll = false; sizeItems(row.items, 2); return; }
  row.cols = mode === 'fit' ? undefined : Number(mode.slice(4));
  sizeItems(row.items, row.cols || row.items.length);
}
// After items were added to or taken from a row.
function reflow(row, wasSlider, added) {
  const n = row.items.length;
  if (!n) return;
  if (n === 1) { row.cols = undefined; row.mobileScroll = false; sizeItems(row.items, 1); return; }
  if (wasSlider) { sizeItems(added, 2); if (isSlider(row)) return; }
  if (row.cols && n <= row.cols) row.cols = undefined;
  sizeItems(row.items, row.cols || n);
}

// ---------- preparing files in the browser ----------

function decodeImage(file) {
  const viaTag = () => new Promise((resolve, reject) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(`"${file.name}" could not be read as an image.`)); };
    img.src = url;
  });
  if (!window.createImageBitmap) return viaTag();
  return createImageBitmap(file).catch(viaTag);
}

// → { blob, w, h, ext }. Scales down anything wider than maxW; gallery images always end up JPG.
async function prepareImage(file, { maxW, keepAlpha = false }) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    throw new Error(`"${file.name}" is not a JPG, PNG or WebP image.`);
  }
  const src = await decodeImage(file);
  const sw = src.width, sh = src.height;
  if (!sw || !sh) throw new Error(`"${file.name}" could not be read as an image.`);
  const png = keepAlpha && file.type !== 'image/jpeg';
  const type = png ? 'image/png' : 'image/jpeg', ext = png ? 'png' : 'jpg';
  const scale = Math.min(1, maxW / sw);
  const w = Math.round(sw * scale), hgt = Math.round(sh * scale);
  if (scale === 1 && file.type === type && file.size <= CFG.keepJpegUnderMB * 1048576) {
    if (src.close) src.close();
    return { blob: file, w, h: hgt, ext };
  }
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = hgt;
  const ctx = canvas.getContext('2d');
  if (!png) { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, hgt); }
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, w, hgt);
  if (src.close) src.close();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, CFG.jpegQuality));
  if (!blob) throw new Error(`"${file.name}" could not be converted.`);
  return { blob, w, h: hgt, ext };
}

// → { blob, w, h, poster }. Videos are uploaded as they are; the poster is their first frame.
async function prepareVideo(file) {
  const bad = new Error(`"${file.name}" cannot be played by the browser. Export it as MP4 (H.264) and try again.`);
  if (file.type !== 'video/mp4') throw bad;
  if (file.size > CFG.maxVideoMB * 1048576) throw new Error(`"${file.name}" is ${mb(file.size)}. Videos must be under ${CFG.maxVideoMB} MB; compress it and try again.`);
  const url = URL.createObjectURL(file);
  const v = document.createElement('video');
  v.muted = true; v.playsInline = true; v.preload = 'auto';
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(reject, 20000);
      v.onloadeddata = () => { clearTimeout(timer); resolve(); };
      v.onerror = () => { clearTimeout(timer); reject(); };
      v.src = url;
    });
    if (!v.videoWidth || !v.videoHeight) throw bad;
    const at = Math.min(0.1, (v.duration || 0) / 2);
    if (at > 0) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 5000);
        v.onseeked = () => { clearTimeout(timer); resolve(); };
        v.currentTime = at;
      });
    }
    const scale = Math.min(1, 1600 / v.videoWidth);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(v.videoWidth * scale); canvas.height = Math.round(v.videoHeight * scale);
    canvas.getContext('2d').drawImage(v, 0, 0, canvas.width, canvas.height);
    const poster = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.8));
    if (!poster) throw bad;
    return { blob: file, w: v.videoWidth, h: v.videoHeight, poster };
  } catch (e) {
    throw bad;
  } finally {
    v.removeAttribute('src'); v.load(); URL.revokeObjectURL(url);
  }
}

const isVideo = (file) => file.type.startsWith('video/') || /\.(mp4|mov|m4v|webm)$/i.test(file.name);
const byName = (files) => files.slice().sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
const dragHasFiles = (e) => [...(e.dataTransfer.types || [])].includes('Files');

// → { blob, ext }. A voice recording is uploaded as it is, once the browser has shown it can play it.
async function prepareAudio(file) {
  const ext = (/\.(m4a|mp3)$/i.exec(file.name) || [])[1];
  if (!ext) throw new Error(`"${file.name}" is not an M4A or MP3 recording.`);
  if (file.size > CFG.maxAudioMB * 1048576) throw new Error(`"${file.name}" is ${mb(file.size)}. Keep the recording under ${CFG.maxAudioMB} MB.`);
  const url = URL.createObjectURL(file);
  const a = document.createElement('audio');
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(reject, 15000);
      a.onloadedmetadata = () => { clearTimeout(timer); resolve(); };
      a.onerror = () => { clearTimeout(timer); reject(); };
      a.preload = 'metadata'; a.src = url;
    });
  } catch (e) {
    throw new Error(`"${file.name}" cannot be played by the browser. Save it as M4A or MP3 and try again.`);
  } finally {
    a.removeAttribute('src'); a.load(); URL.revokeObjectURL(url);
  }
  return { blob: file, ext: ext.toLowerCase() };
}

// Files for the Playground page → what data/playground.json keeps for them.
async function playgroundImage(file, maxW) {
  const im = await prepareImage(file, { maxW });
  return { src: addPending('pg-image', '', `${stem(file.name)}-${rand()}.${im.ext}`, im.blob), w: im.w, h: im.h };
}
async function playgroundVideo(file) {
  const v = await prepareVideo(file);
  const name = `${stem(file.name)}-${rand()}`;
  const src = addPending('pg-video', '', name + '.mp4', v.blob);
  const poster = addPending('pg-video', '', name + '.jpg', v.poster);
  if (file.size > CFG.bigVideoMB * 1048576) toast(`"${file.name}" is ${mb(file.size)}. It will work, but a smaller file loads faster for visitors.`);
  return { type: 'video', w: v.w, h: v.h, src, poster };
}

// A gallery item (or cover) for a file, sized as a full-width block; reflow() resizes it for its row.
async function makeItem(file, p) {
  if (isVideo(file)) {
    const v = await prepareVideo(file);
    const name = `${stem(file.name)}-${rand()}`;
    const src = addPending('video', p.slug, name + '.mp4', v.blob);
    const poster = addPending('video', p.slug, name + '.jpg', v.poster);
    if (file.size > CFG.bigVideoMB * 1048576) toast(`"${file.name}" is ${mb(file.size)}. It will work, but a smaller file loads faster for visitors.`);
    return { type: 'video', w: ROW_W, h: Math.round(ROW_W * v.h / v.w), src, poster };
  }
  const im = await prepareImage(file, { maxW: CFG.maxImageW });
  const src = addPending('gallery', p.slug, `${stem(file.name)}-${rand()}.${im.ext}`, im.blob);
  return { type: 'image', src, w: ROW_W, h: Math.round(ROW_W * im.h / im.w) };
}

function fileToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = () => reject(new Error('A file could not be read.'));
    reader.readAsDataURL(blob);
  });
}

// ---------- feedback: toasts, busy chip, modal ----------

const $toasts = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
const $busy = h('div', { class: 'busy', hidden: true });
document.body.append($toasts, $busy);

function toast(message, kind = '') {
  const el = h('div', { class: 'toast' + (kind ? ' toast--' + kind : ''), onclick: () => el.remove() }, message);
  $toasts.append(el);
  setTimeout(() => el.remove(), kind === 'error' ? 15000 : 7000);
}
const fail = (e) => { console.error(e); toast(e && e.message ? e.message : 'Something went wrong.', 'error'); };

let busyCount = 0;
function busy(on, text) {
  busyCount += on ? 1 : -1;
  if (text) $busy.textContent = text;
  $busy.hidden = busyCount <= 0;
}

// modal({ title, body, actions: [{ label, value, kind }] }) → the chosen value (null for Escape / backdrop).
function modal({ title, body, actions }) {
  return new Promise((resolve) => {
    const done = (value) => { document.removeEventListener('keydown', onKey); wrap.remove(); resolve(value); };
    const onKey = (e) => { if (e.key === 'Escape') done(null); };
    const buttons = actions.map((a) => h('button', {
      class: 'btn' + (a.kind ? ' btn--' + a.kind : ''), type: 'button', onclick: () => done(a.value),
    }, a.label));
    const wrap = h('div', { class: 'modal', onmousedown: (e) => { if (e.target === wrap) done(null); } },
      h('div', { class: 'modal__box', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
        h('h2', null, title), h('div', { class: 'modal__body' }, body), h('div', { class: 'modal__actions' }, buttons)));
    document.addEventListener('keydown', onKey);
    document.body.append(wrap);
    const last = actions[actions.length - 1];
    buttons[last.kind === 'danger' ? 0 : buttons.length - 1].focus();
  });
}
function progressModal(title) {
  const text = h('p', null, 'Starting…'), bar = h('span');
  const wrap = h('div', { class: 'modal' },
    h('div', { class: 'modal__box', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h('h2', null, title), h('div', { class: 'modal__body' }, text, h('div', { class: 'progress' }, bar))));
  document.body.append(wrap);
  return {
    set(message, fraction) { text.textContent = message; if (fraction != null) bar.style.width = Math.round(fraction * 100) + '%'; },
    close() { wrap.remove(); },
  };
}

// ---------- media previews ----------

function mediaUrl(path) {
  const p = pending.get(path);
  return (p && p.url) || recent.get(path) || null;
}
// Shows a repository file: a local copy if it was added in this session, else the live site's,
// else (not deployed yet) straight from GitHub.
function mediaImg(path, alt = '') {
  const img = h('img', { alt, loading: 'lazy', decoding: 'async' });
  img.draggable = false;
  const local = mediaUrl(path);
  if (!local) img.addEventListener('error', () => { img.src = RAW + path; }, { once: true });
  img.src = local || '../' + path;
  return img;
}
function cardLayer(cls, spec) {
  const img = mediaImg(spec.src);
  if (spec.style || spec.background) {
    const span = h('span', { class: cls + ' is-composed' }, img);
    span.style.background = spec.background || 'none';
    img.style.cssText = spec.style || '';
    return span;
  }
  return h('span', { class: cls }, img);
}
// The card as the home page draws it; hover shows the hover artwork.
function cardBox(p) {
  const thumb = p.thumbComposed || (p.thumb ? { src: p.thumb } : null);
  const hover = p.hoverComposed || (p.hover && p.hover.src ? p.hover : null);
  return h('span', { class: 'cardbox' },
    thumb ? cardLayer('cardbox__thumb', thumb) : h('span', { class: 'cardbox__empty' }, 'No thumbnail yet'),
    hover && cardLayer('cardbox__hover', hover));
}

// ---------- rendering ----------

let $pubbar = null;
function render() {
  const y = window.scrollY;
  $app.className = '';
  if (!token || !base) { $app.replaceChildren(loginView()); return; }
  $pubbar = publishBar();
  const body = view.name === 'project' && projects[view.index] ? projectView(projects[view.index])
    : view.name === 'site' ? siteView()
      : view.name === 'playground' && playground ? playgroundView() : listView();
  $app.replaceChildren(topBar(), body, $pubbar);
  window.scrollTo(0, y);
}
function go(next) { view = next; render(); window.scrollTo(0, 0); }
// Call after every change to the working copy.
function touch() { if ($pubbar) $pubbar.hidden = !isDirty(); }

function topBar() {
  const tab = (label, name) => h('button', {
    class: 'tab' + ((view.name === name || (name === 'list' && view.name === 'project')) ? ' is-on' : ''),
    type: 'button', onclick: () => go({ name }),
  }, label);
  return h('header', { class: 'top' },
    h('div', { class: 'top__brand' }, h('span', null, 'Site admin')),
    h('nav', { class: 'tabs', 'aria-label': 'Sections' }, tab('Projects', 'list'), playground && tab('Playground', 'playground'), tab('About & contact', 'site')),
    h('div', { class: 'top__right' },
      h('span', { id: 'deploy-slot' }, deployChip()),
      h('a', { class: 'hide-s', href: '../', target: '_blank', rel: 'noopener' }, 'View site ↗'),
      h('button', { class: 'btn btn--small', type: 'button', onclick: lock }, 'Lock')));
}

function deployChip() {
  if (!deploy) return null;
  const text = {
    building: 'Updating the live site…',
    live: 'Live site is up to date',
    failed: 'Saved, but the site build failed',
    unknown: 'Saved. The live site updates in a few minutes',
  }[deploy.state];
  const cls = 'deploy deploy--' + deploy.state;
  return deploy.url && deploy.state === 'failed'
    ? h('a', { class: cls, href: deploy.url, target: '_blank', rel: 'noopener', title: 'Open the build report' }, text)
    : h('span', { class: cls }, text);
}

function publishBar() {
  return h('div', { class: 'pubbar', hidden: !isDirty() },
    h('div', { class: 'pubbar__text' }, 'Unpublished changes'),
    h('button', { class: 'btn btn--small', type: 'button', onclick: discard }, 'Discard'),
    h('button', { class: 'btn btn--small btn--primary', type: 'button', onclick: () => publish().catch(fail) }, 'Review & publish'));
}

// ---------- login ----------

function loginView(message) {
  const box = storedKey();
  const error = h('div', { class: 'login__error', role: 'alert', hidden: !message }, message || '');
  const showError = (text) => { error.textContent = text; error.hidden = false; };
  let card;

  const submit = async (fn, button, label) => {
    error.hidden = true; button.disabled = true; button.textContent = 'Checking…';
    try { await fn(); } catch (e) { showError(e.message || 'Something went wrong.'); button.disabled = false; button.textContent = label; }
  };
  const field = (label, input, hint) => h('label', { class: 'field' },
    h('span', { class: 'field__label' }, label), input, hint && h('span', { class: 'field__hint' }, hint));

  if (box) {
    const pass = h('input', { class: 'input', type: 'password', autocomplete: 'current-password', required: true });
    const button = h('button', { class: 'btn btn--primary', type: 'submit' }, 'Unlock');
    card = h('form', {
      class: 'login__card',
      onsubmit: (e) => {
        e.preventDefault();
        submit(async () => { await signIn(await openKey(box, pass.value)); }, button, 'Unlock');
      },
    },
      h('div', { class: 'login__mark' }), h('h1', null, 'Site admin'),
      h('p', { class: 'login__lead' }, 'Enter your password to edit the site.'),
      field('Password', pass), error, button,
      h('p', { class: 'login__alt' }, 'Forgot the password or got a new access key? ',
        h('button', {
          class: 'link', type: 'button',
          onclick: async () => {
            const ok = await modal({
              title: 'Set up again?',
              body: h('p', null, 'This removes the saved access key from this browser. You will need to paste the access key again and choose a password.'),
              actions: [{ label: 'Cancel', value: false }, { label: 'Remove and set up again', value: true, kind: 'primary' }],
            });
            if (ok) { localStorage.removeItem(STORE_KEY); render(); }
          },
        }, 'Set up again')));
    setTimeout(() => pass.focus());
  } else {
    const key = h('input', { class: 'input', type: 'password', autocomplete: 'off', spellcheck: false, required: true });
    const p1 = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', required: true, minlength: 8 });
    const p2 = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', required: true, minlength: 8 });
    const button = h('button', { class: 'btn btn--primary', type: 'submit' }, 'Save and open');
    card = h('form', {
      class: 'login__card',
      onsubmit: (e) => {
        e.preventDefault();
        submit(async () => {
          const tok = key.value.trim();
          if (p1.value.length < 8) throw new Error('Choose a password of at least 8 characters.');
          if (p1.value !== p2.value) throw new Error('The two passwords are not the same.');
          await verifyKey(tok);
          localStorage.setItem(STORE_KEY, JSON.stringify(await sealKey(tok, p1.value)));
          await signIn(tok);
        }, button, 'Save and open');
      },
    },
      h('div', { class: 'login__mark' }), h('h1', null, 'Set up this browser'),
      h('p', { class: 'login__lead' }, 'Paste the access key you were given and choose a password. The key is saved on this device only, locked with your password.'),
      field('Access key', key), field('New password', p1, 'At least 8 characters. You will type it each time you open this page.'),
      field('Repeat password', p2), error, button);
    setTimeout(() => key.focus());
  }
  return h('main', { class: 'login' }, card);
}

async function signIn(tok) {
  token = tok;
  try { await loadRepo(); } catch (e) { token = null; base = null; throw e; }
  view = { name: 'list' };
  render();
}
async function lock() {
  if (isDirty()) {
    const ok = await modal({
      title: 'Lock without publishing?',
      body: h('p', null, 'Your unpublished changes will be lost.'),
      actions: [{ label: 'Keep editing', value: false }, { label: 'Lock anyway', value: true, kind: 'danger' }],
    });
    if (!ok) return;
  }
  token = null; base = null; projects = []; site = {}; playground = null; deploy = null;
  clearPending();
  render();
}
function clearPending() {
  for (const e of pending.values()) URL.revokeObjectURL(e.url);
  pending.clear();
}

// ---------- projects list ----------

function isChanged(p) {
  if (p[NEW]) return false;
  const before = base.bySlug.get(p.slug);
  return !before || JSON.stringify(before) !== JSON.stringify(p);
}

function listView() {
  const move = (from, to) => {
    if (to < 0 || to >= projects.length || from === to) return;
    projects.splice(to, 0, projects.splice(from, 1)[0]);
    touch(); render();
  };
  const cards = projects.map((p, i) => {
    const el = h('div', {
      class: 'pcard', draggable: true,
      ondragstart: (e) => { drag = { kind: 'card', index: i }; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', p.slug || 'new'); el.classList.add('is-dragging'); },
      ondragend: () => { drag = null; el.classList.remove('is-dragging'); },
      ondragover: (e) => {
        if (!drag || drag.kind !== 'card') return;
        e.preventDefault();
        const r = el.getBoundingClientRect(), after = e.clientX > r.left + r.width / 2;
        el.classList.toggle('drop-before', !after); el.classList.toggle('drop-after', after);
      },
      ondragleave: () => el.classList.remove('drop-before', 'drop-after'),
      ondrop: (e) => {
        if (!drag || drag.kind !== 'card') return;
        e.preventDefault();
        const r = el.getBoundingClientRect(), after = e.clientX > r.left + r.width / 2;
        let to = i + (after ? 1 : 0);
        if (drag.index < to) to--;
        const from = drag.index; drag = null;
        move(from, to);
      },
    },
      h('button', { class: 'pcard__open', type: 'button', 'aria-label': `Edit ${p.title || 'new project'}`, onclick: () => go({ name: 'project', index: i }) },
        cardBox(p),
        h('span', { class: 'pcard__title' }, p.title || 'Untitled project'),
        h('span', { class: 'pcard__tags' }, p.tags || '')),
      p[NEW] ? h('span', { class: 'badge' }, 'New') : isChanged(p) ? h('span', { class: 'badge' }, 'Edited') : null,
      h('div', { class: 'pcard__tools' },
        h('button', { class: 'btn btn--icon', type: 'button', title: 'Move earlier', 'aria-label': 'Move earlier', disabled: i === 0, onclick: () => move(i, i - 1) }, '←'),
        h('button', { class: 'btn btn--icon', type: 'button', title: 'Move later', 'aria-label': 'Move later', disabled: i === projects.length - 1, onclick: () => move(i, i + 1) }, '→')));
    return el;
  });
  return h('main', { class: 'page' },
    h('div', { class: 'page__head' },
      h('h1', null, 'Projects'),
      h('p', { class: 'hint' }, 'In the order they appear on the home page. Drag a card to move it.'),
      h('button', { class: 'btn btn--primary', type: 'button', onclick: newProject }, '+ New project')),
    h('div', { class: 'grid' }, cards));
}

function newProject() {
  const p = {
    slug: '', title: '', tags: '', year: String(new Date().getFullYear()),
    hero: { type: 'image', w: ROW_W, h: 953, src: '' }, about: [], credits: [], gallery: [],
  };
  p[NEW] = true;
  projects.unshift(p);
  touch();
  go({ name: 'project', index: 0 });
}

// ---------- project editor ----------

function panel(title, hint, body, bodyClass = '') {
  return h('section', { class: 'panel' },
    h('div', { class: 'panel__head' }, h('h2', null, title), hint && h('p', null, hint)),
    h('div', { class: 'panel__body ' + bodyClass }, body));
}
function textField(label, value, oninput, { hint, placeholder, type = 'text' } = {}) {
  return h('label', { class: 'field' }, h('span', { class: 'field__label' }, label),
    h('input', { class: 'input', type, value: value || '', placeholder, oninput: (e) => { oninput(e.target.value); touch(); } }),
    hint && h('span', { class: 'field__hint' }, hint));
}
function areaField(label, value, oninput, { hint, short } = {}) {
  return h('label', { class: 'field' }, h('span', { class: 'field__label' }, label),
    h('textarea', { class: 'textarea' + (short ? ' textarea--short' : ''), value: value || '', oninput: (e) => { oninput(e.target.value); touch(); } }),
    hint && h('span', { class: 'field__hint' }, hint));
}
// A hidden file input behind a button-looking label.
function fileButton(label, { accept, multiple = false, cls = 'btn btn--small' }, onFiles) {
  const input = h('input', {
    class: 'sr', type: 'file', accept, multiple,
    onchange: () => { const files = [...input.files]; input.value = ''; if (files.length) onFiles(files); },
  });
  return h('label', { class: cls }, input, label);
}
// A box that shows one picture and takes a new one by click or drop.
function slot({ label, ratio, wide, content, emptyText, accept, onFile, onRemove, note }) {
  const input = h('input', {
    class: 'sr', type: 'file', accept,
    onchange: () => { const f = input.files[0]; input.value = ''; if (f) onFile(f); },
  });
  const box = h('label', {
    class: 'slot__box', style: { aspectRatio: ratio },
    ondragover: (e) => { if (drag) return; e.preventDefault(); box.classList.add('is-over'); },
    ondragleave: () => box.classList.remove('is-over'),
    ondrop: (e) => { e.preventDefault(); box.classList.remove('is-over'); const f = e.dataTransfer.files[0]; if (f) onFile(f); },
  }, input, content || h('span', { class: 'slot__empty' }, emptyText));
  return h('div', { class: 'slot' + (wide ? ' slot--wide' : '') },
    h('div', { class: 'slot__label' }, label), box,
    content && h('div', { class: 'slot__tools' },
      fileButton('Replace', { accept }, (files) => onFile(files[0])),
      onRemove && h('button', { class: 'btn btn--small', type: 'button', onclick: onRemove }, 'Remove')),
    note && h('p', { class: 'slot__note' }, note));
}

const IMAGE_TYPES = 'image/jpeg,image/png,image/webp';
// Runs a file-preparing job with the busy chip, then redraws.
async function work(label, fn) {
  busy(true, label);
  try { await fn(); } catch (e) { fail(e); } finally { busy(false); touch(); render(); }
}

function projectView(p) {
  const isNew = !!p[NEW];
  const heading = h('h1', { class: 'editor__title' }, p.title || 'New project');
  const slugText = h('strong', null, p.slug || '…');
  const slugInput = isNew && h('input', {
    class: 'input input--slug', value: p.slug, 'aria-label': 'Web address of the project', spellcheck: false,
    oninput: (e) => { p[SLUG_SET] = true; p.slug = slugify(e.target.value); touch(); },
    onblur: (e) => { e.target.value = p.slug; },
  });

  const basics = [
    textField('Title', p.title, (v) => {
      p.title = v; heading.textContent = v || 'New project';
      if (isNew && !p[SLUG_SET]) { p.slug = slugify(v); slugInput.value = p.slug; }
    }),
    h('div', { class: 'field' }, h('span', { class: 'field__label' }, 'Web address'),
      h('div', { class: 'slug' }, 'ljubica.design/work/', isNew ? slugInput : slugText, '/'),
      h('span', { class: 'field__hint' }, isNew ? 'Made from the title. It cannot be changed after the project is published.' : 'Fixed, so links to this project keep working.')),
    textField('Tags', p.tags, (v) => { p.tags = v; }, { hint: 'Shown under the title on the card, for example: Brand Identity, Packaging Design' }),
    textField('Year', p.year, (v) => { p.year = v; }, { hint: 'Shown under the "My role:" paragraph of the text below.' }),
  ];

  // --- card ---
  const composedNote = (p.thumbComposed || p.hoverComposed)
    ? 'This card was composed by hand (a picture placed on a coloured background). Uploading a new picture replaces that.' : null;
  const cardSlots = h('div', { class: 'slots' },
    slot({
      label: 'Thumbnail', ratio: '363.19 / 453.98', accept: IMAGE_TYPES,
      content: (p.thumb || p.thumbComposed) ? cardLayerOnly(p, 'thumb') : null,
      emptyText: 'Drop a picture here or click to choose',
      onFile: (file) => work('Preparing the thumbnail…', async () => {
        const im = await prepareImage(file, { maxW: CFG.maxCardW });
        p.thumb = addPending('card', p.slug, `${rand()}.${im.ext}`, im.blob);
        delete p.thumbComposed;
      }),
    }),
    slot({
      label: 'Hover artwork', ratio: '363.19 / 453.98', accept: IMAGE_TYPES + ',image/svg+xml',
      content: ((p.hover && p.hover.src) || p.hoverComposed) ? cardLayerOnly(p, 'hover') : null,
      emptyText: 'Optional. SVG, PNG or JPG shown when the card is hovered',
      onFile: (file) => work('Preparing the hover artwork…', async () => {
        let blob, ext;
        if (file.type === 'image/svg+xml') {
          if (file.size > CFG.maxSvgMB * 1048576) throw new Error(`"${file.name}" is ${mb(file.size)}. Keep SVG artwork under ${CFG.maxSvgMB} MB (outline or simplify it in Figma).`);
          blob = file; ext = 'svg';
        } else {
          const im = await prepareImage(file, { maxW: CFG.maxCardW, keepAlpha: true });
          blob = im.blob; ext = im.ext;
        }
        p.hover = { src: addPending('hover', p.slug, `${rand()}.${ext}`, blob) };
        delete p.hoverComposed;
      }),
      onRemove: () => { delete p.hover; delete p.hoverComposed; touch(); render(); },
    }),
    h('div', { class: 'slot' }, h('div', { class: 'slot__label' }, 'Preview (hover it)'), h('div', { class: 'slot__box', style: { aspectRatio: '363.19 / 453.98', cursor: 'default' } }, cardBox(p)),
      composedNote && h('p', { class: 'slot__note' }, composedNote)));

  // --- cover ---
  const hero = p.hero || {};
  const heroPic = hero.type === 'video' ? hero.poster : hero.src;
  const cover = slot({
    label: hero.type === 'video' && hero.src ? 'Cover video' : 'Cover image', wide: true,
    ratio: hero.w && hero.h && hero.src ? `${hero.w} / ${hero.h}` : '1516 / 953',
    accept: IMAGE_TYPES + ',video/mp4',
    content: hero.src ? (heroPic ? [mediaImg(heroPic), hero.type === 'video' && h('span', { class: 'tag' }, 'Video')] : h('span', { class: 'slot__empty' }, 'Video (no preview picture)')) : null,
    emptyText: 'Drop the cover image or video here, or click to choose',
    onFile: (file) => work('Preparing the cover…', async () => {
      const it = await makeItem(file, p);
      p.hero = it.type === 'video' ? { type: 'video', w: it.w, h: it.h, src: it.src, poster: it.poster } : { type: 'image', w: it.w, h: it.h, src: it.src };
    }),
    onRemove: () => { p.hero = { type: 'image', w: ROW_W, h: 953, src: '' }; touch(); render(); },
  });

  // --- text ---
  const text = [
    areaField('About the project', (p.about || []).join('\n\n'), (v) => { p.about = paragraphs(v); },
      { hint: 'Leave an empty line between paragraphs. Start one paragraph with "My role:" and the year is printed right under it.' }),
    areaField('Credits', (p.credits || []).join('\n'), (v) => { p.credits = lines(v); },
      { short: true, hint: 'Optional, one per line. For example: Photography: Name Surname' }),
  ];

  return h('main', { class: 'page' },
    h('div', { class: 'crumbs' },
      h('button', { class: 'link', type: 'button', onclick: () => go({ name: 'list' }) }, '← All projects'),
      !isNew && h('a', { href: `../work/${p.slug}/`, target: '_blank', rel: 'noopener' }, 'Open the live page ↗')),
    heading,
    panel('Basics', null, basics, 'panel__body--text'),
    panel('Card on the home page', 'A portrait picture, about 4 : 5. Export it without rounded corners; the site rounds them.', cardSlots),
    panel('Cover', 'The large image or video at the top of the project page.', cover),
    panel('Text', null, text, 'panel__body--text'),
    panel('Gallery', 'Rows appear on the page in this order. Drag pictures to reorder them or to put them side by side.', galleryEditor(p)),
    panel('Delete', null, h('div', null,
      h('button', { class: 'btn btn--danger', type: 'button', onclick: () => deleteProject(p) }, isNew ? 'Discard this new project' : 'Delete this project'))));
}

// Only the thumbnail or only the hover layer, drawn the way the card draws it.
function cardLayerOnly(p, which) {
  const spec = which === 'thumb' ? (p.thumbComposed || { src: p.thumb }) : (p.hoverComposed || p.hover);
  return h('span', { class: 'cardbox' }, cardLayer('cardbox__thumb', spec));
}

async function deleteProject(p) {
  const isNew = !!p[NEW];
  const ok = await modal({
    title: isNew ? 'Discard this new project?' : `Delete "${p.title}"?`,
    body: h('p', null, isNew ? 'Everything you added to it here will be lost.'
      : 'It disappears from the site, with its pictures and videos, when you publish. Until you publish, "Discard" brings it back.'),
    actions: [{ label: 'Cancel', value: false }, { label: isNew ? 'Discard' : 'Delete', value: true, kind: 'danger' }],
  });
  if (!ok) return;
  const i = projects.indexOf(p);
  if (i >= 0) projects.splice(i, 1);
  touch();
  go({ name: 'list' });
}

// ---------- gallery editor ----------

function galleryEditor(p) {
  const rows = getRows(p);
  const commit = () => { setRows(p, rows); touch(); render(); };
  const sorted = (files) => files.slice().sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

  // where: { ri, at } = into row ri at position at · { newRowAt } = one new full-width row per file
  const addFiles = (files, where) => work(`Preparing ${plural(files.length, 'file')}…`, async () => {
    const items = [], errors = [];
    for (const f of sorted(files)) {
      try { items.push(await makeItem(f, p)); } catch (e) { errors.push(e.message); }
    }
    const now = getRows(p);          // the gallery may have changed while the files were prepared
    const row = where.ri != null ? now[where.ri] : null;
    if (row) {
      const was = isSlider(row);
      row.items.splice(where.at != null ? where.at : row.items.length, 0, ...items);
      reflow(row, was, items);
    } else {
      const at = where.newRowAt != null ? Math.min(where.newRowAt, now.length) : now.length;
      now.splice(at, 0, ...items.map((it) => ({ items: [it], mobileScroll: false, cols: undefined })));
    }
    setRows(p, now);
    if (errors.length) toast(errors.join('\n'), 'error');
  });

  // to: { ri, at } or { newRowAt }
  const moveItem = (from, to) => {
    const src = rows[from.ri];
    const srcWas = isSlider(src);
    if (to.newRowAt == null && to.ri === from.ri) {
      let at = to.at; if (from.ii < at) at--;
      src.items.splice(at, 0, src.items.splice(from.ii, 1)[0]);
      return commit();
    }
    const [it] = src.items.splice(from.ii, 1);
    reflow(src, srcWas, []);
    if (to.newRowAt != null) {
      const row = { items: [it], mobileScroll: false, cols: undefined };
      reflow(row, false, [it]);
      rows.splice(to.newRowAt, 0, row);
    } else {
      const dst = rows[to.ri], dstWas = isSlider(dst);
      dst.items.splice(to.at, 0, it);
      reflow(dst, dstWas, [it]);
    }
    commit();
  };

  const wrap = h('div', { class: 'gal' });
  const hasFiles = (e) => [...(e.dataTransfer.types || [])].includes('Files');

  const gap = (index) => {
    const el = h('div', {
      class: 'gap',
      ondragover: (e) => { if (!(drag && drag.kind === 'item') && !hasFiles(e)) return; e.preventDefault(); el.classList.add('is-over'); },
      ondragleave: () => el.classList.remove('is-over'),
      ondrop: (e) => {
        e.preventDefault(); el.classList.remove('is-over');
        if (e.dataTransfer.files.length) return addFiles([...e.dataTransfer.files], { newRowAt: index });
        if (drag && drag.kind === 'item') { const from = drag; drag = null; moveItem(from, { newRowAt: index }); }
      },
    });
    return el;
  };

  const itemEl = (row, ri, it, ii) => {
    const pic = it.type === 'video' ? it.poster : it.src;
    const side = (e, el) => { const r = el.getBoundingClientRect(); return e.clientX > r.left + r.width / 2; };
    const el = h('figure', {
      class: 'gitem', draggable: true, style: { aspectRatio: it.w && it.h ? `${it.w} / ${it.h}` : '4 / 3' },
      ondragstart: (e) => { drag = { kind: 'item', ri, ii }; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', 'picture'); el.classList.add('is-dragging'); wrap.classList.add('is-dragging'); },
      ondragend: () => { drag = null; el.classList.remove('is-dragging'); wrap.classList.remove('is-dragging'); },
      ondragover: (e) => {
        if (!(drag && drag.kind === 'item') && !hasFiles(e)) return;
        e.preventDefault(); e.stopPropagation();
        const after = side(e, el);
        el.classList.toggle('drop-before', !after); el.classList.toggle('drop-after', after);
      },
      ondragleave: () => el.classList.remove('drop-before', 'drop-after'),
      ondrop: (e) => {
        e.preventDefault(); e.stopPropagation();
        el.classList.remove('drop-before', 'drop-after');
        const at = ii + (side(e, el) ? 1 : 0);
        if (e.dataTransfer.files.length) return addFiles([...e.dataTransfer.files], { ri, at });
        if (drag && drag.kind === 'item') { const from = drag; drag = null; if (!(from.ri === ri && (from.ii === at || from.ii + 1 === at))) moveItem(from, { ri, at }); }
      },
    },
      pic ? mediaImg(pic, it.alt || '') : h('span', { class: 'slot__empty' }, it.type === 'video' ? 'Video' : 'Image coming soon'),
      it.type === 'video' && h('span', { class: 'tag' }, 'Video'),
      it.type === 'video' && h('label', { class: 'gitem__opt check', title: 'For films with sound: shows the play bar instead of looping silently' },
        h('input', { type: 'checkbox', checked: !!it.controls, onchange: (e) => { if (e.target.checked) it.controls = true; else delete it.controls; touch(); } }), 'Player controls'),
      h('div', { class: 'gitem__tools' },
        row.items.length > 1 && h('button', { class: 'btn btn--icon', type: 'button', title: 'Move left', 'aria-label': 'Move left', disabled: ii === 0, onclick: () => { row.items.splice(ii - 1, 0, row.items.splice(ii, 1)[0]); commit(); } }, '←'),
        row.items.length > 1 && h('button', { class: 'btn btn--icon', type: 'button', title: 'Move right', 'aria-label': 'Move right', disabled: ii === row.items.length - 1, onclick: () => { row.items.splice(ii + 1, 0, row.items.splice(ii, 1)[0]); commit(); } }, '→'),
        row.items.length > 1 && h('button', { class: 'btn btn--icon', type: 'button', title: 'Move to its own row', 'aria-label': 'Move to its own row', onclick: () => moveItem({ kind: 'item', ri, ii }, { newRowAt: ri + 1 }) }, '↓'),
        h('button', { class: 'btn btn--icon', type: 'button', title: 'Remove', 'aria-label': 'Remove', onclick: () => { const was = isSlider(row); row.items.splice(ii, 1); reflow(row, was, []); commit(); } }, '✕')));
    return el;
  };

  const rowEl = (row, ri) => {
    const n = row.items.length, mode = layoutOf(row);
    const options = [['fit', 'Side by side']];
    if (n >= 3) options.push(['cols2', '2 per line']);
    if (n >= 4) options.push(['cols3', '3 per line']);
    if (mode.startsWith('cols') && !options.some(([v]) => v === mode)) options.push([mode, `${row.cols} per line`]);
    if (n >= 3 || mode === 'slider') options.push(['slider', 'Slider (scrolls sideways)']);
    const swap = (a, b) => { rows.splice(b, 0, rows.splice(a, 1)[0]); commit(); };
    return h('div', { class: 'grow' },
      h('div', { class: 'grow__bar' },
        h('span', { class: 'grow__name' }, `Row ${ri + 1}`),
        n > 1 && h('select', { class: 'select', 'aria-label': 'Layout of this row', onchange: (e) => { applyLayout(row, e.target.value); commit(); } },
          options.map(([v, label]) => h('option', { value: v, selected: v === mode }, label))),
        n > 1 && mode !== 'slider' && h('label', { class: 'check', title: 'On phones, keep the pictures next to each other and swipe sideways, instead of stacking them' },
          h('input', { type: 'checkbox', checked: row.mobileScroll, onchange: (e) => { row.mobileScroll = e.target.checked; commit(); } }), 'Swipe on phones'),
        h('span', { class: 'grow__spacer' }),
        fileButton('+ Add to row', { accept: IMAGE_TYPES + ',video/mp4', multiple: true }, (files) => addFiles(files, { ri })),
        h('button', { class: 'btn btn--icon', type: 'button', title: 'Move row up', 'aria-label': 'Move row up', disabled: ri === 0, onclick: () => swap(ri, ri - 1) }, '↑'),
        h('button', { class: 'btn btn--icon', type: 'button', title: 'Move row down', 'aria-label': 'Move row down', disabled: ri === rows.length - 1, onclick: () => swap(ri, ri + 1) }, '↓'),
        h('button', { class: 'btn btn--icon', type: 'button', title: 'Delete row', 'aria-label': 'Delete row', onclick: () => { rows.splice(ri, 1); commit(); } }, '✕')),
      h('div', { class: 'grow__items' + (mode === 'slider' ? ' grow__items--slider' : ''), style: { '--cols': mode === 'slider' ? null : (row.cols || n) } },
        row.items.map((it, ii) => itemEl(row, ri, it, ii))));
  };

  rows.forEach((row, ri) => { wrap.append(gap(ri), rowEl(row, ri)); });
  if (rows.length) wrap.append(gap(rows.length));

  const zone = h('div', {
    class: 'dropzone',
    ondragover: (e) => { if (!hasFiles(e)) return; e.preventDefault(); zone.classList.add('is-over'); },
    ondragleave: () => zone.classList.remove('is-over'),
    ondrop: (e) => { e.preventDefault(); zone.classList.remove('is-over'); if (e.dataTransfer.files.length) addFiles([...e.dataTransfer.files], {}); },
  },
    h('div', null, h('strong', null, 'Drop pictures or videos here'), ' to add them at the end, one row each.'),
    fileButton('Choose files', { accept: IMAGE_TYPES + ',video/mp4', multiple: true, cls: 'btn' }, (files) => addFiles(files, {})),
    h('div', null, `JPG, PNG or WebP (made web-sized automatically) and MP4 video up to ${CFG.maxVideoMB} MB.`));
  wrap.append(zone);
  return wrap;
}

// ---------- about & contact ----------

function siteView() {
  const jobs = site.experience || (site.experience = []);
  const setJob = (i, key, value) => {
    const j = { ...jobs[i], [key]: value.trim() };
    const o = { company: j.company || '' };
    if (j.url) o.url = j.url;
    o.role = j.role || ''; o.period = j.period || '';
    jobs[i] = o;
    touch();
  };
  const jobInput = (i, key, placeholder) => h('input', {
    class: 'input', value: jobs[i][key] || '', placeholder, 'aria-label': placeholder, oninput: (e) => setJob(i, key, e.target.value),
  });
  const jobRows = jobs.map((j, i) => h('div', { class: 'job' },
    jobInput(i, 'company', 'Company'), jobInput(i, 'role', 'Role'), jobInput(i, 'period', 'Period'), jobInput(i, 'url', 'Website (optional)'),
    h('div', { class: 'job__tools' },
      h('button', { class: 'btn btn--icon', type: 'button', title: 'Move up', 'aria-label': 'Move up', disabled: i === 0, onclick: () => { jobs.splice(i - 1, 0, jobs.splice(i, 1)[0]); touch(); render(); } }, '↑'),
      h('button', { class: 'btn btn--icon', type: 'button', title: 'Move down', 'aria-label': 'Move down', disabled: i === jobs.length - 1, onclick: () => { jobs.splice(i + 1, 0, jobs.splice(i, 1)[0]); touch(); render(); } }, '↓'),
      h('button', { class: 'btn btn--icon', type: 'button', title: 'Remove', 'aria-label': 'Remove', onclick: () => { jobs.splice(i, 1); touch(); render(); } }, '✕'))));

  const cvNew = pending.get(CFG.cvPath);
  return h('main', { class: 'page' },
    h('div', { class: 'page__head' }, h('h1', null, 'About & contact')),
    panel('Introduction', 'The text at the top of the home page and on the About page.', [
      areaField('Text', (site.intro || []).join('\n\n'), (v) => { site.intro = paragraphs(v); }, { hint: 'Leave an empty line between paragraphs.' }),
      areaField('Short description', site.description, (v) => { site.description = v.trim(); },
        { short: true, hint: 'One or two sentences shown by Google and when a link to the site is shared.' }),
    ], 'panel__body--text'),
    panel('Contact', 'Shown in the footer of every page.', [
      textField('Email', site.email, (v) => { site.email = v.trim(); }, { type: 'email' }),
      textField('LinkedIn', site.linkedin, (v) => { site.linkedin = v.trim(); }, { type: 'url', placeholder: 'https://www.linkedin.com/in/…' }),
    ], 'panel__body--text'),
    panel('Experience', 'The list on the About page, newest first.', [
      h('div', { class: 'jobs' }, jobRows),
      h('div', { class: 'field' }, h('div', null, h('button', {
        class: 'btn btn--small', type: 'button',
        onclick: () => { jobs.unshift({ company: '', role: '', period: '' }); touch(); render(); },
      }, '+ Add a job'))),
    ]),
    panel('Portrait and CV', 'The photo on the About page and the PDF behind "Download CV".', h('div', { class: 'slots' },
      slot({
        label: 'Portrait', ratio: '197 / 274', accept: IMAGE_TYPES, content: mediaImg(CFG.portraitPath),
        onFile: (file) => work('Preparing the portrait…', async () => {
          const im = await prepareImage(file, { maxW: 600 });
          addPending('fixed', '', CFG.portraitPath, im.blob);
        }),
      }),
      h('div', { class: 'slot' }, h('div', { class: 'slot__label' }, 'CV (PDF)'),
        h('p', { class: 'slot__note' }, cvNew ? `New file ready: ${mb(cvNew.blob.size)}. It replaces the current CV when you publish.`
          : h('a', { href: '../' + CFG.cvPath, target: '_blank', rel: 'noopener' }, 'Open the current CV ↗')),
        h('div', { class: 'slot__tools' }, fileButton('Replace with a new PDF', { accept: 'application/pdf' }, (files) => {
          const f = files[0];
          if (f.type !== 'application/pdf') return toast(`"${f.name}" is not a PDF.`, 'error');
          if (f.size > CFG.maxPdfMB * 1048576) return toast(`"${f.name}" is ${mb(f.size)}. Keep the CV under ${CFG.maxPdfMB} MB.`, 'error');
          addPending('fixed', '', CFG.cvPath, f); touch(); render();
        }))))));
}

// ---------- playground ----------
// The four cards of the Playground page (data/playground.json): the name with its recording,
// the collection, the camera-roll albums and the motion clips.

const AUDIO_TYPES = 'audio/mp4,audio/x-m4a,audio/mpeg,.m4a,.mp3';

// Move / remove buttons for entry i of a list; `done` runs after the list changed.
function listTools(list, i, done, { across = false, what = '', confirmRemove } = {}) {
  const earlier = across ? 'Move left' : 'Move up', later = across ? 'Move right' : 'Move down';
  const label = (text) => (what ? `${text}: ${what}` : text);
  const entry = list[i];
  const swap = (to) => { list.splice(to, 0, list.splice(i, 1)[0]); done(); };
  const remove = async () => {
    if (confirmRemove && !(await confirmRemove())) return;
    const at = list.indexOf(entry);
    if (at >= 0) list.splice(at, 1);
    done();
  };
  return [
    h('button', { class: 'btn btn--icon', type: 'button', title: earlier, 'aria-label': label(earlier), disabled: i === 0, onclick: () => swap(i - 1) }, across ? '←' : '↑'),
    h('button', { class: 'btn btn--icon', type: 'button', title: later, 'aria-label': label(later), disabled: i === list.length - 1, onclick: () => swap(i + 1) }, across ? '→' : '↓'),
    h('button', { class: 'btn btn--icon', type: 'button', title: 'Remove', 'aria-label': label('Remove'), onclick: remove }, '✕'),
  ];
}
// "IMG_2041-final.mp4" → "IMG 2041 final"
const titleFrom = (fileName) => { const t = fileName.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim(); return t.charAt(0).toUpperCase() + t.slice(1); };

function playgroundView() {
  const { name, collection, cameraRoll, motion } = playground;
  const redraw = () => { touch(); render(); };

  // --- say my name ---
  const voice = h('div', { class: 'field' },
    h('span', { class: 'field__label' }, 'Voice recording'),
    h('div', { class: 'field__row' },
      name.audio ? h('audio', { class: 'voice', controls: true, preload: 'none', src: mediaUrl(name.audio) || '../' + name.audio })
        : h('span', { class: 'field__hint' }, 'No recording yet: the speaker button is not shown.'),
      fileButton(name.audio ? 'Replace' : 'Choose a recording', { accept: AUDIO_TYPES }, (files) => work('Preparing the recording…', async () => {
        const a = await prepareAudio(files[0]);
        name.audio = addPending('pg-audio', '', `${stem(files[0].name)}-${rand()}.${a.ext}`, a.blob);
      })),
      name.audio && h('button', { class: 'btn btn--small', type: 'button', onclick: () => { name.audio = undefined; redraw(); } }, 'Remove')),
    h('span', { class: 'field__hint' }, 'Played by the speaker button next to the pronunciation. M4A or MP3, a few seconds long.'));
  const nameFields = [
    textField('Heading', name.title, (v) => { name.title = v; }),
    textField('Name', name.word, (v) => { name.word = v; }, { hint: 'The word in large letters.' }),
    textField('Pronunciation', name.phonetic, (v) => { name.phonetic = v; }, { hint: 'The site puts it between slashes: / LYOO-bee-tsa /' }),
    voice,
    areaField('Facts', name.facts.join('\n'), (v) => { name.facts = lines(v); }, { hint: 'One per line.' }),
  ];

  // --- collection ---
  const media = collection.media && collection.media.src ? collection.media : null;
  const mediaPic = media && (media.type === 'video' ? media.poster : media.src);
  const collectionFields = [
    textField('Heading', collection.title, (v) => { collection.title = v; }),
    h('div', { class: 'field' }, slot({
      label: media && media.type === 'video' ? 'Video' : 'Picture', ratio: '1 / 1', accept: IMAGE_TYPES + ',video/mp4',
      content: media ? (mediaPic ? [mediaImg(mediaPic), media.type === 'video' && h('span', { class: 'tag' }, 'Video')] : h('span', { class: 'slot__empty' }, 'Video (no preview picture)')) : null,
      emptyText: 'Drop a square picture or video here, or click to choose',
      onFile: (file) => work('Preparing the file…', async () => {
        if (isVideo(file)) { collection.media = await playgroundVideo(file); return; }
        const im = await playgroundImage(file, 1200);
        collection.media = { type: 'image', w: im.w, h: im.h, src: im.src };
      }),
      onRemove: () => { collection.media = undefined; redraw(); },
      note: 'Shown as a square. A video plays in a loop without sound.',
    })),
    areaField('Lines next to it', collection.facts.join('\n'), (v) => { collection.facts = lines(v); }, { hint: 'One per line; each becomes a row of the list.' }),
  ];

  // --- camera roll ---
  const albums = cameraRoll.albums;
  const addPhotos = (album, files, at) => work(`Preparing ${plural(files.length, 'photo')}…`, async () => {
    const photos = [], errors = [];
    for (const f of byName(files)) {
      try { photos.push(await playgroundImage(f, CFG.maxCardW)); } catch (e) { errors.push(e.message); }
    }
    if (!albums.includes(album)) return;                 // the album was removed while the files were prepared
    album.photos.splice(at != null ? Math.min(at, album.photos.length) : album.photos.length, 0, ...photos);
    if (errors.length) toast(errors.join('\n'), 'error');
  });
  // from: { ai, ii } · to: { ai, at }
  const movePhoto = (from, to) => {
    const src = albums[from.ai].photos, dst = albums[to.ai].photos;
    let at = to.at;
    if (src === dst) {
      if (from.ii === at || from.ii + 1 === at) return;
      if (from.ii < at) at--;
    }
    dst.splice(at, 0, src.splice(from.ii, 1)[0]);
    redraw();
  };
  const photoEl = (album, ai, ph, ii) => {
    const side = (e, el) => { const r = el.getBoundingClientRect(); return e.clientX > r.left + r.width / 2; };
    const el = h('figure', {
      class: 'gitem' + (ii >= CFG.albumSize ? ' is-extra' : ''), draggable: true, style: { aspectRatio: '228 / 220' },
      ondragstart: (e) => { drag = { kind: 'photo', ai, ii }; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', 'photo'); el.classList.add('is-dragging'); },
      ondragend: () => { drag = null; el.classList.remove('is-dragging'); },
      ondragover: (e) => {
        if (!(drag && drag.kind === 'photo') && !dragHasFiles(e)) return;
        e.preventDefault(); e.stopPropagation();
        const after = side(e, el);
        el.classList.toggle('drop-before', !after); el.classList.toggle('drop-after', after);
      },
      ondragleave: () => el.classList.remove('drop-before', 'drop-after'),
      ondrop: (e) => {
        e.preventDefault(); e.stopPropagation();
        el.classList.remove('drop-before', 'drop-after');
        const at = ii + (side(e, el) ? 1 : 0);
        if (e.dataTransfer.files.length) return addPhotos(album, [...e.dataTransfer.files], at);
        if (drag && drag.kind === 'photo') { const from = drag; drag = null; movePhoto(from, { ai, at }); }
      },
    },
      ph.src ? mediaImg(ph.src, ph.alt || '') : h('span', { class: 'slot__empty' }, 'Photo missing'),
      h('div', { class: 'gitem__tools' }, listTools(album.photos, ii, redraw, { across: true })));
    return el;
  };
  const albumEl = (album, ai) => {
    const n = album.photos.length, label = album.title && album.title.trim() ? `"${album.title.trim()}"` : `album ${ai + 1}`;
    const el = h('div', {
      class: 'grow',
      ondragover: (e) => { if (!(drag && drag.kind === 'photo') && !dragHasFiles(e)) return; e.preventDefault(); el.classList.add('is-over'); },
      ondragleave: () => el.classList.remove('is-over'),
      ondrop: (e) => {
        e.preventDefault(); el.classList.remove('is-over');
        if (e.dataTransfer.files.length) return addPhotos(album, [...e.dataTransfer.files]);
        if (drag && drag.kind === 'photo') { const from = drag; drag = null; if (from.ai !== ai) movePhoto(from, { ai, at: n }); }
      },
    },
      h('div', { class: 'grow__bar' },
        h('input', { class: 'input input--name', value: album.title || '', placeholder: 'Album name', 'aria-label': `Name of album ${ai + 1}`, oninput: (e) => { album.title = e.target.value; touch(); } }),
        h('span', { class: 'grow__spacer' }),
        fileButton('+ Add photos', { accept: IMAGE_TYPES, multiple: true }, (files) => addPhotos(album, files)),
        listTools(albums, ai, redraw, {
          what: label,
          confirmRemove: () => !n || modal({
            title: `Remove ${label}?`,
            body: h('p', null, `The album and its ${plural(n, 'photo')} disappear from the page when you publish. Until you publish, "Discard" brings them back.`),
            actions: [{ label: 'Cancel', value: false }, { label: 'Remove', value: true, kind: 'danger' }],
          }),
        })),
      n ? h('div', { class: 'grow__items', style: { '--cols': 3 } }, album.photos.map((ph, ii) => photoEl(album, ai, ph, ii)))
        : h('p', { class: 'slot__note' }, 'No photos yet. Drop them here or use "+ Add photos". An album without photos is not shown on the page.'),
      n > 0 && n < CFG.albumSize && h('p', { class: 'slot__note' }, `The page has room for ${CFG.albumSize} photos per album (3 across, 2 down). This one has ${n}.`),
      n > CFG.albumSize && h('p', { class: 'slot__note' }, `The page shows the first ${CFG.albumSize} photos of an album. The ${n - CFG.albumSize === 1 ? 'last one is' : 'last ' + (n - CFG.albumSize) + ' are'} kept here but not shown.`));
    return el;
  };

  // --- motion ---
  const clips = motion.clips;
  const addClips = (files) => work(`Preparing ${plural(files.length, 'video')}…`, async () => {
    const errors = [];
    for (const f of byName(files)) {
      try { const v = await playgroundVideo(f); clips.push({ title: titleFrom(f.name), ...v }); } catch (e) { errors.push(e.message); }
    }
    if (errors.length) toast(errors.join('\n'), 'error');
  });
  const clipEl = (c, i) => h('div', { class: 'clip' },
    h('div', { class: 'clip__pic' }, c.poster ? mediaImg(c.poster) : h('span', { class: 'slot__empty' }, 'Video')),
    h('input', { class: 'input', value: c.title || '', placeholder: 'Name', 'aria-label': `Name of video ${i + 1}`, oninput: (e) => { c.title = e.target.value; touch(); } }),
    h('div', { class: 'clip__tools' },
      fileButton('Replace video', { accept: 'video/mp4' }, (files) => work('Preparing the video…', async () => { Object.assign(c, await playgroundVideo(files[0])); })),
      listTools(clips, i, redraw, { what: c.title && c.title.trim() ? `"${c.title.trim()}"` : `video ${i + 1}` })));

  return h('main', { class: 'page' },
    h('div', { class: 'page__head' },
      h('h1', null, 'Playground'),
      h('a', { class: 'hint', href: '../playground/', target: '_blank', rel: 'noopener' }, 'Open the live page ↗')),
    panel('Say my name', 'The card with the name, how to say it and the recording.', nameFields, 'panel__body--text'),
    panel('Collection', 'A square picture or video with a short list next to it.', collectionFields, 'panel__body--text'),
    panel('Camera roll', `Albums of ${CFG.albumSize} photos. The page shows one album at a time; its name is the link under the photos. Drag photos to reorder them or to move them to another album.`, h('div', { class: 'panel__body--text' },
      textField('Heading', cameraRoll.title, (v) => { cameraRoll.title = v; }),
      h('div', { class: 'albums' }, albums.map(albumEl)),
      h('div', { class: 'field' }, h('div', null, h('button', {
        class: 'btn btn--small', type: 'button', onclick: () => { albums.push({ title: '', photos: [] }); redraw(); },
      }, '+ Add an album'))))),
    panel('Motion experiments', 'Short looping videos (MP4, played without sound); the page shows one at a time. One named Spring, Summer, Autumn or Winter opens first during that season.', h('div', { class: 'panel__body--text' },
      textField('Heading', motion.title, (v) => { motion.title = v; }),
      h('div', { class: 'clips' }, clips.map(clipEl)),
      h('div', { class: 'field' }, h('div', null,
        fileButton('+ Add videos', { accept: 'video/mp4', multiple: true }, addClips),
        h('span', { class: 'field__hint field__hint--beside' }, `MP4 up to ${CFG.maxVideoMB} MB each.`))))));
}

// ---------- publish ----------

function problems() {
  const errors = [], warnings = [];
  const seen = new Set();
  projects.forEach((p) => {
    const name = p.title && p.title.trim() ? `"${p.title.trim()}"` : 'A project';
    if (!p.title || !p.title.trim()) errors.push('A project has no title.');
    if (!SLUG_RE.test(p.slug || '')) errors.push(`${name} needs a web address (letters, numbers and dashes).`);
    else if (seen.has(p.slug)) errors.push(`Two projects share the web address "${p.slug}". Change one of them.`);
    seen.add(p.slug);
    if (!p[NEW] && !isChanged(p)) return;
    if (!p.thumb && !p.thumbComposed) warnings.push(`${name} has no card thumbnail.`);
    if (!(p.hero && p.hero.src)) warnings.push(`${name} has no cover.`);
    if (!(p.gallery || []).length) warnings.push(`${name} has an empty gallery.`);
  });
  if (!site.email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(site.email)) errors.push('The contact email does not look right.');
  if (!/^https:\/\/\S+$/.test(site.linkedin || '')) errors.push('The LinkedIn address must start with https://');
  (site.experience || []).forEach((j, i) => {
    if (!j.company || !j.role || !j.period) errors.push(`Experience entry ${i + 1} needs a company, a role and a period.`);
    if (j.url && !/^https?:\/\/\S+$/.test(j.url)) errors.push(`The website of "${j.company || 'experience entry ' + (i + 1)}" must start with https://`);
  });
  if (!(site.intro || []).length) errors.push('The introduction text is empty.');
  if (playground) {
    const pg = playground, changed = playgroundChanged();
    const need = (v, what) => { if (typeof v !== 'string' || !v.trim()) errors.push(`Playground: ${what}`); };
    need(pg.name.title, 'the name card needs a heading.');
    need(pg.name.word, 'the name is empty.');
    need(pg.name.phonetic, 'the pronunciation is empty.');
    need(pg.collection.title, 'the collection needs a heading.');
    need(pg.cameraRoll.title, 'the camera roll needs a heading.');
    need(pg.motion.title, 'the motion card needs a heading.');
    pg.cameraRoll.albums.forEach((a, i) => {
      need(a.title, `album ${i + 1} needs a name.`);
      if (!changed) return;
      const n = a.photos.length, name = a.title && a.title.trim() ? `"${a.title.trim()}"` : `${i + 1}`;
      if (!n) warnings.push(`Playground: album ${name} has no photos, so it will not be shown.`);
      else if (n < CFG.albumSize) warnings.push(`Playground: album ${name} has ${plural(n, 'photo')}; the page has room for ${CFG.albumSize}.`);
      else if (n > CFG.albumSize) warnings.push(`Playground: album ${name} has ${n} photos; only the first ${CFG.albumSize} are shown.`);
    });
    pg.motion.clips.forEach((c, i) => need(c.title, `video ${i + 1} needs a name.`));
  }
  return { errors, warnings };
}

function summarize() {
  const before = JSON.parse(base.projectsRaw), after = projects.map(clean);
  const was = new Map(before.map((p) => [p.slug, p])), now = new Map(after.map((p) => [p.slug, p]));
  const list = [], short = [];
  for (const p of after) if (!was.has(p.slug)) { list.push(`New project: ${p.title}`); short.push(`add "${p.title}"`); }
  for (const p of before) if (!now.has(p.slug)) { list.push(`Deleted project: ${p.title}`); short.push(`delete "${p.title}"`); }
  for (const p of after) {
    const b = was.get(p.slug);
    if (b && JSON.stringify(b) !== JSON.stringify(p)) { list.push(`Edited: ${p.title}`); short.push(`edit "${p.title}"`); }
  }
  const order = (l, other) => l.filter((p) => other.has(p.slug)).map((p) => p.slug).join('|');
  if (order(before, now) !== order(after, was)) { list.push('Changed the order of the projects'); short.push('reorder projects'); }
  if (siteJson(site) !== base.siteText) { list.push('Edited the About & contact details'); short.push('edit about & contact'); }
  if (playgroundChanged()) { list.push('Edited the Playground page'); short.push('edit playground'); }
  if (pending.has(CFG.portraitPath)) { list.push('Replaced the portrait'); short.push('new portrait'); }
  if (pending.has(CFG.cvPath)) { list.push('Replaced the CV'); short.push('new CV'); }
  let subject = 'Admin: ' + short.join('; ');
  let message = subject;
  if (subject.length > 72) { subject = `Admin: ${plural(short.length, 'change')}`; message = subject + '\n\n' + short.map((s) => '- ' + s).join('\n'); }
  return { list, message };
}

// The section to return to after the working copy was reloaded.
const sectionView = () => (view.name === 'site' || (view.name === 'playground' && playground) ? view.name : 'list');

async function discard() {
  const ok = await modal({
    title: 'Discard all unpublished changes?',
    body: h('p', null, 'Everything goes back to how it is on the live site.'),
    actions: [{ label: 'Keep editing', value: false }, { label: 'Discard changes', value: true, kind: 'danger' }],
  });
  if (!ok) return;
  try { await loadRepo(); }                // the latest from GitHub; if it cannot be reached, what was loaded before
  catch (e) { projects = JSON.parse(base.projectsRaw); site = JSON.parse(base.siteRaw); playground = parsePlayground(base.playgroundRaw); }
  clearPending();
  go({ name: sectionView() });
}

async function publish() {
  if (publishing) return;
  for (const p of projects) {
    if (typeof p.title === 'string') p.title = p.title.trim();
    if (typeof p.tags === 'string') p.tags = p.tags.trim();
    if (typeof p.year === 'string') p.year = p.year.trim();
  }
  if (playground) {
    const pg = playground;
    const trim = (o, k) => { if (typeof o[k] === 'string') o[k] = o[k].trim(); };
    trim(pg.name, 'title'); trim(pg.name, 'word'); trim(pg.name, 'phonetic');
    trim(pg.collection, 'title'); trim(pg.cameraRoll, 'title'); trim(pg.motion, 'title');
    pg.cameraRoll.albums.forEach((a) => trim(a, 'title'));
    pg.motion.clips.forEach((c) => trim(c, 'title'));
  }
  const { errors, warnings } = problems();
  if (errors.length) {
    await modal({
      title: 'A few things to fix first',
      body: h('ul', null, errors.map((e) => h('li', null, e))),
      actions: [{ label: 'OK', value: true, kind: 'primary' }],
    });
    return;
  }
  const { list, message } = summarize();
  const ok = await modal({
    title: 'Publish these changes?',
    body: [
      h('ul', null, list.map((l) => h('li', null, l))),
      warnings.length ? h('ul', { class: 'warn' }, warnings.map((w) => h('li', null, w))) : null,
      h('p', null, 'The live site updates about a minute after publishing.'),
    ],
    actions: [{ label: 'Not yet', value: false }, { label: 'Publish', value: true, kind: 'primary' }],
  });
  if (!ok) return;

  publishing = true;
  const progress = progressModal('Publishing…');
  const openSlug = view.name === 'project' && projects[view.index] ? projects[view.index].slug : null;
  try {
    projects.forEach(rehome);

    // Someone else may have changed the site since this page loaded it.
    progress.set('Checking the site…', 0.02);
    // A change made elsewhere to a file that was not touched here is simply taken over; a change to
    // the same file cannot be merged safely, so publishing stops rather than overwrite it.
    const fresh = await fetchRepo();
    if (fresh.head !== base.head) {
      const theirs = { projects: fresh.projectsText !== base.projectsText, site: fresh.siteText !== base.siteText, playground: fresh.playgroundText !== base.playgroundText };
      const mine = { projects: projectsJson(projects) !== base.projectsText, site: siteJson(site) !== base.siteText, playground: playgroundChanged() };
      const clash = ['projects', 'site', 'playground'].find((k) => theirs[k] && mine[k]);
      if (clash) {
        const what = { projects: 'The projects were', site: 'The About & contact details were', playground: 'The Playground page was' }[clash];
        throw new Error(`${what} also changed from somewhere else since you opened this page, so publishing now would undo that change. Reload the page to get the latest version, then make your changes again.`);
      }
      if (theirs.projects) projects = JSON.parse(fresh.projectsRaw);
      if (theirs.site) site = JSON.parse(fresh.siteRaw);
      if (theirs.playground) playground = parsePlayground(fresh.playgroundRaw);
      setBase(fresh);
    }

    const text = projectsJson(projects), siteText = siteJson(site);
    const playgroundText = playground ? playgroundJson(playground) : null;
    const refs = referenced(projects, playground);
    const uploads = [...pending.entries()].filter(([path, e]) => e.kind === 'fixed' || refs.has(path));
    const entries = [];

    // 1. upload the new files, three at a time
    let done = 0;
    const total = uploads.length;
    const queue = uploads.slice();
    const worker = async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const [path, entry] = next;
        const blob = await gh(`${REPO}/git/blobs`, { method: 'POST', body: { content: await fileToBase64(entry.blob), encoding: 'base64' } });
        entries.push({ path, mode: '100644', type: 'blob', sha: blob.sha });
        done++;
        progress.set(`Uploading files… ${done} of ${total}`, 0.05 + 0.8 * (done / total));
      }
    };
    if (total) { progress.set(`Uploading files… 0 of ${total}`, 0.05); await Promise.all([worker(), worker(), worker()]); }

    // 2. the data files
    if (text !== base.projectsText) entries.push({ path: CFG.projectsPath, mode: '100644', type: 'blob', content: text });
    if (siteText !== base.siteText) entries.push({ path: CFG.sitePath, mode: '100644', type: 'blob', content: siteText });
    if (playgroundText && playgroundText !== base.playgroundText) entries.push({ path: CFG.playgroundPath, mode: '100644', type: 'blob', content: playgroundText });

    // 3. remove files nothing refers to any more, and the generated pages of deleted projects
    const before = JSON.parse(base.projectsRaw);
    const uploaded = new Set(entries.map((e) => e.path));
    for (const path of referenced(before, parsePlayground(base.playgroundRaw))) {
      if (!refs.has(path) && !uploaded.has(path) && base.files.has(path) && /^assets\/(img|video|audio)\//.test(path)) {
        entries.push({ path, mode: '100644', type: 'blob', sha: null });
      }
    }
    const slugs = new Set(projects.map((p) => p.slug));
    for (const b of before) {
      const page = `work/${b.slug}/index.html`;
      if (!slugs.has(b.slug) && base.files.has(page)) entries.push({ path: page, mode: '100644', type: 'blob', sha: null });
    }
    if (!entries.length) { progress.close(); toast('Nothing to publish.'); return; }

    // 4. one commit with everything, then move the branch to it (never forced)
    progress.set('Saving…', 0.9);
    const tree = await gh(`${REPO}/git/trees`, { method: 'POST', body: { base_tree: base.treeSha, tree: entries } });
    const commit = await gh(`${REPO}/git/commits`, { method: 'POST', body: { message, tree: tree.sha, parents: [base.head] } });
    try {
      await gh(`${REPO}/git/refs/heads/${CFG.branch}`, { method: 'PATCH', body: { sha: commit.sha, force: false } });
    } catch (e) {
      if (e.status === 422 || e.status === 409) throw new Error('The site changed on GitHub while publishing. Nothing was lost here: press "Review & publish" again.');
      throw e;
    }

    // 5. start again from what is now on GitHub
    progress.set('Finishing…', 0.97);
    for (const [path, e] of uploads) recent.set(path, e.url);
    for (const [path, e] of pending) if (!recent.has(path) || recent.get(path) !== e.url) URL.revokeObjectURL(e.url);
    pending.clear();
    await loadRepo();
    const index = openSlug ? projects.findIndex((p) => p.slug === openSlug) : -1;
    view = index >= 0 ? { name: 'project', index } : { name: sectionView() };
    progress.close();
    toast('Published. The live site updates in about a minute.');
    watchDeploy(commit.sha);
    render();
  } catch (e) {
    progress.close();
    throw e;
  } finally {
    publishing = false;
  }
}

// Follows the GitHub Action that rebuilds the site after a publish.
async function watchDeploy(sha) {
  deploy = { sha, state: 'building' };
  const paint = () => {
    const slot = document.getElementById('deploy-slot');
    if (slot) slot.replaceChildren(...[deployChip()].filter(Boolean));
  };
  paint();
  const started = Date.now();
  let misses = 0;
  while (Date.now() - started < 8 * 60000) {
    await sleep(Date.now() - started < 30000 ? 5000 : 10000);
    if (!deploy || deploy.sha !== sha) return;
    let runs = [];
    const path = `${REPO}/actions/runs?head_sha=${sha}&per_page=10`;
    try { runs = (await gh(path)).workflow_runs || []; }
    catch (e) {
      // the key may not be allowed to read build results; the repository is public, so ask without it
      try { runs = (await gh(path, { anon: true })).workflow_runs || []; } catch (e2) { misses += 3; }
    }
    if (!deploy || deploy.sha !== sha) return;
    if (runs.length && runs.every((r) => r.status === 'completed')) {
      const failed = runs.find((r) => r.conclusion !== 'success' && r.conclusion !== 'skipped');
      deploy = { sha, state: failed ? 'failed' : 'live', url: failed && failed.html_url };
      if (failed) toast('Your changes are saved, but the site build failed, so the live site was not updated. Send the build report (the red label at the top) to whoever looks after the site.', 'error');
      return paint();
    }
    if (!runs.length && ++misses >= 9) break;       // no build showed up: stop guessing
  }
  if (deploy && deploy.sha === sha) { deploy = { sha, state: 'unknown' }; paint(); }
}

// ---------- start ----------

// A file dropped beside a drop target would otherwise make the browser leave the page.
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());
window.addEventListener('beforeunload', (e) => { if (token && isDirty()) { e.preventDefault(); e.returnValue = ''; } });

if (!window.isSecureContext || !window.crypto || !crypto.subtle) {
  $app.className = 'boot';
  $app.textContent = 'This page only works over a secure (https) connection.';
} else {
  render();
}

})();
