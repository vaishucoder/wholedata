/* REGISTRATION: one entry fee through the Google Form, then a portal
   confirmation with 3–5 chosen events and an instant pass ID. */
(function () {
  'use strict';
  const F = window.Fest;
  const { esc, $ } = F;
  const API = '';
  const state = { cfg: null, min: 3, max: 5, open: true, events: [] };

  const setText = (id, value) => { const el = document.getElementById(id); if (el) el.textContent = value ?? ''; };
  const show = (el, on = true) => { if (el) el.style.display = on ? 'block' : 'none'; };

  async function json(url, options) {
    const res = await fetch(API + url, options);
    let data = {};
    try { data = await res.json(); } catch (err) { /* empty body */ }
    if (!res.ok) throw new Error(data.error || data.message || `Request failed (HTTP ${res.status})`);
    return data;
  }

  function brand(s) {
    const name = [s.short_name, s.edition].filter(Boolean).join(' ') || 'the fest';
    setText('regFestName', name);
    setText('sideFestName', name);
    document.title = `Register · ${name}`;
  }

  function applyConfig(cfg) {
    state.cfg = cfg;
    state.min = Math.max(1, Number(cfg.min_events) || 1);
    state.max = Math.max(state.min, Number(cfg.max_events) || state.min);
    state.open = cfg.registration_open !== false;

    setText('regKicker', cfg.instructions ? 'Official student pass' : 'Official student pass');
    setText('regFeeAmt', cfg.registration_fee || 'As notified');
    setText('sideFee', cfg.registration_fee || 'As notified');
    setText('regRange', `${state.min}–${state.max}`);
    setText('sideRange', `${state.min}–${state.max}`);
    setText('evCount', `0 / ${state.max}`);
    setText('evHint', `Select between ${state.min} and ${state.max} events. One entry fee covers all of them.`);
    if (cfg.instructions) setText('stepCopy', cfg.instructions);

    const formUrl = F.safeUrl(cfg.google_form_url);
    const btn = $('#googleFormBtn');
    if (formUrl) {
      btn.href = formUrl;
      btn.textContent = 'Open the registration form';
      btn.classList.remove('ghost');
    } else {
      btn.removeAttribute('href');
      btn.removeAttribute('target');
      btn.textContent = 'Form link coming soon';
      btn.classList.add('ghost');
      btn.setAttribute('aria-disabled', 'true');
      btn.addEventListener('click', e => e.preventDefault());
    }
    if (cfg.require_form_record) {
      setText('formNote', 'A Google Form submission is required before your pass can be confirmed.');
    }

    if (!state.open) {
      show($('#closedNote'));
      setText('step1State', 'Closed');
      setText('step2State', 'Closed');
      $('#submitBtn').disabled = true;
      $('#submitBtn').textContent = 'Registration closed';
      document.querySelectorAll('#regForm input, #regForm select').forEach(el => { el.disabled = true; });
    } else if (!formUrl) {
      setText('step2State', 'Waiting for form');
      $('#submitBtn').disabled = true;
      $('#submitBtn').textContent = 'Registration opens soon';
    }

    populateEvents(cfg.available_events || []);
  }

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
        const when = e.venue || e.when_note || (e.starts_at ? F.fmt.full(e.starts_at) : 'Schedule to be announced');
        return `<label class="ev-item">
          <input type="checkbox" value="${esc(e.id)}" data-event-id="${esc(e.id)}"${state.open ? '' : ' disabled'}>
          <span class="ev-item-main">
            <span class="ev-item-name">${esc(e.title)}</span>
            <span class="ev-item-meta">${esc(when)}</span>
          </span>
          ${e.team_size ? `<span class="ev-item-badge">${esc(e.team_size)}</span>` : ''}
        </label>`;
      }).join('')}`).join('');

    const wanted = new URLSearchParams(location.search).get('event');
    if (wanted) {
      const box = list.querySelector(`input[data-event-id="${CSS.escape(wanted)}"]`);
      if (box) box.checked = true;
    }
    updateCount();
  }

  function selectedIds() {
    return [...document.querySelectorAll('#evList input:checked')]
      .map(box => parseInt(box.value, 10)).filter(Boolean);
  }

  function updateCount() {
    const count = selectedIds().length;
    setText('evCount', `${count} / ${state.max}`);
    setText('sideSelected', count);
    const counter = $('#evCount');
    counter.style.color = count >= state.min && count <= state.max ? 'var(--ok)' : 'var(--pink)';
    const hint = $('#evHint');
    if (!state.open) return;
    if (count < state.min) hint.textContent = count
      ? `Choose ${state.min - count} more event${state.min - count === 1 ? '' : 's'} — the pass covers ${state.min} to ${state.max}.`
      : `Select between ${state.min} and ${state.max} events. One entry fee covers all of them.`;
    else if (count > state.max) hint.textContent = `Remove ${count - state.max} event${count - state.max === 1 ? '' : 's'} — the pass covers at most ${state.max}.`;
    else hint.textContent = `Looks good. You can still add ${state.max - count} more event${state.max - count === 1 ? '' : 's'}.`;
  }

  function renderSuccess(student) {
    const box = $('#successBox');
    show(box);
    setText('passId', student.student_id || '—');
    setText('successName', student.full_name || '');
    setText('successText', student.payment_status === 'verified'
      ? 'Your payment is verified. Your fest pass is ready.'
      : 'Your pass is created. Payment is awaiting verification by the organisers.');
    setText('sideStatus', student.payment_status === 'verified' ? 'Verified' : 'Pending verification');
    const events = student.enrolled_events || [];
    $('#successEvents').innerHTML = events.map(e => `<li>${esc(e.title || e.event_title || '')}</li>`).join('');
    setText('step2State', 'Pass created');
    $('#regForm').style.display = 'none';
    box.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function showFormError(message) {
    const box = $('#formError');
    box.textContent = message;
    show(box);
  }

  async function submit(form) {
    const errorBox = $('#formError');
    show(errorBox, false);
    if (!form.checkValidity()) { form.reportValidity(); return; }

    const selected = selectedIds();
    if (selected.length < state.min || selected.length > state.max) {
      showFormError(`Choose between ${state.min} and ${state.max} events.`);
      return;
    }

    const body = {
      full_name: $('#fName').value.trim(),
      email: $('#fEmail').value.trim(),
      phone: $('#fPhone').value.trim(),
      university_type: $('#fType').value,
      university_name: $('#fCollege').value.trim(),
      payment_ref: $('#fPayRef').value.trim(),
      selected_event_ids: selected
    };

    const btn = $('#submitBtn');
    btn.disabled = true;
    btn.textContent = 'Creating your pass…';
    try {
      const data = await json('/api/registration/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      renderSuccess(data.student || {});
    } catch (err) {
      showFormError(err.message);
      errorBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } finally {
      btn.disabled = state.open ? false : true;
      btn.textContent = state.open ? 'Complete registration' : 'Registration closed';
    }
  }

  function renderStatus(student) {
    const box = $('#statusResult');
    show(box);
    const events = student.enrolled_events || [];
    box.innerHTML = `
      <b>${esc(student.full_name || 'Student')} · ${esc(student.student_id || '')}</b>
      <span>${esc(student.university_name || (student.university_type === 'internal' ? 'Our university' : 'Other university'))}</span>
      <div style="margin-top:8px">Payment: <strong>${esc(student.payment_status || 'pending')}</strong></div>
      <div style="margin-top:4px">Events: ${events.length ? events.map(e => esc(e.title || e.event_title || '')).join(', ') : 'None selected yet'}</div>`;
  }

  async function checkStatus(key) {
    const box = $('#statusResult');
    show(box);
    box.innerHTML = '<span class="err">Checking…</span>';
    if (!key) { box.innerHTML = '<span class="err">Enter your pass ID or email.</span>'; return; }
    const query = key.includes('@') ? key.trim() : key.trim().toUpperCase();
    try {
      const data = await json('/api/registration/status/' + encodeURIComponent(query));
      if (!data.registered) throw new Error('No registration found for that pass ID or email.');
      renderStatus(data.student);
    } catch (err) {
      box.innerHTML = `<span class="err">${esc(err.message)}</span>`;
    }
  }

  function wire() {
    $('#regForm').addEventListener('submit', e => { e.preventDefault(); submit(e.currentTarget); });
    $('#evList').addEventListener('change', e => {
      const box = e.target.closest('input[type="checkbox"]');
      if (!box) return;
      if (selectedIds().length > state.max) {
        box.checked = false;
        showFormError(`You can choose at most ${state.max} events.`);
      }
      updateCount();
    });
    $('#googleFormBtn').addEventListener('click', () => {
      setText('step1State', 'Form opened');
      $('#step1State').style.color = 'var(--ok)';
    });
    $('#statusBtn').addEventListener('click', () => checkStatus($('#statusInput').value));
    $('#statusInput').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); checkStatus(e.currentTarget.value); } });

    const pass = new URLSearchParams(location.search).get('pass');
    if (pass) { $('#statusInput').value = pass; checkStatus(pass); }
  }

  async function init() {
    wire();
    try {
      const cfg = await json('/api/registration/config');
      applyConfig(cfg);
    } catch (err) {
      $('#evList').innerHTML = '<p style="padding:18px;color:var(--pink);font-size:13px">Could not load registration. Make sure the backend is running (START.bat), then reload.</p>';
      $('#submitBtn').disabled = true;
      setText('sideStatus', 'Server offline');
      showFormError(err.message);
    }
  }

  F.boot('register', async (b) => {
    brand(b.settings || {});
    const email = (b.settings || {}).contact_email;
    if (email) {
      const help = $('#helpContact');
      help.innerHTML = `Email <a href="mailto:${esc(email)}">${esc(email)}</a> or speak to a coordinator on campus.`;
    }
    await init();
  });
})();
