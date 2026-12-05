/* =====================================================================
   CORE: shared helpers, time logic, site shell and UI components.
   Every string that came from the database goes through esc() before it
   reaches innerHTML, and every URL goes through safeUrl(). Admin-entered
   content is untrusted.
   ===================================================================== */
(function () {
  'use strict';
  const CFG = window.FEST_CONFIG || {};
  const TZ = CFG.timezone || 'Asia/Kolkata';

  /* ---------- DOM + safety ---------- */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ESC[c]);
  /* Relative links pass; absolute links must use a safe protocol. Blocks javascript: and data: URLs. */
  function safeUrl(u) {
    u = String(u || '').trim();
    if (!u) return '';
    if (!/^[a-z][a-z0-9+.-]*:/i.test(u)) return u; // relative or //host
    try { return ['https:', 'http:', 'mailto:', 'tel:'].includes(new URL(u).protocol) ? u : ''; } catch (e) { return ''; }
  }
  const isExternal = u => /^(https?:)?\/\//i.test(u);
  const extAttrs = u => isExternal(u) ? ' target="_blank" rel="noopener noreferrer"' : '';
  const paras = t => String(t || '').split(/\n\s*\n/).map(p => p.trim()).filter(Boolean).map(p => `<p>${esc(p)}</p>`).join('');
  const pad = n => String(n).padStart(2, '0');
  const eventUrl = slug => `event.html?e=${encodeURIComponent(slug)}`;

  /* ---------- time (always shown in IST, whatever the visitor's timezone) ----------
     Add ?now=2026-12-12T19:00:00+05:30 to any URL to preview the site at that moment.
     Useful for testing the countdown → live → ended transitions before the fest. */
  let offset = 0;
  const forced = new URLSearchParams(location.search).get('now');
  if (forced && !isNaN(Date.parse(forced))) offset = Date.parse(forced) - Date.now();
  const now = () => Date.now() + offset;
  const ts = x => (x ? Date.parse(x) : NaN);

  const fmts = {};
  const F = (k, o) => (fmts[k] ||= new Intl.DateTimeFormat('en-IN', { timeZone: TZ, ...o }));
  const parts = (k, o, t) => Object.fromEntries(F(k, o).formatToParts(new Date(t)).map(p => [p.type, p.value]));
  const fmt = {
    time: t => F('t', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(t)),
    date: t => F('d', { weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(t)),
    dm: t => F('dm', { day: 'numeric', month: 'short' }).format(new Date(t)),
    full: t => F('f', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(t)),
    range(a, b) {
      const o = { day: 'numeric', month: 'short', year: 'numeric' };
      const x = parts('r', o, a), y = parts('r', o, b);
      if (x.year !== y.year) return `${x.day} ${x.month} ${x.year} – ${y.day} ${y.month} ${y.year}`;
      if (x.month !== y.month) return `${x.day} ${x.month} – ${y.day} ${y.month} ${y.year}`;
      return x.day === y.day ? `${x.day} ${x.month} ${x.year}` : `${x.day}–${y.day} ${x.month} ${x.year}`;
    },
    rel(t) {
      const rtf = (fmts.rel ||= new Intl.RelativeTimeFormat('en', { numeric: 'auto' }));
      const d = (ts(t) - now()) / 1000, a = Math.abs(d);
      if (a < 60) return 'just now';
      if (a < 3600) return rtf.format(Math.round(d / 60), 'minute');
      if (a < 86400) return rtf.format(Math.round(d / 3600), 'hour');
      return rtf.format(Math.round(d / 86400), 'day');
    }
  };
  const split = ms => { const s = Math.max(0, Math.floor(ms / 1000)); return { d: Math.floor(s / 86400), h: Math.floor(s % 86400 / 3600), m: Math.floor(s % 3600 / 60), s: s % 60 }; };

  /* ---------- status logic ---------- */
  function festPhase(s, t = now()) {
    if (t < ts(s.starts_at)) return 'before';
    if (t < ts(s.ends_at)) return 'live';
    return 'after';
  }
  function slotStatus(x, t = now()) {
    if (t >= ts(x.ends_at)) return 'done';
    if (t >= ts(x.starts_at)) return 'live';
    return 'upcoming';
  }
  function regStatus(e, t = now()) {
    if (!safeUrl(e.registration_url)) return { k: 'soon', label: 'Registration opens soon' };
    const deadline = ts(e.registration_deadline) || ts(e.starts_at);
    if (!e.registration_open || t >= deadline) return { k: 'closed', label: 'Registration closed' };
    const left = deadline - t;
    if (left < 72 * 3600e3) return { k: 'open hot', label: `Closes ${fmt.rel(deadline)}`, deadline };
    return { k: 'open', label: 'Registration open', deadline };
  }
  const PRIO = { urgent: 0, high: 1, normal: 2 };
  const annActive = (a, t = now()) => (!a.starts_at || ts(a.starts_at) <= t) && (!a.ends_at || t < ts(a.ends_at));
  const annSort = (a, b) => (PRIO[a.priority] ?? 2) - (PRIO[b.priority] ?? 2) || (b.pinned - a.pinned) || ts(b.starts_at) - ts(a.starts_at);

  /* ---------- components ---------- */
  /* Short "when" text for an event. Events may be published before their time is fixed. */
  const whenShort = e => e.timed ? `Day ${e.day} · ${fmt.time(e.starts_at)}` : (e.when_note || 'To be announced');

  function art({ glyph, image, variant = 0, no, featured, alt = '' }) {
    const img = safeUrl(image);
    return `<div class="art v${variant}${img ? ' has-img' : ''}">
      ${img ? `<img src="${esc(img)}" alt="${esc(alt)}" loading="lazy" decoding="async">` : `<span class="art-g" aria-hidden="true">${esc(glyph || '•')}</span>`}
      ${no ? `<span class="art-no">No. ${pad(no)}</span>` : ''}
      ${featured ? '<span class="feat">★ Featured</span>' : ''}
    </div>`;
  }
  const regChip = r => `<span class="reg ${r.k}"><i></i>${esc(r.label)}</span>`;

  function eventCard(e) {
    return `<article class="ecard">
      ${art({ glyph: e.glyph || e.cat.glyph, image: e.image_url, variant: e.variant, no: e.no, featured: e.is_featured, alt: e.title })}
      <div class="ecard-body">
        <p class="mono cat">${esc(e.cat.name)}</p>
        <h3><a href="${eventUrl(e.slug)}">${esc(e.title)}</a></h3>
        <p class="tl-line">${esc(e.tagline)}</p>
        <dl class="meta">
          <div><dt>When</dt><dd>${esc(whenShort(e))}</dd></div>
          <div><dt>Team</dt><dd>${esc(e.team_size || '—')}</dd></div>
          ${e.prize ? `<div><dt>Prize</dt><dd>${esc(e.prize)}</dd></div>` : ''}
        </dl>
        <div class="ecard-foot">${regChip(regStatus(e))}<span class="mono" aria-hidden="true">Details →</span></div>
      </div>
    </article>`;
  }

  const STALL_CATS = { food: 'Food', merch: 'Merch', games: 'Games', clubs: 'Clubs' };
  function stallCard(x) {
    return `<article class="scard">
      <div style="position:relative">
        <div class="noren" aria-hidden="true"></div>
        ${art({ glyph: x.glyph, image: x.image_url, variant: x.variant, alt: x.name })}
        ${x.stall_number ? `<span class="sno">${esc(x.stall_number)}</span>` : ''}
      </div>
      <div class="scard-body">
        <p class="mono kick" style="margin:0">${esc(STALL_CATS[x.category] || x.category || 'Stall')}</p>
        <h3>${esc(x.name)}</h3>
        <p>${esc(x.description)}</p>
        ${x.location ? `<p class="loc">${esc(x.location)}</p>` : ''}
      </div>
    </article>`;
  }

  function schedRow(x, { next = false, showDay = false } = {}) {
    const st = slotStatus(x);
    const cls = st === 'live' ? 'is-live' : st === 'done' ? 'is-done' : next ? 'is-next' : '';
    const badge = st === 'live' ? '<span class="badge"><i class="pulse"></i>Live now</span>'
      : st === 'done' ? '<span class="badge">Done</span>'
      : next ? '<span class="badge">Up next</span>' : '';
    const title = x.event ? `<a href="${eventUrl(x.event.slug)}">${esc(x.title)}</a>` : esc(x.title);
    return `<li class="sl ${cls}">
      <time datetime="${esc(x.starts_at)}">${esc(fmt.time(x.starts_at))}<small>${showDay ? `Day ${x.day} · ` : ''}to ${esc(fmt.time(x.ends_at))}</small></time>
      <div><b>${title}</b>${x.description ? `<span class="d">${esc(x.description)}</span>` : ''}${x.venue ? `<span class="v">${esc(x.venue)}</span>` : ''}</div>
      ${badge}
    </li>`;
  }

  function annCard(a, past = false) {
    const link = safeUrl(a.link_url);
    const label = { urgent: 'Urgent', high: 'Important', normal: 'Update' }[a.priority] || 'Update';
    return `<article class="ann ${esc(a.priority || 'normal')}${past ? ' past' : ''}">
      <div class="ann-top"><span class="prio">${label}</span><span class="when">${a.pinned && !past ? '<span class="pin">● Pinned · </span>' : ''}Posted ${esc(fmt.rel(a.starts_at))}</span></div>
      <h3>${esc(a.title)}</h3>
      ${a.body ? `<p>${esc(a.body)}</p>` : ''}
      ${link && !past ? `<p><a class="more" href="${esc(link)}"${extAttrs(link)}>${esc(a.link_label || 'Open')} →</a></p>` : ''}
    </article>`;
  }

  function sponsorWall(list) {
    const tiers = [];
    list.forEach(s => { let t = tiers.find(x => x.name === s.tier); if (!t) tiers.push(t = { name: s.tier || 'Partners', items: [] }); t.items.push(s); });
    return tiers.map((t, i) => `<div class="tier t${i}"><h3>${esc(t.name)}</h3><div class="logos">${t.items.map(s => {
      const u = safeUrl(s.website_url), logo = safeUrl(s.logo_url);
      const inner = logo ? `<img src="${esc(logo)}" alt="${esc(s.name)}" loading="lazy">` : esc(s.name);
      return u ? `<a class="logo-box" href="${esc(u)}"${extAttrs(u)}>${inner}</a>` : `<div class="logo-box">${inner}</div>`;
    }).join('')}</div></div>`).join('');
  }

  const stateBox = ({ glyph = '?', title, text = '', action = '' }) =>
    `<div class="state"><span class="k" aria-hidden="true">${esc(glyph)}</span><h3>${esc(title)}</h3>${text ? `<p>${esc(text)}</p>` : ''}${action}</div>`;

  const phead = ({ kicker, title, accent = '', lede = '', bigk = '', crumbs = '' }) =>
    `<header class="phead g dots"><div class="in">
      ${crumbs ? `<p class="mono crumbs">${crumbs}</p>` : ''}
      <p class="mono kick">${esc(kicker)}</p>
      <h1>${esc(title)}${accent ? ` <span>${esc(accent)}</span>` : ''}</h1>
      ${lede ? `<p class="lede">${esc(lede)}</p>` : ''}
      ${bigk ? `<span class="bigk" aria-hidden="true">${esc(bigk)}</span>` : ''}
    </div></header>`;

  /* Accessible tabs: arrow keys move between tabs. */
  function tabs(list, onSelect) {
    const btns = $$('[role="tab"]', list);
    const select = (b, focus) => { btns.forEach(x => { const on = x === b; x.setAttribute('aria-selected', on); x.tabIndex = on ? 0 : -1; }); if (focus) b.focus(); onSelect(b); };
    list.addEventListener('click', e => { const b = e.target.closest('[role="tab"]'); if (b) select(b); });
    list.addEventListener('keydown', e => {
      const i = btns.indexOf(document.activeElement); if (i < 0) return;
      const j = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: btns.length - 1 }[e.key];
      if (j === undefined) return;
      e.preventDefault(); select(btns[(j + btns.length) % btns.length], true);
    });
    return { select };
  }

    /* Announcements flagged "Show as popup" open once per visit (shared with the homepage). */
  function annPopup(bundle) {
    const live = (bundle.announcements || []).filter(a => a.show_popup && annActive(a)).sort(annSort);
    if (!live.length) return;
    const sig = live.map(a => a.id).join(',');
    try { if (sessionStorage.getItem('d3-popup') === sig) return; } catch (e) { /* ignore */ }
    const label = p => ({ urgent: 'Urgent', high: 'Important', normal: 'Update' }[p] || 'Update');
    const items = live.slice(0, 4).map(a => {
      const link = safeUrl(a.link_url);
      return `<div class="annpop-it"><span class="annpop-tag ${esc(a.priority || 'normal')}">${label(a.priority)}</span>
        <h4>${esc(a.title)}</h4>${a.body ? `<p>${esc(a.body)}</p>` : ''}
        ${link ? `<a href="${esc(link)}"${extAttrs(link)}>${esc(a.link_label || 'Read more')} →</a>` : ''}</div>`;
    }).join('');
    const s = bundle.settings || {};
    const wrap = document.createElement('div');
    wrap.className = 'annpop';
    wrap.innerHTML = `<div class="annpop-box" role="dialog" aria-modal="true" aria-label="Announcements">
      <button class="annpop-x" type="button" aria-label="Close">×</button>
      <p class="annpop-kicker">${esc([s.short_name || 'Fest', s.edition || ''].join(' ').trim())} · Live update</p>
      <h3>From the organisers</h3>
      <div class="annpop-list">${items}</div>
      <div class="annpop-actions"><button class="btn" type="button" data-close>Got it</button><a class="annpop-all" href="announcements.html">All updates →</a></div>
    </div>`;
    document.body.appendChild(wrap);
    requestAnimationFrame(() => wrap.classList.add('open'));
    const close = () => {
      wrap.classList.remove('open');
      try { sessionStorage.setItem('d3-popup', sig); } catch (e) { /* ignore */ }
      setTimeout(() => wrap.remove(), 240);
    };
    wrap.querySelector('.annpop-x').onclick = close;
    wrap.querySelector('[data-close]').onclick = close;
    wrap.addEventListener('click', e => { if (e.target === wrap) close(); });
    addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
  }

  /* ---------- shell ---------- */
  const NAV = [['index.html', 'Home', 'home'], ['events.html', 'Events', 'events'], ['schedule.html', 'Schedule', 'schedule'],
    ['stalls.html', 'Stalls', 'stalls'], ['announcements.html', 'Updates', 'announcements'], ['about.html', 'About', 'about']];

  function renderNav(page) {
    const b = CFG.brand || { name: 'FEST', suffix: '' };
    document.body.insertAdjacentHTML('afterbegin', `<a class="skip" href="#main">Skip to content</a>
      <nav class="nav g" id="nav" aria-label="Main"><div class="in">
        <a class="logo" href="index.html"><i></i><span id="brand-name">${esc(b.name)}</span><small id="brand-suffix">${esc(b.suffix)}</small></a>
        <div class="links" id="links">${NAV.map(([h, l, k]) => `<a href="${h}"${k === page ? ' aria-current="page"' : ''}>${l}</a>`).join('')}</div>
        <a class="btn" href="register.html">Register</a>
        <button class="burger" id="burger" type="button" aria-expanded="false" aria-controls="links" aria-label="Menu">☰</button>
      </div></nav>`);
    const nav = $('#nav'), burger = $('#burger');
    burger.onclick = () => { const o = nav.classList.toggle('open'); burger.setAttribute('aria-expanded', o); };
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && nav.classList.contains('open')) { nav.classList.remove('open'); burger.setAttribute('aria-expanded', 'false'); burger.focus(); } });
  }

  function renderFooter(b) {
    const s = (b && b.settings) || {};
    const brand = CFG.brand || {};
    const socials = (s.socials || []).map(x => ({ ...x, url: safeUrl(x.url) })).filter(x => x.url);
    document.body.insertAdjacentHTML('beforeend', `<footer class="g"><div class="in">
      <div class="foot">
        <div><a class="logo" href="index.html"><i></i>${esc(s.short_name || brand.name)}<small>${esc(s.edition || brand.suffix)}</small></a>
          <p>${esc(s.tagline || '')}</p>
          ${socials.length ? `<div class="socials" style="margin-top:16px">${socials.map(x => `<a href="${esc(x.url)}"${extAttrs(x.url)}>${esc(x.label)}</a>`).join('')}</div>` : ''}</div>
        <div><h4>Festival</h4><ul><li><a href="events.html">Events</a></li><li><a href="schedule.html">Schedule</a></li><li><a href="stalls.html">Stalls</a></li><li><a href="announcements.html">Updates</a></li></ul></div>
        <div><h4>Help</h4><ul><li><a href="about.html">About</a></li><li><a href="about.html#faq">FAQ</a></li><li><a href="about.html#contact">Contact</a></li>${s.contact_email ? `<li><a href="mailto:${esc(s.contact_email)}">${esc(s.contact_email)}</a></li>` : ''}</ul></div>
        <div class="game" id="game"><h4>Reflex test</h4><p>Press start, then tap the moment the light turns on.</p>
          <div class="game-stage"><div class="lantern" aria-hidden="true"></div><button type="button" id="g-btn">Start</button></div>
          <p class="game-msg" id="g-msg" aria-live="polite"></p></div>
      </div>
      <div class="legal"><span>© ${new Date(now()).getFullYear()} ${esc(s.org_name || 'Organising Committee')}${s.college_name ? `, ${esc(s.college_name)}` : ''}.</span><span>All illustrations are original.</span></div>
    </div></footer>`);
    reflexGame();
  }

  function reflexGame() {
    const game = $('#game'), gb = $('#g-btn'), gm = $('#g-msg');
    if (!game) return;
    let state = 'idle', timer, litAt, best = null;
    try { best = +localStorage.getItem('hh-best') || null; } catch (e) { /* ignore */ }
    if (best) gm.textContent = `Your best: ${best} ms`;
    gb.onclick = () => {
      if (state === 'idle') {
        state = 'wait'; gb.textContent = 'Wait for it…'; gm.textContent = '';
        timer = setTimeout(() => { state = 'lit'; litAt = performance.now(); game.classList.add('lit'); gb.textContent = 'TAP!'; }, 1200 + Math.random() * 2800);
      } else if (state === 'wait') {
        clearTimeout(timer); state = 'idle'; gb.textContent = 'Try again'; gm.textContent = 'Too soon. The light was still off.';
      } else {
        const ms = Math.round(performance.now() - litAt); game.classList.remove('lit'); state = 'idle'; gb.textContent = 'Play again';
        if (!best || ms < best) { best = ms; try { localStorage.setItem('hh-best', ms); } catch (e) { /* ignore */ } }
        gm.textContent = `${ms} ms. ${ms < 250 ? 'Lightning fast.' : ms < 400 ? 'Quick hands.' : 'Keep practising.'} Best: ${best} ms`;
      }
    };
  }

  /* boot: nav immediately, then data, then the page renders, then the footer. */
  /* opts.staticMain: the page ships its own markup in <main> (the register
     form), so never replace it with loading or error screens. */
  async function boot(page, render, opts = {}) {
    renderNav(page);
    const main = $('#main');
    let bundle = null;
    const slow = opts.staticMain ? 0 : setTimeout(() => {
      main.innerHTML = `<section class="sec g"><div class="in">${stateBox({ glyph: '…', title: 'Waking the server', text: 'The fest server sleeps when nobody visits. Give it up to a minute to start — the page loads by itself.' })}</div></section>`;
    }, 3000);
    try {
      bundle = await window.FestAPI.getBundle();
      clearTimeout(slow);
      const s = bundle.settings;
      if (s.short_name) { $('#brand-name').textContent = s.short_name; $('#brand-suffix').textContent = s.edition || ''; }
      await render(bundle, main);
      setTimeout(() => annPopup(bundle), 1100);
    } catch (err) {
      clearTimeout(slow);
      console.error(err);
      if (opts.staticMain) {
        if (!bundle) await render(null, main);
      } else {
        main.innerHTML = `<section class="sec g"><div class="in">${stateBox({ glyph: '!', title: 'Server is starting up', text: 'The fest site is waking up or briefly offline. Wait a few seconds, then tap Try again — it usually opens on the second attempt.', action: '<button class="btn" type="button" id="retry">Try again</button>' })}</div></section>`;
        $('#retry').addEventListener('click', () => location.reload());
      }
    }
    renderFooter(bundle);
    if (location.hash) { const t = document.getElementById(location.hash.slice(1)); if (t) t.scrollIntoView(); }
  }

  window.Fest = {
    $, $$, esc, safeUrl, extAttrs, paras, pad, eventUrl, now, ts, fmt, split,
    festPhase, slotStatus, regStatus, annActive, annSort, regChip, whenShort,
    art, eventCard, stallCard, schedRow, annCard, sponsorWall, stateBox, phead, tabs, boot, STALL_CATS
  };
})();
