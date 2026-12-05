/* REGISTRATION: students register directly on the fest website.
   They fill in their details, pick 3–5 events and get a pass ID at once.
   The entry fee is confirmed by the organisers in the admin panel. */
(function () {
  'use strict';
  const F = window.Fest;
  const { esc, $ } = F;
  const API = String((window.FEST_CONFIG || {}).apiBase || '').replace(/\/$/, '');
  const STORE_KEY = 'daksham-pass';
  const state = { cfg: null, min: 3, max: 5, open: true, events: [], busy: false };

  const setText = (id, value) => { const el = document.getElementById(id); if (el) el.textContent = value ?? ''; };
  const show = (el, on = true) => { if (el) el.style.display = on ? 'block' : 'none'; };
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

  async function json(url, options = {}) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 45000);
    let res;
    try {
      res = await fetch(API + url, { ...options, signal: ctrl.signal });
    } catch (err) {
      throw new Error(err.name === 'AbortError'
        ? 'The server took too long to answer. It may be waking up — try again in a moment.'
        : 'Could not reach the fest server. Check your connection and try again.');
    } finally { clearTimeout(timer); }
    let data = {};
    try { data = await res.json(); } catch (err) { /* empty body */ }
    if (!res.ok) throw new Error(data.error || data.message || `Request failed (HTTP ${res.status})`);
    return data;
  }

  /* Indian mobile numbers: +91 / 0 prefixes, spaces and dashes are fine. */
  function cleanPhone(value) {
    let d = String(value || '').replace(/\D+/g, '');
    if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
    if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
    return /^[6-9]\d{9}$/.test(d) ? d : '';
  }

  function brand(s) {
    const name = [s.short_name, s.edition].filter(Boolean).join(' ') || 'the fest';
    setText('regFestName', name);
    setText('sideFestName', name);
    document.title = `Register · ${name}`;
  }

  /* ---------- config ---------- */
  function applyConfig(cfg) {
    state.cfg = cfg;
    state.min = Math.max(1, Number(cfg.min_events) || 1);
    state.max = Math.max(state.min, Number(cfg.max_events) || state.min);
    state.open = cfg.registration_open !== false;

    brand(cfg);
    const fee = cfg.registration_fee || 'As notified';
    setText('regFeeAmt', fee);
    setText('sideFee', fee);
    setText('regRange', `${state.min}–${state.max}`);
    setText('sideRange', `${state.min}–${state.max}`);
    if (cfg.instructions) setText('stepCopy', cfg.instructions);
    if (cfg.registration_fee) {
      setText('feeHelp', `The entry fee is ${cfg.registration_fee}. Pay it at the registration desk; the organisers then mark your pass as paid.`);
    }
    if (cfg.college_name) {
      setText('fTypeInternal', `At ${cfg.college_name}`);
      syncCollege();
    }
    const contact = [cfg.contact_email, cfg.contact_phone].filter(Boolean);
    if (contact.length) {
      $('#helpContact').innerHTML = [
        cfg.contact_email ? `Email <a href="mailto:${esc(cfg.contact_email)}">${esc(cfg.contact_email)}</a>` : '',
        cfg.contact_phone ? `call <a href="tel:${esc(cfg.contact_phone.replace(/\s+/g, ''))}">${esc(cfg.contact_phone)}</a>` : ''
      ].filter(Boolean).join(' or ') + ', or speak to a coordinator on campus.';
    }

    if (!state.open) {
      show($('#closedNote'));
      setText('sideStatus', 'Registration closed');
      $('#submitBtn').disabled = true;
      $('#submitBtn').textContent = 'Registration closed';
      document.querySelectorAll('#regForm input, #regForm select').forEach(el => { el.disabled = true; });
    }
    populateEvents(cfg.available_events || []);
  }

  /* Students of the host university don't need to type its name. */
  function syncCollege() {
    const input = $('#fCollege');
    const home = state.cfg && state.cfg.college_name;
    if ($('#fType').value === 'internal' && home) {
      input.value = home;
      input.readOnly = true;
    } else {
      if (input.readOnly) input.value = '';
      input.readOnly = false;
    }
  }

  /* ---------- events ---------- */
  function populateEvents(events) {
    state.events = events;
    const list = $('#evList');
    if (!events.length) {
      list.innerHTML = '<p style="padding:18px;color:var(--soft);font-size:13px">No events are published yet. Check back soon.</p>';
      $('#submitBtn').disabled = true;
      return;
    }
    const groups = new Map();
    for (const e of events) {
      const key = e.category || 'Other';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(e);
    }
    list.innerHTML = [...groups.entries()].map(([cat, rows]) => `
      <div class="ev-group">${esc(cat)}</div>
      ${rows.map(e => {
        const closed = e.registration_open === false;
        const when = closed ? 'Registration closed for this event' : (e.venue || e.when_note || (e.starts_at ? F.fmt.full(e.starts_at) : 'Schedule to be announced'));
        return `<label class="ev-item${closed ? ' off' : ''}">
          <input type="checkbox" name="events" value="${esc(e.id)}" data-event-id="${esc(e.id)}"${state.open && !closed ? '' : ' disabled'}>
          <span class="ev-item-main">
            <span class="ev-item-name">${esc(e.title)}</span>
            <span class="ev-item-meta">${esc(when)}</span>
          </span>
          ${e.team_size ? `<span class="ev-item-badge">${esc(e.team_size)}</span>` : ''}
        </label>`;
      }).join('')}`).join('');

    const wanted = new URLSearchParams(location.search).get('event');
    if (wanted) {
      const box = list.querySelector(`input[data-event-id="${CSS.escape(wanted)}"]:not(:disabled)`);
      if (box) box.checked = true;
    }
    updateCount();
  }

  function selectedIds() {
    return [...document.querySelectorAll('#evList input:checked')].map(box => parseInt(box.value, 10)).filter(Boolean);
  }

  function updateCount() {
    const count = selectedIds().length;
    setText('evCount', `${count} / ${state.max}`);
    setText('evState', `${count} selected`);
    setText('sideSelected', count);
    $('#evCount').style.color = count >= state.min && count <= state.max ? 'var(--ok)' : 'var(--pink)';
    if (!state.open) return;
    const hint = $('#evHint');
    if (count < state.min) {
      const need = state.min - count;
      hint.textContent = count
        ? `Choose ${need} more event${need === 1 ? '' : 's'}. The pass covers ${state.min} to ${state.max}.`
        : `Select between ${state.min} and ${state.max} events. One entry fee covers all of them.`;
    } else if (count < state.max) {
      const left = state.max - count;
      hint.textContent = `Looks good. You can add ${left} more event${left === 1 ? '' : 's'}.`;
    } else {
      hint.textContent = 'You have picked the maximum number of events.';
    }
    /* Grey out the rest once the maximum is reached. */
    document.querySelectorAll('#evList input').forEach(box => {
      const closed = box.closest('.ev-item').classList.contains('off');
      if (!closed) box.disabled = !box.checked && count >= state.max;
    });
  }

  /* ---------- validation ---------- */
  function setError(name, message) {
    const err = document.getElementById(`err-${name}`);
    const input = $('#regForm').elements.namedItem(name);
    if (err) err.textContent = message || '';
    if (input && input.setAttribute) input.setAttribute('aria-invalid', message ? 'true' : 'false');
  }

  function validate(body) {
    const errors = {};
    if (body.full_name.length < 2) errors.full_name = 'Enter your full name.';
    if (!EMAIL_RE.test(body.email)) errors.email = 'Enter a valid email address.';
    if (!cleanPhone(body.phone)) errors.phone = 'Enter a valid 10-digit mobile number.';
    if (!body.university_name) errors.university_name = 'Enter your college or university.';
    if (!body.course) errors.course = 'Enter your course.';
    if (!body.year_of_study) errors.year_of_study = 'Choose your year of study.';
    if (!body.consent) errors.consent = 'Please confirm to continue.';
    ['full_name', 'email', 'phone', 'university_name', 'course', 'year_of_study', 'consent'].forEach(k => setError(k, errors[k]));
    const n = body.selected_event_ids.length;
    if (n < state.min || n > state.max) errors.events = `Choose between ${state.min} and ${state.max} events.`;
    return errors;
  }

  function showFormError(message) {
    const box = $('#formError');
    box.textContent = message;
    show(box, !!message);
  }

  function readForm() {
    const v = id => $(id).value.trim();
    return {
      full_name: v('#fName').replace(/\s+/g, ' '),
      email: v('#fEmail').toLowerCase(),
      phone: v('#fPhone'),
      gender: $('#fGender').value,
      city: v('#fCity'),
      university_type: $('#fType').value,
      university_name: v('#fCollege'),
      course: v('#fCourse'),
      year_of_study: $('#fYear').value,
      roll_number: v('#fRoll'),
      consent: $('#fConsent').checked,
      website: $('#fWebsite').value,
      selected_event_ids: selectedIds()
    };
  }

  /* ---------- submit ---------- */
  async function submit() {
    if (state.busy || !state.open) return;
    showFormError('');
    const body = readForm();
    const errors = validate(body);
    const first = Object.keys(errors)[0];
    if (first) {
      showFormError(errors.events && Object.keys(errors).length === 1 ? errors.events : 'Please fix the highlighted fields.' + (errors.events ? ' ' + errors.events : ''));
      const target = first === 'events' ? $('#evList') : $('#regForm').elements.namedItem(first);
      if (target) { target.scrollIntoView({ behavior: 'smooth', block: 'center' }); if (target.focus) target.focus({ preventScroll: true }); }
      return;
    }

    const btn = $('#submitBtn');
    state.busy = true;
    btn.disabled = true;
    btn.textContent = 'Creating your pass…';
    try {
      const data = await json('/api/registration/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      const student = data.student || {};
      try { localStorage.setItem(STORE_KEY, JSON.stringify({ pass_id: student.student_id, email: body.email })); } catch (e) { /* storage blocked */ }
      renderSuccess(student, data.message);
    } catch (err) {
      showFormError(err.message);
      $('#formError').scrollIntoView({ behavior: 'smooth', block: 'center' });
    } finally {
      state.busy = false;
      btn.disabled = !state.open;
      btn.textContent = state.open ? 'Register now' : 'Registration closed';
    }
  }

  function paymentText(status) {
    if (status === 'verified') return 'Paid';
    if (status === 'rejected') return 'Payment not accepted — contact the organisers';
    return 'Fee due at the desk';
  }

  function renderSuccess(student, message) {
    const box = $('#successBox');
    setText('passId', student.student_id || '—');
    setText('successName', student.full_name || '');
    setText('successCollege', [student.university_name, student.course, student.year_of_study].filter(Boolean).join(' · '));
    setText('successText', message || 'Save your pass ID and show it at the entry desk.');
    setText('sideStatus', 'Registered');
    $('#successEvents').innerHTML = (student.enrolled_events || []).map(e => `<li>${esc(e.title || '')}</li>`).join('');
    $('#regForm').style.display = 'none';
    show(box);
    box.focus({ preventScroll: true });
    box.scrollIntoView({ behavior: 'smooth', block: 'start' });
    $('#statusPass').value = student.student_id || '';
    $('#statusEmail').value = student.email || '';
  }

  /* ---------- pass lookup ---------- */
  function renderStatus(student) {
    const box = $('#statusResult');
    show(box);
    const events = student.enrolled_events || [];
    box.innerHTML = `
      <b>${esc(student.full_name || 'Student')} · ${esc(student.student_id || '')}</b>
      <span>${esc([student.university_name, student.course, student.year_of_study].filter(Boolean).join(' · '))}</span>
      <div style="margin-top:8px">Entry fee: <strong>${esc(paymentText(student.payment_status))}</strong></div>
      <div style="margin-top:4px">Events: ${events.length ? events.map(e => esc(e.title || '')).join(', ') : 'None selected'}</div>`;
  }

  async function checkStatus() {
    const box = $('#statusResult');
    show(box);
    const passId = $('#statusPass').value.trim().toUpperCase();
    const email = $('#statusEmail').value.trim().toLowerCase();
    if (!passId || !EMAIL_RE.test(email)) {
      box.innerHTML = '<span class="err">Enter your pass ID and the email you registered with.</span>';
      return;
    }
    box.innerHTML = '<span>Checking…</span>';
    try {
      const data = await json('/api/registration/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pass_id: passId, email })
      });
      renderStatus(data.student);
    } catch (err) {
      box.innerHTML = `<span class="err">${esc(err.message)}</span>`;
    }
  }

  /* ---------- wiring ---------- */
  function wire() {
    $('#regForm').addEventListener('submit', e => { e.preventDefault(); submit(); });
    $('#regForm').addEventListener('input', e => {
      if (e.target.name && e.target.getAttribute('aria-invalid') === 'true') setError(e.target.name, '');
    });
    $('#fType').addEventListener('change', syncCollege);
    $('#evList').addEventListener('change', e => {
      if (!e.target.closest('input[type="checkbox"]')) return;
      showFormError('');
      updateCount();
    });
    $('#statusForm').addEventListener('submit', e => { e.preventDefault(); checkStatus(); });
    $('#copyPassBtn').addEventListener('click', async () => {
      const id = $('#passId').textContent;
      try { await navigator.clipboard.writeText(id); setText('copyPassBtn', 'Copied'); }
      catch (e) { setText('copyPassBtn', id); }
      setTimeout(() => setText('copyPassBtn', 'Copy pass ID'), 2000);
    });
    $('#printPassBtn').addEventListener('click', () => window.print());

    /* Prefill the lookup from the URL (?pass=) or this device's last registration. */
    const params = new URLSearchParams(location.search);
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); } catch (e) { saved = null; }
    const pass = params.get('pass') || (saved && saved.pass_id);
    if (pass) $('#statusPass').value = pass;
    if (saved && saved.email && (!params.get('pass') || params.get('pass') === saved.pass_id)) $('#statusEmail').value = saved.email;
    if (saved && saved.pass_id) setText('sideStatus', `Registered (${saved.pass_id})`);
  }

  async function init() {
    wire();
    try {
      applyConfig(await json('/api/registration/config'));
    } catch (err) {
      $('#evList').innerHTML = '<p style="padding:18px;color:var(--pink);font-size:13px">Could not load the event list. Reload the page in a moment.</p>';
      $('#submitBtn').disabled = true;
      setText('sideStatus', 'Server offline');
      showFormError(err.message);
    }
  }

  /* The form only needs /api/registration/config, so it works even if the
     shared site data fails to load. */
  let started = false;
  F.boot('register', async (b) => {
    if (b) brand(b.settings || {});
    if (started) return;
    started = true;
    await init();
  }, { staticMain: true });
})();
