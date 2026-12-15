/* EVENT DETAIL: event.html?e=<slug>. Registration goes through the common fest pass. */
(function () {
  'use strict';
  const F = window.Fest;
  const { esc, $, fmt } = F;

  /* .ics so people can add the event to their phone calendar. */
  function ics(e, s) {
    const d = t => new Date(t).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const x = v => String(v || '').replace(/\\/g, '\\\\').replace(/[;,]/g, m => '\\' + m).replace(/\r?\n/g, '\\n');
    return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Fest Portal//EN', 'CALSCALE:GREGORIAN', 'BEGIN:VEVENT',
      `UID:${e.slug}@fest-portal`, `DTSTAMP:${d(Date.now())}`, `DTSTART:${d(e.starts_at)}`, `DTEND:${d(e.ends_at)}`,
      `SUMMARY:${x(`${e.title} · ${s.short_name || ''}`)}`, `LOCATION:${x([e.venue, s.venue].filter(Boolean).join(', '))}`,
      `DESCRIPTION:${x(e.tagline)}`, `URL:${location.href}`, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  }

  F.boot('events', (b, main) => {
    const slug = new URLSearchParams(location.search).get('e');
    const e = b.events.find(x => x.slug === slug);
    const s = b.settings;

    if (!e) {
      document.title = `Event not found · ${s.short_name || 'Fest'}`;
      main.innerHTML = `<section class="sec g"><div class="in">${F.stateBox({ glyph: '?', title: 'Event not found', text: 'That event does not exist or is not published yet.', action: '<a class="btn" href="events.html">See all events</a>' })}</div></section>`;
      return;
    }
    document.title = `${e.title} · ${s.short_name || 'Fest'}`;
    const desc = document.querySelector('meta[name="description"]'); if (desc) desc.content = e.tagline || '';

    const reg = F.regStatus(e);
    const slots = b.schedule.filter(x => x.event && x.event.slug === e.slug);
    const related = b.events.filter(x => x.cat.slug === e.cat.slug && x.slug !== e.slug).slice(0, 3);
    const TBA = 'To be announced';
    const sameDay = e.timed && fmt.date(e.starts_at) === fmt.date(e.ends_at);
    const when = !e.timed ? (e.when_note || TBA) : sameDay ? `${fmt.time(e.starts_at)} – ${fmt.time(e.ends_at)}` : `${fmt.full(e.starts_at)} → ${fmt.full(e.ends_at)}`;
    const dateText = e.timed ? `Day ${e.day} · ${fmt.date(e.starts_at)}` : TBA;
    const kicker = [e.timed ? dateText : (e.when_note || 'Date and time to be announced'), e.venue].filter(Boolean).join(' · ');

    /* Sections that come from the event brief. Each one is skipped when its data is empty. */
    const rounds = e.rounds.length ? `<div class="block"><h2>How it works</h2><ol class="rounds">${e.rounds.map(r => `<li>
        <div class="rh"><b>${esc(r.title)}</b>${r.time ? `<span class="mono">${esc(r.time)}</span>` : ''}</div>
        ${(r.points || []).length ? `<ul>${r.points.map(p => `<li>${esc(p)}</li>`).join('')}</ul>` : ''}</li>`).join('')}</ol></div>` : '';
    const weighted = e.judging.some(j => j.weight);
    const judging = e.judging.length ? `<div class="block"><h2>Judging</h2><ul class="judge${weighted ? ' weighted' : ''}">${e.judging.map(j => `<li>
        <span>${esc(j.label)}${j.detail ? `<small>${esc(j.detail)}</small>` : ''}</span>
        ${j.weight ? `<b>${esc(j.weight)}%</b><i style="--w:${Math.min(100, Number(j.weight) || 0) * 4}%" aria-hidden="true"></i>` : ''}</li>`).join('')}</ul></div>` : '';
    const skills = e.skills.length ? `<div class="block"><h2>Skills you’ll use</h2><ul class="skills">${e.skills.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>` : '';

    const sym = s.currency_symbol || '₹';
    const feeNote = s.fee_internal && s.fee_external
      ? `One fest fee covers every event, this one included: ${esc(sym)}${esc(s.fee_internal)} for students of this university, ${esc(sym)}${esc(s.fee_external)} for other colleges.`
      : 'One fest fee covers every event, this one included.';
    const cta = reg.k.startsWith('open')
      ? `<a class="btn block" href="${esc(F.safeUrl(e.registration_url) || `register.html?event=${encodeURIComponent(e.id)}`)}">Register for the fest</a><p class="pass-note">${feeNote}</p>`
      : `<span class="btn block" aria-disabled="true">${reg.k === 'soon' ? 'Opens soon' : 'Registration closed'}</span><p class="pass-note">${reg.k === 'soon' ? 'Registration has not opened yet. Check the Updates page.' : 'Contact a coordinator if you have a question.'}</p>`;

    main.innerHTML = `<header class="phead g dots"><div class="in dhead">
        <div>
          <p class="mono crumbs"><a href="events.html">Events</a><span>/</span><a href="events.html?cat=${esc(e.cat.slug)}">${esc(e.cat.name)}</a></p>
          <p class="mono kick" style="margin-top:18px">${esc(kicker)}</p>
          <h1>${esc(e.title)}</h1>
          <p class="lede">${esc(e.tagline)}</p>
        </div>
        ${F.art({ glyph: e.glyph || e.cat.glyph, image: e.image_url, variant: e.variant, featured: e.is_featured, alt: e.title })}
      </div></header>

      <section class="sec tight g"><div class="in detail">
        <div>
          ${e.description ? `<div class="block"><h2>About</h2><div class="prose">${F.paras(e.description)}</div></div>` : ''}
          ${e.challenge ? `<blockquote class="challenge"><span class="mono">The challenge</span>${esc(e.challenge)}</blockquote>` : ''}
          ${rounds}
          ${e.rules.length ? `<div class="block"><h2>Rules</h2><ol class="rules">${e.rules.map(r => `<li><span>${esc(r)}</span></li>`).join('')}</ol></div>` : ''}
          ${judging}${skills}
          ${slots.length ? `<div class="block"><h2>On the schedule</h2><ol class="sched compact">${slots.map(x => F.schedRow(x, { showDay: true })).join('')}</ol></div>` : ''}
          ${e.coordinators.length ? `<div class="block"><h2>Coordinators</h2><div class="people">${e.coordinators.map(c => `<div class="person"><span class="hanko" aria-hidden="true">${esc((c.name || '?').trim()[0])}</span><div><b>${esc(c.name)}</b>${c.phone ? `<a href="tel:${esc(c.phone.replace(/\s/g, ''))}">${esc(c.phone)}</a>` : ''}</div></div>`).join('')}</div></div>` : ''}
        </div>
        <aside class="pass" aria-label="Event pass">
          <div class="pass-top"><b>${esc([s.short_name, s.edition].filter(Boolean).join(' '))}</b><span class="mono">No. ${F.pad(e.no)}</span></div>
          <div class="pass-body">
            <div>${F.regChip(reg)}</div>
            <h3>${esc(e.title)}</h3>
            <dl>
              <dt>Date</dt><dd>${esc(e.timed ? dateText : (e.when_note || TBA))}</dd>
              ${e.timed ? `<dt>Time</dt><dd>${esc(when)}</dd>` : ''}
              ${e.duration ? `<dt>Duration</dt><dd>${esc(e.duration)}</dd>` : ''}
              <dt>Venue</dt><dd>${esc(e.venue || TBA)}</dd>
              ${s.fee_internal && s.fee_external ? `<dt>Fest fee</dt><dd>${esc(sym)}${esc(s.fee_internal)} / ${esc(sym)}${esc(s.fee_external)} · all events</dd>` : ''}
              ${e.team_size ? `<dt>Team</dt><dd>${esc(e.team_size)}</dd>` : ''}
              ${e.entry_fee ? `<dt>Fee</dt><dd>${esc(e.entry_fee)}</dd>` : ''}
              ${e.prize ? `<dt>Prize</dt><dd>${esc(e.prize)}</dd>` : ''}
            </dl>
            ${cta}
          </div>
          <div class="pass-foot">${e.timed ? '<button class="linkbtn" type="button" id="cal">+ Calendar</button>' : ''}<button class="linkbtn" type="button" id="share">Share</button></div>
        </aside>
      </div></section>

      ${related.length ? `<section class="sec tight g dots inkbg"><div class="in">
        <div class="sec-head"><div><p class="mono kick">More in ${esc(e.cat.name)}</p><h2>Also try</h2></div><a class="more" href="events.html?cat=${esc(e.cat.slug)}">All ${esc(e.cat.name)} →</a></div>
        <div class="cards">${related.map(F.eventCard).join('')}</div></div></section>` : ''}`;

    if ($('#cal')) $('#cal').onclick = () => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([ics(e, s)], { type: 'text/calendar' }));
      a.download = `${e.slug}.ics`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    };
    $('#share').onclick = async ev => {
      const btn = ev.currentTarget, data = { title: e.title, text: e.tagline, url: location.href };
      try {
        if (navigator.share) await navigator.share(data);
        else { await navigator.clipboard.writeText(location.href); btn.textContent = 'Link copied'; setTimeout(() => (btn.textContent = 'Share'), 2000); }
      } catch (err) { /* user cancelled */ }
    };
  });
})();
