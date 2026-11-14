/* STALLS: cards with image (or code art), description, stall number and location. Filter by type. */
(function () {
  'use strict';
  const F = window.Fest;
  const { esc, $ } = F;

  F.boot('stalls', (b, main) => {
    const head = F.phead({ kicker: 'Part III // On campus', title: 'Stalls &', accent: 'showcases', lede: 'Food, merch and club showcases. Find a stall by its number on the signboards around campus.', bigk: '3.AI' });
    if (!b.stalls.length) {
      main.innerHTML = `${head}<section class="sec g"><div class="in">${F.stateBox({ glyph: '…', title: 'Stalls are being set up', text: 'The stall list goes up closer to the fest. Check back soon.' })}</div></section>`;
      return;
    }
    const types = [...new Set(b.stalls.map(x => x.category).filter(Boolean))];
    let type = 'all';
    main.innerHTML = `${head}<section class="sec tight g"><div class="in">
      ${types.length > 1 ? `<div class="toolbar"><div class="filters" role="group" aria-label="Filter stalls">
        <button type="button" data-t="all" aria-pressed="true">All <small>${b.stalls.length}</small></button>
        ${types.map(t => `<button type="button" data-t="${esc(t)}" aria-pressed="false">${esc(F.STALL_CATS[t] || t)} <small>${b.stalls.filter(x => x.category === t).length}</small></button>`).join('')}
      </div></div>` : ''}
      <div class="cards" id="grid"></div></div></section>`;
    const render = () => { $('#grid').innerHTML = b.stalls.filter(x => type === 'all' || x.category === type).map(F.stallCard).join(''); };
    const f = main.querySelector('.filters');
    if (f) f.addEventListener('click', e => {
      const btn = e.target.closest('button'); if (!btn) return;
      type = btn.dataset.t; f.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === btn)); render();
    });
    render();
  });
})();
