/* ABOUT & CONTACT: fest introduction, core message, organising team, contact and social links, FAQ. */
(function () {
  'use strict';
  const F = window.Fest;
  const { esc, fmt } = F;

  F.boot('about', (b, main) => {
    const s = b.settings;
    const groups = [];
    b.team.forEach(m => { let g = groups.find(x => x.name === m.team_group); if (!g) groups.push(g = { name: m.team_group || 'Team', items: [] }); g.items.push(m); });
    const socials = (s.socials || []).map(x => ({ ...x, url: F.safeUrl(x.url) })).filter(x => x.url);
    const map = F.safeUrl(s.map_url);
    const initials = n => String(n || '?').split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase();

    main.innerHTML = `${F.phead({ kicker: 'Part VII // About', title: 'About', accent: s.short_name || 'the fest', lede: s.tagline, bigk: '3.AI' })}

      <section class="sec g"><div class="in intro">
        <p class="big">“${esc(s.core_message || s.tagline)}”</p>
        <div class="prose">${F.paras(s.intro)}
          ${s.starts_at ? `<p><strong style="color:var(--text)">${esc(fmt.range(s.starts_at, s.ends_at))}</strong> · ${esc([s.venue, s.college_name].filter(Boolean).join(', '))}.${s.entry_note ? ` ${esc(s.entry_note)}` : ''}</p>` : ''}
          <p><a class="btn" href="events.html">Browse events</a></p></div>
      </div></section>

      ${(s.about_panels || []).length ? `<section class="sec tight g dots inkbg"><div class="in"><div class="panels">${s.about_panels.slice(0, 3).map((x, i) => `<article class="panel"><span class="k" aria-hidden="true">${esc(x.glyph || '')}</span><p class="mono">Panel ${F.pad(i + 1)} · ${esc(x.label)}</p>${x.quote ? `<blockquote>“${esc(x.quote)}”</blockquote>` : `<h3>${esc(x.title)}</h3><p>${esc(x.text)}</p>`}</article>`).join('')}</div></div></section>` : ''}

      ${groups.length ? `<section class="sec g" id="team"><div class="in">
        <div class="sec-head"><div><p class="mono kick">The team</p><h2>Who runs the fest</h2></div><p>${esc(s.org_name || '')}</p></div>
        ${groups.map(g => `<h3 class="group-h">${esc(g.name)}</h3><div class="teamgrid">${g.items.map(m => {
          const photo = F.safeUrl(m.photo_url);
          return `<div class="member"><span class="hanko" aria-hidden="true">${photo ? `<img src="${esc(photo)}" alt="" loading="lazy">` : esc(initials(m.name))}</span><div><b style="display:block;line-height:1.2">${esc(m.name)}</b><span class="dim" style="font-size:14px">${esc(m.role)}</span></div></div>`;
        }).join('')}</div>`).join('')}
      </div></section>` : ''}

      <section class="sec g dots inkbg" id="contact"><div class="in">
        <div class="sec-head"><div><p class="mono kick">Contact</p><h2>Find us</h2></div><p>Questions about a specific event go to its coordinators, listed on the event page.</p></div>
        <div class="contact">
          ${s.contact_email ? `<div class="cbox"><span class="mono kick">Email</span><b><a href="mailto:${esc(s.contact_email)}">${esc(s.contact_email)}</a></b><span class="dim">General queries, sponsorship and press.</span></div>` : ''}
          <div class="cbox"><span class="mono">Visit</span><b>${esc(s.address || s.venue || '')}</b>${map ? `<a href="${esc(map)}" target="_blank" rel="noopener noreferrer">Open in Maps ↗</a>` : ''}</div>
          ${s.contact_phone || socials.length ? `<div class="cbox"><span class="mono kick">Call &amp; follow</span>${s.contact_phone ? `<b><a href="tel:${esc(s.contact_phone.replace(/\s/g, ''))}">${esc(s.contact_phone)}</a></b>` : ''}
            ${socials.length ? `<div class="socials">${socials.map(x => `<a href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">${esc(x.label)}</a>`).join('')}</div>` : ''}</div>` : ''}
        </div>
      </div></section>

      ${(s.faq || []).length ? `<section class="sec g" id="faq"><div class="in">
        <div class="sec-head"><div><p class="mono kick">Questions</p><h2>Before you take part</h2></div></div>
        <div class="faq">${s.faq.map((f, i) => `<details${i === 0 ? ' open' : ''}><summary>${esc(f.q)}</summary><p>${esc(f.a)}</p></details>`).join('')}</div>
      </div></section>` : ''}`;
  });
})();
