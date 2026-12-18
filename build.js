#!/usr/bin/env node
// Generates index.html, about/index.html, playground/index.html and work/<slug>/index.html from data/*.json.
// Every page is a folder with an index.html so URLs never show ".html" (/about/, /playground/, /work/<slug>/).
// Run:  node build.js
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const site = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/site.json'), 'utf8'));
const projects = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/projects.json'), 'utf8'));
// The Playground page is optional: without data/playground.json it is simply not built.
const playgroundFile = path.join(ROOT, 'data/playground.json');
const playground = fs.existsSync(playgroundFile) ? JSON.parse(fs.readFileSync(playgroundFile, 'utf8')) : null;
const logoSvg = fs.readFileSync(path.join(ROOT, 'assets/svg/logo.svg'), 'utf8').trim().replace('<svg ', '<svg class="logo logo--full" ');
// "Ljubica" only, shown instead of the full logo on phones (CSS swaps them at 800px).
const logoShortSvg = fs.readFileSync(path.join(ROOT, 'assets/svg/logo-short.svg'), 'utf8').trim().replace('<svg ', '<svg class="logo logo--short" ');
const linkedinSvg = fs.readFileSync(path.join(ROOT, 'assets/svg/linkedin.svg'), 'utf8').trim();

const esc = (s) => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// ---------- validate ----------
// The data files can be edited from the admin page (admin/), so check them before writing anything:
// a broken entry stops the build (and, on GitHub, the deploy) instead of breaking the live site.

function validate() {
  const errors = [];
  const SAFE_PATH = /^assets\/[A-Za-z0-9._\-\/]+$/;
  const isStr = (v) => typeof v === 'string';
  const file = (where, src) => {
    if (src === undefined || src === '') return;
    if (!isStr(src) || !SAFE_PATH.test(src) || src.includes('..')) errors.push(`${where}: "${src}" is not a valid asset path`);
    else if (!fs.existsSync(path.join(ROOT, src))) errors.push(`${where}: file not found: ${src}`);
  };
  const media = (where, it) => {
    if (!it || typeof it !== 'object') { errors.push(`${where}: not an object`); return; }
    if (it.type !== undefined && it.type !== 'image' && it.type !== 'video') errors.push(`${where}: type must be "image" or "video"`);
    for (const k of ['w', 'h']) if (it[k] !== undefined && !(typeof it[k] === 'number' && it[k] > 0)) errors.push(`${where}: ${k} must be a positive number`);
    file(where, it.src);
    file(`${where} poster`, it.poster);
  };
  const composed = (where, c) => {
    if (c === undefined) return;
    if (!c || typeof c !== 'object') { errors.push(`${where}: not an object`); return; }
    file(where, c.src);
    for (const k of ['background', 'style']) if (c[k] !== undefined && !isStr(c[k])) errors.push(`${where}: ${k} must be text`);
  };

  if (!Array.isArray(projects)) errors.push('data/projects.json must be a list of projects');
  const seen = new Set();
  (Array.isArray(projects) ? projects : []).forEach((p, i) => {
    const at = `project ${i + 1} (${(p && (p.slug || p.title)) || 'untitled'})`;
    if (!p || typeof p !== 'object') { errors.push(`${at}: not an object`); return; }
    if (!isStr(p.slug) || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(p.slug)) errors.push(`${at}: slug must be lowercase letters, numbers and dashes`);
    else if (seen.has(p.slug)) errors.push(`${at}: slug "${p.slug}" is used twice`);
    else seen.add(p.slug);
    if (!isStr(p.title) || !p.title.trim()) errors.push(`${at}: title is missing`);
    if (!isStr(p.tags)) errors.push(`${at}: tags must be text`);
    if (p.year !== undefined && !isStr(p.year)) errors.push(`${at}: year must be text`);
    for (const k of ['about', 'credits']) {
      if (p[k] !== undefined && !(Array.isArray(p[k]) && p[k].every(isStr))) errors.push(`${at}: ${k} must be a list of text lines`);
    }
    file(`${at} thumb`, p.thumb);
    if (p.hover !== undefined) media(`${at} hover`, p.hover);
    composed(`${at} thumbComposed`, p.thumbComposed);
    composed(`${at} hoverComposed`, p.hoverComposed);
    if (p.hero !== undefined) media(`${at} hero`, p.hero);
    if (p.gallery !== undefined && !Array.isArray(p.gallery)) errors.push(`${at}: gallery must be a list`);
    (Array.isArray(p.gallery) ? p.gallery : []).forEach((row, r) => {
      const items = Array.isArray(row) ? row : (row && row.items ? row.items : [row]);
      if (!Array.isArray(items) || !items.length) { errors.push(`${at} gallery row ${r + 1}: empty row`); return; }
      if (row && !Array.isArray(row) && row.cols !== undefined && !(Number.isInteger(row.cols) && row.cols > 0)) errors.push(`${at} gallery row ${r + 1}: cols must be a whole number`);
      items.forEach((it, k) => media(`${at} gallery row ${r + 1} item ${k + 1}`, it));
    });
  });

  if (playground) {
    const pg = playground, at = 'data/playground.json';
    const texts = (where, list) => { if (!(Array.isArray(list) && list.every(isStr))) errors.push(`${where} must be a list of text lines`); };
    if (!pg || typeof pg !== 'object' || Array.isArray(pg)) errors.push(`${at}: not an object`);
    else {
      for (const k of ['name', 'collection', 'cameraRoll', 'motion']) {
        if (!pg[k] || typeof pg[k] !== 'object') { errors.push(`${at}: "${k}" is missing`); continue; }
        if (!isStr(pg[k].title) || !pg[k].title.trim()) errors.push(`${at}: ${k}: title is missing`);
      }
      if (pg.name && typeof pg.name === 'object') {
        for (const k of ['word', 'phonetic']) if (!isStr(pg.name[k])) errors.push(`${at}: name: ${k} must be text`);
        file(`${at}: name audio`, pg.name.audio);
        texts(`${at}: name facts`, pg.name.facts || []);
      }
      if (pg.collection && typeof pg.collection === 'object') {
        if (pg.collection.media !== undefined) media(`${at}: collection media`, pg.collection.media);
        texts(`${at}: collection facts`, pg.collection.facts || []);
      }
      if (pg.cameraRoll && typeof pg.cameraRoll === 'object') {
        if (!Array.isArray(pg.cameraRoll.albums)) errors.push(`${at}: cameraRoll albums must be a list`);
        (Array.isArray(pg.cameraRoll.albums) ? pg.cameraRoll.albums : []).forEach((a, i) => {
          const where = `${at}: album ${i + 1}`;
          if (!a || typeof a !== 'object') { errors.push(`${where}: not an object`); return; }
          if (!isStr(a.title) || !a.title.trim()) errors.push(`${where}: title is missing`);
          if (!Array.isArray(a.photos)) errors.push(`${where}: photos must be a list`);
          (Array.isArray(a.photos) ? a.photos : []).forEach((it, k) => media(`${where} photo ${k + 1}`, it));
        });
      }
      if (pg.motion && typeof pg.motion === 'object') {
        if (!Array.isArray(pg.motion.clips)) errors.push(`${at}: motion clips must be a list`);
        (Array.isArray(pg.motion.clips) ? pg.motion.clips : []).forEach((c, i) => {
          const where = `${at}: clip ${i + 1}`;
          if (!c || typeof c !== 'object') { errors.push(`${where}: not an object`); return; }
          if (!isStr(c.title) || !c.title.trim()) errors.push(`${where}: title is missing`);
          media(where, c);
        });
      }
    }
  }

  for (const k of ['name', 'title', 'description', 'email', 'linkedin']) if (!isStr(site[k])) errors.push(`data/site.json: ${k} must be text`);
  if (isStr(site.linkedin) && !/^https:\/\//.test(site.linkedin)) errors.push('data/site.json: linkedin must start with https://');
  if (!(Array.isArray(site.intro) && site.intro.every(isStr))) errors.push('data/site.json: intro must be a list of paragraphs');
  if (!Array.isArray(site.nav)) errors.push('data/site.json: nav is missing');
  (Array.isArray(site.experience) ? site.experience : []).forEach((j, i) => {
    for (const k of ['company', 'role', 'period']) if (!j || !isStr(j[k])) errors.push(`data/site.json: experience ${i + 1}: ${k} must be text`);
    if (j && j.url !== undefined && !(isStr(j.url) && /^https?:\/\//.test(j.url))) errors.push(`data/site.json: experience ${i + 1}: url must start with http:// or https://`);
  });

  if (errors.length) {
    console.error(`Build stopped: ${errors.length} problem${errors.length > 1 ? 's' : ''} in the data files.\n` + errors.map((e) => '  - ' + e).join('\n'));
    process.exit(1);
  }
}
validate();

// ---------- shared pieces ----------

function header(rel, current) {
  // The home page is linked as the folder ("./" or "../"), not "index.html", so the address bar
  // stays clean on GitHub Pages and any other host that serves index.html for a folder.
  const home = rel || './';
  const links = site.nav.filter((n) => n.id !== 'playground' || playground).map((n) => {
    // "#contact" is the footer, which every page has, so it never needs to go through the home page.
    const href = n.href.startsWith('#') ? n.href
      : n.href === 'index.html' ? home : rel + n.href.replace(/\.html$/, '/');
    const cur = n.id === current ? ' aria-current="page"' : '';
    return `        <li><a href="${href}"${cur}>${esc(n.label)}</a></li>`;
  }).join('\n');
  return `  <header class="site-header">
    <a class="site-header__logo" href="${home}" aria-label="${esc(site.name)} — home">
      ${logoSvg}
      ${logoShortSvg}
    </a>
    <div class="site-header__right">
      <nav class="site-nav" aria-label="Main">
        <ul>
${links}
        </ul>
      </nav>
      <button class="theme-toggle" type="button" aria-label="Switch to dark mode" title="Light / dark">
        <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false"><circle cx="10" cy="10" r="9" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M10 1a9 9 0 0 1 0 18z" fill="currentColor"/></svg>
      </button>
    </div>
  </header>`;
}

function footer() {
  return `  <footer class="site-footer" id="contact">
    <p>CONTACT</p>
    <p><a href="mailto:${esc(site.email)}">${esc(site.email)}</a></p>
    <a class="site-footer__social" href="${esc(site.linkedin)}" target="_blank" rel="noopener" aria-label="LinkedIn">
      ${linkedinSvg}
    </a>
  </footer>`;
}

// `fonts` adds families to the Google Fonts request and `scripts` loads extra files from assets/js
// before main.js; both are used by pages that need more than the shared set (the Playground).
function page({ rel, current, title, description, body, bodyClass = '', path = '', fonts = '', scripts = [] }) {
  // Open Graph / Twitter cards: what Telegram, Discord, X, LinkedIn etc. show when a link is shared.
  // They need absolute URLs, built from `url` in data/site.json (change it if the site moves).
  const base = (site.url || '').replace(/\/+$/, '');
  const pageUrl = base ? `${base}/${path}` : '';
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="${esc(site.name)}">
  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(description)}">${pageUrl ? `
  <meta property="og:url" content="${esc(pageUrl)}">
  <meta property="og:image" content="${base}/og-image.png">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:alt" content="${esc(site.name)} logo">
  <meta name="twitter:image" content="${base}/og-image.png">` : ''}
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${esc(title)}">
  <meta name="twitter:description" content="${esc(description)}">
  <link rel="icon" href="${rel}favicon.ico" sizes="any">
  <link rel="icon" type="image/png" sizes="32x32" href="${rel}favicon-32x32.png">
  <link rel="icon" type="image/png" sizes="16x16" href="${rel}favicon-16x16.png">
  <link rel="apple-touch-icon" sizes="180x180" href="${rel}apple-touch-icon.png">
  <link rel="manifest" href="${rel}site.webmanifest">
  <meta name="theme-color" content="#f48eae">
  <script>(function(){try{var t=localStorage.getItem("theme");if(t)document.documentElement.setAttribute("data-theme",t);}catch(e){}})();</script>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@100,300;100,400;100,500${fonts}&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="${rel}assets/css/style.css">
</head>
<body class="${bodyClass}">
${header(rel, current)}
  <main>
${body}
  </main>
${footer()}
${scripts.map((f) => `  <script src="${rel}assets/js/${f}" defer></script>\n`).join('')}  <script src="${rel}assets/js/main.js" defer></script>
</body>
</html>
`;
}

function layer(cls, spec, rel, alt) {
  // spec: {src} for a full-bleed image, or {background, src, style} for a composed card
  if (spec.style || spec.background) {
    return `<span class="${cls} card__layer card__layer--composed" style="background:${esc(spec.background || 'none')}">` +
      `<img src="${rel}${spec.src}" alt="${esc(alt)}" style="${esc(spec.style || '')}" loading="lazy"></span>`;
  }
  return `<span class="${cls} card__layer"><img src="${rel}${spec.src}" alt="${esc(alt)}" loading="lazy"></span>`;
}

function card(p, rel, { eager = false } = {}) {
  const thumb = p.thumbComposed || (p.thumb ? { src: p.thumb } : null);
  const hover = p.hoverComposed || (p.hover && p.hover.src ? p.hover : null);
  const media = [];
  if (thumb) media.push(layer('card__thumb', thumb, rel, p.title).replace('loading="lazy"', eager ? 'loading="eager"' : 'loading="lazy"'));
  if (hover) media.push(layer('card__hover', hover, rel, '').replace('card__hover card__layer', 'card__hover card__layer'));
  return `        <a class="card" href="${rel}work/${p.slug}/"${hover ? ' data-has-hover' : ''}>
          <span class="card__media">
            ${media.join('\n            ')}
          </span>
          <span class="card__body">
            <h2 class="card__title">${esc(p.title)}</h2>
            <p class="card__tags">${esc(p.tags)}</p>
          </span>
        </a>`;
}

// ---------- pages ----------

function homePage() {
  const rel = '';
  const body = `    <section class="intro">
      <div class="intro__text">
${site.intro.map((t) => `        <p>${esc(t)}</p>`).join('\n')}
      </div>
    </section>
    <section class="work" aria-label="Selected work">
      <div class="work__grid">
${projects.map((p, i) => card(p, rel, { eager: i < 5 })).join('\n')}
      </div>
    </section>`;
  return page({ rel, current: 'work', title: site.title, description: site.description, body, path: '' });
}

function aboutPage() {
  const rel = '../';
  const jobs = (site.experience || []).map((j) => `        <li class="job">
          <h2 class="job__company">${j.url ? `<a href="${esc(j.url)}" target="_blank" rel="noopener">${esc(j.company)}</a>` : esc(j.company)}</h2>
          <p class="job__role">${esc(j.role)}</p>
          <p class="job__period">${esc(j.period)}</p>
        </li>`).join('\n');
  const body = `    <section class="intro intro--center">
      <div class="portrait"><img src="${rel}assets/img/about-portrait.jpg" alt="${esc(site.name)}" width="197" height="274"></div>
      <div class="intro__text">
${site.intro.map((t) => `        <p>${esc(t)}</p>`).join('\n')}
        <p class="intro__cv"><a href="${rel}assets/Ljubica-Sijan-CV.pdf" download="Ljubica-Sijan-CV.pdf">Download CV</a></p>
      </div>
    </section>
    <section class="experience" aria-labelledby="experience-heading">
      <h1 class="experience__heading" id="experience-heading">Experience</h1>
      <ul class="experience__list">
${jobs}
      </ul>
    </section>`;
  return page({ rel, current: 'about', title: `About — ${site.name}`, description: site.description, body, path: 'about/' });
}

// Videos autoplay silently and loop, like the Figma placeholders imply. `controls: true` adds
// the player bar (used for the long Josh film, which has a soundtrack).
function videoTag(v, rel) {
  const poster = v.poster ? ` poster="${rel}${v.poster}"` : '';
  const controls = v.controls ? ' controls' : '';
  return `<video src="${rel}${v.src}"${poster} autoplay muted loop playsinline preload="metadata"${controls}></video>`;
}

function itemHtml(it, rel) {
  const ar = it.w && it.h ? ` style="aspect-ratio:${it.w}/${it.h}"` : '';
  if (it.type === 'video' && it.src) {
    return `<figure${ar}>${videoTag(it, rel)}</figure>`;
  }
  if (it.type === 'video') return `<figure class="gallery-placeholder"${ar}><span>Video</span></figure>`;
  if (!it.src) return `<figure class="gallery-placeholder"${ar}><span>Image coming soon</span></figure>`;
  const size = it.w ? ` width="${it.w}" height="${it.h}"` : '';
  return `<figure${ar}><img src="${rel}${it.src}" alt="${esc(it.alt || '')}" loading="lazy"${size}></figure>`;
}

function galleryHtml(gallery, rel) {
  if (!gallery || !gallery.length) return '';
  const rows = gallery.map((row) => {
    // A row is one item, an array of items, or { mobileScroll: true, items: [...] } for rows
    // that keep their side-by-side layout on phones as a horizontal scroller instead of stacking.
    // Such a row may also set `cols` to wrap into that many columns on desktop (e.g. 4 items as 2x2).
    const mobileScroll = !Array.isArray(row) && row.items ? !!row.mobileScroll : false;
    const forcedCols = !Array.isArray(row) && row.items ? row.cols : undefined;
    if (!Array.isArray(row) && row.items) row = row.items;
    const items = Array.isArray(row) ? row : [row];
    // A row scrolls sideways when its blocks' Figma widths overflow the 1516px gallery width.
    const ROW_W = 1516, GAP = 10;
    const natural = items.reduce((s, it) => s + (it.w || 0), 0) + GAP * (items.length - 1);
    const scroll = items.length > 1 && !forcedCols && natural > ROW_W * 1.05;
    let style = '';
    if (scroll) style = ` style="--item:${(items[0].w / ROW_W * 100).toFixed(2)}%"`;
    else if (items.length > 1) style = ` style="--cols:${forcedCols || items.length}"`;
    const figs = items.map((it) => '          ' + itemHtml(it, rel)).join('\n');
    const cls = 'gallery-row' + (scroll ? ' gallery-row--scroll' : '') + (mobileScroll && !scroll ? ' gallery-row--mobile-scroll' : '');
    const count = mobileScroll ? ` data-n="${items.length}"` : '';
    return `        <div class="${cls}"${style}${count}>\n${figs}\n        </div>`;
  }).join('\n');
  return `      <div class="project__gallery">\n${rows}\n      </div>`;
}

function heroHtml(hero, rel, title) {
  if (!hero || !hero.src) {
    const label = hero && hero.type === 'video' ? 'Video' : 'Image coming soon';
    return `      <div class="project__hero project__hero--placeholder" aria-hidden="true"><span>${label}</span></div>`;
  }
  // The hero box takes the media's own ratio (w/h in projects.json) so nothing is cropped;
  // the stylesheet's 1516/953 is only the fallback.
  const ratio = hero.w && hero.h ? ` style="aspect-ratio:${hero.w}/${hero.h}"` : '';
  if (hero.type === 'video') {
    return `      <div class="project__hero"${ratio}>${videoTag(hero, rel)}</div>`;
  }
  return `      <div class="project__hero"${ratio}><img src="${rel}${hero.src}" alt="${esc(title)}" width="${hero.w || 1516}" height="${hero.h || 953}"></div>`;
}

function projectPage(p, index) {
  const rel = '../../';
  const others = [];
  for (let k = 1; others.length < 4 && k < projects.length; k++) {
    others.push(projects[(index + k) % projects.length]);
  }
  // "Year: 2026" sits right under the "My role:" line (same paragraph, no gap), as in Figma.
  const about = (p.about && p.about.length)
    ? p.about.map((t) => {
        const year = p.year && /^My role:/i.test(t) ? `<br>Year: ${esc(p.year)}` : '';
        // A line break inside a paragraph ("\n" in projects.json) becomes <br>: new line, no gap.
        return `        <p>${esc(t).replace(/\n/g, '<br>')}${year}</p>`;
      }).join('\n')
    : '';
  const credits = (p.credits && p.credits.length)
    ? `        <p class="project__credits">${p.credits.map(esc).join('<br>')}</p>`
    : '';
  const aboutBlock = (about || credits) ? `      <section class="project__about">
        <h2>About the project:</h2>
${about}
${credits}
      </section>` : '';

  const body = `    <article class="project">
      <h1 class="project__title">${esc(p.title)}</h1>
${heroHtml(p.hero, rel, p.title)}
${aboutBlock}
${galleryHtml(p.gallery, rel)}
    </article>
    <section class="related" aria-labelledby="related-heading">
      <h2 class="related__heading" id="related-heading">Other projects</h2>
      <div class="related__grid">
${others.map((o) => card(o, rel)).join('\n')}
      </div>
    </section>`;
  return page({
    rel, current: 'work', title: `${p.title} — ${site.name}`,
    description: `${p.title}: ${p.tags}. ${site.description}`, body, bodyClass: 'page-project',
    path: `work/${p.slug}/`,
  });
}

// ---------- playground ----------
// Four cards (data/playground.json): the name with its pronunciation, a small collection, the
// camera roll (albums of photos) and the motion clips. The last two are carousels: one album or
// clip shows at a time, picked with the names under it or the dots above it (assets/js/playground.js).
// Without JavaScript every album and clip is simply listed.

// The speaker icon exactly as drawn in the design (26.83 x 21.36).
const speakerSvg = '<svg viewBox="0 0 26.83 21.36" aria-hidden="true" focusable="false"><path fill="currentColor" d="M2.51091 15.6627C1.04058 15.6582 -0.00978127 14.4852 6.86979e-05 13.0596L0.0349913 7.85971C0.0430504 6.74129 1.09252 5.70167 2.21183 5.69182L6.86639 5.64974L12.9411 0.42657C13.3817 0.047794 13.859 -0.127714 14.4097 0.105998C14.8493 0.292252 15.2138 0.721173 15.2138 1.31217L15.2093 20.1498C15.2093 20.6539 14.8672 21.0497 14.5306 21.2172C14.0972 21.433 13.5384 21.4195 13.1551 21.0882L6.8834 15.6761L2.51091 15.6627Z"/><path fill="currentColor" d="M23.3585 20.086C22.9331 20.5525 22.2839 20.5453 21.8684 20.2149C21.4529 19.8845 21.3473 19.1565 21.7458 18.7016C23.277 16.951 24.2494 14.8583 24.5637 12.5293C24.9121 9.9441 24.5333 7.36162 23.2752 5.08807C22.8695 4.35559 22.4182 3.69296 21.8129 3.13061C21.3392 2.69095 21.2756 2.00414 21.7153 1.53223C22.1344 1.08361 22.8346 1.09078 23.3021 1.56089C26.1397 4.412 27.1534 8.45855 26.7388 12.4424C26.4397 15.3132 25.3168 17.9342 23.3585 20.086Z"/><path fill="currentColor" d="M19.5089 16.4272C19.1265 16.8865 18.4872 16.8525 18.0824 16.5722C17.6768 16.2911 17.461 15.6562 17.8004 15.2085C19.8707 12.4782 19.9611 9.08536 17.7968 6.44288C17.435 6.00142 17.6759 5.33252 18.0708 5.0603C18.4657 4.78809 19.1248 4.75496 19.4982 5.18477C22.2373 8.34034 22.2042 13.1838 19.5089 16.4272Z"/></svg>';

function pgFacts(list, cls) {
  if (!list || !list.length) return '';
  return `<ul class="${cls}">\n${list.map((t) => `            <li>${esc(t)}</li>`).join('\n')}\n          </ul>`;
}

// The controls of a carousel: dots (mouse only, hidden from assistive tech) and the row of names (tabs).
function pgDots(n) {
  if (n < 2) return '';
  return `<div class="pg-dots" aria-hidden="true">${Array.from({ length: n }, (_, i) => `<button type="button" tabindex="-1"${i === 0 ? ' class="is-active"' : ''}></button>`).join('')}</div>`;
}
function pgTabs(id, label, titles) {
  if (!titles.length) return '';
  const tabs = titles.map((t, i) => `<button type="button" role="tab" id="${id}-tab-${i + 1}" aria-controls="${id}-${i + 1}" aria-selected="${i === 0}"${i === 0 ? '' : ' tabindex="-1"'}>${esc(t)}</button>`);
  return `<div class="pg-tabs" role="tablist" aria-label="${esc(label)}">${tabs.join('<span aria-hidden="true">·</span>')}</div>`;
}

const ALBUM_SIZE = 6;   // photos an album shows: 3 across and 2 down (2 across, 3 down on phones)

function playgroundPage() {
  const rel = '../';
  const { name, collection, cameraRoll, motion } = playground;
  const albums = (cameraRoll.albums || []).filter((a) => (a.photos || []).some((p) => p.src));
  const clips = (motion.clips || []).filter((c) => c.src);

  const media = collection.media && collection.media.src ? collection.media : null;
  const mediaHtml = !media ? ''
    : media.type === 'video'
      ? `<video src="${rel}${media.src}"${media.poster ? ` poster="${rel}${media.poster}"` : ''} autoplay muted loop playsinline preload="metadata" aria-label="${esc(collection.title)}"></video>`
      : `<img src="${rel}${media.src}" alt="${esc(collection.title)}" loading="lazy"${media.w ? ` width="${media.w}" height="${media.h}"` : ''}>`;

  const albumHtml = albums.map((a, i) => {
    const photos = a.photos.filter((p) => p.src).slice(0, ALBUM_SIZE).map((p, k) =>
      `              <li><img src="${rel}${p.src}" alt="${esc(p.alt || `${a.title}, photo ${k + 1}`)}" loading="lazy"${p.w ? ` width="${p.w}" height="${p.h}"` : ''}></li>`).join('\n');
    return `          <div class="pg-slide${i === 0 ? ' is-active' : ''}" id="roll-${i + 1}" role="tabpanel" aria-labelledby="roll-tab-${i + 1}" data-title="${esc(a.title)}">
            <ul class="pg-roll__grid">
${photos}
            </ul>
          </div>`;
  }).join('\n');

  // Clips do not autoplay from the markup: the script starts the one that is showing (and only
  // that one is downloaded). `controls` is the fallback without JavaScript; the script removes it.
  const clipHtml = clips.map((c, i) => {
    const inner = c.type === 'image'
      ? `<img src="${rel}${c.src}" alt="${esc(c.title)}" loading="lazy">`
      : `<video src="${rel}${c.src}"${c.poster ? ` poster="${rel}${c.poster}"` : ''} muted loop playsinline preload="none" controls aria-label="${esc(c.title)}"></video>`;
    return `          <div class="pg-slide${i === 0 ? ' is-active' : ''}" id="motion-${i + 1}" role="tabpanel" aria-labelledby="motion-tab-${i + 1}" data-title="${esc(c.title)}">
            ${inner}
          </div>`;
  }).join('\n');

  const body = `    <h1 class="visually-hidden">Playground</h1>
    <div class="pg">
      <div class="pg__row pg__row--top">
        <section class="pg-card pg-name" aria-labelledby="pg-name-title">
          <h2 class="pg-card__title" id="pg-name-title">${esc(name.title)}</h2>
          <div class="pg-name__panel">
            <div class="pg-name__word">
              <p class="pg-name__big">${esc(name.word)}</p>
              <p class="pg-name__phon">
                <span>/ ${esc(name.phonetic)} /</span>${name.audio ? `
                <button class="pg-name__play" type="button" aria-label="Hear how ${esc(name.word)} is pronounced">${speakerSvg}</button>
                <audio src="${rel}${name.audio}" preload="none"></audio>` : ''}
              </p>
            </div>
          ${pgFacts(name.facts, 'pg-name__facts')}
          </div>
        </section>
        <section class="pg-card pg-collection" aria-labelledby="pg-collection-title">
          <h2 class="pg-card__title" id="pg-collection-title">${esc(collection.title)}</h2>
          <div class="pg-collection__body">${mediaHtml ? `
            <div class="pg-collection__media">${mediaHtml}</div>` : ''}
          ${pgFacts(collection.facts, 'pg-collection__facts')}
          </div>
        </section>
      </div>
      <div class="pg__row pg__row--bottom">
        <section class="pg-card pg-carousel pg-roll" aria-labelledby="pg-roll-title" data-carousel>
          <div class="pg-card__head">
            <h2 class="pg-card__title" id="pg-roll-title">${esc(cameraRoll.title)}</h2>
            ${pgDots(albums.length)}
          </div>
          <div class="pg-stage">
${albumHtml}
          </div>
          ${pgTabs('roll', cameraRoll.title, albums.map((a) => a.title))}
        </section>
        <section class="pg-card pg-carousel pg-motion" aria-labelledby="pg-motion-title" data-carousel data-start="season">
          <div class="pg-card__head">
            <h2 class="pg-card__title" id="pg-motion-title">${esc(motion.title)}</h2>
            ${pgDots(clips.length)}
          </div>
          <div class="pg-stage">
${clipHtml}
          </div>
          ${pgTabs('motion', motion.title, clips.map((c) => c.title))}
        </section>
      </div>
    </div>`;
  return page({
    rel, current: 'playground', title: `Playground — ${site.name}`,
    description: `Playground: personal experiments, photos and motion by ${site.name}.`, body, bodyClass: 'page-playground',
    path: 'playground/', fonts: '&family=Albert+Sans', scripts: ['playground.js'],
  });
}

// ---------- write ----------

const writePage = (dir, html) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'index.html'), html); };
writePage(ROOT, homePage());
writePage(path.join(ROOT, 'about'), aboutPage());
if (playground) writePage(path.join(ROOT, 'playground'), playgroundPage());
else fs.rmSync(path.join(ROOT, 'playground'), { recursive: true, force: true });
fs.mkdirSync(path.join(ROOT, 'work'), { recursive: true });
projects.forEach((p, i) => writePage(path.join(ROOT, 'work', p.slug), projectPage(p, i)));
// Remove the pages of projects that are no longer in data/projects.json (work/ is fully generated).
const slugs = new Set(projects.map((p) => p.slug));
for (const d of fs.readdirSync(path.join(ROOT, 'work'), { withFileTypes: true })) {
  if (d.isDirectory() && !slugs.has(d.name)) fs.rmSync(path.join(ROOT, 'work', d.name), { recursive: true, force: true });
}
// Remove pages left over from the old flat layout (about.html, work/<slug>.html).
for (const f of ['about.html', ...fs.readdirSync(path.join(ROOT, 'work')).filter((f) => f.endsWith('.html')).map((f) => path.join('work', f))]) {
  if (fs.existsSync(path.join(ROOT, f))) fs.unlinkSync(path.join(ROOT, f));
}
console.log(`Built index.html, about/${playground ? ', playground/' : ''} and ${projects.length} project pages under work/.`);
