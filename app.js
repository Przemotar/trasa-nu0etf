// Offline guide PWA (standard 2.0). Views by hash: #/ (home), #/<slug> (day), #/<slug>/<place> (place),
// #/<slug>/<place>/<n> (kadr), #/<slug>/<place>/<n>/czytaj (reading mode for quiet interiors).
// Data: days.json and d/<slug>/day.json from build.mjs. Offline: "download" puts every file of the day into Cache Storage
// one by one (retries, progress, completeness check); sw.js serves them. Audio plays from a Blob (ObjectURL) read out of
// the cache, so seeking (-15 s) works offline. One "Now" state (nowState) drives the action band, the place button, the
// dock and the lock screen: after a kadr it stops on a walking card ("Idźcie… / Jesteśmy"), before quiet interiors it
// offers the pack "listen to kadry 4-7 before you go in". Progress, modes, feedback stay in localStorage.
'use strict';
(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const NB = ' ';
  const dur = (s) => (isFinite(s) ? Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0') : '0:00');
  const mins = (s) => Math.max(1, Math.round(s / 60)) + NB + 'min';
  const hrs = (m) => (m < 75 ? m + NB + 'min' : String(Math.round(m / 30) / 2).replace('.', ',') + NB + 'h');
  const MB = (b) => (b / 1e6).toFixed(1).replace('.', ',') + NB + 'MB';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const pl = (n, f) => (n === 1 ? f[0] : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? f[1] : f[2]);
  const cnt = (n, f) => n + NB + pl(n, f);
  const F = { kadr: ['kadr', 'kadry', 'kadrów'], miejsce: ['miejsce', 'miejsca', 'miejsc'], plik: ['plik', 'pliki', 'plików'], dodatek: ['dodatek', 'dodatki', 'dodatków'], zdanie: ['zdanie', 'zdania', 'zdań'], haslo: ['hasło', 'hasła', 'haseł'], opinia: ['opinia', 'opinie', 'opinii'], zrodlo: ['źródło', 'źródła', 'źródeł'], fakt: ['fakt', 'fakty', 'faktów'] };
  const icon = (id, cls = 'ic') => `<svg class="${cls}" aria-hidden="true"><use href="#i-${id}"/></svg>`;
  const LS = {
    get(k, d) { try { const v = localStorage.getItem('po:' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('po:' + k, JSON.stringify(v)); } catch (e) { /* storage blocked: the app still works */ } },
  };
  const R = 6371000, RAD = Math.PI / 180;
  const hav = (a, b) => { const x = Math.sin((b[0] - a[0]) * RAD / 2) ** 2 + Math.cos(a[0] * RAD) * Math.cos(b[0] * RAD) * Math.sin((b[1] - a[1]) * RAD / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(x)); };
  const distTxt = (m) => (m < 100 ? Math.max(5, Math.round(m / 5) * 5) + NB + 'm' : m < 1000 ? Math.round(m / 10) * 10 + NB + 'm' : (m / 1000).toFixed(1).replace('.', ',') + NB + 'km');
  // Walking: straight line x 1.3 for streets, 4.5 km/h.
  const legTxt = (a, b, walk) => { const m = hav(a, b) * 1.3; return walk ? `${distTxt(m)} · ok.${NB}${Math.max(1, Math.round(m / 75))}${NB}min pieszo` : distTxt(m); };
  const gmaps = (ll, walk) => `https://www.google.com/maps/dir/?api=1&amp;destination=${ll[0]},${ll[1]}${walk ? '&amp;travelmode=walking' : ''}`;
  const hasCaches = 'caches' in window;
  const app = $('#app'), au = $('#au');
  const DAYS = {};
  let days = [];

  // ---------- data ----------
  async function loadDays() {
    try {
      const r = await fetch('days.json', { cache: 'no-cache' });
      if (r.ok) { days = await r.json(); LS.set('days', days); return; }
    } catch (e) { /* offline */ }
    days = LS.get('days', []);
  }
  async function loadDay(slug) {
    if (DAYS[slug]) return DAYS[slug];
    const url = `d/${slug}/day.json`;
    if (hasCaches) {
      const hit = await (await caches.open('day-' + slug)).match(url);
      if (hit) return (DAYS[slug] = await hit.json());
    }
    const r = await fetch(url, { cache: 'no-cache' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return (DAYS[slug] = await r.json());
  }
  const dl = () => LS.get('dl', {});
  const isDl = (slug) => !!dl()[slug];

  // ---------- modes: set for the day, a place may override ----------
  const MODES = [['full', 'Pełne'], ['heat', 'W upale'], ['one', '1 rzecz']];
  const dayMode = (slug) => LS.get('dmode', {})[slug] || 'full';
  const placeMode = (slug, pi) => LS.get('pmode', {})[slug + '/' + pi] || dayMode(slug);
  // "1 rzecz": the kadr marked star, else the longest tier-1 kadr you can play outside.
  const oneOf = (p) => { const c = p.kadry.filter((k) => k.core); return c.find((k) => k.star) || c.filter((k) => k.tier === 1 && !k.quiet).sort((a, b) => b.core.sec - a.core.sec)[0] || c[0]; };
  function visible(p, m) {
    if (p.noMap || m === 'full') return p.kadry;
    if (m === 'heat') { const t = p.kadry.filter((k) => k.tier === 1); return t.length ? t : p.kadry; }
    const k = oneOf(p); return k ? [k] : [];
  }
  const visOf = (day, pi) => visible(day.places[pi], placeMode(day.slug, pi));
  // The day as one sequence of playable kadry (the opener only in the full mode).
  function seq(day) {
    const out = [];
    day.places.forEach((p, pi) => { if (p.noMap && dayMode(day.slug) !== 'full') return; visOf(day, pi).filter((k) => k.core).forEach((k) => out.push({ pi, p, k })); });
    return out;
  }
  const doneMap = () => LS.get('done', {});
  const tid = (slug, key, li) => `${slug}/${key}/${li}`;
  const heard = (slug, k, li = -1) => !!doneMap()[tid(slug, k.key, li)];
  const kUrl = (slug, pi, p, k) => `#/${slug}/${pi}/${p.kadry.indexOf(k) + 1}`;
  const findK = (day, key) => { for (const [pi, p] of day.places.entries()) { const k = p.kadry.find((x) => x.key === key); if (k) return { pi, p, k }; } return null; };
  const quietRun = (vis, k) => { const out = []; for (let j = vis.indexOf(k); j >= 0 && j < vis.length && vis[j].quiet && vis[j].core; j++) out.push(vis[j]); return out; };
  // The quiet pack, one definition everywhere: the run of quiet kadry that contains k, from its first kadr not heard
  // yet (all heard: the whole run again). Named "Przed wejściem: kadry 4–7".
  function packRun(day, pi, k) {
    const vis = visOf(day, pi).filter((x) => x.core);
    let i = vis.indexOf(k);
    if (i < 0) return k.core ? [k] : [];
    while (i > 0 && vis[i - 1].quiet) i--;
    const run = quietRun(vis, vis[i]), j = run.findIndex((x) => !heard(day.slug, x));
    return j < 0 ? run : run.slice(j);
  }
  const range = (run) => (run.length === 1 ? `kadru ${run[0].n}` : `kadrów ${run[0].n}–${run[run.length - 1].n}`);
  const runSec = (run) => run.reduce((a, k) => a + k.core.sec, 0);
  const kadrX = (day, pi, k) => { const vis = visOf(day, pi); const i = vis.indexOf(k); return i >= 0 ? `kadr ${i + 1} z ${vis.length}` : `kadr ${k.n}`; };
  const layerSec = (k) => k.layers.reduce((a, l) => a + l.sec, 0);

  // ---------- the "Now" state (one source of truth) ----------
  let cur = null, pack = null;
  function nextAfter(day, s, x) {
    const i = s.findIndex((y) => y.k.key === x.k.key);
    if (i >= 0) return s[i + 1] || null;
    return s.find((y) => y.pi > x.pi || (y.pi === x.pi && y.p.kadry.indexOf(y.k) > x.p.kadry.indexOf(x.k))) || null;
  }
  function after(day, prev, nx) {
    if (!nx) return { st: 'end', prev };
    if (nx.pi !== prev.pi) return { st: 'place', prev, ...nx };
    if (nx.k.quiet) return { st: 'pack', prev, ...nx, run: packRun(day, nx.pi, nx.k) };
    return { st: 'walk', prev, ...nx };
  }
  function nowState(day) {
    const s = seq(day);
    if (!s.length) return null;
    if (cur && cur.slug === day.slug && au.src && !au.paused && !au.ended) { const x = findK(day, cur.key); if (x) return { st: 'play', ...x, li: cur.li }; }
    const last = LS.get('last', null);
    if (last && last.slug === day.slug) {
      const x = findK(day, last.key);
      if (x) {
        if (!last.ended && (last.pos || 0) > 5) return { st: 'resume', ...x, li: last.li, pos: last.pos };
        if (last.ended || heard(day.slug, x.k)) {
          if (last.pack && last.pack[last.pack.length - 1] === x.k.key) {
            const run = last.pack.map((key) => findK(day, key)?.k).filter(Boolean);
            const out = nextAfter(day, s, { ...x });
            return { st: 'inside', ...x, run, after: out && out.pi === x.pi ? out : null };
          }
          return after(day, x, nextAfter(day, s, x));
        }
        return withPack(day, { st: 'start', ...x });
      }
    }
    const first = s.find((x) => !heard(day.slug, x.k));
    return first ? withPack(day, { st: 'start', ...first }) : { st: 'end' };
  }
  // "Aleją do pałacu… (ok. 75 m)." -> "Aleją do pałacu… · ok. 75 m"
  const walkLine = (k) => { if (!k?.next) return ''; const t = k.next.replace(/\s*\(ok\.\s*\d+\s*m\b[^)]*\)/, '').replace(/\.$/, ''); return k.dist ? `${t} · ok.${NB}${k.dist}${NB}m` : t; };
  const withPack = (day, x) => (x.k.quiet ? { ...x, st: 'pack', run: packRun(day, x.pi, x.k) } : x);
  // What the big play button of the "Now" card does.
  function doNow(day) {
    const s = nowState(day);
    if (!s) return;
    if (s.st === 'play') { au.pause(); return; }
    if (s.st === 'resume') { play(day.slug, s.pi, s.k.key, s.li, s.pos); return; }
    if (s.st === 'pack') { playPack(day, s.pi, s.run); return; }
    if (s.st === 'inside') { location.hash = kUrl(day.slug, s.pi, s.p, s.run[0]) + '/czytaj'; return; }
    if (s.st === 'end') return;
    play(day.slug, s.pi, s.k.key, -1, 0, { follow: true });
  }
  // Text pieces of the state for the band, the dock card and the place button.
  function nowText(day, s) {
    const anyHeard = Object.keys(doneMap()).some((k) => k.startsWith(day.slug + '/'));
    const kt = (x) => (x.p.noMap ? x.k.title : `${x.k.n}. ${x.k.title}`);
    const s2 = seq(day);
    const nxLine = (x) => {
      const nx = nextAfter(day, s2, x);
      if (!nx) return '';
      if (nx.pi === x.pi) return `Następne: <b>${esc(kt(nx))}</b>${x.k.dist ? ` · ${distTxt(x.k.dist)}` : ''}`;
      return `Potem: <b>${esc(nx.p.name)}</b>${x.p.ll && nx.p.ll ? ` · ${legTxt(x.p.ll, nx.p.ll, day.walk)}` : ''}`;
    };
    switch (s.st) {
      case 'play': return { l: 'Teraz gra', t: kt(s), m: `${s.p.short} · ${kadrX(day, s.pi, s.k)}`, next: nxLine(s), btn: 'pause', href: kUrl(day.slug, s.pi, s.p, s.k) };
      case 'resume': return { l: `Kontynuuj od ${dur(s.pos)}`, t: kt(s), m: `${s.p.short} · ${kadrX(day, s.pi, s.k)}`, next: nxLine(s), btn: 'play', href: kUrl(day.slug, s.pi, s.p, s.k) };
      case 'start': return { l: s.p.noMap ? 'Na początek' : anyHeard ? 'Dalej' : 'Zacznij', t: kt(s), m: `${s.p.noMap ? 'Wstęp do dnia' : s.p.short} · ${dur(s.k.core.sec)}`, next: nxLine(s), btn: 'play', href: kUrl(day.slug, s.pi, s.p, s.k) };
      case 'walk': return { l: 'Idźcie dalej', t: kt(s), m: walkLine(s.prev.k), walk: walkLine(s.prev.k), btn: 'play', go: 'Jesteśmy', href: kUrl(day.slug, s.pi, s.p, s.k) };
      case 'pack': return { l: 'Przed wejściem', t: `Posłuchajcie ${range(s.run)}`, m: `${dur(runSec(s.run))} · w środku czytajcie z ekranu`, walk: walkLine(s.prev?.k) || `${dur(runSec(s.run))} · potem w środku czytajcie z ekranu`, btn: 'play', go: 'Posłuchajcie', href: kUrl(day.slug, s.pi, s.p, s.k) };
      case 'inside': return { l: 'W środku: czytajcie z ekranu', t: s.run.length > 1 ? `Kadry ${s.run[0].n}–${s.run[s.run.length - 1].n}` : `${s.run[0].n}. ${s.run[0].title}`, m: 'Ekran nie zgaśnie, a dźwięk zostaje wyłączony.', btn: 'book', go: 'Czytaj w środku', href: kUrl(day.slug, s.pi, s.p, s.run[0]) + '/czytaj' };
      case 'place': return { l: `${s.prev.p.short}: odsłuchane`, t: `Dalej: ${s.p.num}. ${s.p.name}`, m: s.prev.p.ll && s.p.ll ? legTxt(s.prev.p.ll, s.p.ll, day.walk) : '', btn: 'play', go: 'Jesteśmy', href: `#/${day.slug}/${s.pi}`, nav: s.p.ll ? gmaps(s.p.ll, day.walk) : '' };
      default: return { l: 'Koniec dnia', t: 'Wszystko odsłuchane', m: Object.keys(LS.get('fb', {})).length ? 'Wasze opinie skopiujecie z menu.' : 'Dzięki, że słuchaliście.', btn: '' };
    }
  }
  function nowCard(day) {
    const s = nowState(day);
    if (!s) return '';
    const x = nowText(day, s);
    const btn = x.btn ? `<button type="button" class="bigplay" data-act="now" aria-label="${esc(x.go || (x.btn === 'pause' ? 'Pauza' : 'Odtwórz'))}">${icon(x.btn)}</button>` : '';
    const acts = s.st === 'place' ? `<div class="now-acts">${x.nav ? `<a class="btn btn-line" href="${x.nav}" target="_blank" rel="noopener noreferrer">${icon('nav')}Prowadź</a>` : ''}<a class="btn btn-saf" href="${x.href}">Otwórz miejsce</a></div>` : '';
    return `<div class="now" data-now="${s.st}">${x.href ? `<a class="nbody" href="${x.href}">` : '<div class="nbody">'}<span class="nl">${esc(x.l)}</span><span class="nt">${esc(x.t)}</span>${x.m ? `<span class="nm">${esc(x.m)}</span>` : ''}${x.href ? '</a>' : '</div>'}${btn}${x.next ? `<p class="now-next">${x.next}</p>` : ""}${acts}</div>`;
  }
  // Clock hint: only from the "Godziny" row (opening hours), never from the plan.
  function closeHint(day) {
    const s = nowState(day);
    if (!s || !s.p || !s.p.hours || ['play', 'resume', 'end'].includes(s.st)) return '';
    const d = new Date(), now = d.getHours() * 60 + d.getMinutes();
    const r = s.p.hours.find(([a, b, c, e]) => now >= a * 60 + b && now < c * 60 + e);
    if (!r) return '';
    const left = r[2] * 60 + r[3] - now;
    return left <= 45 ? `<p class="hint">${esc(s.p.short)}: zamykają o ${r[2]}:${String(r[3]).padStart(2, '0')}. Zdążycie, jeśli pójdziecie teraz.</p>` : '';
  }
  function openChip(hours) {
    if (!hours) return '';
    const d = new Date(), now = d.getHours() * 60 + d.getMinutes();
    const r = hours.find(([a, b, c, e]) => now >= a * 60 + b && now < c * 60 + e);
    const hm = (h, m) => `${h}:${String(m).padStart(2, '0')}`;
    if (r) return `<span class="oc">Otwarte do ${hm(r[2], r[3])}</span>`;
    const nx = hours.find(([a, b]) => a * 60 + b > now);
    return `<span class="oc closed">${nx ? `Otwierają o ${hm(nx[0], nx[1])}` : 'Teraz zamknięte'}</span>`;
  }

  // ---------- shared pieces ----------
  const top = $('#top');
  function setTop({ back = null, backLabel = '', title = '', slug = null, over = false, hide = false } = {}) {
    $('#tbBack').hidden = !back;
    if (back) { $('#tbBack').setAttribute('href', back); $('#tbBackL').textContent = backLabel; $('#tbBack').setAttribute('aria-label', 'Wróć: ' + backLabel); }
    $('#tbTitle').textContent = title;
    $('#tbOff').hidden = !(slug && isDl(slug));
    top.classList.toggle('hide', hide);
    document.body.classList.toggle('hero-page', over);
    top.classList.toggle('over', over);
    top.classList.toggle('solid', !over);
    heroMode = over;
  }
  let heroMode = false;
  window.addEventListener('scroll', () => {
    if (!heroMode) return;
    const h = $('.hero'); const past = !h || window.scrollY > h.offsetHeight - 64;
    top.classList.toggle('over', !past); top.classList.toggle('solid', past);
  }, { passive: true });
  function hero({ img, credit, title, meta, eyebrow, cls = '', href }) {
    const t = href ? `<a href="${href}" style="color:inherit;text-decoration:none">${esc(title)}</a>` : esc(title);
    return `<div class="hero ${cls}">${img ? `<img src="${esc(img)}" alt="" fetchpriority="high">` : ''}<div class="hero-in">${eyebrow ? `<span class="eyebrow">${esc(eyebrow)}</span>` : ''}<h1>${t}</h1>${meta ? `<p class="hmeta">${meta}</p>` : ''}</div>${credit ? `<button type="button" class="credit-btn" data-act="credit" aria-label="Autor zdjęcia">${icon('info')}</button><span class="credit" hidden>Zdjęcie: ${esc(credit)}</span>` : ''}</div>`;
  }
  const placeAudio = (p, m) => { const v = visible(p, m); return { n: v.length, core: v.reduce((a, k) => a + (k.core ? k.core.sec : 0), 0), lay: v.reduce((a, k) => a + layerSec(k), 0) }; };
  const modeSum = (label, a) => `${label}: ${cnt(a.n, F.kadr)} · ${mins(a.core)} audio${a.lay ? ` +${NB}${mins(a.lay)} dodatków` : ''}`;
  function dayKm(day) {
    const pts = day.places.filter((p) => p.ll && !p.optional).map((p) => p.ll);
    let m = 0; for (let i = 1; i < pts.length; i++) m += hav(pts[i - 1], pts[i]) * 1.3;
    return m;
  }
  function dlBand(slug, bytes, title) {
    return `<div class="lacband" data-dlband="${slug}"><p class="dlh">Pobierz dzień na telefon</p><p>Potem działa bez internetu: audio, zdjęcia, plany i mapa${title ? '' : ''}.</p>
<div class="dlrow"><button type="button" class="btn btn-saf btn-full" data-act="dl" data-slug="${slug}">${icon('download')}Pobierz · ${bytes ? MB(bytes) : ''}</button></div>
<div class="prog" data-dlbar="${slug}" hidden><div></div></div><p class="dlst" data-dlst="${slug}" hidden></p></div>`;
  }
  // Online the day works without downloading (audio and images stream); downloading is an option for offline (owner, 13.12:
  // „Powinno być tak, że działa normalnie online, ale mam opcję pobrania offline”).
  function dlRow(slug, bytes) {
    return `<div class="dlrow"><button type="button" class="btn btn-line btn-full" data-act="dl" data-slug="${slug}">${icon('download')}Pobierz na telefon, żeby działało bez internetu${bytes ? ' · ' + MB(bytes) : ''}</button></div>
<div class="prog" data-dlbar="${slug}" hidden><div></div></div><p class="dlst" data-dlst="${slug}" hidden></p>`;
  }
  const thumbOf = (k) => k.img?.src || k.imgs?.[0]?.src || null;

  // ---------- views ----------
  function currentDayEntry() {
    const l = LS.get('lastDay', null), last = LS.get('last', null);
    return days.find((d) => d.slug === (last?.slug)) || days.find((d) => d.slug === l) || days.find((d) => isDl(d.slug)) || days[days.length - 1];
  }
  async function viewHome() {
    document.title = 'Przewodnik';
    const cd = currentDayEntry();
    let day = null;
    if (cd) { try { day = await loadDay(cd.slug); } catch (e) { day = null; } }
    // Days built before "visitMin" existed: the sightseeing time comes from their day.json when it can be read.
    await Promise.all(days.filter((x) => !x.visitMin).map(async (x) => { try { const dd = await loadDay(x.slug); x.visitMin = dd.places.filter((p) => !p.noMap && !p.optional).reduce((a, p) => a + (p.minutes || 0), 0) || null; } catch (e) { /* offline, not downloaded */ } }));
    setTop({ title: 'Przewodnik', over: !!cd });
    const d = dl();
    const meta = (x) => [cnt(x.places, F.miejsce), x.visitMin ? `ok.${NB}${hrs(x.visitMin)} zwiedzania` : '', `${x.audioMin}${NB}min audio`].filter(Boolean).join(' · ');
    const open = cd ? `<a class="openday" href="#/${cd.slug}"><span>Otwórz dzień: ${cnt(cd.places, F.miejsce)}, mapa i trasa</span>${icon('chev')}</a>` : '';
    const band = !cd ? '' : day ? `<div class="lacband">${nowCard(day)}<div data-nav>${navHtml(day)}</div>${open}${d[cd.slug] ? '' : dlRow(cd.slug, cd.mb * 1e6)}</div>${closeHint(day)}` : dlBand(cd.slug, cd.mb * 1e6).replace(/<\/div>$/, `${open}</div>`);
    const rows = days.map((x) => `<div class="dayrow"><a class="dr-main" href="#/${x.slug}">${x.cover ? `<img class="th" src="${esc(x.cover)}" alt="" loading="lazy">` : '<span class="thn"></span>'}<span class="rt"><b>${esc(x.title)}</b><span class="meta">${meta(x)}</span></span></a>
<div class="dr-acts">${d[x.slug] ? `<span class="okchip">${icon('check')}${d[x.slug] === x.v ? 'Na telefonie' : 'Jest nowsza wersja'}</span>` : `<button type="button" class="minibtn" data-act="dl" data-slug="${x.slug}" aria-label="Pobierz: ${esc(x.title)}">${icon('download')}Pobierz · ${String(x.mb).replace('.', ',')}${NB}MB</button>`}<a class="dr-open" href="#/${x.slug}">Otwórz dzień${icon('chev')}</a></div><p class="dlst meta" data-dlst="${x.slug}" hidden></p></div>`).join('');
    app.innerHTML = `${cd ? hero({ img: cd.cover, title: cd.title, meta: meta(cd), cls: 'home', href: `#/${cd.slug}`, eyebrow: d[cd.slug] ? 'Na telefonie · działa bez internetu' : '' }) : ''}${band}
<section class="sec"><div class="sec-h"><h2>Wszystkie dni</h2><span class="meta">${cnt(days.length, ['dzień', 'dni', 'dni'])}</span></div><div class="daysl">${rows || '<p class="muted">Brak dni.</p>'}</div>
${days.some((x) => !d[x.slug]) ? '<p class="cap" style="margin-top:12px">Pobierzcie dzień przy Wi-Fi. Potem audio, zdjęcia i plany działają bez internetu.</p>' : ''}</section>`;
  }

  function viewDay(day) {
    document.title = day.title;
    LS.set('lastDay', day.slug);
    const entry = days.find((x) => x.slug === day.slug);
    const v = dl()[day.slug], newer = v && entry && entry.v !== v;
    setTop({ back: '#/', backLabel: 'Dni', title: day.title, slug: day.slug, over: true });
    const stops = day.places.filter((p) => !p.noMap);
    const visit = day.visitMin || stops.reduce((a, p) => a + (p.optional ? 0 : p.minutes || 0), 0);
    const km = dayKm(day);
    const lay = day.places.reduce((a, p) => a + p.kadry.reduce((b, k) => b + layerSec(k), 0), 0);
    const core = day.places.reduce((a, p) => a + p.kadry.reduce((b, k) => b + (k.core ? k.core.sec : 0), 0), 0);
    const meta = [cnt(stops.length, F.miejsce), visit ? `ok.${NB}${hrs(visit)} zwiedzania` : '', km > 300 ? `${distTxt(km)}${day.walk ? ' pieszo' : ''}` : '', `audio ${mins(core)}${lay ? ` +${NB}${mins(lay)} dodatków` : ''}`].filter(Boolean).join(' · ');
    const band = !v ? `<div class="lacband">${nowCard(day)}<div data-nav>${navHtml(day)}</div>${dlRow(day.slug, entry ? entry.mb * 1e6 : day.bytes)}</div>${closeHint(day)}` : `<div class="lacband">${nowCard(day)}<div data-nav>${navHtml(day)}</div>${newer ?`<div class="dlrow"><button type="button" class="btn btn-line btn-full" data-act="dl" data-slug="${day.slug}">${icon('download')}Aktualizuj dzień</button></div><div class="prog" data-dlbar="${day.slug}" hidden><div></div></div><p class="dlst" data-dlst="${day.slug}" hidden></p>` : ''}</div>${closeHint(day)}`;
    const m = dayMode(day.slug);
    const sumAll = (mm) => { let n = 0, c = 0, l = 0; day.places.forEach((p) => { if (p.noMap) return; const a = placeAudio(p, mm); n += a.n; c += a.core; l += a.lay; }); return { n, core: c, lay: l }; };
    const modes = `<section class="sec modes"><div class="sec-h"><h2>Tryb na dziś</h2></div><div class="seg" role="group" aria-label="Tryb zwiedzania">${MODES.map(([id, label]) => `<button type="button" data-act="dmode" data-m="${id}" aria-pressed="${m === id}">${label}</button>`).join('')}</div><p class="meta seg-sum">${modeSum(MODES.find((x) => x[0] === m)[1], sumAll(m))}${m === 'heat' ? ' · tylko najważniejsze kadry' : m === 'one' ? ' · jeden kadr na miejsce' : ''}</p></section>`;
    const chips = day.musts?.length ? `<section class="sec"><div class="chips">${day.musts.map((x, i) => `<span class="chip">${icon(['ticket', 'shirt', 'door', 'quiet', 'info'][i] || 'info')}${esc(x)}</span>`).join('')}</div></section>` : day.note ? `<section class="sec"><p>${esc(day.note)}</p></section>` : '';
    const intro = day.places.map((p, pi) => (p.noMap ? { p, pi } : null)).filter(Boolean);
    const glossary = day.places.flatMap((p) => p.glossary || []);
    const introSec = intro.length ? `<section class="sec band"><div class="sec-h"><h2>Na początek</h2><span class="meta">${mins(intro.reduce((a, x) => a + x.p.kadry.reduce((b, k) => b + (k.core ? k.core.sec : 0), 0), 0))}</span></div>
${intro.map(({ p, pi }) => p.kadry.map((k, j) => arow(day, pi, k, -1, { label: j ? 'Nagranie ' + (j + 1) + ' z ' + p.kadry.length : 'Zanim wejdziecie do pierwszej świątyni', href: kUrl(day.slug, pi, p, k) })).join('')).join('')}
${glossary.length ? `<button type="button" class="arow" data-act="glossary">${'<span class="ai">' + icon('book') + '</span>'}<span class="at"><small>Słowniczek</small><b>${esc(glossary.slice(0, 4).map((g) => g.t).join(', '))}…</b></span><span class="ar">${cnt(glossary.length, F.haslo)}${icon('chev')}</span></button>` : ''}</section>` : '';
    const map = day.map ? `<section class="sec"><div class="sec-h"><h2>Mapa dnia</h2><span class="meta">stuknijcie numer</span></div><div class="mapwrap" data-svg="map">${day.map}<span class="north" aria-label="Północ u góry">N ↑</span></div>
<div class="mapbtns"><button type="button" class="btn btn-ghost" data-act="zoom" data-what="map">${icon('expand')}Pełny ekran</button><button type="button" class="btn btn-ghost follow-btn" data-act="follow" aria-pressed="${followOn(day.slug)}">${icon('locate')}<span>${followOn(day.slug) ? 'Śledzenie włączone' : 'Śledź mnie'}</span></button></div><p class="gpst meta" id="gpst" aria-live="polite"></p></section>` : '';
    const done = doneMap(), ns = nowState(day);
    let prevLL = null;
    const rows = stops.map((p) => {
      const pi = p.i ?? day.places.indexOf(p);
      const vis = visOf(day, pi), a = placeAudio(p, placeMode(day.slug, pi));
      const h = vis.filter((k) => done[tid(day.slug, k.key, -1)]).length;
      const leg = prevLL && p.ll ? `<div class="leg">${icon(day.walk ? 'walk' : 'pin')}<span>${legTxt(prevLL, p.ll, day.walk)}</span><a href="${gmaps(p.ll, day.walk)}" target="_blank" rel="noopener noreferrer">${icon('nav')}Prowadź</a></div>` : '';
      if (p.ll && !p.optional) prevLL = p.ll;
      const th = p.hero?.src || p.kadry.map(thumbOf).find(Boolean);
      const isNow = ns && ns.pi === pi && ns.st !== 'end';
      return `${leg}<a class="prow${isNow ? ' here' : ''}" href="#/${day.slug}/${pi}" data-pi="${pi}"><span class="num${p.optional ? ' opt' : ''}">${esc(p.num)}</span>${th ? `<img class="th" src="${esc(th)}" alt="" loading="lazy">` : ''}<span class="rt"><b>${esc(p.name)}${isNow ? '<span class="chip-now">Teraz</span>' : ''}</b><span class="meta">${[p.minutes ? `zwiedzanie ok.${NB}${p.minutes}${NB}min` : '', a.core ? `audio ${mins(a.core)}${a.lay ? ` +${NB}${mins(a.lay)}` : ''}` : '', p.optional ? 'przy zapasie czasu' : ''].filter(Boolean).join(' · ')}</span></span><span class="rs">${h && h === vis.length ? icon('check') : `${h}/${vis.length}`}</span></a>`;
    }).join('');
    const tlAll = day.places.filter((p) => p.noMap).flatMap((p) => p.timeline || []);
    const tl = tlAll.length ? `<section class="sec band"><div class="sec-h"><h2>Oś czasu</h2><span class="meta">${String(tlAll[0].year).split(/[–-]/)[0]}–${tlAll[tlAll.length - 1].year}</span></div>${timelineHtml(day, tlAll, 3)}</section>` : '';
    const fbN = Object.keys(LS.get('fb', {})).length;
    app.innerHTML = `${hero({ img: day.cover, credit: day.coverCredit, title: day.title, meta, cls: 'day' })}${band}${chips}${modes}${introSec}${map}
<section class="sec"><div class="sec-h"><h2>Trasa</h2><span class="meta">${cnt(stops.length, F.miejsce)}</span></div><div class="route">${rows}</div></section>
${tl}
${fbN ? `<section class="sec"><button type="button" class="btn btn-ghost btn-full" data-act="export">Kopiuj opinie (${fbN})</button><p class="meta" id="exst" style="margin-top:8px"></p></section>` : ''}
${footer(day)}`;
  }
  const footer = (day) => `<footer class="foot"><p>Nagrania czyta syntetyczny głos lektora (ElevenLabs). ${day && !day.sourced ? "Fakty pochodzą ze źródeł przy kadrach; zdania z wiedzy ogólnej są oznaczone w „Skąd to wiemy”." : "Mówią tylko to, co ma źródło: stuknijcie podkreślone zdanie w tekście nagrania, a zobaczycie cytat i stronę, z której pochodzi."}</p><p>Zdjęcia: Wikimedia Commons, autorzy i licencje pod ikoną „i” przy zdjęciu i na dole strony miejsca. Mapa: © OpenStreetMap contributors (ODbL). Plany są schematyczne.</p></footer>`;
  function timelineHtml(day, list, n) {
    // Entries tied to a place of the day get a chip that opens it.
    const chipsOf = (e) => (e.places || []).map((nm) => day.places.findIndex((p) => !p.noMap && p.name.includes(nm))).filter((j, x, a) => j >= 0 && a.indexOf(j) === x).map((j) => `<a class="chip" style="min-height:32px;margin:6px 6px 0 0;text-decoration:none;color:var(--fg)" href="#/${day.slug}/${j}">${esc(day.places[j].num)}. ${esc(day.places[j].short)}${icon('chev')}</a>`).join('');
    const li = (e, i) => `<li${i >= n ? ' data-more hidden' : ''}><span class="yr">${esc(e.year)}</span><div class="tx"><b>${esc(e.title)}</b><p>${esc(e.text)}</p>${chipsOf(e)}${e.q ?`<button type="button" class="src" data-act="tlsrc" data-i="${i}">${icon('source')}Źródło: ${esc(e.n || 'cytat')}</button>` : ''}</div></li>`;
    return `<ol class="tl">${list.map(li).join('')}</ol>${list.length > n ? `<button type="button" class="linkbtn" data-act="tlall">${icon('chevd')}Pokaż całą (${list.length})</button>` : ''}`;
  }
  function arow(day, pi, k, li, { label, href } = {}) {
    const t = li < 0 ? k.core : k.layers[li];
    if (!t) return '';
    const LKI = { ludzie: 'ludzie', detal: 'detal', przyroda: 'przyroda', mit: 'mit' };
    const lab = label || (li < 0 ? 'Posłuchajcie' : LK[t.kind] || t.kind);
    const title = li < 0 ? k.title : t.title || LK[t.kind];
    const h = heard(day.slug, k, li);
    return `<button type="button" class="arow${li >= 0 && t.kind === 'mit' ? ' mit' : ''}" data-act="play" data-pi="${pi}" data-key="${k.key}" data-li="${li}"><span class="ai">${icon(li < 0 ? 'play' : LKI[t.kind] || 'play')}</span><span class="at"><small>${esc(lab)}</small><b>${esc(title)}</b></span><span class="ar">${h ? icon("check") : ""}${dur(t.sec)}${li >= 0 ? icon("play") : ""}</span></button>${href ? '' : ''}`;
  }
  const LK = { ludzie: 'Ludzie', detal: 'Detal', przyroda: 'Przyroda', mit: 'Legenda' };

  function placeNow(day, pi) {
    // The place's main button: continue here, or the first kadr not heard yet.
    const p = day.places[pi], vis = visOf(day, pi).filter((k) => k.core), last = LS.get('last', null);
    if (!vis.length) return null;
    if (last && last.slug === day.slug && last.pi === pi) {
      const k = p.kadry.find((x) => x.key === last.key);
      if (k && !last.ended && (last.pos || 0) > 5) return { k, li: last.li, pos: last.pos, label: `Kontynuuj kadr ${k.n}`, sub: `${k.title} · od ${dur(last.pos)}` };
    }
    const k = vis.find((x) => !heard(day.slug, x)) || null;
    if (!k) return { k: vis[0], label: 'Posłuchajcie od początku', sub: `${cnt(vis.length, F.kadr)} odsłuchane` };
    const first = vis.indexOf(k) === 0;
    if (k.quiet) { const run = packRun(day, pi, k); return { k, run, label: `Przed wejściem: ${range(run).replace('kadru', 'kadr').replace('kadrów', 'kadry')}`, sub: `${dur(runSec(run))} · potem czytajcie w środku` }; }
    return { k, label: first ? `Zacznij od kadru ${k.n}` : `Dalej: kadr ${k.n}`, sub: `${k.title} · ${dur(k.core.sec)}` };
  }

  function viewPlace(day, pi) {
    const p = day.places[pi];
    document.title = p.name;
    setTop({ back: `#/${day.slug}`, backLabel: 'Dzień', title: p.short, slug: day.slug, over: !!p.hero });
    const m = placeMode(day.slug, pi), vis = visible(p, m), visSet = new Set(vis);
    const a = placeAudio(p, m);
    const stops = day.places.filter((x) => !x.noMap);
    const meta = [p.noMap ? 'Na początek dnia' : `Miejsce ${p.num} z ${stops.length}`, p.minutes && !p.noMap ? `zwiedzanie ok.${NB}${p.minutes}${NB}min` : '', `audio ${mins(a.core)}`].filter(Boolean).join(' · ');
    const pn = placeNow(day, pi);
    const acts = pn ? `<div class="acts"><button type="button" class="btn btn-lac" data-act="pnow">${icon("play")}<span><b>${esc(pn.label)}</b><small>${esc(pn.sub)}</small></span></button>${p.ll ? `<a class="btn btn-ghost btn-maps" href="${gmaps(p.ll, day.walk)}" target="_blank" rel="noopener noreferrer">${icon("nav")}Prowadź w Google Maps</a>` : ""}</div>` : "";
    const modes = !p.noMap && p.kadry.length > 1 ? `<section class="sec modes"><div class="seg" role="group" aria-label="Tryb dla tego miejsca">${MODES.map(([id, label]) => `<button type="button" data-act="pmode" data-m="${id}" aria-pressed="${m === id}">${label}</button>`).join('')}</div><p class="meta seg-sum">${modeSum(MODES.find((x) => x[0] === m)[1], a)}${m !== dayMode(day.slug) ? ' · inaczej niż tryb dnia' : ''}</p></section>` : '';
    // "Zanim wejdziecie": four one-line rows, the rest folds away.
    const pickRow = (re) => p.before.find((r) => re.test(r.k));
    const picks = [[/bilet/i, 'ticket', 'Bilet'], [/strój/i, 'shirt', 'Strój'], [/cisza/i, 'quiet', 'Cisza'], [/godzin/i, 'clock', 'Godziny']].map(([re, ic, lab]) => ({ r: pickRow(re), ic, lab })).filter((x) => x.r);
    // Days built before the short forms: the first rows stand in, shortened here.
    for (const r of p.before) { if (picks.length >= 3) break; if (!picks.some((x) => x.r === r)) picks.push({ r, ic: /wej|tras/i.test(r.k) ? 'door' : /czas/i.test(r.k) ? 'clock' : 'info', lab: r.k.split(' ')[0] }); }
    const hrsOf = p.hours || (() => { const r = pickRow(/godzin/i); const h = r ? [...r.v.matchAll(/(\d{1,2}):(\d{2})\s*[–-]\s*(\d{1,2}):(\d{2})/g)].map((m) => [+m[1], +m[2], +m[3], +m[4]]) : []; return h.length ? h : null; })();
    const sum = picks.map(({ r, ic, lab }) => `<div class="fact">${icon(ic)}<span class="fk">${esc(lab)}</span><span class="fv">${esc(r.short || shortOf(r.v))}</span>${lab === 'Godziny' ? openChip(hrsOf) : ''}</div>`).join('');
    const before = p.before.length || p.tip ? `<section class="sec band"><div class="sec-h"><h2>Zanim wejdziecie</h2></div><div class="facts">${sum}</div>
<details class="more"><summary>Wszystkie informacje${icon('chevd')}</summary><dl class="dl2">${p.before.map((r) => `<div><dt>${esc(r.k)}</dt><dd>${esc(r.v)}</dd></div>`).join('')}${p.tip ? `<div><dt>Wskazówka</dt><dd>${esc(p.tip)}</dd></div>` : ''}</dl></details></section>` : '';
    const plan = p.plan ? `<section class="sec"><div class="sec-h"><h2>Plan i trasa</h2><span class="meta">stuknijcie numer</span></div><div class="mapwrap planwrap" data-svg="plan">${p.plan.svg}<span class="north" aria-label="Północ u góry">N ↑</span></div><div class="zleg static"><span><i class="lg cur"></i>Następny</span><span><i class="lg"></i>Do odsłuchania</span><span><i class="lg done"></i>Odsłuchane</span><span><i class="lg gate"></i>Wejście</span></div>
<div class="mapbtns"><button type="button" class="btn btn-ghost" data-act="zoom" data-what="plan">${icon('expand')}Powiększ plan</button><button type="button" class="btn btn-ghost follow-btn" data-act="follow" aria-pressed="${followOn(day.slug)}">${icon('locate')}<span>${followOn(day.slug) ? 'Śledzenie włączone' : 'Śledź mnie'}</span></button></div>${p.plan.geo && !(p.plan.geo.rms != null && p.plan.geo.rms <= 20) ? '<p class="cap" style="margin-top:6px">Ten plan jest rysowany nie w skali: przy śledzeniu pokazujemy tylko odległość, bez kropki na planie.</p>' : ''}<p class="cap" style="margin-top:8px">${esc(firstSentence(p.plan.note))}</p></section>` : '';
    // Stops: rows in route order; the quiet pack goes before the first quiet kadr of a run.
    const done = doneMap();
    let rows = '', inRun = false;
    for (const k of vis) {
      if (k.quiet && k.core && !inRun) { const run = packRun(day, pi, k); if (run.length) rows += `<div class="pack" data-dup="pack-${run[0].key}">${icon('quiet')}<span class="at"><b>Przed wejściem: posłuchajcie ${range(run)}</b><span class="meta">${dur(runSec(run))} · potem w środku czytajcie z ekranu</span></span><button type="button" class="bigplay" data-act="pack" data-keys="${run.map((x) => x.key).join(',')}" aria-label="Posłuchajcie ${range(run)} ciągiem">${icon('play')}</button></div>`; inRun = true; }
      if (!k.quiet) inRun = false;
      rows += krow(day, pi, p, k, done);
    }
    const hidden = p.kadry.filter((k) => !visSet.has(k));
    const more = hidden.length ? `<button type="button" class="linkbtn" data-act="showhidden">${icon('chevd')}+${NB}${cnt(hidden.length, F.kadr)} w trybie pełnym</button><div class="rows" id="hiddenRows" hidden>${hidden.map((k) => krow(day, pi, p, k, done, true)).join('')}</div>` : '';
    const stopsSec = `<section class="sec"><div class="sec-h"><h2>${p.noMap ? 'Nagrania' : 'Przystanki'}</h2><span class="meta">${cnt(vis.length, F.kadr)}</span></div><div class="rows">${rows}</div>${more}</section>`;
    const glossary = p.glossary?.length ? `<section class="sec band"><div class="sec-h"><h2>Słowniczek</h2><span class="meta">${cnt(p.glossary.length, F.haslo)}</span></div>${glossaryHtml(p.glossary)}</section>` : '';
    const tlp = p.timeline.length ? `<section class="sec${p.noMap ? '' : ''}"><div class="sec-h"><h2>Oś czasu</h2></div>${timelineHtml(day, p.timeline, p.noMap ? 99 : 3)}</section>` : '';
    const bits = [p.spot ? `<div><span class="label">Najlepsze ujęcie</span><p>${esc(p.spot)}</p></div>` : '', p.trivia.length ? `<div><span class="label">Ciekawostki</span><ul class="trivia">${p.trivia.map((t) => `<li>${esc(t)}</li>`).join('')}</ul></div>` : '', p.then ? `<figure class="fig"><img src="${esc(p.then.src)}" alt="Dawne zdjęcie: ${esc(p.name)}" loading="lazy"><figcaption>Dawniej. ${esc(p.then.caption)}</figcaption></figure>` : '', p.planImg ? `<figure class="fig"><img src="${esc(p.planImg.src)}" alt="Plan: ${esc(p.name)}" loading="lazy"><figcaption>${esc(p.planImg.caption)}</figcaption></figure>` : ''].filter(Boolean);
    const credits = [p.hero?.credit ? `Zdjęcie na górze: ${p.hero.credit}` : '', ...p.kadry.flatMap((k) => [k.img ? `${k.n}. ${k.title}: ${k.img.credit}` : '', ...(k.imgs || []).map((x) => `${k.n}. ${k.title} (2): ${x.credit}`)]), p.then?.credit ? `Dawne zdjęcie: ${p.then.credit}` : ''].filter(Boolean);
    const moreSec = !p.noMap && (bits.length || credits.length) ? `<section class="sec">${bits.length ? `<details class="more"><summary>Więcej o miejscu${icon('chevd')}</summary><div style="display:grid;gap:18px;padding-bottom:12px">${bits.join('')}</div></details>` : ''}${credits.length ? `<details class="more"><summary>Zdjęcia: autorzy i licencje${icon('chevd')}</summary><ul class="credits">${credits.map((c) => `<li>${esc(c)}</li>`).join('')}</ul></details>` : ''}</section>` : '';
    const nxi = day.places.findIndex((x, j) => j > pi && !x.noMap);
    const nx = nxi >= 0 ? day.places[nxi] : null;
    const nextSec = nx ? `<section class="sec"><a class="nextp" href="#/${day.slug}/${nxi}">${nx.hero ? `<img src="${esc(nx.hero.src)}" alt="" loading="lazy">` : ''}<span class="rt"><small>Dalej</small><b>${esc(nx.num)}. ${esc(nx.name)}</b>${p.ll && nx.ll ? `<span>${legTxt(p.ll, nx.ll, day.walk)}</span>` : ''}</span>${icon('chev')}</a>${nx.ll ? `<div class="nextp-acts"><a class="btn btn-ghost" href="${gmaps(nx.ll, day.walk)}" target="_blank" rel="noopener noreferrer">${icon('nav')}Prowadź do: ${esc(nx.short)}</a></div>` : ''}</section>` : `<section class="sec"><a class="btn btn-ghost btn-full" href="#/${day.slug}">${icon('back')}Wróć do dnia</a></section>`;
    const head = p.hero ? hero({ img: p.hero.src, credit: p.hero.credit, title: p.name, meta, cls: 'place' }) : `<div class="sec" style="padding-bottom:0"><h1 style="font-size:36px">${esc(p.name)}</h1><p class="meta" style="margin-top:8px">${meta}</p></div>`;
    app.innerHTML = `${head}${acts}${p.noMap || !p.ll ? "" : `<div class="navwrap" data-nav>${navHtml(day)}</div>`}${modes}${before}${plan}${stopsSec}${glossary}${tlp}${moreSec}${nextSec}`;
    markPins(day, pi);
  }
  function krow(day, pi, p, k, done, off = false) {
    const th = (k.img?.src && k.img.src === p.hero?.src ? k.imgs?.[0]?.src : null) || thumbOf(k);
    const h = done[tid(day.slug, k.key, -1)];
    const ls = layerSec(k);
    const meta = [k.core ? dur(k.core.sec) : 'bez nagrania', k.layers.length ? `+${NB}${cnt(k.layers.length, F.dodatek)}` : ''].filter(Boolean).join(' · ');
    const chips = [k.quiet ? `<span class="chip quiet" style="min-height:28px;padding:2px 8px">${icon('quiet')}Cicho</span>` : '', k.tier === 3 ? '<span class="chip" style="min-height:28px;padding:2px 8px">Dodatkowy</span>' : ''].join('');
    return `<a class="row krow${off ? ' off' : ''}" href="${kUrl(day.slug, pi, p, k)}" data-key="${k.key}">${th ? `<img class="th" src="${esc(th)}" alt="" loading="lazy">` : `<span class="thn">${k.n}</span>`}<span class="rt"><b>${k.n}. ${esc(k.title)}</b><span class="meta">${meta}${ls ? '' : ''}</span>${chips ? `<span class="chips" style="gap:6px;margin-top:4px">${chips}</span>` : ''}</span><span class="rs">${h ? `<span class="done">${icon('check')}</span>` : icon('chev')}</span></a>`;
  }
  // Same rule as build.mjs shortOf: up to the first clause, at most ~46 characters.
  const shortOf = (v) => { let s = String(v).split(/;|\(|:\s|,\s|(?<!\b(?:ok|Ok|ul|godz|tzw|np|m|min|św))\.(?:\s|$)/)[0].trim(); if (s.length > 48) { s = s.slice(0, 46); s = s.slice(0, s.lastIndexOf(' ')) + '…'; } return s; };
  const firstSentence = (t) => String(t || '').split(/(?<=[.!?])\s+(?=[A-ZĄĆĘŁŃÓŚŹŻ])/)[0].replace(/\s*\([^)]*\.(?:jpg|png|json)[^)]*\)/g, '').replace(/\S+\.(?:jpg|png|json)\b/g, '').trim();
  const glossaryHtml = (g) => `<dl class="gl">${g.map((x) => `<div><dt>${esc(x.t)}${x.l ? ` <i>(po laotańsku ${esc(x.l)})</i>` : ''}</dt><dd>${esc(x.d)}</dd></div>`).join('')}</dl>`;

  // Text of a recording: sentences with a source are tappable (receipt), glossary words open a definition.
  function glossMatcher(day) {
    const terms = day.places.flatMap((p) => p.glossary || []);
    if (!terms.length) return null;
    const form = new Map();
    terms.forEach((t, i) => (t.forms || [t.t]).forEach((f) => form.set(f, i)));
    const re = new RegExp(`(?<![\\p{L}])(${[...form.keys()].sort((a, b) => b.length - a.length).map((f) => f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\p{L}])`, 'gu');
    return { re, form, terms };
  }
  function richText(htmlEsc, gm, used) {
    if (!gm) return htmlEsc;
    return htmlEsc.replace(gm.re, (m) => { const i = gm.form.get(m); if (i == null || used.has(i)) return m; used.add(i); return `<span class="gt" role="button" tabindex="0" data-g="${i}">${m}</span>`; });
  }
  function textHtml(day, pi, t, gm, used) {
    const p = day.places[pi];
    if (t.segs) {
      let h = '';
      for (const s of t.segs) {
        if (typeof s === 'string') h += richText(esc(s), gm, used).replace(/\n\s*\n/g, '</p><p>').replace(/\n/g, '<br>');
        else {
          const types = s[1].map((id) => p.facts?.[id]?.y);
          const cls = types.includes('legenda') ? ' leg' : types.includes('hipoteza') ? ' hyp' : '';
          h += `<span class="cl${cls}" role="button" tabindex="0" data-pi="${pi}" data-f="${s[1].join(',')}">${richText(esc(s[0]), gm, used)}</span>`;
        }
      }
      return `<p>${h}</p>`;
    }
    return esc(t.text || '').split(/\n\s*\n/).map((x) => `<p>${richText(x, gm, used).replace(/\n/g, '<br>')}</p>`).join('');
  }
  function kadrText(day, pi, k) {
    const gm = glossMatcher(day), used = new Set();
    let h = k.core?.text ? textHtml(day, pi, k.core, gm, used) : '';
    for (const l of k.layers) if (l.text) h += `<h4>${icon(l.kind in LK ? l.kind : 'text')}${esc(LK[l.kind] || l.kind)}: ${esc(l.title)}</h4>${textHtml(day, pi, l, gm, used)}`;
    return h;
  }
  const claimCount = (k) => [k.core, ...k.layers].reduce((a, t) => a + (t?.segs || []).filter((s) => Array.isArray(s)).length, 0);

  function viewKadr(day, pi, n) {
    const p = day.places[pi], k = p.kadry[n - 1];
    document.title = `${k.n}. ${k.title}`;
    const vis = visOf(day, pi), inVis = vis.includes(k), list = inVis ? vis : p.kadry, i = list.indexOf(k);
    setTop({ back: `#/${day.slug}/${pi}`, backLabel: p.short, title: `Kadr ${k.n} z ${p.kadry.length}`, slug: day.slug });
    const pics = [k.img, ...(k.imgs || [])].filter(Boolean);
    let media;
    if (pics.length) {
      media = `<div class="gal" id="gal">${pics.map((x, j) => `<figure><img src="${esc(x.src)}" alt="${esc(k.title)}${j ? ' (zdjęcie ' + (j + 1) + ')' : ''}" ${j ? 'loading="lazy"' : ''}></figure>`).join('')}</div>
<div class="galbar">${pics.length > 1 ? `<span class="dots" id="dots">${pics.map((_, j) => `<i${j ? '' : ' class="on"'}></i>`).join('')}</span>` : '<span></span>'}<button type="button" class="cred-t" data-act="kcred">${icon('info')}Autor zdjęcia</button></div><p class="cred-x" id="kcred" hidden>${pics.map((x) => esc(x.credit)).join(' · ')}</p>`;
    } else {
      // No photo of its own (interior where photos are banned): a plain banner, the plan is one tap away ("Na planie").
      media = `<div class="nophoto2">${icon(k.interior ? 'quiet' : 'info')}<p><b>${k.interior ? 'Wnętrze: zakaz zdjęć' : 'Bez zdjęcia'}</b><span>Gdzie stanąć i co widać, niżej.</span></p></div>`;
    }
    const onPlan = p.plan && new RegExp(`data-k="${p.kadry.indexOf(k)}"`).test(p.plan.svg);
    const chips = [k.core ? `<span class="chip info">Audio ${dur(k.core.sec)}${k.layers.length ? ` · +${NB}${cnt(k.layers.length, F.dodatek)}` : ''}</span>` : '', onPlan ? `<button type="button" class="chip act" data-act="kplan" data-k="${p.kadry.indexOf(k)}">${icon('pin')}Na planie</button>` : '', k.core?.text ? `<button type="button" class="chip act" data-act="ktext">${icon('text')}Tekst</button>` : '', k.quiet ? `<span class="chip quiet">${icon('quiet')}Cicho w środku</span>` : '', k.tier === 3 ? '<span class="chip">Dodatkowy</span>' : '', !inVis ? '<span class="chip">Poza wybranym trybem</span>' : ''].filter(Boolean).join('');
    const h = heard(day.slug, k);
    let playBlock = '';
    if (k.core) {
      // One main action and at most one second one. Quiet kadr: "Czytaj w środku" leads; the listening before you go
      // in is the pack (same range as everywhere), or a done mark with a small "Powtórz".
      if (k.quiet) {
        const run = packRun(day, pi, k), inRun = run.includes(k), h = heard(day.slug, k);
        const sec = h
          ? `<p class="kstatus">${icon('check')}<span>Odsłuchane przed wejściem</span><button type="button" class="linkbtn inl" data-act="play" data-pi="${pi}" data-key="${k.key}" data-li="-1">Powtórz · ${dur(k.core.sec)}</button></p>`
          : inRun && run.length > 1
            ? `<button type="button" class="playbig sec2" data-act="pack" data-keys="${run.map((x) => x.key).join(',')}" data-dup="pack-${run[0].key}"><span class="pi">${icon('play')}</span><span class="pt">Posłuchajcie przed wejściem<small>Kadry ${run[0].n}–${run[run.length - 1].n} · ${dur(runSec(run))}</small></span></button>`
            : `<button type="button" class="playbig sec2" data-act="play" data-pi="${pi}" data-key="${k.key}" data-li="-1" data-dup="k-${k.key}"><span class="pi">${icon('play')}</span><span class="pt">Posłuchajcie przed wejściem<small>${dur(k.core.sec)}</small></span><span class="pfill"></span></button>`;
        playBlock = `<div class="kblock"><a class="readbtn" data-dup="read" href="${kUrl(day.slug, pi, p, k)}/czytaj">${icon('book')}Czytaj w środku</a>${sec}</div>`;
      } else if (heard(day.slug, k)) {
        // Heard: a quiet mark with "Powtórz", so the next step (the card) is the only bright button.
        playBlock = `<div class="kblock"><p class="kstatus" data-dup="k-${k.key}-done">${icon('check')}<span>Odsłuchane</span><button type="button" class="linkbtn inl" data-act="play" data-pi="${pi}" data-key="${k.key}" data-li="-1">Powtórz · ${dur(k.core.sec)}</button></p></div>`;
      } else {
        playBlock = `<div class="kblock"><button type="button" class="playbig" data-act="play" data-pi="${pi}" data-key="${k.key}" data-li="-1" data-dup="k-${k.key}"><span class="pi">${icon('play')}</span><span class="pt">Posłuchajcie<small>${dur(k.core.sec)}${heard(day.slug, k) ? ' · odsłuchane' : ''}</small></span><span class="pfill"></span></button></div>`;
      }
    }
    const lays = k.layers.length ? `<div class="kblock"><span class="label">Dodatki, jeśli macie czas</span>${k.layers.map((_, li) => arow(day, pi, k, li)).join('')}</div>` : '';
    const fdone = LS.get('find', {});
    const find = k.find.length ? `<div class="kblock"><span class="label">Wypatrzcie</span><ul class="find">${k.find.map((f, j) => `<li><label><input type="checkbox" data-act="find" data-id="${day.slug}/${k.key}/${j}"${fdone[`${day.slug}/${k.key}/${j}`] ? ' checked' : ''}><span>${esc(f)}</span></label></li>`).join('')}</ul></div>` : '';
    const txt = kadrText(day, pi, k);
    const cc = claimCount(k);
    const text = txt ? `<div class="kblock"><span class="label">Tekst nagrania${cc ? ' · stuknijcie podkreślone zdanie, żeby zobaczyć źródło' : ''}</span><div class="txt${k.quiet ? '' : ' clamp'}" id="ktxt">${txt}</div>${k.quiet ? '' : `<button type="button" class="linkbtn" data-act="more">${icon('chevd')}Czytaj całość</button>`}</div>` : '';
    const walk = k.next ? `<div class="walk">${icon('walk')}<p><b>Idźcie dalej${k.dist ? ` · ok.${NB}${k.dist}${NB}m` : ''}</b>${esc(k.next.replace(/\s*\(ok\.\s*\d+\s*m\b[^)]*\)/, ''))}</p></div>` : '';
    const rc = k.rcpt || [];
    const srcItems = rc.length ? rc.map((id) => { const f = p.facts?.[id]; return f ? `<li><button type="button" class="linkbtn" style="min-height:0;text-align:left;font-weight:600;color:var(--fg)" data-act="fact" data-pi="${pi}" data-f="${id}">${esc(f.c)}</button><span class="fq">${esc(f.n || '')}</span></li>` : ''; }).join('') : (k.src || []).map((s) => `<li><a href="${esc(s.u)}" target="_blank" rel="noopener noreferrer">${esc(s.t)}</a></li>`).join('') + (k.memory?.length ? `<li>Z wiedzy ogólnej, bez sprawdzenia u źródła: ${k.memory.map(esc).join('; ')}</li>` : '');
    const srcSum = cc ? `Skąd to wiemy: ${cnt(cc, F.zdanie)} ze źródłem` : rc.length ? `Skąd to wiemy: ${cnt(rc.length, F.fakt)} ze źródłami` : `Źródła (${(k.src || []).length})`;
    const fb = LS.get('fb', {})[day.slug + '/' + k.key];
    const foot = `<div class="kfoot">${srcItems ? `<details class="more"><summary>${srcSum}${icon('chevd')}</summary><ul class="srcs">${srcItems}</ul></details>` : ''}<div class="fb"><span>Wasze zdanie:</span><button type="button" data-act="fb" data-v="ok" data-key="${k.key}" aria-pressed="${fb?.v === 'ok'}">Znaleźliśmy</button><button type="button" data-act="fb" data-v="bad" data-key="${k.key}" aria-pressed="${fb?.v === 'bad'}">Nudne albo błąd</button></div></div>`;
    const prev = list[i - 1], next = list[i + 1];
    const nav = `<div class="knav">${prev ? `<a href="${kUrl(day.slug, pi, p, prev)}" rel="prev">${icon('back')}<span>${prev.n}. ${esc(prev.title)}</span></a>` : `<a href="#/${day.slug}/${pi}">${icon('back')}<span>${esc(p.short)}</span></a>`}${next ? `<a class="nx" href="${kUrl(day.slug, pi, p, next)}" rel="next"><span>${next.n}. ${esc(next.title)}</span>${icon('chev')}</a>` : `<a class="nx" href="#/${day.slug}/${pi}"><span>Koniec: ${esc(p.short)}</span>${icon('chev')}</a>`}</div>`;
    app.innerHTML = `<article class="kadr${k.quiet ? ' quiet' : ''}" data-key="${k.key}">${media}<div class="kh"><span class="kn">${esc(p.short)} · ${kadrX(day, pi, k)}</span><h2>${esc(k.title)}</h2><div class="chips">${chips}</div></div>
${k.look ? `<div class="look"><span class="label">Gdzie stanąć</span><p>${esc(k.look)}</p></div>` : ''}${playBlock}${lays}${find}${text}${walk}${foot}${nav}</article>`;
    const gal = $('#gal');
    if (gal && pics.length > 1) gal.addEventListener('scroll', () => { const j = Math.round(gal.scrollLeft / gal.clientWidth); $$('#dots i').forEach((d, x) => d.classList.toggle('on', x === j)); }, { passive: true });
  }
  // Plan crop around the stop (for interiors without photos).
  function planCut(p, k) {
    if (!p.plan) return '';
    const m = p.plan.svg.match(new RegExp(`data-k="${p.kadry.indexOf(k)}"><circle cx="(-?\\d+)" cy="(-?\\d+)"`));
    if (!m) return '';
    const cx = +m[1], cy = +m[2], w = 160, h = 100;
    return p.plan.svg.replace(/viewBox="[^"]*"/, `viewBox="${cx - w / 2} ${cy - h / 2} ${w} ${h}" preserveAspectRatio="xMidYMid slice" data-cut="${p.kadry.indexOf(k)}"`).replace('class="plan"', 'class="plan cut"');
  }

  let wakeLock = null, themeBefore = null;
  async function lockScreen() {
    try { wakeLock = await navigator.wakeLock?.request('screen'); } catch (e) { wakeLock = null; }
    const el = $('#wl'); if (el) el.textContent = wakeLock ? 'Ekran nie zgaśnie, dopóki czytacie.' : 'Ten telefon nie pozwala zablokować wygaszania: stuknijcie ekran, gdy przygaśnie.';
    app.dataset.wl = wakeLock ? 'on' : 'off';
  }
  function unlockScreen() { try { wakeLock && wakeLock.release(); } catch (e) { /* ignore */ } wakeLock = null; }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && view.read) lockScreen(); });
  function viewRead(day, pi, n) {
    const p = day.places[pi], k = p.kadry[n - 1];
    document.title = 'Cicho: ' + k.title;
    setTop({ hide: true });
    document.body.classList.add('reading');
    if (LS.get('theme', 'auto') === 'auto') { themeBefore = 'auto'; document.documentElement.dataset.theme = 'dark'; }
    const vis = visOf(day, pi), list = vis.includes(k) ? vis : p.kadry, i = list.indexOf(k);
    const prev = list[i - 1], next = list[i + 1];
    const to = (x) => kUrl(day.slug, pi, p, x) + (x.quiet ? '/czytaj' : '');
    const srcOn = LS.get('rdsrc', false), cc = claimCount(k);
    const nm = (x) => `${x.n}. ${esc(x.title)}`;
    app.innerHTML = `<div class="reader${srcOn ? ' src' : ''}"><div class="rd-top">${icon('quiet')}<b>Cicho · ${esc(k.title)} · ${i + 1} z ${list.length}</b><a href="${kUrl(day.slug, pi, p, k)}" aria-label="Zamknij tryb czytania">${icon('close')}</a></div>
<div class="rd-body"><h2>${k.n}. ${esc(k.title)}</h2>${k.look ? `<div class="look"><span class="label">Gdzie stanąć</span><p>${esc(k.look)}</p></div>` : ''}${cc ? `<button type="button" class="rd-src" data-act="rdsrc" aria-pressed="${srcOn}">${icon('source')}${srcOn ? 'Ukryj źródła zdań' : 'Pokaż źródła zdań'}</button>` : ''}<div class="txt">${kadrText(day, pi, k)}</div><p class="rd-wl" id="wl"></p></div>
<nav class="rd-nav" aria-label="Kadry">${prev ? `<a href="${to(prev)}">${icon('back')}<span><small>Poprzedni</small>${nm(prev)}</span></a>` : `<a href="#/${day.slug}/${pi}">${icon('back')}<span><small>Wróć</small>${esc(p.short)}</span></a>`}${next ? `<a class="nx" href="${to(next)}"><span><small>${next.quiet ? 'Następny' : 'Po wyjściu'}</small>${nm(next)}</span>${icon('chev')}</a>` : `<a class="nx" href="#/${day.slug}/${pi}"><span><small>Koniec</small>${esc(p.short)}</span>${icon('chev')}</a>`}</nav></div>`;
    lockScreen();
  }

  // ---------- router ----------
  let view = { slug: null, pi: null, kn: null, read: false };
  async function route() {
    const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
    const [slug, pis, kns, mode] = parts;
    const was = view;
    view = { slug: slug || null, pi: pis != null ? +pis : null, kn: kns != null ? +kns : null, read: mode === 'czytaj' };
    if (was.read && !view.read) { unlockScreen(); document.body.classList.remove('reading'); if (themeBefore) { delete document.documentElement.dataset.theme; themeBefore = null; } }
    closeSheet();
    if (was.slug !== view.slug || was.pi !== view.pi || was.kn !== view.kn) cardOpen = false;
    try {
      if (!slug) await viewHome();
      else {
        const day = await loadDay(slug);
        if (view.slug !== slug) return;
        const p = view.pi != null ? day.places[view.pi] : null;
        if (p && view.kn != null && p.kadry[view.kn - 1]) { if (view.read) viewRead(day, view.pi, view.kn); else viewKadr(day, view.pi, view.kn); }
        else if (p) viewPlace(day, view.pi);
        else viewDay(day);
      }
    } catch (e) {
      setTop({ back: '#/', backLabel: 'Dni' });
      app.innerHTML = `<div class="sec"><h2>Nie mogę otworzyć tego dnia</h2><p style="margin-top:10px">Nie jest pobrany na telefon, a nie ma internetu. Wróćcie do sieci i stuknijcie „Pobierz”.</p></div>`;
      console.error(e); window.__err = String(e && e.stack || e);
    }
    window.scrollTo(0, 0);
    app.focus({ preventScroll: true });
    requestAnimationFrame(() => { fitAll(); syncUI(); const fd = curDay(); if (fd && followOn(fd.slug)) startWatch(); else stopWatch(); geoSoon(); });
  }
  window.addEventListener('hashchange', route);

  // ---------- SVG maps and plans: fixed on-screen sizes, labels that do not collide ----------
  function fitSvg(svg, z = 1) {
    if (!svg || !svg.viewBox?.baseVal) return;
    const vb = svg.viewBox.baseVal, r = svg.getBoundingClientRect();
    if (!r.width) return;
    const slice = svg.getAttribute('preserveAspectRatio')?.includes('slice');
    const s = (slice ? Math.max(r.width / vb.width, r.height / vb.height) : Math.min(r.width / vb.width, r.height ? r.height / vb.height : Infinity)) * z;
    const u = 1 / s;
    const obst = [];
    $$('.pin', svg).forEach((a) => {
      const cs = $$('circle', a), dot = cs[cs.length - 1], hit = cs.length > 1 ? cs[0] : null, t = $('text', a);
      dot.setAttribute('r', (14 * u).toFixed(2)); if (hit) hit.setAttribute('r', (22 * u).toFixed(2));
      if (t) { t.setAttribute('y', dot.getAttribute('cy')); t.setAttribute('dy', '.35em'); t.style.fontSize = (15 * u) + 'px'; }
      const cx = +dot.getAttribute('cx'), cy = +dot.getAttribute('cy');
      obst.push({ x: cx - 15 * u, y: cy - 15 * u, w: 30 * u, h: 30 * u });
    });
    const placed = [];
    const box = (t) => { const r0 = t.getBBox(); const m = 2 * u; return { x: r0.x - m, y: r0.y - m, w: r0.width + 2 * m, h: r0.height + 2 * m }; };
    const hits = (b) => obst.concat(placed).some((o) => b.x < o.x + o.w && b.x + b.w > o.x && b.y < o.y + o.h && b.y + b.h > o.y);
    // Visible area in SVG units (the zoom view may show more than the viewBox) and the zoom transform of the map group:
    // a label counts as inside only when it is on screen after the transform.
    const zgT = /translate\(([-\d.e]+) ([-\d.e]+)\) scale\(([-\d.e]+)\)/.exec($('.zg', svg)?.getAttribute('transform') || '');
    const T = zgT ? [+zgT[1], +zgT[2], +zgT[3]] : [0, 0, 1];
    const s0 = slice ? Math.max(r.width / vb.width, r.height / vb.height) : Math.min(r.width / vb.width, r.height ? r.height / vb.height : Infinity);
    const visW = r.width / s0, visH = (r.height || vb.height * s0) / s0, vx = vb.x + vb.width / 2 - visW / 2, vy = vb.y + vb.height / 2 - visH / 2;
    const inside = (b) => { const x = b.x * T[2] + T[0], y = b.y * T[2] + T[1], w = b.w * T[2], h = b.h * T[2]; return x >= vx && y >= vy && x + w <= vx + visW && y + h <= vy + visH; };
    // Labels tied to a point (place names, entrance): try sides until one is free.
    $$('text[data-cx]', svg).forEach((t) => {
      t.classList.remove('hid');
      t.style.fontSize = (14 * u) + 'px'; t.style.strokeWidth = (4 * u) + 'px';
      const cx = +t.dataset.cx, cy = +t.dataset.cy, pref = t.dataset.side || 'r';
      const sides = [pref, 'r', 'l', 'b', 't'].filter((v, i, a) => a.indexOf(v) === i);
      let ok = false;
      for (const sd of sides) {
        const [x, y, an] = { r: [cx + 20 * u, cy, 'start'], l: [cx - 20 * u, cy, 'end'], t: [cx, cy - 24 * u, 'middle'], b: [cx, cy + 26 * u, 'middle'] }[sd];
        t.setAttribute('x', x.toFixed(1)); t.setAttribute('y', y.toFixed(1)); t.setAttribute('text-anchor', an); t.setAttribute('dy', '.35em');
        const b = box(t);
        if (!hits(b) && inside(b)) { placed.push(b); ok = true; break; }
      }
      if (!ok && t.classList.contains('endl')) { t.classList.add('hid'); return; }
      if (!ok) { t.setAttribute('x', (cx + 20 * u).toFixed(1)); t.setAttribute('y', cy.toFixed(1)); t.setAttribute('text-anchor', 'start'); placed.push(box(t)); }
    });
    // Free labels: bigger first; a label that would cover a pin or another label waits for the zoom.
    const free = $$('text.pl:not([data-cx]), text.lbl:not([data-cx]):not(.n)', svg).sort((a, b) => (b.classList.contains('m') ? 1 : 0) - (a.classList.contains('m') ? 1 : 0));
    free.forEach((t) => {
      t.classList.remove('hid');
      t.style.fontSize = ((t.classList.contains('m') ? 14 : 13) * u) + 'px'; t.style.strokeWidth = (3.5 * u) + 'px';
      if (t.closest('.pin')) return;
      if (t.dataset.y0 == null) { t.dataset.x0 = t.getAttribute('x'); t.dataset.y0 = t.getAttribute('y'); }
      const x0 = +t.dataset.x0, y0 = +t.dataset.y0, lh = 16 * u;
      // Nudge up or down by a line (then sideways) before giving up.
      for (const [dx, dy] of [[0, 0], [0, lh], [0, -lh], [0, 2 * lh], [0, -2 * lh], [-40 * u, 0], [40 * u, 0]]) {
        t.setAttribute('x', (x0 + dx).toFixed(1)); t.setAttribute('y', (y0 + dy).toFixed(1));
        const b = box(t);
        if (!hits(b) && inside(b)) { placed.push(b); return; }
      }
      t.setAttribute('x', x0); t.setAttribute('y', y0);
      t.classList.add('hid');
    });
    const attr = $('.attr', svg); if (attr) attr.style.fontSize = (13 * u) + 'px';
  }
  const fitAll = () => $$('main svg.ov, main svg.plan').forEach((s) => fitSvg(s));
  let rsz = 0;
  window.addEventListener('resize', () => { clearTimeout(rsz); rsz = setTimeout(fitAll, 150); });
  function markPinsIn(root, day, pi) {
    const p = day.places[pi], vis = new Set(visOf(day, pi)), s = nowState(day);
    $$('.plan .pin[data-k]', root).forEach((a) => {
      const k = p.kadry[+a.dataset.k];
      if (!k) return;
      a.classList.toggle('off', !vis.has(k));
      a.classList.toggle('done', heard(day.slug, k));
      a.classList.toggle('cur', !!s && s.k === k && s.pi === pi);
    });
  }
  const markPins = (day, pi) => markPinsIn($('main'), day, pi);
  // Day map: a place is "done" when its kadry in the current mode are heard, "cur" when the Now card points there.
  function markMap(day) {
    const s = nowState(day);
    $$('main .ov .pin[data-pi]').forEach((a) => {
      const pi = +a.dataset.pi, vis = visOf(day, pi).filter((k) => k.core);
      a.classList.toggle('done', vis.length > 0 && vis.every((k) => heard(day.slug, k)));
      a.classList.toggle('cur', !!s && s.pi === pi && s.st !== 'end');
    });
  }

  // Full-screen zoom for the day map and the plans: pinch, drag, double tap, and buttons + / − / Wyśrodkuj for one
  // hand. Opens framed on the stops (not the whole site), with a colour legend and a strip of stops: tapping a stop
  // or a pin centres it and names it, "Otwórz" goes there.
  let Z = null;
  function openZoom(svgEl, title, { day, pi = null, focus = null } = {}) {
    const z = $('#zoom');
    const isPlan = svgEl.classList.contains('plan');
    const p = isPlan && day ? day.places[pi] : null;
    const stops = isPlan ? (p ? p.kadry.map((k, i) => ({ i, n: k.n, t: k.title, href: kUrl(day.slug, pi, p, k) })) : []) : (day ? day.places.map((x, i) => ({ i, n: x.num, t: x.short, href: `#/${day.slug}/${i}`, skip: x.noMap })).filter((x) => !x.skip) : []);
    const legend = isPlan ? `<span><i class="lg cur"></i>Następny</span><span><i class="lg"></i>Do odsłuchania</span><span><i class="lg done"></i>Odsłuchane</span><span><i class="lg gate"></i>Wejście</span><span><i class="lg route"></i>Trasa</span>` : `<span><i class="lg cur"></i>Teraz</span><span><i class="lg"></i>Miejsca dnia</span><span><i class="lg done"></i>Odsłuchane</span>`;
    z.innerHTML = `<div class="zbar"><b>${esc(title)}</b><button type="button" data-act="zclose" aria-label="Zamknij">${icon('close')}</button></div>
<div class="zarea" id="zarea"><span class="north" aria-label="Północ u góry">N ↑</span><div class="zctl"><button type="button" data-act="zin" aria-label="Powiększ">+</button><button type="button" data-act="zout" aria-label="Pomniejsz">−</button><button type="button" data-act="zfit" aria-label="Wyśrodkuj">${icon('locate')}</button></div></div>
<div class="zfoot"><p class="zsel" id="zsel">Stuknijcie numer na planie albo poniżej.</p><div class="zstops">${stops.map((s) => `<button type="button" class="zstop" data-act="zstop" data-i="${s.i}"><b>${esc(s.n)}</b><span>${esc(s.t)}</span></button>`).join('')}</div><div class="zleg">${legend}</div></div>`;
    const svg = svgEl.cloneNode(true);
    svg.removeAttribute('preserveAspectRatio');
    $('#zarea').prepend(svg);
    z.hidden = false;
    document.body.style.overflow = 'hidden';
    const g = $('.zg', svg) || svg;
    const vb = svg.viewBox.baseVal;
    const st = { k: 1, tx: 0, ty: 0 };
    const pinPt = (i) => { const a = $(isPlan ? `.pin[data-k="${i}"]` : `.pin[data-pi="${i}"]`, svg); if (!a) return null; const c = $$('circle', a).pop(); return { a, x: +c.getAttribute('cx'), y: +c.getAttribute('cy') }; };
    const visSize = () => { const r = svg.getBoundingClientRect(); const s = Math.min(r.width / vb.width, r.height / vb.height); return { w: r.width / s, h: r.height / s }; };
    const cx0 = vb.x + vb.width / 2, cy0 = vb.y + vb.height / 2;
    const apply = () => { g.setAttribute('transform', `translate(${st.tx} ${st.ty}) scale(${st.k})`); svg.dataset.z = st.k; geoSoon(); clearTimeout(st.t); st.t = setTimeout(() => fitSvg(svg, st.k), 60); };
    const center = (x, y, k) => { st.k = Math.max(1, Math.min(6, k)); st.tx = cx0 - x * st.k; st.ty = cy0 - y * st.k; if (st.k === 1 && x === cx0 && y === cy0) { st.tx = 0; st.ty = 0; } apply(); };
    // Frame: all pins with a margin, so a cluster of stops (palace rooms 3–7) opens large enough to tap.
    const fit = () => {
      const pts = $$('.pin', svg).map((a) => $$('circle', a).pop()).map((c) => [+c.getAttribute('cx'), +c.getAttribute('cy')]);
      if (!pts.length) { center(cx0, cy0, 1); return; }
      const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]), m = 50 / (svg.getBoundingClientRect().width / vb.width);
      const bw = Math.max(...xs) - Math.min(...xs) + 2 * m, bh = Math.max(...ys) - Math.min(...ys) + 2 * m, vs = visSize();
      center((Math.max(...xs) + Math.min(...xs)) / 2, (Math.max(...ys) + Math.min(...ys)) / 2, Math.min(vs.w / bw, vs.h / bh, 3));
    };
    const select = (i) => {
      const s = stops.find((x) => x.i === i), q = pinPt(i);
      $$('.zstop', z).forEach((b) => b.classList.toggle('on', +b.dataset.i === i));
      $$('.pin.sel', svg).forEach((a) => a.classList.remove('sel'));
      if (q) { q.a.classList.add('sel'); center(q.x, q.y, Math.max(st.k, 2.5)); }
      if (s) $('#zsel').innerHTML = `<b>${esc(s.n)}. ${esc(s.t)}</b><a class="btn btn-lac" href="${s.href}" data-act="zclose">Otwórz</a>`;
    };
    Z = { svg, st, apply, center, fit, select, toSvg: (x, y) => { const m = svg.getScreenCTM(); return { x: (x - m.e) / m.a, y: (y - m.f) / m.d }; } };
    const zoomAt = (nk, cx, cy) => { nk = Math.max(1, Math.min(6, nk)); const q = Z.toSvg(cx, cy); const gx = (q.x - st.tx) / st.k, gy = (q.y - st.ty) / st.k; st.k = nk; st.tx = q.x - gx * st.k; st.ty = q.y - gy * st.k; apply(); };
    Z.zoomAt = zoomAt;
    const pts = new Map(); let start = null, moved = false, lastTap = 0;
    const area = $('#zarea');
    const snap = () => ({ k: st.k, tx: st.tx, ty: st.ty, pts: new Map([...pts].map(([i, v]) => [i, { ...v }])) });
    area.onpointerdown = (e) => { if (e.target.closest('button,.north')) return; area.setPointerCapture(e.pointerId); pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); moved = false; start = snap(); };
    area.onpointermove = (e) => {
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const m = svg.getScreenCTM(); const a = [...pts.values()], b = [...start.pts.values()];
      if (a.length === 1 && b.length >= 1) { const dx = (a[0].x - b[0].x) / m.a, dy = (a[0].y - b[0].y) / m.d; if (Math.abs(dx * m.a) + Math.abs(dy * m.d) > 8) moved = true; st.tx = start.tx + dx; st.ty = start.ty + dy; apply(); }
      else if (a.length >= 2 && b.length >= 2) { moved = true; const d0 = Math.hypot(b[0].x - b[1].x, b[0].y - b[1].y), d1 = Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y); st.k = start.k; st.tx = start.tx; st.ty = start.ty; zoomAt(start.k * d1 / d0, (a[0].x + a[1].x) / 2, (a[0].y + a[1].y) / 2); }
    };
    area.onpointerup = area.onpointercancel = (e) => {
      if (!pts.has(e.pointerId)) return;
      pts.delete(e.pointerId);
      start = snap();
      if (!moved && e.type === 'pointerup' && !e.target.closest('.pin')) { const t = Date.now(); if (t - lastTap < 320) zoomAt(st.k > 2.5 ? 1 : st.k * 2, e.clientX, e.clientY); lastTap = t; }
    };
    area.addEventListener('click', (e) => { if (moved) { e.preventDefault(); e.stopPropagation(); } }, true);
    $$('.zstop', z).forEach((b) => { const q = pinPt(+b.dataset.i); if (q) { b.classList.toggle('cur', q.a.classList.contains('cur')); b.classList.toggle('done', q.a.classList.contains('done')); } });
    requestAnimationFrame(() => { fitSvg(svg, 1); if (focus != null) select(focus); else fit(); });
  }
  function closeZoom() { $('#zoom').hidden = true; $('#zoom').innerHTML = ''; document.body.style.overflow = ''; Z = null; }
  // ---------- sheets ----------
  let sheetReturn = null;
  function openSheet(title, body) {
    sheetReturn = document.activeElement;
    const s = $('#sheet');
    s.innerHTML = `<div class="grab"></div><div class="sh-h"><h2 id="sheetT">${title}</h2><button type="button" class="sh-x" data-act="sclose" aria-label="Zamknij">${icon('close')}</button></div>${body}`;
    s.hidden = false; $('#sheetBg').hidden = false;
    s.scrollTop = 0;
    s.setAttribute('tabindex', '-1'); s.focus({ preventScroll: true });
  }
  function closeSheet() { if ($('#sheet').hidden) return; $('#sheet').hidden = true; $('#sheetBg').hidden = true; $$('.cl.hl').forEach((x) => x.classList.remove('hl')); if (sheetReturn && document.contains(sheetReturn)) sheetReturn.focus({ preventScroll: true }); }
  $('#sheetBg').addEventListener('click', closeSheet);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeSheet(); if (!$('#zoom').hidden) closeZoom(); } if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.cl,.gt')) { e.preventDefault(); e.target.click(); } });
  const TIER = { T1: 'Źródło oficjalne', T2: 'Źródło fachowe', T3: 'Przewodnik lub prasa', T4: 'Słabe źródło' };
  const TYPE = { legenda: 'Legenda, nie fakt historyczny', hipoteza: 'Hipoteza', mit_wspolczesny: 'Popularny mit, prostowany w nagraniu' };
  // Quote sentence that best matches the tapped sentence and the claim: shared names and numbers (17 / siedemnaście
  // is not matched, names like "Dok so fa" or "Sisavang" are). Only highlighted when the quote has several sentences.
  const NUMPL = { jeden: 1, dwa: 2, trzy: 3, cztery: 4, pięć: 5, sześć: 6, siedem: 7, osiem: 8, dziewięć: 9, dziesięć: 10, siedemnaście: 17, siedemnastu: 17, piętnaście: 15, piętnastu: 15 };
  function quoteHtml(q, hint, claim = '') {
    const parts = q.split(/(?<=[.!?])\s+(?=[A-Z„"“])/);
    if (parts.length < 2 || !hint) return esc(q);
    const toks = (s) => new Set((s.toLowerCase().match(/[\p{L}\d]{3,}/gu) || []).map((w) => (NUMPL[w] ? String(NUMPL[w]) : w)).concat((s.match(/\d+/g) || [])));
    // Only the tapped sentence decides; without shared names or numbers nothing is marked (a wrong mark misleads).
    const score = (src) => { const h = toks(src); return parts.map((s) => [...toks(s)].filter((w) => h.has(w)).length); };
    let sc = score(hint), best = sc.indexOf(Math.max(...sc));
    if (sc[best] < 1) return esc(q);
    return parts.map((s, i) => (i === best ? `<mark>${esc(s)}</mark>` : esc(s))).join(' ');
  }
  function factHtml(f, hint = '') {
    // The claim is a note on the quote: its first clause is enough next to the full quote.
    const c = String(f.c || '').split(/;\s/)[0];
    return `<div class="rc">${c ? `<p class="rc-c">${esc(c)}</p>` : ''}${f.q ? `<blockquote lang="${/[ąęłśżźćń]/i.test(f.q) ? 'pl' : 'en'}">„${quoteHtml(f.q, hint, f.c || '')}”</blockquote>` : ''}<div class="rc-src">${icon('source')}<b>${esc(f.n || '')}</b>${f.t ? `<span class="tier ${f.t.toLowerCase()}">${TIER[f.t] || f.t}</span>` : ''}${TYPE[f.y] ? `<span class="typ">${TYPE[f.y]}</span>` : ''}</div>${f.u ? `<a class="rc-open" href="${esc(f.u)}" target="_blank" rel="noopener noreferrer">${icon('ext')}Otwórz stronę źródła <span class="muted">(wymaga internetu)</span></a>` : ''}</div>`;
  }
  function openReceipt(day, el) {
    const p = day.places[+el.dataset.pi], ids = el.dataset.f.split(','), fs = ids.map((id) => p.facts?.[id]).filter(Boolean);
    el.classList.add('hl');
    const sentence = el.classList.contains('cl') ? el.textContent : '';
    openSheet(fs.length > 1 ? `Skąd to wiemy: ${cnt(fs.length, F.zrodlo)}` : 'Skąd to wiemy', `${sentence ? `<p class="rc-s">${esc(sentence)}</p>` : ''}${fs.map((f) => factHtml(f, sentence)).join('')}`);
  }
  function openGloss(day, i) {
    const t = day.places.flatMap((p) => p.glossary || [])[i];
    if (t) openSheet(esc(t.t) + (t.l ? ` <span class="meta">(${esc(t.l)})</span>` : ''), `<p style="font-size:18px">${esc(t.d)}</p><p class="cap" style="margin-top:14px">Ze słowniczka dnia (nagranie „Słowniczek” na początku dnia).</p>`);
  }
  function openMenu() {
    const day = view.slug && DAYS[view.slug];
    const th = LS.get('theme', 'auto'), rate = LS.get('rate', 1);
    const fbN = Object.keys(LS.get('fb', {})).length;
    openSheet('Ustawienia', `<div class="menu-l">
<div><span class="label">Wygląd</span><div class="seg">${[['auto', 'Jak telefon'], ['light', 'Jasny'], ['dark', 'Ciemny']].map(([v, l]) => `<button type="button" data-act="theme" data-v="${v}" aria-pressed="${th === v}">${l}</button>`).join('')}</div><p class="cap" style="margin-top:6px">W pełnym słońcu najlepiej czyta się jasny.</p></div>
<div><span class="label">Tempo mowy</span><div class="seg">${[1, 1.25, 1.5].map((v) => `<button type="button" data-act="rate" data-v="${v}" aria-pressed="${rate === v}">${String(v).replace('.', ',')}×</button>`).join('')}</div></div>
${day ? `<div><span class="label">Ten dzień na telefonie</span>${isDl(day.slug) ? `<button type="button" class="btn btn-ghost btn-full" data-act="dl" data-slug="${day.slug}">${icon('check')}Sprawdź pobrane pliki</button>` : `<button type="button" class="btn btn-lac btn-full" data-act="dl" data-slug="${day.slug}">${icon('download')}Pobierz · ${MB(day.bytes)}</button>`}<div class="prog" data-dlbar="${day.slug}" hidden style="background:var(--band2)"><div></div></div><p class="meta" data-dlst="${day.slug}" hidden style="margin-top:8px"></p>${isDl(day.slug) && LS.get("persisted", true) === false ? `<p class="cap" style="margin-top:8px">Pliki są w pamięci przeglądarki. Dodajcie tę stronę do ekranu głównego (menu przeglądarki: „Dodaj do ekranu głównego”), wtedy telefon nie usunie ich przy braku miejsca.</p>` : ""}</div>` : ""}
${fbN ? `<div><span class="label">Opinie (${fbN})</span><button type="button" class="btn btn-ghost btn-full" data-act="export">Kopiuj opinie dla Jarvisa</button><p class="meta" id="exst" style="margin-top:8px"></p></div>` : ''}
${footer(day)}</div>`);
  }
  function applyTheme(v) {
    LS.set('theme', v);
    if (v === 'auto') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = v;
    themeBefore = null;
  }
  function placeSheet(day, pi) {
    const p = day.places[pi], vis = visOf(day, pi), h = vis.filter((k) => heard(day.slug, k)).length, a = placeAudio(p, placeMode(day.slug, pi));
    openSheet(`${esc(p.num)}. ${esc(p.name)}`, `${p.hero ? `<img src="${esc(p.hero.src)}" alt="" style="width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:10px;display:block">` : ''}<p class="meta" style="margin:12px 0">${[p.minutes ? `zwiedzanie ok.${NB}${p.minutes}${NB}min` : '', `audio ${mins(a.core)}`, `${h}/${vis.length} odsłuchane`].filter(Boolean).join(' · ')}</p><div class="nextp-acts"><a class="btn btn-lac" href="#/${day.slug}/${pi}">Otwórz</a>${p.ll ? `<a class="btn btn-ghost" href="${gmaps(p.ll, day.walk)}" target="_blank" rel="noopener noreferrer">${icon('nav')}Prowadź</a>` : ''}</div>`);
  }
  function kadrSheet(day, pi, k) {
    const p = day.places[pi];
    openSheet(`${k.n}. ${esc(k.title)}`, `${thumbOf(k) ? `<img src="${esc(thumbOf(k))}" alt="" style="width:100%;aspect-ratio:16/10;object-fit:cover;border-radius:10px;display:block">` : ''}${k.look ? `<p style="margin:12px 0">${esc(k.look)}</p>` : ''}<div class="nextp-acts">${k.core ? `<button type="button" class="btn btn-lac" data-act="play" data-pi="${pi}" data-key="${k.key}" data-li="-1">${icon('play')}${dur(k.core.sec)}</button>` : ''}<a class="btn btn-ghost" href="${kUrl(day.slug, pi, p, k)}">Otwórz kadr</a></div>`);
  }
  function fullPlayer() {
    const tr = cur && track(cur);
    if (!tr) return;
    const day = tr.day, s = nowState(day), x = nowText(day, s);
    openSheet(esc(tr.k.title) + (cur.li >= 0 ? ` <span class="meta">· ${esc(LK[tr.t.kind] || tr.t.kind)}</span>` : ''), `${thumbOf(tr.k) ? `<img src="${esc(thumbOf(tr.k))}" alt="" style="width:100%;aspect-ratio:16/10;object-fit:cover;border-radius:10px;display:block">` : ''}
<p class="meta" style="margin:10px 0 2px">${esc(tr.p.short)} · ${kadrX(day, cur.pi, tr.k)}</p>
<input type="range" class="seek" id="fpSeek" min="0" max="1000" value="${au.duration ? Math.round(1000 * au.currentTime / au.duration) : 0}" aria-label="Pozycja nagrania">
<div class="fptimes"><span id="fpCur">${dur(au.currentTime)}</span><span id="fpDur">${dur(au.duration)}</span></div>
<div style="display:flex;justify-content:space-between;align-items:center;margin:8px 0 16px"><button type="button" class="dk-btn" style="color:var(--fg)" data-act="prev" aria-label="Poprzedni kadr">${icon('prev')}</button><button type="button" class="dk-btn" style="color:var(--fg)" data-act="b15" aria-label="Cofnij 15 sekund">${icon('back15')}</button><button type="button" class="bigplay" style="width:76px;height:76px" data-act="toggle" aria-label="Odtwórz lub pauza">${icon(au.paused ? 'play' : 'pause')}</button><button type="button" class="dk-btn" style="color:var(--fg)" data-act="f15" aria-label="Do przodu 15 sekund">${icon('fwd15')}</button><button type="button" class="dk-btn" style="color:var(--fg)" data-act="next" aria-label="Następny kadr">${icon('next')}</button></div>
<span class="label">Tempo mowy</span><div class="seg">${[1, 1.25, 1.5].map((v) => `<button type="button" data-act="rate" data-v="${v}" aria-pressed="${LS.get('rate', 1) === v}">${String(v).replace('.', ',')}×</button>`).join('')}</div>
${(() => { const nx = nextAfter(day, seq(day), { pi: cur.pi, p: tr.p, k: tr.k }); return nx && x.next ? `<a class="nextrow" href="${kUrl(day.slug, nx.pi, nx.p, nx.k)}"><span>${x.next}</span>${icon('chev')}</a>` : ''; })()}
<div class="nextp-acts" style="margin-top:16px"><a class="btn btn-ghost" href="${kUrl(day.slug, cur.pi, tr.p, tr.k)}">${icon('text')}Pokaż kadr i tekst</a></div>`);
  }

  // ---------- downloads (unchanged logic: per-file retries, completeness check, then day.json) ----------
  async function fetchRetry(p, size) {
    let err;
    for (let a = 0; a < 5; a++) {
      try {
        const r = await fetch(p + '?net=1', { cache: 'no-store' });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const blob = await r.blob();
        if (size && blob.size !== size) throw new Error('niepełny plik');
        return blob;
      } catch (e) { err = e; await sleep(700 * (a + 1) * (a + 1)); }
    }
    throw err;
  }
  const typeOf = (p) => (/\.ogg$/.test(p) ? 'audio/ogg' : /\.webp$/.test(p) ? 'image/webp' : /\.jpe?g$/.test(p) ? 'image/jpeg' : 'application/json');
  let busy = false;
  function dlUI(slug, text, pct) {
    $$(`[data-dlst="${slug}"]`).forEach((e) => { e.hidden = false; e.textContent = text; });
    $$(`[data-dlbar="${slug}"]`).forEach((e) => { e.hidden = pct == null; if (pct != null) e.firstElementChild.style.width = pct.toFixed(1) + '%'; });
    $$(`[data-act="dl"][data-slug="${slug}"]`).forEach((b) => { b.disabled = busy; });
  }
  async function download(slug) {
    if (busy) return;
    if (!hasCaches) { toast('Ta przeglądarka nie pozwala zapisać dnia offline.'); return; }
    busy = true;
    dlUI(slug, 'Sprawdzam najnowszą wersję…', 0);
    let lock = null;
    try { lock = await navigator.wakeLock?.request('screen'); } catch (e) { /* optional */ }
    let persisted = false;
    try { persisted = !!(await navigator.storage?.persist?.()); } catch (e) { /* optional */ }
    try {
      const dayBlob = await fetchRetry(`d/${slug}/day.json`, 0);
      const fresh = JSON.parse(await dayBlob.text());
      const cache = await caches.open('day-' + slug);
      const list = fresh.files;
      const total = list.reduce((a, f) => a + f.b, 0);
      let doneB = 0, doneN = 0;
      const show = () => dlUI(slug, `${doneN} z ${cnt(list.length, F.plik)} · ${MB(doneB)} z ${MB(total)}`, 100 * doneB / total);
      show();
      let i = 0;
      await Promise.all([0, 1, 2].map(async () => {
        while (i < list.length) {
          const f = list[i++];
          const hit = await cache.match(f.p);
          if (!(hit && +hit.headers.get('x-size') === f.b)) {
            try {
              const blob = await fetchRetry(f.p, f.b);
              await cache.put(f.p, new Response(blob, { headers: { 'content-type': typeOf(f.p), 'x-size': String(blob.size) } }));
            } catch (e) { /* counted by the completeness check */ }
          }
          doneB += f.b; doneN++; show();
        }
      }));
      dlUI(slug, 'Sprawdzam, czy wszystko jest…', 100);
      const missing = [];
      for (const f of list) { const r = await cache.match(f.p); if (!r || (await r.blob()).size !== f.b) missing.push(f.p); }
      if (missing.length) throw new Error(`brakuje ${missing.length} z ${cnt(list.length, F.plik)}`);
      await cache.put(`d/${slug}/day.json`, new Response(dayBlob, { headers: { 'content-type': 'application/json', 'x-size': String(dayBlob.size) } }));
      const keep = new Set(list.map((f) => new URL(f.p, location.href).href).concat(new URL(`d/${slug}/day.json`, location.href).href));
      for (const req of await cache.keys()) if (!keep.has(req.url)) await cache.delete(req);
      const d = dl(); d[slug] = fresh.v; LS.set('dl', d);
      DAYS[slug] = fresh;
      if ('serviceWorker' in navigator) await Promise.race([navigator.serviceWorker.ready, sleep(3000)]);
      busy = false;
      LS.set('persisted', persisted);
      toast('Gotowe: dzień jest na telefonie i działa bez internetu.');
      closeSheet();
      route();
    } catch (e) {
      busy = false;
      dlUI(slug, `Nie udało się (${e.message}). Sprawdźcie internet i stuknijcie ponownie: pobrane pliki zostają.`, null);
      toast('Nie udało się pobrać wszystkiego. Stuknijcie ponownie: pobrane pliki zostają.');
    } finally {
      busy = false;
      $$(`[data-act="dl"][data-slug="${slug}"]`).forEach((b) => { b.disabled = false; });
      try { lock && lock.release(); } catch (e) { /* ignore */ }
    }
  }
  let toastT = 0;
  function toast(t, ms = 5000) { const el = $('#toast'); el.innerHTML = `<span>${esc(t)}</span><button type="button" data-act="toastx" aria-label="Zamknij">${icon('close')}</button>`; el.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { el.hidden = true; }, ms); }

  // ---------- player ----------
  let objUrl = null, token = 0, lastSave = 0, cardOpen = false, cardThin = false;
  const dock = $('#dock'), dkPlay = $('#dkPlay');
  // The page always scrolls above the dock and its card: their height becomes the page's bottom padding.
  if ('ResizeObserver' in window) new ResizeObserver(() => { document.documentElement.style.setProperty('--dockh', (dock.hidden ? 0 : dock.offsetHeight) + 'px'); }).observe(dock);
  function track(c) {
    const day = DAYS[c.slug], p = day && day.places[c.pi], k = p && p.kadry.find((x) => x.key === c.key);
    if (!k) return null;
    return { day, p, k, t: c.li < 0 ? k.core : k.layers[c.li] };
  }
  async function blobUrl(p) {
    let r = hasCaches ? await caches.match(p) : null;
    if (!r) r = await fetch(p);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return URL.createObjectURL(await r.blob());
  }
  let actx = null;
  function chime() {
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      const t0 = actx.currentTime;
      [[659.25, 0], [987.77, 0.22]].forEach(([f, d]) => {
        const o = actx.createOscillator(), g = actx.createGain();
        o.type = 'sine'; o.frequency.value = f;
        g.gain.setValueAtTime(0, t0 + d); g.gain.linearRampToValueAtTime(0.18, t0 + d + 0.03); g.gain.exponentialRampToValueAtTime(0.001, t0 + d + 0.6);
        o.connect(g).connect(actx.destination); o.start(t0 + d); o.stop(t0 + d + 0.65);
      });
    } catch (e) { /* no audio context: play the voice without the sound */ }
  }
  async function play(slug, pi, key, li, at, opts = {}) {
    if (!opts.force && cur && cur.slug === slug && cur.key === key && cur.li === li && au.src && !au.ended) { if (au.paused) au.play().catch(() => {}); else au.pause(); return; }
    const c = { slug, pi, key, li }, tr = track(c);
    if (!tr || !tr.t) return;
    if (!opts.inPack) pack = null;
    if (typeof hideHint === 'function') hideHint();
    const my = ++token;
    cur = c; cardOpen = false;
    au.pause();
    syncUI();
    let url;
    try { url = await blobUrl(tr.t.a); } catch (e) { toast('To nagranie nie jest dostępne offline: pobierzcie dzień.'); return; }
    if (my !== token) { URL.revokeObjectURL(url); return; }
    if (objUrl) URL.revokeObjectURL(objUrl);
    objUrl = url; au.src = url; au.playbackRate = au.defaultPlaybackRate = LS.get('rate', 1);
    if (at) au.addEventListener('loadedmetadata', () => { au.currentTime = Math.min(at, (au.duration || at + 1) - 1); }, { once: true });
    // standard 2.0, registers: a legend gets its own short transition sound before the voice
    if (tr.t.kind === 'mit' && !at) { chime(); setTimeout(() => { if (my === token) au.play().catch(() => {}); }, 900); } else au.play().catch(() => {});
    LS.set('last', { slug, pi, key, li, pos: at || 0, ended: false, ...(opts.inPack ? { inPack: 1 } : {}) });
    if ('mediaSession' in navigator) {
      try {
        const art = tr.k.thumb ? [{ src: new URL(tr.k.thumb, location.href).href, sizes: '384x384', type: 'image/jpeg' }] : tr.k.img ? [{ src: new URL(tr.k.img.src, location.href).href, sizes: '900x600', type: 'image/webp' }] : [];
        navigator.mediaSession.metadata = new MediaMetadata({ title: `${tr.p.noMap ? '' : tr.k.n + '. '}${tr.k.title}${li >= 0 ? ' · ' + (LK[tr.t.kind] || tr.t.kind) : ''}`, artist: `${tr.p.short} · ${kadrX(tr.day, pi, tr.k)}`, album: tr.day.title, artwork: art });
      } catch (e) { /* ignore */ }
    }
    // Follow along: a kadr view jumps to the kadr that starts.
    if (opts.follow && view.slug === slug && view.kn != null && !view.read) { const h = kUrl(slug, pi, tr.p, tr.k); if (location.hash !== h) location.hash = h; }
  }
  function playPack(day, pi, run) {
    if (!run.length) return;
    pack = { slug: day.slug, keys: run.map((k) => k.key) };
    play(day.slug, pi, run[0].key, -1, 0, { inPack: true, force: true, follow: true });
  }
  // Next/previous kadr in the day's sequence (explicit taps and the lock screen buttons).
  function step(dir) {
    const last = LS.get('last', null), c = cur || (last && { slug: last.slug, pi: last.pi, key: last.key, li: last.li });
    if (!c || !DAYS[c.slug]) return;
    const day = DAYS[c.slug], s = seq(day), x = findK(day, c.key);
    if (!x) return;
    if (dir < 0 && cur && au.currentTime > 5) { au.currentTime = 0; return; }
    let i = s.findIndex((y) => y.k.key === c.key);
    let n;
    if (dir > 0) n = i >= 0 ? s[i + 1] : nextAfter(day, s, x);
    else n = i > 0 ? s[i - 1] : null;
    if (!n) return;
    if (dir > 0 && n.k.quiet && !(pack && pack.keys.includes(n.k.key))) { playPack(day, n.pi, packRun(day, n.pi, n.k)); return; }
    play(day.slug, n.pi, n.k.key, -1, 0, { follow: true, force: true });
  }
  function markDone(c) { const d = doneMap(); d[tid(c.slug, c.key, c.li)] = 1; LS.set('done', d); }
  au.addEventListener('ended', () => {
    if (!cur) return;
    markDone(cur);
    const last = LS.get('last', {}); last.ended = true; last.pos = 0;
    const day = DAYS[cur.slug];
    // Inside the pack: the next quiet core plays right away (the one exception to "never auto-start a quiet kadr").
    if (pack && cur.li < 0 && pack.keys.includes(cur.key)) {
      const j = pack.keys.indexOf(cur.key);
      if (j < pack.keys.length - 1) { LS.set('last', last); play(cur.slug, cur.pi, pack.keys[j + 1], -1, 0, { inPack: true, force: true, follow: true }); return; }
      last.pack = pack.keys; pack = null;
    }
    LS.set('last', last);
    if (cur.li < 0 && day) {
      const s = nowState(day);
      // Auto-next only when the next kadr is a few steps away (15 m); otherwise stop on the walking card.
      if (s && s.st === 'walk' && s.prev.k.dist != null && s.prev.k.dist <= 15) { play(day.slug, s.pi, s.k.key, -1, 0, { follow: true, force: true }); return; }
    }
    cardOpen = true; cardThin = false;
    syncUI();
  });
  au.addEventListener('play', syncUI);
  au.addEventListener('pause', () => { const l = LS.get('last', null); if (l && cur && l.key === cur.key && !au.ended) { l.pos = Math.floor(au.currentTime); LS.set('last', l); } syncUI(); });
  au.addEventListener('timeupdate', () => {
    const pct = au.duration ? 100 * au.currentTime / au.duration : 0;
    $('#dkFill').style.width = pct.toFixed(1) + '%';
    if (!seeking) $('#dkSeek').value = Math.round(pct * 10);
    const tr = cur && track(cur);
    if (tr) $('#dkSub').textContent = `${pack && pack.keys.includes(cur.key) ? `Przed wejściem: kadry ${findK(tr.day, pack.keys[0])?.k.n}–${findK(tr.day, pack.keys[pack.keys.length - 1])?.k.n}` : tr.p.short} · ${dur(au.currentTime)} / ${dur(au.duration)}`;
    const fc = $('#fpCur'); if (fc) { fc.textContent = dur(au.currentTime); $('#fpDur').textContent = dur(au.duration); }
    const fs = $('#fpSeek'); if (fs && !seeking) fs.value = Math.round(pct * 10);
    $$('.playbig.on .pfill').forEach((e) => { e.style.width = pct.toFixed(1) + '%'; });
    if (Date.now() - lastSave > 4000) { lastSave = Date.now(); const l = LS.get('last', null); if (l && cur && l.key === cur.key) { l.pos = Math.floor(au.currentTime); LS.set('last', l); } }
    if ('mediaSession' in navigator && au.duration) { try { navigator.mediaSession.setPositionState({ duration: au.duration, position: Math.min(au.currentTime, au.duration), playbackRate: au.playbackRate }); } catch (e) { /* ignore */ } }
  });
  let seeking = false;
  const seekTo = (v) => { if (au.duration) au.currentTime = au.duration * v / 1000; };
  $('#dkSeek').addEventListener('input', (e) => { seeking = true; seekTo(+e.target.value); });
  $('#dkSeek').addEventListener('change', () => { seeking = false; });
  document.addEventListener('input', (e) => { if (e.target.id === 'fpSeek') { seeking = true; seekTo(+e.target.value); } });
  document.addEventListener('change', (e) => { if (e.target.id === 'fpSeek') seeking = false; });
  const back15 = () => { au.currentTime = Math.max(0, au.currentTime - 15); };
  const fwd15 = () => { au.currentTime = Math.min(au.duration || 0, au.currentTime + 15); };
  function dockPlay() {
    if (cur && au.src && !au.ended) { if (au.paused) au.play().catch(() => {}); else au.pause(); return; }
    const l = LS.get('last', null), day = l && DAYS[l.slug];
    if (day) doNow(day);
  }
  dkPlay.addEventListener('click', dockPlay);
  $('#dkBack').addEventListener('click', back15);
  $('#dkNext').addEventListener('click', () => { const l = LS.get('last', null), day = l && DAYS[l.slug]; if ((!cur || au.ended) && day && cardOpen) doNow(day); else step(1); });
  if ('mediaSession' in navigator) {
    // "Next" on the lock screen: on the walking card it means "Jesteśmy" (we are there), otherwise the next kadr.
    const h = { play: () => dockPlay(), pause: () => au.pause(), previoustrack: () => step(-1), nexttrack: () => { const l = LS.get('last', null), day = l && DAYS[l.slug]; if ((!cur || au.ended) && day) doNow(day); else step(1); }, seekbackward: back15, seekforward: fwd15 };
    for (const k in h) { try { navigator.mediaSession.setActionHandler(k, h[k]); } catch (e) { /* unsupported action */ } }
  }
  // The card after a kadr. One main action and one second one, compact (at most ~40% of the screen); the mini map
  // only on the way and only when the target is more than ~60 m away. Folds to a thin bar.
  function cardTarget(day, s) {
    if (s.st === 'walk' && s.k?.ll) return { ll: s.k.ll, from: s.prev?.k?.ll || null, name: s.k.title, d0: s.prev?.k?.dist || null };
    if (s.st === 'place' && s.p.ll) return { ll: s.p.ll, from: s.prev?.p?.ll || null, name: s.p.short, d0: null };
    return null;
  }
  function cardDist(day, s) {
    const t = cardTarget(day, s);
    if (!t) return null;
    const me = meLL();
    return me ? hav(me, t.ll) : t.from ? hav(t.from, t.ll) : t.d0;
  }
  const wantsMap = (day, s) => ['walk', 'place'].includes(s.st) && !!day.map && (cardDist(day, s) || 0) > 60;
  function kdistHtml(day, s) {
    const t = cardTarget(day, s);
    if (!t) return '';
    const on = followOn(day.slug), me = meLL();
    if (on && me) {
      const m = hav(me, t.ll), b = bearing(me, t.ll);
      return `${arrowHtml(b)}<span>${m < 15 ? 'Jesteście na miejscu' : `Jeszcze ${distTxt(m)} · ok.${NB}${Math.max(1, Math.round(m * 1.3 / 75))}${NB}min · <span data-dir="${b.toFixed(0)}">${G.heading != null ? 'w stronę strzałki' : `na ${DIRS[Math.round(b / 45) % 8]}`}</span>`}</span>`;
    }
    const d = cardDist(day, s);
    const base = d ? `${distTxt(d)} · ok.${NB}${Math.max(1, Math.round(d * 1.3 / 75))}${NB}min pieszo` : '';
    return `${icon("walk")}<span>${on ? "Szukam GPS… " : ""}${base}</span>`;
  }
  function dockCard(day) {
    const s = nowState(day);
    if (!s || !['walk', 'pack', 'place', 'end', 'inside'].includes(s.st)) return '';
    const x = nowText(day, s);
    const near = !!(G.near && s.k && G.near === s.k.key);
    const arrived = near && s.st === 'walk' && !!meLL() && !!s.k.ll && hav(meLL(), s.k.ll) < 20;
    const label = near ? nearLabel(s) : x.l;
    const main = s.st === 'end' ? '' : s.st === 'inside' ? `<a class="btn btn-saf" href="${x.href}">${icon('book')}${x.go}</a>` : `<button type="button" class="btn btn-saf${near ? ' near' : ''}" data-act="now">${icon('play')}${s.st === 'pack' ? `Posłuchajcie · ${dur(runSec(s.run))}` : x.go}</button>`;
    if (cardThin) {
      return `<div class="kthin"><span class="kti" id="thinDist">${icon(s.st === 'pack' ? 'quiet' : 'walk')}</span><span class="ktt"><b>${esc(x.t)}</b><small id="thinTxt">${esc(label)}</small></span>${s.st === 'end' ? '' : main.replace('class="btn btn-saf', 'class="btn btn-saf btn-sm')}<button type="button" class="kicon" data-act="cardfull" aria-label="Rozwiń kartę">${icon('chevu')}</button></div>`;
    }
    const following = followOn(day.slug);
    const sec = s.st === 'place' ? (x.nav ? `<a class="btn btn-ghost" href="${x.nav}" target="_blank" rel="noopener noreferrer">${icon('nav')}Prowadź</a>` : '')
      : s.st === 'inside' && s.after ? `<button type="button" class="btn btn-ghost" data-act="playk" data-pi="${s.after.pi}" data-key="${s.after.k.key}">Po wyjściu: ${s.after.k.n}</button>`
        : s.st === 'pack' ? `<a class="btn btn-ghost" href="${kUrl(day.slug, s.pi, s.p, s.run[0])}/czytaj">${icon('book')}Czytaj w środku</a>`
          : s.st === 'walk' ? (following || arrived ? `<a class="btn btn-ghost" href="${x.href}">Otwórz kadr</a>` : `<button type="button" class="btn btn-ghost" data-act="follow">${icon('locate')}Śledź mnie</button>`) : '';
    const title = s.st === 'pack' ? (s.run.length > 1 ? `Kadry ${s.run[0].n}–${s.run[s.run.length - 1].n}: posłuchajcie przed wejściem` : `Kadr ${s.run[0].n}: posłuchajcie przed wejściem`) : x.t;
    const way = arrived ? (s.k.look ? `Gdzie stanąć: ${s.k.look}` : '') : s.st === 'walk' ? walkLine(s.prev?.k).replace(/ · ok\.\s*\d+\s*m$/, '') : s.st === 'pack' ? 'W środku czytajcie z ekranu, bez dźwięku.' : s.st === 'inside' ? x.m : '';
    const map = !arrived && wantsMap(day, s) ? '<div class="mm" id="mm"></div>' : '';
    const dist = !arrived && ['walk', 'place'].includes(s.st) ? `<p class="kdist" id="kdist">${kdistHtml(day, s)}</p>` : '';
    return `<div class="kh2"><div class="khl"><span class="kl">${esc(label)}</span><p class="kt">${esc(title)}</p></div><button type="button" class="kicon" data-act="cardthin" aria-label="Zwiń do paska">${icon('chevd')}</button><button type="button" class="kicon" data-act="cardx" aria-label="Zamknij kartę, pokaż odtwarzacz">${icon('close')}</button></div>
${map}${way ? `<p class="kw${arrived ? " look" : ""}" id="kw" data-act="kwmore" role="button" tabindex="0" aria-label="Pokaż cały opis"><span>${esc(way)}</span></p>` : ""}${dist}${main || sec ? `<div class="kbtns">${main}${sec}</div>` : ''}`;
  }
  function syncUI() {
    const tr = cur && track(cur);
    const last = LS.get('last', null), lday = last && DAYS[last.slug];
    const showDock = !view.read && (tr || (lday && (!view.slug || view.slug === last.slug)));
    dock.hidden = !showDock;
    if (!showDock) $$('[data-dup]').forEach((el) => { el.hidden = false; });
    document.body.style.setProperty('--dock', showDock ? '1' : '0');
    if (showDock) {
      const t = tr || track({ slug: last.slug, pi: last.pi, key: last.key, li: last.li });
      if (t) {
        const ended = !tr || au.ended;
        $('#dkTitle').innerHTML = `${t.p.noMap ? '' : t.k.n + '. '}${esc(t.k.title)}${(tr ? cur.li : last.li) >= 0 ? ` <em>· ${esc(LK[t.t?.kind] || '')}</em>` : ''}`;
        if (!tr) $('#dkSub').textContent = `${t.p.short} · ${last.ended ? 'odsłuchane' : `pauza na ${dur(last.pos || 0)}`}`;
        else if (au.ended) $('#dkSub').textContent = `${t.p.short} · odsłuchane`;
        const playing = tr && !au.paused && !au.ended;
        dkPlay.innerHTML = icon(playing ? 'pause' : 'play');
        dkPlay.setAttribute('aria-label', playing ? 'Pauza' : ended && cardOpen ? 'Jesteśmy: następny kadr' : 'Odtwórz');
        if (!tr) { $('#dkFill').style.width = last.ended ? '100%' : '0'; }
      }
      const day = (tr && tr.day) || lday;
      const card = cardOpen && day && (!cur || au.ended) ? dockCard(day) : '';
      $('#dkCard').innerHTML = card; $('#dkCard').hidden = !card; dock.classList.toggle('carded', !!card); dock.classList.toggle('thin', !!card && cardThin); if (card && !cardThin) { mountMini(day); const ks = $('#kw span'), km = $('#dkCard .kmore'); if (ks && km) km.hidden = ks.scrollHeight <= ks.clientHeight + 2; }
      // The card's action is not repeated on the page under it (no second play button for the same recording or pack).
      const cs = card && nowState(day), dups = new Set(!cs ? [] : cs.st === 'pack' ? ['pack-' + cs.run[0].key, 'read', cs.prev?.k ? 'k-' + cs.prev.k.key : ''] : cs.st === 'walk' ? ['k-' + cs.k.key, 'k-' + cs.prev.k.key] : cs.st === 'place' ? [cs.prev?.k ? 'k-' + cs.prev.k.key : ''] : cs.st === 'inside' ? ['read'] : []);
      if (pack && cur && !au.paused) dups.add('pack-' + pack.keys[0]);
      $$('[data-dup]').forEach((el) => { el.hidden = el.dataset.dup.split(' ').some((t) => dups.has(t)); }); const dn = $('#dkNav'), dnOn = !card && followOn(day?.slug); dn.hidden = !dnOn; if (dnOn) dn.innerHTML = navHtml(day);
      // Folded after a kadr ended: the dock says what its play button does next ("Idźcie dalej: 3. Fasada").
      const endedNow = (!tr && last && last.ended) || (tr && au.ended);
      const s = endedNow && !card && day ? nowState(day) : null;
      if (s && ['walk', 'pack', 'place', 'inside', 'end'].includes(s.st)) {
        const x = nowText(day, s);
        $('#dkTitle').textContent = x.t; $('#dkSub').textContent = x.l;
        dkPlay.setAttribute('aria-label', x.go || 'Odtwórz');
      }
    }
    // In-page play buttons and rows
    const playingKey = tr && !au.paused && !au.ended ? cur.key : null;
    $$('[data-act="play"]').forEach((b) => {
      const on = !!playingKey && view.slug === cur.slug && b.dataset.key === cur.key && +b.dataset.li === cur.li;
      b.classList.toggle('on', on);
      const pi = $('.pi', b) || $('.ai', b);
      if (pi && b.classList.contains('playbig')) pi.innerHTML = icon(on ? 'pause' : 'play');
      if (b.classList.contains('arow')) { const ai = +b.dataset.li < 0 ? $('.ai use', b) : $('.ar .ic:last-child use', b); if (ai) ai.setAttribute('href', on ? '#i-pause' : '#i-play'); }
    });
    $$('.krow').forEach((r) => {
      const on = !!playingKey && view.slug === cur.slug && r.dataset.key === cur.key;
      r.classList.toggle('playing', on);
      const rs = $('.rs', r);
      if (on) rs.innerHTML = '<span class="eq" aria-label="Teraz gra"><i></i><i></i><i></i></span>';
      else if (view.slug && heard(view.slug, { key: r.dataset.key })) rs.innerHTML = `<span class="done">${icon('check')}</span>`;
    });
    if (view.slug && DAYS[view.slug]) {
      const day = DAYS[view.slug];
      $$('.now').forEach((n) => { const html = nowCard(day); if (n.dataset.now !== nowState(day)?.st || n.outerHTML !== html) n.outerHTML = html; });
      if (view.pi != null && view.kn == null) markPins(day, view.pi); else if (view.pi == null) markMap(day);
    } else if (!view.slug) {
      const cd = currentDayEntry(), day = cd && DAYS[cd.slug];
      if (day) $$('.now').forEach((n) => { n.outerHTML = nowCard(day); });
    }
    const fpBtn = $('#sheet [data-act="toggle"]'); if (fpBtn) fpBtn.innerHTML = icon(au.paused ? 'play' : 'pause');
  }

  // ---------- follow me: live position (page memory only), distance and direction, hints in range ----------
  // The position never leaves the page and is never stored; only the on/off flag per day is kept. Tracking stops
  // after 2 h, and when the page is hidden for more than 10 min (it resumes when the page comes back).
  const G = { watch: null, pos: null, started: 0, hideT: 0, paused: false, heading: null, compass: false, hinted: new Set(), near: null, hint: null, raf: 0 };
  const followOn = (slug) => !!slug && !!LS.get('follow', {})[slug];
  const setFollow = (slug, on) => { const f = LS.get('follow', {}); if (on) f[slug] = 1; else delete f[slug]; LS.set('follow', f); };
  const DIRS = ['północ', 'pn.-wschód', 'wschód', 'pd.-wschód', 'południe', 'pd.-zachód', 'zachód', 'pn.-zachód'];
  const bearing = (a, b) => { const p1 = a[0] * RAD, p2 = b[0] * RAD, dl = (b[1] - a[1]) * RAD; return (Math.atan2(Math.sin(dl) * Math.cos(p2), Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl)) / RAD + 360) % 360; };
  const curDay = () => (view.slug && DAYS[view.slug]) || DAYS[LS.get('last', null)?.slug] || null;
  const meLL = () => (G.pos ? [G.pos.lat, G.pos.lon] : null);
  function startWatch() {
    if (G.watch != null || !navigator.geolocation) return;
    if (!G.started) G.started = Date.now();
    G.paused = false;
    G.watch = navigator.geolocation.watchPosition(onPos, onPosErr, { enableHighAccuracy: true, maximumAge: 3000, timeout: 60000 });
    startCompass();
  }
  function stopWatch() { if (G.watch != null) navigator.geolocation.clearWatch(G.watch); G.watch = null; }
  function followOff(slug, msg) { setFollow(slug, false); stopWatch(); G.pos = null; G.started = 0; G.near = null; hideHint(); if (msg) toast(msg, 6000); geoNow(); }
  function onPosErr(e) { if (e.code === 1) { const d = curDay(); if (d) followOff(d.slug, 'Brak zgody na lokalizację. Przewodnik działa bez niej.'); } }
  function onPos(p) {
    const d = curDay();
    if (G.started && Date.now() - G.started > 2 * 3600e3) { if (d) followOff(d.slug, 'Śledzenie wyłączyło się po 2 godzinach, żeby oszczędzać baterię.'); return; }
    const n = { lat: p.coords.latitude, lon: p.coords.longitude, acc: Math.max(4, p.coords.accuracy || 30), t: Date.now() };
    const o = G.pos;
    if (!o) G.pos = n;
    else {
      // Smoothing: the old fix loses certainty at walking pace; a far jump with a much worse accuracy is a GPS spike.
      const dt = Math.max(0.5, (n.t - o.t) / 1000), oa = o.acc + 1.5 * dt, jump = hav([o.lat, o.lon], [n.lat, n.lon]);
      if (jump > 80 && n.acc > 3 * oa && dt < 15) return;
      const w = (oa * oa) / (oa * oa + n.acc * n.acc);
      G.pos = { lat: o.lat + (n.lat - o.lat) * w, lon: o.lon + (n.lon - o.lon) * w, acc: Math.max(4, Math.sqrt(1 / (1 / (oa * oa) + 1 / (n.acc * n.acc)))), t: n.t };
    }
    geoSoon();
  }
  function startCompass() {
    if (G.compass) return;
    G.compass = true;
    const h = (e) => {
      let hd = null;
      if (typeof e.webkitCompassHeading === 'number') hd = e.webkitCompassHeading;
      else if (e.absolute && typeof e.alpha === 'number') hd = 360 - e.alpha;
      if (hd == null) return;
      G.heading = (hd + (screen.orientation?.angle || 0) + 360) % 360;
      spinArrows();
    };
    window.addEventListener('deviceorientationabsolute', h);
    window.addEventListener('deviceorientation', h);
  }
  const askCompass = () => { try { const r = window.DeviceOrientationEvent?.requestPermission?.(); if (r && r.catch) r.catch(() => {}); } catch (e) { /* not iOS */ } };
  document.addEventListener('visibilitychange', () => {
    clearTimeout(G.hideT);
    if (document.hidden) { if (G.watch != null) G.hideT = setTimeout(() => { stopWatch(); G.paused = true; }, 10 * 60e3); }
    else if (G.paused) { const d = curDay(); if (d && followOn(d.slug)) startWatch(); }
  });
  function navTarget(day) {
    const s = nowState(day);
    if (!s || ['inside', 'end'].includes(s.st)) return null;
    // Nothing started yet but you stand at a place (200 m) that still has something to hear: its next stop.
    const me = meLL();
    if (s.st === 'start' && me) {
      const near = day.places.map((p, pi) => ({ p, pi, d: p.ll && !p.noMap ? hav(me, p.ll) : Infinity })).filter((x) => x.d <= 200).sort((a, b) => a.d - b.d)
        .map((x) => ({ ...x, pn: (() => { const ks = visOf(day, x.pi).filter((k) => k.core && k.ll && !heard(day.slug, k)).sort((a, b) => hav(me, a.ll) - hav(me, b.ll)); return ks[0] ? { k: ks[0] } : placeNow(day, x.pi); })() })).find((x) => x.pn && !heard(day.slug, x.pn.k));
      if (near) { const k = near.pn.k; return k.ll ? { ll: k.ll, name: `${k.n}. ${k.title}`, key: k.key } : { ll: near.p.ll, name: `${near.p.num}. ${near.p.short}` }; }
    }
    if (s.st === 'place') return s.p.ll ? { ll: s.p.ll, name: `${s.p.num}. ${s.p.short}` } : null;
    if (s.p.noMap) { const fp = day.places.find((p) => !p.noMap && p.ll); return fp ? { ll: fp.ll, name: `${fp.num}. ${fp.short}` } : null; }
    if (s.k?.ll) return { ll: s.k.ll, name: `${s.k.n}. ${s.k.title}`, key: s.k.key, from: s.prev?.k?.ll || null };
    return s.p.ll ? { ll: s.p.ll, name: `${s.p.num}. ${s.p.short}` } : null;
  }
  const arrowHtml = (b) => `<span class="arrow" data-b="${b.toFixed(0)}" style="transform:rotate(${(G.heading != null ? b - G.heading : b).toFixed(0)}deg)">${icon('arrow')}</span>`;
  function spinArrows() { $$('.arrow[data-b]').forEach((a) => { const b = +a.dataset.b; a.style.transform = `rotate(${(G.heading != null ? b - G.heading : b).toFixed(0)}deg)`; }); $$('[data-dir]').forEach((s) => { s.textContent = G.heading != null ? 'w stronę strzałki' : `na ${DIRS[Math.round(+s.dataset.dir / 45) % 8]}`; }); }
  function distLine(t) {
    const me = meLL(), m = hav(me, t.ll), b = bearing(me, t.ll);
    return { m, b, html: m < 15 ? 'jesteście na miejscu' : `${distTxt(m)} · ok.${NB}${Math.max(1, Math.round(m * 1.3 / 75))}${NB}min pieszo · <span data-dir="${b.toFixed(0)}">${G.heading != null ? 'w stronę strzałki' : `na ${DIRS[Math.round(b / 45) % 8]}`}</span>` };
  }
  // One line: "Do 3. Fasada: 180 m · ok. 3 min pieszo · na NE" with an arrow; or the switch when tracking is off.
  function navHtml(day) {
    if (!followOn(day.slug)) return '';
    const t = navTarget(day);
    if (!G.pos) return `<div class="navrow">${icon('locate')}<span class="nt2"><b>Szukam sygnału GPS…</b><small>Na otwartej przestrzeni zajmuje to kilka sekund.</small></span><button type="button" class="navx" data-act="follow" aria-label="Wyłącz śledzenie">${icon('close')}</button></div>`;
    if (!t) return `<div class="navrow">${icon('locate')}<span class="nt2"><b>Śledzenie włączone</b><small>Dokładność ok.${NB}${Math.round(G.pos.acc)}${NB}m</small></span><button type="button" class="navx" data-act="follow" aria-label="Wyłącz śledzenie">${icon('close')}</button></div>`;
    const dl2 = distLine(t);
    return `<div class="navrow live">${arrowHtml(dl2.b)}<span class="nt2"><b>Do ${esc(t.name)}</b><small>${dl2.html}</small></span><button type="button" class="navx" data-act="follow" aria-label="Wyłącz śledzenie">${icon('close')}</button></div>`;
  }
  // Projection of the day map (same as build.mjs overview) and of a plan (affine fit from build.mjs).
  const ovXY = (svg, ll) => { const lat0 = +svg.dataset.lat0, lon0 = +svg.dataset.lon0, k = +svg.dataset.k; return [(ll[1] - lon0) * 111320 * Math.cos(lat0 * RAD) * k, (lat0 - ll[0]) * 110540 * k]; };
  const unitOf = (svg) => { const vb = svg.viewBox.baseVal, r = svg.getBoundingClientRect(); if (!r.width) return 1; const slice = svg.getAttribute('preserveAspectRatio')?.includes('slice'); const s = slice ? Math.max(r.width / vb.width, r.height / vb.height) : Math.min(r.width / vb.width, r.height / vb.height); const z = +(svg.dataset.z || 1); return 1 / (s * z); };
  function drawMe(svg, xy, accUnits) {
    let g = $('.meg', svg);
    const host = $('.zg', svg) || svg;
    if (!g) { const old = $('#me', svg); if (old) old.remove(); host.insertAdjacentHTML('beforeend', '<g class="meg"><circle class="me-halo"/><circle class="me-dot"/></g>'); g = $('.meg', svg); }
    if (!xy) { g.style.display = 'none'; return; }
    const u = unitOf(svg);
    g.style.display = '';
    g.setAttribute('transform', `translate(${xy[0].toFixed(1)} ${xy[1].toFixed(1)})`);
    g.firstElementChild.setAttribute('r', Math.max(accUnits, 12 * u).toFixed(1));
    g.lastElementChild.setAttribute('r', (8 * u).toFixed(1));
  }
  const nearLabel = (s) => (G.pos && s?.k?.ll && hav(meLL(), s.k.ll) < 15 ? 'Jesteście na miejscu' : 'Jesteście blisko');
  const planOK = (p) => p?.plan?.geo && p.plan.geo.rms != null && p.plan.geo.rms <= 20;
  function planXY(p, ll) { const g = p.plan.geo, x = (ll[1] - g.lon0) * 111320 * Math.cos(g.lat0 * RAD), y = (g.lat0 - ll[0]) * 110540, m = g.m; return [m[0] * x + m[1] * y + m[2], m[3] * x + m[4] * y + m[5]]; }
  function drawDots(day) {
    const me = meLL();
    $$('svg.ov').forEach((svg) => { if (svg.closest('#mm')) return; drawMe(svg, me ? ovXY(svg, me) : null, me ? G.pos.acc * +svg.dataset.k : 0); });
    $$('svg.plan[data-pi]').forEach((svg) => {
      const p = day.places[+svg.dataset.pi];
      if (!me || !planOK(p)) { drawMe(svg, null); return; }
      const xy = planXY(p, me), m = p.plan.geo.m, sc = Math.sqrt(Math.abs(m[0] * m[4] - m[1] * m[3]));
      const vb = svg.viewBox.baseVal, inside = xy[0] > vb.x - 200 && xy[0] < vb.x + vb.width + 200 && xy[1] > vb.y - 200 && xy[1] < vb.y + vb.height + 200;
      drawMe(svg, inside ? xy : null, G.pos.acc * sc);
    });
  }
  // Mini map: inside a place with a well-fitted plan and a target in that place, the plan framed on you and the
  // target; otherwise the day map at street scale (at least ~220 m across) with the target's name.
  function mountMini(day) {
    const box = $('#mm');
    if (!box) return;
    const s = nowState(day), t = s && cardTarget(day, s);
    if (!t) { box.remove(); return; }
    const usePlan = s.st === 'walk' && planOK(s.p);
    box.innerHTML = usePlan ? s.p.plan.svg : day.map;
    const svg = $('svg', box);
    svg.setAttribute('preserveAspectRatio', 'xMidYMid slice');
    svg.classList.add('mini');
    svg.removeAttribute('data-pi');
    box.dataset.kind = usePlan ? 'plan' : 'map';
    ($('.zg', svg) || svg).insertAdjacentHTML('beforeend', `<polyline class="mm-line" points=""/><g class="mm-tgt"><circle class="mm-t"/><text class="mm-lbl" dy=".35em">${esc(t.name.split(":")[0].slice(0, 24))}</text></g>`);
    updateMini(day);
  }
  function updateMini(day) {
    const box = $('#mm'), svg = box && $('svg', box);
    if (!svg) return;
    const s = nowState(day), t = s && cardTarget(day, s);
    if (!t) return;
    const isPlan = box.dataset.kind === 'plan';
    const p = s.p, m6 = isPlan ? p.plan.geo.m : null;
    const proj = isPlan ? (ll) => planXY(p, ll) : (ll) => ovXY(svg, ll);
    const perM = isPlan ? Math.sqrt(Math.abs(m6[0] * m6[4] - m6[1] * m6[3])) : +svg.dataset.k;
    const me = meLL(), T = proj(t.ll), from = me ? proj(me) : t.from ? proj(t.from) : null;
    const r = box.getBoundingClientRect(), asp = r.width / Math.max(1, r.height);
    const pts = [T, from].filter(Boolean), xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
    const minSpan = (isPlan ? 60 : 220) * perM;
    let w = Math.max((Math.max(...xs) - Math.min(...xs)) * 1.6, minSpan), h = Math.max((Math.max(...ys) - Math.min(...ys)) * 1.6, minSpan / asp);
    if (w / h < asp) w = h * asp; else h = w / asp;
    const cx = (Math.max(...xs) + Math.min(...xs)) / 2, cy = (Math.max(...ys) + Math.min(...ys)) / 2;
    svg.setAttribute('viewBox', `${(cx - w / 2).toFixed(1)} ${(cy - h / 2).toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)}`);
    fitSvg(svg);
    const u = unitOf(svg);
    const tg = $('.mm-tgt', svg);
    tg.setAttribute('transform', `translate(${T[0].toFixed(1)} ${T[1].toFixed(1)})`);
    $('.mm-t', svg).setAttribute('r', (isPlan ? 0 : 10 * u).toFixed(1));
    const lb = $('.mm-lbl', svg);
    lb.style.display = isPlan ? 'none' : '';
    lb.setAttribute('x', (14 * u).toFixed(1)); lb.style.fontSize = (14 * u) + 'px'; lb.style.strokeWidth = (4 * u) + 'px';
    if (T[0] > cx + w * 0.15) { lb.setAttribute('text-anchor', 'end'); lb.setAttribute('x', (-14 * u).toFixed(1)); } else lb.setAttribute('text-anchor', 'start');
    if (isPlan) $$('.pin', svg).forEach((a) => { const on = +a.dataset.k === p.kadry.indexOf(s.k); a.classList.toggle('cur', on); a.classList.toggle('dim', !on); });
    $('.mm-line', svg).setAttribute('points', me ? `${from[0].toFixed(1)},${from[1].toFixed(1)} ${T[0].toFixed(1)},${T[1].toFixed(1)}` : '');
    drawMe(svg, me ? from : null, me ? G.pos.acc * perM : 0);
  }
  // Hint in range: the nearest kadr not heard yet (current place first) within 35 m (60 m for estimated points), or
  // the place itself within 80 m. Once per kadr, never while something plays, and never starts audio by itself.
  function hintCheck(day) {
    const me = meLL();
    if (!me || !followOn(day.slug)) { G.near = null; return; }
    const s = nowState(day), curPi = s?.pi;
    let best = null;
    day.places.forEach((p, pi) => {
      if (p.noMap) return;
      visOf(day, pi).forEach((k) => {
        if (!k.core || !k.ll || heard(day.slug, k)) return;
        const d = hav(me, k.ll);
        if (d <= (k.est ? 60 : 35)) { const sc = d + (pi === curPi ? 0 : 1000); if (!best || sc < best.sc) best = { pi, p, k, d, sc }; }
      });
    });
    if (!best) {
      const pl = day.places.map((p, pi) => ({ p, pi, d: p.ll && !p.noMap ? hav(me, p.ll) : Infinity })).filter((x) => x.d <= 80).sort((a, b) => a.d - b.d)[0];
      const pn = pl && placeNow(day, pl.pi);
      if (pn && !heard(day.slug, pn.k)) best = { pi: pl.pi, p: pl.p, k: pn.k, d: pl.d, place: true };
    }
    G.near = best ? best.k.key : null;
    if (!best) return;
    const playing = cur && au.src && !au.paused && !au.ended;
    // With the walking card open, only its target counts (the card highlights "Jesteśmy"); no other proposals.
    if (!$('#dkCard').hidden) { hideHint(); return; }
    const cardSame = false;
    const onItsPage = view.slug === day.slug && view.pi === best.pi && view.kn === best.p.kadry.indexOf(best.k) + 1;
    if (onItsPage && G.hint === best.k.key) hideHint();
    if (playing || cardSame || onItsPage || G.hinted.has(best.k.key)) return;
    G.hinted.add(best.k.key);
    showHint(day, best);
  }
  function showHint(day, b) {
    const el = $('#hint'), k = b.k, vis = visOf(day, b.pi);
    const run = k.quiet ? packRun(day, b.pi, k) : [];
    const acts = k.quiet && run.length
      ? `<button type="button" class="btn btn-saf" data-act="pack" data-keys="${run.map((x) => x.key).join(',')}">${icon('play')}${run.length > 1 ? `Przed wejściem: ${run[0].n}–${run[run.length - 1].n}` : 'Przed wejściem'}</button><a class="btn btn-ghost" href="${kUrl(day.slug, b.pi, b.p, k)}/czytaj">${icon('book')}Czytaj w środku</a>`
      : `<button type="button" class="btn btn-saf" data-act="hintplay" data-pi="${b.pi}" data-key="${k.key}">${icon('play')}Posłuchajcie</button>`;
    el.innerHTML = `<p class="hl1">${icon('pin')}${b.place ? `Jesteście przy: ${esc(b.p.short)}` : 'Jesteście przy kadrze'}</p><p class="hl2">${k.n}. ${esc(k.title)}</p><div class="hacts">${acts}<button type="button" class="hx" data-act="hintx">Nie teraz</button></div>`;
    el.hidden = false;
    G.hint = k.key; $('#hintBg').hidden = false;
    try { navigator.vibrate?.([120, 60, 120]); } catch (e) { /* no vibration */ }
  }
  function hideHint() { const el = $('#hint'); if (el) { el.hidden = true; el.innerHTML = ''; } const bg = $('#hintBg'); if (bg) bg.hidden = true; G.hint = null; }
  function geoNow() {
    G.raf = 0;
    const day = curDay();
    if (!day) return;
    drawDots(day);
    hintCheck(day);
    $$('[data-nav]').forEach((el) => { el.innerHTML = navHtml(day); });
    const sc = nowState(day), cardUp = !$("#dkCard").hidden && !cardThin && sc;
    if (cardUp && wantsMap(day, sc) !== !!$("#mm")) { syncUI(); return; }
    const arr = !!(cardUp && sc.st === "walk" && G.near && sc.k && G.near === sc.k.key && meLL() && sc.k.ll && hav(meLL(), sc.k.ll) < 20);
    if (cardUp && arr !== !!$("#kw.look")) { syncUI(); return; }
    updateMini(day);
    const kd = $("#kdist"); if (kd && sc) kd.innerHTML = kdistHtml(day, sc);
    const dn = $('#dkNav'); if (dn && !dn.hidden) dn.innerHTML = navHtml(day);
    const tt = $('#thinTxt'), tg = G.pos && tt && navTarget(day);
    if (tg) { const d2 = distLine(tg); tt.textContent = d2.m < 15 ? 'Jesteście na miejscu' : `jeszcze ${distTxt(d2.m)} · ok. ${Math.max(1, Math.round(d2.m * 1.3 / 75))} min`; $('#thinDist').innerHTML = arrowHtml(d2.b); }

    // Walking card: highlight "Jesteśmy" when the target kadr is in range.
    const nb2 = $('#dkCard [data-act="now"]'), s = nowState(day);
    if (nb2) { const on = !!(G.near && s?.k && G.near === s.k.key); nb2.classList.toggle('near', on); const kl = $('#dkCard .kl'); if (kl && on) kl.textContent = nearLabel(s); }
    $$('.follow-btn').forEach((b) => { const on = followOn(day.slug); b.setAttribute('aria-pressed', String(on)); b.lastChild.textContent = on ? 'Śledzenie włączone' : 'Śledź mnie'; });
  }
  const geoSoon = () => { if (!G.raf) G.raf = requestAnimationFrame(geoNow); };

  // ---------- feedback ----------
  function feedback(day, key, v) {
    const all = LS.get('fb', {}), id = day.slug + '/' + key;
    const x = findK(day, key);
    if (all[id]?.v === v) delete all[id];
    else all[id] = { v, d: day.title, p: x.p.name, k: `${x.k.n}. ${x.k.title}`, t: new Date().toISOString().slice(0, 16) };
    LS.set('fb', all);
    $$(`[data-act="fb"][data-key="${key}"]`).forEach((b) => b.setAttribute('aria-pressed', String(all[id]?.v === b.dataset.v)));
  }
  async function exportFb() {
    const all = LS.get('fb', {});
    const text = 'Opinie z przewodnika\n' + Object.values(all).map((f) => `${f.t} | ${f.d} | ${f.p} | ${f.k} | ${f.v === 'ok' ? 'Znaleźliśmy' : 'Nudne albo błąd'}`).join('\n');
    let ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; } catch (e) {
      const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select();
      try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
      ta.remove();
    }
    $$('#exst').forEach((st) => { st.textContent = ok ? 'Skopiowane do schowka: wklejcie Jarvisowi.' : text; });
  }

  // ---------- where am I (on request only) ----------
  function gps(day) {
    const t = $('#gpst');
    if (!navigator.geolocation) { t.textContent = 'Ta przeglądarka nie podaje lokalizacji.'; return; }
    t.textContent = 'Szukam sygnału GPS…';
    navigator.geolocation.getCurrentPosition((pos) => {
      const p = [pos.coords.latitude, pos.coords.longitude], ov = $('main .ov'), me = ov && $('#me', ov);
      if (ov && me) {
        const lat0 = +ov.dataset.lat0, lon0 = +ov.dataset.lon0, k = +ov.dataset.k;
        const x = (p[1] - lon0) * 111320 * Math.cos(lat0 * Math.PI / 180) * k, y = (lat0 - p[0]) * 110540 * k;
        me.setAttribute('transform', `translate(${x.toFixed(1)},${y.toFixed(1)})`); me.style.display = '';
      }
      const near = day.places.map((pl, i) => ({ pl, i, d: pl.ll ? hav(p, pl.ll) : Infinity })).sort((a, b) => a.d - b.d)[0];
      if (!near || !isFinite(near.d)) { t.textContent = 'Pozycja ustalona.'; return; }
      $$('.prow').forEach((r) => r.classList.toggle('here', +r.dataset.pi === near.i));
      t.innerHTML = `Jesteście ${distTxt(near.d)} od: <a href="#/${day.slug}/${near.i}">${esc(near.pl.num)}. ${esc(near.pl.name)}</a> (dokładność ${Math.round(pos.coords.accuracy)}${NB}m)`;
    }, (e) => { t.textContent = e.code === 1 ? 'Brak zgody na lokalizację. Przewodnik działa bez niej.' : 'Nie udało się ustalić pozycji. Spróbujcie na otwartej przestrzeni.'; }, { enableHighAccuracy: true, maximumAge: 30000, timeout: 30000 });
  }

  // ---------- clicks ----------
  document.addEventListener('click', (e) => {
    const day = view.slug && DAYS[view.slug];
    const zoomOpen = !$('#zoom').hidden;
    const gl = e.target.closest('.gt');
    if (gl && day) { e.preventDefault(); e.stopPropagation(); openGloss(day, +gl.dataset.g); return; }
    const cl = e.target.closest('.cl');
    if (cl && day && !cl.closest('.reader:not(.src)')) { openReceipt(day, cl); return; }
    const pin = e.target.closest('svg .pin');
    if (pin && day) {
      e.preventDefault();
      if (zoomOpen && Z) { const i = pin.dataset.k != null ? +pin.dataset.k : pin.dataset.pi != null ? +pin.dataset.pi : null; if (i != null) Z.select(i); return; }
      if (pin.dataset.pi != null) { placeSheet(day, +pin.dataset.pi); return; }
      const p = day.places[view.pi];
      const k = pin.dataset.k != null ? p?.kadry[+pin.dataset.k] : p?.kadry.find((x) => x.key === pin.dataset.go);
      if (k) kadrSheet(day, view.pi, k);
      else if (/^#\/[^/]+\/\d+$/.test(pin.getAttribute('href') || '')) location.hash = pin.getAttribute('href');
      return;
    }
    const a = e.target.closest('[data-act]');
    if (!a) return;
    const act = a.dataset.act;
    if (act === 'dl') download(a.dataset.slug || view.slug);
    else if (act === 'now') { const d = day || (LS.get('last', null) && DAYS[LS.get('last', null).slug]) || DAYS[currentDayEntry()?.slug]; if (d) doNow(d); }
    else if (act === 'play' && day) play(day.slug, +(a.dataset.pi ?? view.pi), a.dataset.key, +a.dataset.li);
    else if (act === 'playk') { const d = DAYS[(LS.get('last', null) || {}).slug] || day; if (d) play(d.slug, +a.dataset.pi, a.dataset.key, -1, 0, { follow: true, force: true }); }
    else if (act === 'pack' && (day || curDay())) { const dd = day || curDay(); hideHint(); const keys = a.dataset.keys.split(','); const x = findK(dd, keys[0]); playPack(dd, x.pi, keys.map((k) => findK(dd, k).k)); }
    else if (act === 'pnow' && day) {
      const pn = placeNow(day, view.pi);
      if (!pn) return;
      const p = day.places[view.pi];
      if (pn.run) playPack(day, view.pi, pn.run); else play(day.slug, view.pi, pn.k.key, pn.li ?? -1, pn.pos || 0, { force: true });
      location.hash = kUrl(day.slug, view.pi, p, pn.k);
    } else if (act === 'dmode' && day) {
      const all = LS.get('dmode', {}); all[day.slug] = a.dataset.m; LS.set('dmode', all);
      const pm = LS.get('pmode', {}); for (const k of Object.keys(pm)) if (k.startsWith(day.slug + '/')) delete pm[k]; LS.set('pmode', pm);
      const y = window.scrollY; viewDay(day); window.scrollTo(0, y); requestAnimationFrame(() => { fitAll(); syncUI(); });
    } else if (act === 'pmode' && day) {
      const pm = LS.get('pmode', {}); pm[day.slug + '/' + view.pi] = a.dataset.m; LS.set('pmode', pm);
      const y = window.scrollY; viewPlace(day, view.pi); window.scrollTo(0, y); requestAnimationFrame(() => { fitAll(); syncUI(); });
    } else if (act === 'showhidden') { const h = $('#hiddenRows'); h.hidden = !h.hidden; }
    else if (act === 'fb' && day) feedback(day, a.dataset.key, a.dataset.v);
    else if (act === 'export') exportFb();
    else if (act === 'gps' && day) gps(day);
    else if (act === 'credit') { const c = a.nextElementSibling; c.hidden = !c.hidden; }
    else if (act === 'kcred') { const c = $('#kcred'); c.hidden = !c.hidden; }
    else if (act === 'more') { const t = $('#ktxt'); t.classList.toggle('clamp'); a.innerHTML = t.classList.contains('clamp') ? `${icon('chevd')}Czytaj całość` : `${icon('chevd')}Zwiń tekst`; }
    else if (act === 'tlall') { $$('.tl li[data-more]', a.parentElement).forEach((li) => { li.hidden = false; }); a.remove(); }
    else if (act === 'tlsrc' && day) { const tl = view.pi != null ? day.places[view.pi].timeline : day.places.filter((p) => p.noMap).flatMap((p) => p.timeline || []); const en = tl[+a.dataset.i]; if (en) openSheet(`${esc(en.year)}: ${esc(en.title)}`, factHtml({ c: en.text, q: en.q, u: en.u, n: en.n })); }
    else if (act === 'fact' && day) openReceipt(day, a);
    else if (act === 'glossary' && day) openSheet('Słowniczek', glossaryHtml(day.places.flatMap((p) => p.glossary || [])));
    else if (act === 'zoom') { const w = $(`[data-svg="${a.dataset.what}"] svg`); if (w) openZoom(w, a.dataset.what === 'map' ? 'Mapa dnia' : 'Plan: ' + (day?.places[view.pi]?.short || ''), { day, pi: view.pi }); }
    else if (act === 'kplan' && day) { const t = document.createElement('div'); t.innerHTML = day.places[view.pi].plan.svg; markPinsIn(t, day, view.pi); openZoom(t.firstElementChild, 'Plan: ' + day.places[view.pi].short, { day, pi: view.pi, focus: +a.dataset.k }); }
    else if (act === 'ktext') { const t = $('#ktxt'); if (t) { t.classList.remove('clamp'); t.scrollIntoView({ block: 'start' }); window.scrollBy(0, -70); } }
    else if (act === 'zstop' && Z) Z.select(+a.dataset.i);
    else if (act === 'zin' && Z) { const r = Z.svg.getBoundingClientRect(); Z.zoomAt(Z.st.k * 1.6, r.left + r.width / 2, r.top + r.height / 2); }
    else if (act === 'zout' && Z) { const r = Z.svg.getBoundingClientRect(); Z.zoomAt(Z.st.k / 1.6, r.left + r.width / 2, r.top + r.height / 2); }
    else if (act === 'zfit' && Z) Z.fit();
    else if (act === 'zclose') closeZoom();
    else if (act === 'sclose') closeSheet();
    else if (act === 'menu') openMenu();
    else if (act === 'files') openMenu();
    else if (act === 'theme') { applyTheme(a.dataset.v); $$('[data-act="theme"]').forEach((b) => b.setAttribute('aria-pressed', String(b === a))); requestAnimationFrame(fitAll); }
    else if (act === 'rate') { const r = +a.dataset.v; LS.set('rate', r); au.playbackRate = au.defaultPlaybackRate = r; $$('[data-act="rate"]').forEach((b) => b.setAttribute('aria-pressed', String(b === a))); }
    else if (act === 'full') { if (cur) fullPlayer(); else { const l = LS.get('last', null); if (l && DAYS[l.slug]) { const x = findK(DAYS[l.slug], l.key); if (x) location.hash = kUrl(l.slug, x.pi, x.p, x.k); } } }
    else if (act === 'toggle') dockPlay();
    else if (act === 'b15') back15();
    else if (act === 'f15') fwd15();
    else if (act === 'next') step(1);
    else if (act === 'prev') step(-1);
    else if (act === 'cardx') { cardOpen = false; syncUI(); }
    else if (act === 'toastx') $('#toast').hidden = true;
    else if (act === 'follow') { const d = day || curDay(); if (!d) return; const on = !followOn(d.slug); setFollow(d.slug, on); if (on) { askCompass(); G.started = Date.now(); G.hinted.clear(); startWatch(); } else followOff(d.slug); geoNow(); syncUI(); }
    else if (act === 'hintplay') { const d = curDay(); hideHint(); if (d) play(d.slug, +a.dataset.pi, a.dataset.key, -1, 0, { follow: true, force: true }); }
    else if (act === 'hintx') hideHint();
    else if (act === 'cardthin') { cardThin = true; syncUI(); geoSoon(); }
    else if (act === 'cardfull') { cardThin = false; syncUI(); geoSoon(); }
    else if (act === 'kwmore') $('#kw')?.classList.toggle('open');
    else if (act === 'rdsrc') { const on = !LS.get('rdsrc', false); LS.set('rdsrc', on); $('.reader').classList.toggle('src', on); a.setAttribute('aria-pressed', String(on)); a.innerHTML = icon('source') + (on ? 'Ukryj źródła zdań' : 'Pokaż źródła zdań'); }
  });
  document.addEventListener('change', (e) => {
    const c = e.target.closest('[data-act="find"]');
    if (c) { const all = LS.get('find', {}); if (c.checked) all[c.dataset.id] = 1; else delete all[c.dataset.id]; LS.set('find', all); }
  });
  // Swipe left/right between kadry (not on the photo strip).
  let sx = null, sy = 0;
  app.addEventListener('touchstart', (e) => { if (view.kn == null || e.target.closest('.gal,.mapwrap,input')) { sx = null; return; } sx = e.touches[0].clientX; sy = e.touches[0].clientY; }, { passive: true });
  app.addEventListener('touchend', (e) => {
    if (sx == null) return;
    const dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy; sx = null;
    if (Math.abs(dx) < 70 || Math.abs(dy) > 50) return;
    const l = $(dx < 0 ? '.knav a.nx, .rd-nav a.nx' : '.knav a:first-child, .rd-nav a:first-child');
    if (l) location.hash = l.getAttribute('href');
  }, { passive: true });

  // ---------- app updates: offered, never forced ----------
  if ('serviceWorker' in navigator) {
    let waiting = null, wanted = false;
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
      const offer = (w) => { if (w && navigator.serviceWorker.controller) { waiting = w; $('#upd').hidden = false; } };
      offer(reg.waiting);
      reg.addEventListener('updatefound', () => { const w = reg.installing; w && w.addEventListener('statechange', () => { if (w.state === 'installed') offer(w); }); });
      document.addEventListener('visibilitychange', () => { if (!document.hidden && navigator.onLine) reg.update().catch(() => {}); });
    }).catch(() => { /* no offline shell: the page still works online */ });
    $('#updb').addEventListener('click', () => { if (waiting) { wanted = true; waiting.postMessage('skip'); } });
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (wanted) location.reload(); });
  }

  loadDays().then(async () => {
    // The last listened day is loaded up front, so the dock can offer "continue" anywhere.
    const l = LS.get('last', null);
    if (l && isDl(l.slug)) { try { await loadDay(l.slug); } catch (e) { /* not available */ } }
    route();
  });
})();
