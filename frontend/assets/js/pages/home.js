/* =====================================================================
   HOME: a dynamic page. Each section has a display condition (from the spec):
     Hero ................ always
     Announcement banner . only when an active announcement exists
     Countdown ........... until the fest starts
     Next activity ....... during the fest (replaces the countdown automatically)
     Featured events ..... when published featured events exist
     Stalls preview ...... when published stalls exist
     Schedule preview .... when upcoming schedule exists
     Sponsors ............ when sponsor data is configured
     Footer .............. always
   ===================================================================== */
(function () {
  'use strict';
  const F = window.Fest;
  const { esc, $, fmt, now, ts } = F;

  /* ---------- sections ---------- */
  function banner(b) {
    const active = b.announcements.filter(a => F.annActive(a)).sort(F.annSort);
    let dismissed = [];
    try { dismissed = JSON.parse(sessionStorage.getItem('hh-dismissed') || '[]'); } catch (e) { /* ignore */ }
    const top = active.find(a => !dismissed.includes(a.id ?? a.title));
    if (!top) return '';
    const link = F.safeUrl(top.link_url);
    const more = active.length - 1;
    return `<div class="strip g ${top.priority === 'urgent' ? 'urgent' : ''}" id="strip" role="region" aria-label="Announcement">
      <div class="in">
        <span class="tag"><i></i>${top.priority === 'urgent' ? 'Urgent' : 'Update'}</span>
        <p>${esc(top.title)}${top.body ? ` <span>${esc(top.body)}</span>` : ''}</p>
        ${link ? `<a href="${esc(link)}"${F.extAttrs(link)}>${esc(top.link_label || 'Open')} →</a>` : ''}
        ${more > 0 ? `<a href="announcements.html">+${more} more</a>` : ''}
        <button class="x" type="button" data-id="${esc(top.id ?? top.title)}" aria-label="Dismiss announcement">×</button>
      </div></div>`;
  }

  function hero(b) {
    const s = b.settings;
    const [l1, l2] = s.title_lines || [s.short_name || 'FEST', ''];
    const stats = [
      [b.events.length, 'Events'], [b.stalls.length, 'Stalls'],
      [b.days.length, b.days.length === 1 ? 'Day' : 'Days'], [s.prize_pool, 'Prize pool']
    ].filter(([v]) => v);
    const kicker = [s.starts_at && s.ends_at ? fmt.range(s.starts_at, s.ends_at) : '', s.venue, s.entry_note].filter(Boolean).join(' · ');
    return `<header class="hero g dots" id="top"><div class="in">
      <div class="hero-copy">
        <p class="mono kick">${esc(kicker)}</p>
        <h1>${esc(l1)} <span>${esc(l2)}</span></h1>
        <p class="tagline">${esc(s.tagline)}</p>
        ${s.intro ? `<p class="lede">${esc(s.intro)}</p>` : ''}
        <div id="fest-state" aria-live="polite"></div>
        <div class="ctas"><a class="btn" href="register.html">Register for Fest</a><a class="btn alt" href="events.html">See all events</a></div>
        ${s.fee_internal && s.fee_external ? `<p class="pass-note" style="margin-top:10px">Fest fee ${esc(s.currency_symbol || '₹')}${esc(s.fee_internal)} for students of this university, ${esc(s.currency_symbol || '₹')}${esc(s.fee_external)} for other colleges · one fee covers every event.</p>` : ''}
        ${stats.length ? `<div class="chips">${stats.map(([v, l]) => `<div><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join('')}</div>` : ''}
      </div>
      <figure class="poster">
        <div class="poster-art">
          <div class="poster-sun"></div>
          <span class="poster-k" aria-hidden="true">${esc(s.short_name || '')}</span>
          <svg viewBox="0 0 200 240" aria-hidden="true" fill="none" stroke="#F4E8D6" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M112.2 51.1A70 70 0 0 1 165.8 143.9M153.6 165A70 70 0 0 1 46.4 165M34.2 143.9A70 70 0 0 1 87.8 51.1"/><path d="M175.8 136.9 165.8 143.9 162.6 132.1M47.5 177.2 46.4 165 58.2 168.2M76.7 45.9 87.8 51.1 79.2 59.7"/><circle cx="100" cy="120" r="48" stroke-width="1" opacity=".5"/><text x="100" y="131" text-anchor="middle" fill="#F4E8D6" stroke="none" font-family="Syncopate, sans-serif" font-weight="700" font-size="28">3.AI</text></svg>
        </div>
        <figcaption class="poster-cap mono"><span>Edition ${esc((s.edition || '').replace('/', ''))}</span><span>Make · Sell · Prove</span></figcaption>
        ${s.poster_stamp ? `<div class="stamp">${esc(s.poster_stamp)}</div>` : ''}
      </figure>
    </div></header>`;
  }

  const band = s => (s.marquee && s.marquee.length)
    ? `<div class="band" aria-hidden="true"><div>${[...s.marquee, ...s.marquee].map(w => `<span>${esc(w)}</span>`).join('')}</div></div>` : '';

  function about(s) {
    const p = s.about_panels || [];
    if (!p.length) return '';
    return `<section class="sec g" id="about"><div class="in">
      <div class="sec-head"><div><p class="mono kick">Part I // The fest</p><h2>What is ${esc(s.short_name || 'the fest')}?</h2></div><p>${esc(s.core_message || '')}</p></div>
      <div class="panels">${p.slice(0, 3).map((x, i) => `<article class="panel"><span class="k" aria-hidden="true">${esc(x.glyph || '')}</span>
        <p class="mono">Panel ${F.pad(i + 1)} · ${esc(x.label)}</p>
        ${x.quote ? `<blockquote>“${esc(x.quote)}”</blockquote>` : `<h3>${esc(x.title)}</h3><p>${esc(x.text)}</p>`}</article>`).join('')}</div>
    </div></section>`;
  }

  function featured(b) {
    // Featured events if any are flagged; otherwise all events (a small fest shows every challenge).
    const flagged = b.events.filter(e => e.is_featured);
    const list = flagged.length ? flagged : b.events;
    if (!list.length) return '';
    return `<section class="sec g dots inkbg" id="featured"><div class="in">
      <div class="sec-head"><div><p class="mono kick">Part II // The challenges</p><h2>${flagged.length ? 'Featured events' : `${list.length} challenges`}</h2></div><a class="more" href="events.html">All ${b.events.length} events →</a></div>
      <div class="cards">${list.slice(0, 6).map(F.eventCard).join('')}</div>
    </div></section>`;
  }

  function stalls(b) {
    if (!b.stalls.length) return '';
    return `<section class="sec g" id="stalls"><div class="in">
      <div class="sec-head"><div><p class="mono kick">Part III // On campus</p><h2>Stalls &amp; showcases</h2></div><a class="more" href="stalls.html">All ${b.stalls.length} stalls →</a></div>
      <div class="cards">${b.stalls.slice(0, 3).map(F.stallCard).join('')}</div>
    </div></section>`;
  }

  function schedule(b) {
    const up = b.schedule.filter(x => F.slotStatus(x) !== 'done');
    if (!up.length) return '';
    const nextIdx = up.findIndex(x => F.slotStatus(x) === 'upcoming');
    return `<div class="in">
      <div class="sec-head"><div><p class="mono kick">Part IV // Coming up</p><h2>On the schedule</h2></div><a class="more" href="schedule.html">Full schedule →</a></div>
      <ol class="sched compact">${up.slice(0, 5).map((x, i) => F.schedRow(x, { next: i === nextIdx, showDay: true })).join('')}</ol>
    </div>`;
  }

  function sponsors(b) {
    if (!b.sponsors.length) return '';
    return `<section class="sec g" id="sponsors"><div class="in">
      <div class="sec-head"><div><p class="mono kick">Part V // Backed by</p><h2>Our sponsors</h2></div><p>The partners who make ${esc(b.settings.short_name || 'the fest')} possible.</p></div>
      ${F.sponsorWall(b.sponsors)}
    </div></section>`;
  }

  /* ---------- live state: countdown → next activity → ended ---------- */
  function stateHTML(b, phase) {
    const s = b.settings;
    if (phase === 'before') {
      return `<p class="mono dim count-label">${esc(s.short_name || 'The fest')} begins in</p>
        <div class="count" role="timer" aria-label="Time until the fest starts">
          <div><b id="cd-d">00</b><small>DAYS</small></div><div><b id="cd-h">00</b><small>HRS</small></div>
          <div><b id="cd-m">00</b><small>MIN</small></div><div><b id="cd-s">00</b><small>SEC</small></div></div>`;
    }
    if (phase === 'live') {
      const live = b.schedule.filter(x => F.slotStatus(x) === 'live');
      const next = b.schedule.find(x => F.slotStatus(x) === 'upcoming');
      const card = (x, isLive) => {
        const href = x.event ? F.eventUrl(x.event.slug) : 'schedule.html';
        return `<a class="nowcard${isLive ? ' live' : ''}" href="${href}">
          <span class="mono">${isLive ? `<i class="pulse"></i>Live now${live.length > 1 ? ` · +${live.length - 1} more` : ''}` : `Up next · ${esc(fmt.time(x.starts_at))}`}</span>
          <b>${esc(x.title)}</b><span>${esc(x.venue || '')}${isLive ? ` · until ${esc(fmt.time(x.ends_at))}` : ''}</span></a>`;
      };
      const cards = [live.length ? card(live[live.length - 1], true) : '', next ? card(next, false) : ''].filter(Boolean);
      if (!cards.length) return `<div class="ended"><b>The fest is on</b><span class="dim">Check the schedule for what is happening around campus.</span></div>`;
      return `<div class="nowbox">${cards.join('')}</div>`;
    }
    return `<div class="ended"><p class="mono kick" style="margin:0 0 6px">That’s a wrap</p><b>${esc([s.short_name, s.edition].filter(Boolean).join(' '))} is over.</b>
      <span class="dim">Thank you for taking part. ${s.socials && s.socials.length ? 'Photos and results are on our socials.' : ''}</span></div>`;
  }

  function startClock(b) {
    const box = $('#fest-state'); const s = b.settings;
    if (!box || !s.starts_at || !s.ends_at) return;
    let phase = null, lastFull = 0;
    const tick = () => {
      const p = F.festPhase(s), t = now();
      // Re-render on a phase change, and every 30s while live so "Live now / Up next" stays current.
      if (p !== phase || (p === 'live' && t - lastFull > 30000)) {
        const changed = phase !== null && p !== phase;
        phase = p; lastFull = t; box.innerHTML = stateHTML(b, p);
        if (changed) refreshSchedule(b);
      }
      if (p === 'before') {
        const c = F.split(ts(s.starts_at) - t);
        $('#cd-d').textContent = F.pad(c.d); $('#cd-h').textContent = F.pad(c.h);
        $('#cd-m').textContent = F.pad(c.m); $('#cd-s').textContent = F.pad(c.s);
      }
    };
    tick(); setInterval(tick, 1000);
    setInterval(() => refreshSchedule(b), 60000);
  }

  function refreshSchedule(b) {
    const sec = $('#home-sched'); if (!sec) return;
    const html = schedule(b);
    sec.hidden = !html; sec.innerHTML = html;
  }

  F.boot('home', (b, main) => {
    const s = b.settings;
    document.title = `${s.short_name || 'Fest'} ${s.edition || ''} · ${s.tagline || ''}`.trim();
    main.innerHTML = [
      banner(b), hero(b), band(s), about(s), featured(b), stalls(b),
      `<section class="sec g dots inkbg" id="home-sched"></section>`,
      sponsors(b)
    ].join('');
    refreshSchedule(b);
    startClock(b);
    const strip = $('#strip');
    if (strip) strip.querySelector('.x').onclick = e => {
      try { const d = JSON.parse(sessionStorage.getItem('hh-dismissed') || '[]'); d.push(e.currentTarget.dataset.id); sessionStorage.setItem('hh-dismissed', JSON.stringify(d)); } catch (err) { /* ignore */ }
      strip.remove();
    };
  });
})();
