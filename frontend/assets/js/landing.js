/* =====================================================================
   DAKSHAM 3.0 landing page
   Layout from the organiser's design file; content comes from the fest
   backend (admin panel), so events, fee, dates and venue stay editable.
   ===================================================================== */
(function () {
  'use strict';
  var $ = function (s, c) { return (c || document).querySelector(s); };
  var $$ = function (s, c) { return [].slice.call((c || document).querySelectorAll(s)); };
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function real(v) {
    var t = v == null ? '' : String(v);
    return t && !/your (university|college)|yourcollege|example\.com/i.test(t) ? t : '';
  }
  function pad2(n) { return String(n).padStart(2, '0'); }

  /* ---------- header, back-to-top, mobile menu ---------- */
  var header = $('header'), toTop = $('#toTop');
  function onScroll() {
    header.classList.toggle('scrolled', scrollY > 30);
    toTop.classList.toggle('show', scrollY > 600);
  }
  addEventListener('scroll', onScroll, { passive: true }); onScroll();
  toTop.onclick = function () { scrollTo({ top: 0, behavior: 'smooth' }); };

  var burger = $('#burger'), menu = $('#menu');
  function closeMenu() { menu.classList.remove('open'); burger.classList.remove('open'); burger.setAttribute('aria-expanded', 'false'); }
  burger.onclick = function () { var o = menu.classList.toggle('open'); burger.classList.toggle('open', o); burger.setAttribute('aria-expanded', String(o)); };
  $$('a', menu).forEach(function (a) { a.addEventListener('click', closeMenu); });

  /* ---------- active nav link + reveal ---------- */
  var links = $$('.menu a'), secs = links.map(function (a) { return $(a.getAttribute('href')); });
  if ('IntersectionObserver' in window) {
    var so = new IntersectionObserver(function (es) {
      es.forEach(function (e) {
        if (e.isIntersecting) links.forEach(function (l) { l.classList.toggle('active', l.getAttribute('href') === '#' + e.target.id); });
      });
    }, { rootMargin: '-45% 0px -50% 0px' });
    secs.forEach(function (s) { s && so.observe(s); });
    var ro = new IntersectionObserver(function (es) {
      es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('in'); ro.unobserve(e.target); } });
    }, { threshold: 0.12 });
    $$('.reveal').forEach(function (r) { ro.observe(r); });
    window.__reveal = ro;
  } else {
    $$('.reveal').forEach(function (r) { r.classList.add('in'); });
  }

  /* ---------- modal (gallery tiles + events) ---------- */
  var modal = $('#modal'), lastFocus = null;
  function openModal(kicker, title, bodyHTML, actionsHTML) {
    lastFocus = document.activeElement;
    $('#mk').textContent = kicker || '';
    $('#mt').textContent = title || '';
    $('#md').innerHTML = bodyHTML || '';
    $('#mact').innerHTML = actionsHTML || '';
    modal.classList.add('open');
    $('#mc').focus();
  }
  function closeModal() {
    modal.classList.remove('open');
    if (lastFocus && lastFocus.focus) lastFocus.focus();
    lastFocus = null;
  }
  $('#mc').onclick = closeModal;
  modal.addEventListener('click', function (e) { if (e.target === modal) closeModal(); });
  addEventListener('keydown', function (e) { if (e.key === 'Escape') { closeModal(); closeMenu(); } });

  $('#g3').addEventListener('click', function (e) {
    var t = e.target.closest('.tile'); if (!t) return;
    var list = $$('.tile'), i = list.indexOf(t);
    openModal('Post ' + pad2(i + 1), t.dataset.t, esc(t.dataset.d));
  });

  /* ---------- events from the backend ---------- */
  var bundle = null;
  var activeFilter = 'all';

  function eventHref(ev) {
    return ev.slug ? 'event.html?e=' + encodeURIComponent(ev.slug) : 'events.html';
  }

  function catName(ev) {
    return (ev.cat && ev.cat.name) || ev.category_name || ev.category || 'Event';
  }

  function cardHTML(ev) {
    return '<article class="card" data-c="' + esc(ev.category || '') + '">'
      + '<span class="chip">' + esc(catName(ev)) + '</span>'
      + '<h3>' + esc(ev.title) + '</h3>'
      + '<p>' + esc(ev.tagline || ev.when_note || 'Details to be announced.') + '</p>'
      + '<a href="' + esc(eventHref(ev)) + '" data-slug="' + esc(ev.slug || '') + '">View event</a>'
      + '</article>';
  }

  function applyFilter() {
    $$('#cards .card').forEach(function (c) {
      c.classList.toggle('hide', activeFilter !== 'all' && c.dataset.c !== activeFilter);
    });
    $$('#tabs .tab').forEach(function (t) {
      t.setAttribute('aria-selected', String(t.dataset.f === activeFilter));
    });
  }

  function renderTabs(cats) {
    var html = '<button class="tab" role="tab" aria-selected="true" data-f="all">All</button>';
    cats.forEach(function (c) {
      html += '<button class="tab" role="tab" aria-selected="false" data-f="' + esc(c.slug) + '">' + esc(c.name) + '</button>';
    });
    $('#tabs').innerHTML = html;
  }

  $('#tabs').addEventListener('click', function (e) {
    var t = e.target.closest('.tab'); if (!t) return;
    activeFilter = t.dataset.f; applyFilter();
  });

  $('#cards').addEventListener('click', function (e) {
    var a = e.target.closest('a'); if (!a) return;
    var slug = a.dataset.slug; if (!slug || !bundle) return;
    var ev = bundle.events.filter(function (x) { return x.slug === slug; })[0];
    if (!ev) return;
    e.preventDefault();
    var bits = [];
    if (ev.tagline) bits.push('<strong>' + esc(ev.tagline) + '</strong>');
    if (ev.description) bits.push(esc(ev.description));
    else if (ev.when_note) bits.push(esc(ev.when_note));
    openModal(catName(ev), ev.title, bits.join('<br><br>'),
      '<a class="btn" href="' + esc(eventHref(ev)) + '">Full details &amp; rules</a>');
  });

  /* ---------- date helpers ---------- */
  function fmtDate(iso) {
    try {
      return new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(iso));
    } catch (e) { return ''; }
  }

  function whenHTML(s) {
    var open = s.registration_open !== false;
    var bits = [];
    if (s.starts_at && s.ends_at) {
      var a = fmtDate(s.starts_at), b = fmtDate(s.ends_at);
      bits.push(a === b ? '<b>' + esc(a) + '</b>' : '<b>' + esc(a) + ' – ' + esc(b) + '</b>');
    } else {
      bits.push('<b>Dates to be announced.</b>');
    }
    if (real(s.venue)) bits.push(esc(s.venue));
    bits.push(open ? 'Registration is open.' : 'Registration opens soon.');
    return bits.join(' · ');
  }

    /* ---------- announcements: banner strip + once-per-visit pop-up ---------- */
  var PRIO = { urgent: 0, high: 1, normal: 2 };
  function annLive(a) {
    var t = Date.now(), s = Date.parse(a.starts_at), e = Date.parse(a.ends_at);
    return (isNaN(s) || s <= t) && (isNaN(e) || t < e);
  }
  function annSorted(list) {
    return list.slice().sort(function (a, b) {
      var pa = PRIO[a.priority], pb = PRIO[b.priority];
      if (pa === undefined) pa = 2; if (pb === undefined) pb = 2;
      return pa - pb || (b.pinned - a.pinned) || (Date.parse(b.starts_at) || 0) - (Date.parse(a.starts_at) || 0);
    });
  }
  function safeLink(u) {
    var t = String(u || '').trim();
    return /^(https?:\/\/|mailto:|\/(?!\/))/i.test(t) ? t : '';
  }
  function annLabel(p) { return { urgent: 'Urgent', high: 'Important', normal: 'Update' }[p] || 'Update'; }

  function annStrip(list) {
    var dismissed = [];
    try { dismissed = JSON.parse(sessionStorage.getItem('d3-strip') || '[]'); } catch (e) { dismissed = []; }
    var top = list.filter(function (a) { return a.show_banner !== false; })[0];
    if (!top || dismissed.indexOf(top.id) > -1) return;
    var link = safeLink(top.link_url), more = list.length - 1;
    var html = '<div class="strip ann-strip' + (top.priority === 'urgent' ? ' urgent' : '') + '" id="strip" role="region" aria-label="Announcement"><div class="in">'
      + '<span class="tag"><i></i>' + annLabel(top.priority) + '</span>'
      + '<p>' + esc(top.title) + (top.body ? ' <span>' + esc(top.body) + '</span>' : '') + '</p>'
      + (link ? '<a href="' + esc(link) + '" target="_blank" rel="noopener">' + esc(top.link_label || 'Open') + ' &rarr;</a>' : '')
      + (more > 0 ? '<a href="announcements.html">+' + more + ' more</a>' : '')
      + '<button class="x" type="button" aria-label="Dismiss announcement">&times;</button>'
      + '</div></div>';
    header.insertAdjacentHTML('beforebegin', html);
    var el = $('#strip');
    $('.x', el).onclick = function () {
      dismissed.push(top.id);
      try { sessionStorage.setItem('d3-strip', JSON.stringify(dismissed)); } catch (e) { /* ignore */ }
      el.remove();
    };
  }

  function annPopup(list, settings) {
    var shown = list.filter(function (a) { return a.show_popup; });
    if (!shown.length) return;
    var sig = shown.map(function (a) { return a.id; }).join(',');
    try { if (sessionStorage.getItem('d3-popup') === sig) return; } catch (e) { /* ignore */ }
    var items = shown.map(function (a) {
      var link = safeLink(a.link_url);
      return '<div class="annpop-it"><span class="annpop-tag ' + esc(a.priority || 'normal') + '">' + annLabel(a.priority) + '</span>'
        + '<h4>' + esc(a.title) + '</h4>'
        + (a.body ? '<p>' + esc(a.body) + '</p>' : '')
        + (link ? '<a href="' + esc(link) + '" target="_blank" rel="noopener">' + esc(a.link_label || 'Read more') + ' &rarr;</a>' : '')
        + '</div>';
    }).join('');
    var brand = [settings.short_name || 'Fest', settings.edition || ''].join(' ').trim();
    var wrap = document.createElement('div');
    wrap.className = 'annpop';
    wrap.innerHTML = '<div class="annpop-box" role="dialog" aria-modal="true" aria-label="Announcements">'
      + '<button class="annpop-x" type="button" aria-label="Close">&times;</button>'
      + '<p class="annpop-kicker">' + esc(brand) + ' &middot; Live update</p>'
      + '<h3>From the organisers</h3>'
      + '<div class="annpop-list">' + items + '</div>'
      + '<div class="annpop-actions"><button class="btn" type="button" data-close>Got it</button><a class="annpop-all" href="announcements.html">All updates &rarr;</a></div>'
      + '</div>';
    document.body.appendChild(wrap);
    requestAnimationFrame(function () { wrap.classList.add('open'); });
    function close() {
      wrap.classList.remove('open');
      try { sessionStorage.setItem('d3-popup', sig); } catch (e) { /* ignore */ }
      setTimeout(function () { wrap.remove(); }, 240);
    }
    $('.annpop-x', wrap).onclick = close;
    $('[data-close]', wrap).onclick = close;
    wrap.addEventListener('click', function (e) { if (e.target === wrap) close(); });
    addEventListener('keydown', function (e) { if (e.key === 'Escape') close(); });
  }

  /* ---------- render ---------- */
  function render(b) {
    bundle = b;
    var s = b.settings || {};

    var name = s.short_name || 'DAKSHAM';
    var edition = s.edition || '3.0';
    $('#hero-name').textContent = name;
    $('#hero-edition').textContent = edition;
    $$('.brandtext').forEach(function (el) { el.textContent = (name + ' ' + edition).trim(); });
    document.title = (name + ' ' + edition).trim() + ' | Beyond Human';

    if (real(s.college_name)) $('#hero-label').textContent = real(s.college_name) + ' presents';
    if (s.tagline) $('#hero-tag').textContent = s.tagline;
    $('#hero-when').innerHTML = whenHTML(s);

    /* events */
    var events = (b.events || []).slice();
    var cats = (b.categories || []).filter(function (c) {
      return events.some(function (e) { return e.category === c.slug; });
    });
    if (cats.length > 1) {
      renderTabs(cats);
      $('#tabs').hidden = false;
    } else {
      $('#tabs').hidden = true;
    }
    $('#cards').innerHTML = events.length
      ? events.map(cardHTML).join('')
      : '<div class="cards-empty">Events will be published here soon.</div>';
    $('#events-sub').textContent = events.length
      ? events.length + (events.length === 1 ? ' event' : ' events') + ', straight from the organising team. Pick a category to filter.'
      : 'The line-up is being finalised. Check back soon.';
    applyFilter();
    if (window.__reveal) $$('#cards .card').forEach(function (c) { c.classList.add('in'); });

    /* register */
    var sym = s.currency_symbol || '₹';
    var feeIn = Number(s.fee_internal), feeOut = Number(s.fee_external);
    if (feeIn && feeOut) $('#fee').textContent = sym + feeIn + ' / ' + sym + feeOut;
    $('#pass-range').textContent = 'covers every event';
    var open = s.registration_open !== false;
    $('#reg-state').textContent = open
      ? 'Registration is open — register once on this website and join any event you like.'
      : 'Registration is closed right now.';
    if (!open) $('#reg-cta').textContent = 'View registration details';
    if (feeIn && feeOut) {
      $('#reg-sub').textContent = 'One fee covers every event: ' + sym + feeIn +
        ' for students of this university, ' + sym + feeOut + ' for other colleges.';
    }

    /* venue */
    var addr = real(s.address);
    if (addr) $('#venue-line').textContent = [real(s.venue), addr].filter(Boolean).join(', ');
    if (real(s.map_url)) $('#map-link').href = s.map_url;
    else if (addr) $('#map-link').href = 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(addr);

    /* footer */
    if (real(s.contact_email)) {
      $('#soc-mail').href = 'mailto:' + s.contact_email;
      $('#soc-mail').setAttribute('aria-label', 'Email ' + s.contact_email);
    }
      /* announcements */
    var anns = annSorted((b.announcements || []).filter(annLive));
    if (anns.length) {
      annStrip(anns);
      setTimeout(function () { annPopup(anns, s); }, 1100);
    }
  }

  function fail() {
    $('#cards').innerHTML = '<div class="cards-empty">'
      + 'The server is starting up or briefly offline. '
      + '<button class="btn" type="button" id="retry" style="margin-top:14px">Try again</button></div>';
    var r = $('#retry'); if (r) r.onclick = function () { location.reload(); };
  }

  if (window.FestAPI && window.FestAPI.getBundle) {
    window.FestAPI.getBundle().then(render).catch(function (err) { console.error(err); fail(); });
  } else {
    fail();
  }

  /* ---------- particle field ---------- */
  var cv = $('#fx'), cx = cv.getContext('2d'), P = [], W, H;
  var reduce = matchMedia('(prefers-reduced-motion:reduce)').matches;
  var framePending = false, lastFrame = 0;
  function size() {
    W = cv.width = cv.offsetWidth; H = cv.height = cv.offsetHeight;
    P = [];
    var n = Math.min(64, Math.floor(W * H / 22000));
    for (var i = 0; i < n; i++) {
      P.push({ x: Math.random() * W, y: Math.random() * H, vx: (Math.random() - 0.5) * 0.25, vy: (Math.random() - 0.5) * 0.25, r: Math.random() * 1.6 + 0.4, c: Math.random() > 0.5 ? '56,107,255' : '133,87,255' });
    }
  }
  function draw() {
    cx.clearRect(0, 0, W, H);
    for (var i = 0; i < P.length; i++) {
      var p = P[i];
      if (!reduce) {
        p.x += p.vx; p.y += p.vy;
        if (p.x < 0 || p.x > W) p.vx *= -1;
        if (p.y < 0 || p.y > H) p.vy *= -1;
      }
      cx.fillStyle = 'rgba(' + p.c + ',.85)';
      cx.beginPath(); cx.arc(p.x, p.y, p.r, 0, 6.283); cx.fill();
      for (var j = i + 1; j < P.length; j++) {
        var q = P[j], dx = p.x - q.x, dy = p.y - q.y, d2 = dx * dx + dy * dy;
        if (d2 < 12100) {
          var d = Math.sqrt(d2);
          cx.strokeStyle = 'rgba(56,107,255,' + (0.22 * (1 - d / 110)) + ')';
          cx.beginPath(); cx.moveTo(p.x, p.y); cx.lineTo(q.x, q.y); cx.stroke();
        }
      }
    }
  }
  function animate(time) {
    framePending = false;
    if (reduce || document.hidden) return;
    if (time - lastFrame >= 1000 / 30) {
      draw();
      lastFrame = time;
    }
    scheduleFrame();
  }
  function scheduleFrame() {
    if (framePending || reduce || document.hidden) return;
    framePending = true;
    requestAnimationFrame(animate);
  }
  size(); draw();
  scheduleFrame();
  addEventListener('resize', function () { size(); if (reduce) draw(); });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) framePending = false;
    else scheduleFrame();
  });
})();
