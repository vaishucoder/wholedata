/* EVENTS: responsive grid, category filter, featured filter, search. Filters live in the URL (?cat=, ?q=) so they can be shared. */
(function () {
  'use strict';
  const F = window.Fest;
  const { esc, $ } = F;

  F.boot('events', (b, main) => {
    const params = new URLSearchParams(location.search);
    let cat = params.get('cat') || 'all';
    let q = params.get('q') || '';
    const count = slug => slug === 'all' ? b.events.length : slug === 'featured' ? b.events.filter(e => e.is_featured).length : b.events.filter(e => e.cat.slug === slug).length;
    const filters = [{ slug: 'all', name: 'All' }, { slug: 'featured', name: '★ Featured' }, ...b.categories].filter(c => count(c.slug) > 0);
    if (!filters.some(f => f.slug === cat)) cat = 'all';

    main.innerHTML = `${F.phead({ kicker: 'Part II // Events', title: 'Pick your', accent: 'challenge', lede: 'Each challenge has its own rounds, rules and registration. Open one to read how it works.', bigk: '3.AI' })}
      <section class="sec tight g"><div class="in">
        <div class="toolbar">
          <div class="filters" role="group" aria-label="Filter by category">${filters.map(c => `<button type="button" data-cat="${esc(c.slug)}" aria-pressed="${c.slug === cat}">${esc(c.name)} <small>${count(c.slug)}</small></button>`).join('')}</div>
          <label class="search"><span class="sr">Search events</span><input type="search" id="q" placeholder="Search events, venues…" value="${esc(q)}" autocomplete="off"></label>
        </div>
        <p class="result-note" id="note" aria-live="polite"></p>
        <div class="cards" id="grid"></div>
      </div></section>`;

    const grid = $('#grid'), note = $('#note');
    function render() {
      const term = q.trim().toLowerCase();
      const list = b.events.filter(e =>
        (cat === 'all' || (cat === 'featured' ? e.is_featured : e.cat.slug === cat)) &&
        (!term || [e.title, e.tagline, e.venue, e.cat.name].join(' ').toLowerCase().includes(term)));
      grid.innerHTML = list.length ? list.map(F.eventCard).join('')
        : `<div style="grid-column:1/-1">${F.stateBox({ glyph: '0', title: 'No events match', text: 'Try another category or clear the search.', action: '<button class="btn alt" type="button" id="clear">Clear filters</button>' })}</div>`;
      note.textContent = `${list.length} of ${b.events.length} events`;
      const clear = $('#clear'); if (clear) clear.onclick = () => { cat = 'all'; q = ''; $('#q').value = ''; sync(); };
      const u = new URL(location.href);
      cat === 'all' ? u.searchParams.delete('cat') : u.searchParams.set('cat', cat);
      term ? u.searchParams.set('q', q) : u.searchParams.delete('q');
      history.replaceState(null, '', u);
    }
    function sync() { main.querySelectorAll('.filters button').forEach(x => x.setAttribute('aria-pressed', x.dataset.cat === cat)); render(); }

    main.querySelector('.filters').addEventListener('click', e => { const btn = e.target.closest('button'); if (btn) { cat = btn.dataset.cat; sync(); } });
    let t; $('#q').addEventListener('input', e => { clearTimeout(t); t = setTimeout(() => { q = e.target.value; render(); }, 120); });
    render();
  });
})();
