/* ANNOUNCEMENTS: live ones sorted pinned → urgent → important → newest; expired ones under "Earlier". */
(function () {
  'use strict';
  const F = window.Fest;

  F.boot('announcements', (b, main) => {
    const t = F.now();
    const live = b.announcements.filter(a => F.annActive(a, t)).sort(F.annSort);
    const past = b.announcements.filter(a => a.ends_at && F.ts(a.ends_at) <= t).sort((a, z) => F.ts(z.starts_at) - F.ts(a.starts_at));
    main.innerHTML = `${F.phead({ kicker: 'Part VI // Updates', title: 'From the', accent: 'organisers', lede: 'Deadlines, venue changes and news from the organising team. Urgent notices also appear on the home page.', bigk: '3.AI' })}
      <section class="sec tight g"><div class="in">
        ${live.length ? `<div class="anns">${live.map(a => F.annCard(a)).join('')}</div>`
          : F.stateBox({ glyph: '–', title: 'All quiet for now', text: 'No active announcements. Anything new will show up here and on the home page.' })}
        ${past.length ? `<h2 class="group-h">Earlier</h2><div class="anns">${past.map(a => F.annCard(a, true)).join('')}</div>` : ''}
      </div></section>`;
  });
})();
