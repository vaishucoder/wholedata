/* SCHEDULE: Day tabs, timings, venues, live/next/done indicators. Opens on today's tab during the fest; refreshes status every 30s. */
(function () {
  'use strict';
  const F = window.Fest;
  const { esc, $, fmt } = F;

  F.boot('schedule', (b, main) => {
    const head = F.phead({ kicker: 'Part IV // Schedule', title: 'The', accent: 'timetable', lede: 'All times are IST. Tap an event name to open its page.', bigk: '3.AI' });
    if (!b.schedule.length || !b.days.length) {
      main.innerHTML = `${head}<section class="sec g"><div class="in">${F.stateBox({ glyph: '…', title: 'Timetable coming soon', text: 'Times and venues will be published closer to the fest. Each event page already explains its rounds and rules.', action: '<a class="btn" href="events.html">See the challenges</a>' })}</div></section>`;
      return;
    }
    const todayKey = window.FestAPI.dayKey(F.now());
    const today = b.days.find(d => d.key === todayKey);
    let day = (today || b.days[0]).n;

    main.innerHTML = `${head}<section class="sec tight g"><div class="in">
      <div id="livebar"></div>
      <div class="tabs" role="tablist" aria-label="Fest days">${b.days.map(d => `<button role="tab" type="button" id="tab-${d.n}" aria-controls="panel" aria-selected="${d.n === day}" tabindex="${d.n === day ? 0 : -1}" data-n="${d.n}">
        <small>DAY ${d.n} · ${esc(fmt.dm(d.iso).toUpperCase())}</small>${esc(fmt.date(d.iso).split(',')[0])}${d.key === todayKey ? '<span class="today" title="Today"></span>' : ''}</button>`).join('')}</div>
      <ol class="sched" id="panel" role="tabpanel" aria-labelledby="tab-${day}"></ol>
    </div></section>`;

    function render() {
      const items = b.schedule.filter(x => x.day === day);
      const next = b.schedule.find(x => F.slotStatus(x) === 'upcoming');
      $('#panel').setAttribute('aria-labelledby', `tab-${day}`);
      $('#panel').innerHTML = items.length ? items.map(x => F.schedRow(x, { next: x === next })).join('')
        : `<li style="list-style:none">${F.stateBox({ glyph: '–', title: 'Nothing scheduled', text: 'No slots on this day yet.' })}</li>`;
      const live = b.schedule.filter(x => F.slotStatus(x) === 'live');
      $('#livebar').innerHTML = live.length ? `<div class="livebar">${live.map(x => `<a class="nowcard live" href="${x.event ? F.eventUrl(x.event.slug) : '#panel'}"><span class="mono"><i class="pulse"></i>Live · Day ${x.day}</span><b>${esc(x.title)}</b><span>${esc(x.venue || '')} · until ${esc(fmt.time(x.ends_at))}</span></a>`).join('')}</div>` : '';
    }
    F.tabs(main.querySelector('[role="tablist"]'), btn => { day = +btn.dataset.n; render(); });
    render();
    setInterval(render, 30000);
  });
})();
