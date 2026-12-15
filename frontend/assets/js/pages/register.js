/* Fest registration: one fee covers every event.

   The student fills in their details, uploads a photo of their college ID
   card, pays the fee by UPI and enters the UTR. The organisers check the
   payment in the admin panel and only then is a ticket ID issued. */
(function () {
  'use strict';

  /* Same origin by default; serve.js and Vercel proxy /api to the backend. */
  var API = String((window.FEST_CONFIG || {}).apiBase || '').replace(/\/$/, '');
  var started = false;

  /* Free hosting sleeps when idle and can take a while to wake up. */
  function apiFetch(path, options) {
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, 45000);
    var opts = options || {};
    opts.signal = ctrl.signal;
    return fetch(API + path, opts).then(function (res) {
      clearTimeout(timer);
      return res;
    }, function (err) {
      clearTimeout(timer);
      throw err;
    });
  }

  var state = {
    config: null,
    idCard: '',      // the ID card photo as a data URL
    sending: false
  };

  var $ = function (id) { return document.getElementById(id); };

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function money(amount) {
    var symbol = (state.config && state.config.currency_symbol) || '₹';
    return symbol + Number(amount || 0);
  }

  function setError(id, message) {
    var box = $(id);
    if (box) box.textContent = message || '';
  }

  function clearErrors() {
    ['eName', 'eEmail', 'ePhone', 'eCollege', 'eEnrol', 'eIdCard', 'eUtr', 'eConsent'].forEach(function (id) {
      setError(id, '');
    });
    var box = $('formError');
    if (box) { box.style.display = 'none'; box.textContent = ''; }
  }

  function showFormError(message) {
    var box = $('formError');
    if (!box) return;
    box.textContent = message;
    box.style.display = 'block';
    box.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  /* ---------- the chosen student type ---------- */
  function selectedType() {
    var checked = document.querySelector('input[name="university_type"]:checked');
    return checked && checked.value === 'other' ? 'other' : 'geu';
  }

  function currentFee() {
    if (!state.config) return 0;
    return selectedType() === 'geu' ? state.config.fee_internal : state.config.fee_external;
  }

  /* Keeps the college field, the fee and the highlighted card in step with
     the chosen student type. */
  function syncType() {
    var type = selectedType();
    var college = $('fCollege');
    var home = (state.config && state.config.college_name) || '';

    if (type === 'geu') {
      college.value = home;
      college.readOnly = true;
      college.placeholder = home;
      $('enrolWrap').style.display = '';
    } else {
      if (college.readOnly) college.value = '';
      college.readOnly = false;
      college.placeholder = 'Full name of your college';
      /* The enrolment number is this university's own identifier. */
      $('enrolWrap').style.display = 'none';
      $('fEnrol').value = '';
    }

    $('cardGeu').classList.toggle('on', type === 'geu');
    $('cardOther').classList.toggle('on', type === 'other');

    $('payAmount').textContent = money(currentFee());
    $('payAmountNote').textContent = type === 'geu'
      ? 'Amount for students of this university'
      : 'Amount for students of other colleges';
  }

  /* ---------- the ID card photo ---------- */
  function handleFile(file) {
    setError('eIdCard', '');
    state.idCard = '';
    $('filePreview').style.display = 'none';
    if (!file) { $('fileLabel').textContent = 'Tap to choose a photo · JPG, PNG or WebP, up to 3 MB'; return; }

    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) {
      setError('eIdCard', 'Choose a JPG, PNG or WebP image.');
      return;
    }
    if (file.size > 3 * 1024 * 1024) {
      setError('eIdCard', 'That photo is larger than 3 MB. Take a smaller one or reduce its quality.');
      return;
    }

    var reader = new FileReader();
    reader.onload = function () {
      state.idCard = String(reader.result || '');
      $('fileLabel').textContent = file.name + ' · tap to change';
      var preview = $('filePreview');
      preview.src = state.idCard;
      preview.style.display = 'block';
    };
    reader.onerror = function () { setError('eIdCard', 'Could not read that file. Try another photo.'); };
    reader.readAsDataURL(file);
  }

  /* ---------- validation, matching the server's rules ---------- */
  function cleanPhone(value) {
    var digits = String(value || '').replace(/\D+/g, '');
    if (digits.length === 12 && digits.indexOf('91') === 0) digits = digits.slice(2);
    if (digits.length === 11 && digits.charAt(0) === '0') digits = digits.slice(1);
    return /^[6-9]\d{9}$/.test(digits) ? digits : '';
  }

  function validate() {
    clearErrors();
    var ok = true;
    var name = $('fName').value.trim().replace(/\s+/g, ' ');
    var email = $('fEmail').value.trim().toLowerCase();
    var phone = cleanPhone($('fPhone').value);
    var college = $('fCollege').value.trim();
    var utr = $('fUtr').value.trim().toUpperCase().replace(/[\s-]+/g, '');

    if (name.length < 2) { setError('eName', 'Enter your full name.'); ok = false; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { setError('eEmail', 'Enter a valid email address.'); ok = false; }
    if (!phone) { setError('ePhone', 'Enter a valid 10-digit mobile number.'); ok = false; }
    if (!college) { setError('eCollege', 'Enter your college or university name.'); ok = false; }
    if (!state.idCard) { setError('eIdCard', 'Upload a photo of your college ID card.'); ok = false; }
    if (!/^[A-Z0-9]{6,30}$/.test(utr)) { setError('eUtr', 'Enter the UTR / transaction ID from your payment app.'); ok = false; }
    if (!$('fConsent').checked) { setError('eConsent', 'Please accept the fest rules to continue.'); ok = false; }

    return ok ? {
      full_name: name,
      email: email,
      phone: phone,
      university_type: selectedType(),
      university_name: college,
      enrollment_number: $('fEnrol').value.trim(),
      id_card: state.idCard,
      utr: utr,
      consent: true,
      website: $('fWebsite').value
    } : null;
  }

  /* ---------- submitting ---------- */
  function submit(event) {
    event.preventDefault();
    if (state.sending) return;

    var payload = validate();
    if (!payload) {
      var firstError = document.querySelector('.field-err:not(:empty)');
      if (firstError) firstError.scrollIntoView({ block: 'center', behavior: 'smooth' });
      return;
    }

    state.sending = true;
    var button = $('submitBtn');
    button.disabled = true;
    button.textContent = 'Submitting…';

    apiFetch('/api/registration/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }).then(function (res) {
      return res.json().then(function (data) { return { status: res.status, data: data }; });
    }).then(function (result) {
      if (result.status >= 400) throw new Error((result.data && result.data.error) || 'Could not submit the form.');
      showSuccess(result.data.student, payload);
    }).catch(function (err) {
      showFormError(err.message || 'Could not reach the server. Check your connection and try again.');
    }).then(function () {
      state.sending = false;
      button.disabled = false;
      button.textContent = 'Submit registration';
    });
  }

  function showSuccess(student, payload) {
    var box = $('successBox');
    $('successName').textContent = student.full_name;
    $('successCollege').textContent = student.university_name + ' · ' + money(student.amount) + ' paid';
    $('successUtr').textContent = 'UTR ' + student.utr;
    box.style.display = 'block';
    $('regForm').style.display = 'none';
    box.focus();
    box.scrollIntoView({ block: 'start', behavior: 'smooth' });

    /* Remember who this is, so "check my registration" is pre-filled. */
    try {
      localStorage.setItem('daksham-reg', JSON.stringify({ phone: payload.phone, email: payload.email }));
    } catch (err) { /* private browsing: not important */ }
    $('statusPhone').value = payload.phone;
    $('statusEmail').value = payload.email;
  }

  /* ---------- checking a registration ---------- */
  function checkStatus() {
    var result = $('statusResult');
    var phone = cleanPhone($('statusPhone').value);
    var email = $('statusEmail').value.trim().toLowerCase();
    $('ticketBox').style.display = 'none';
    result.style.display = 'block';

    if (!phone || !email) {
      result.innerHTML = '<span class="err">Enter the mobile number and email you registered with.</span>';
      return;
    }

    result.textContent = 'Checking…';
    apiFetch('/api/registration/status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: phone, email: email })
    }).then(function (res) {
      return res.json().then(function (data) { return { status: res.status, data: data }; });
    }).then(function (res) {
      if (res.status >= 400) throw new Error((res.data && res.data.error) || 'No registration matches those details.');
      renderStatus(res.data.student);
    }).catch(function (err) {
      result.innerHTML = '<span class="err">' + esc(err.message) + '</span>';
    });
  }

  function renderStatus(student) {
    var result = $('statusResult');
    var lines = [
      '<b>' + esc(student.full_name) + '</b>',
      esc(student.university_name) + ' · ' + money(student.amount)
    ];

    if (student.status === 'approved') {
      lines.push('<span class="badge ok" style="display:inline-block;margin-top:8px">Approved</span>');
      if (student.checked_in_at) lines.push('<p style="margin:8px 0 0;font-size:13px">Checked in at the venue.</p>');
      result.innerHTML = lines.join('<br>');
      showTicket(student);
      return;
    }

    if (student.status === 'rejected') {
      lines.push('<span class="badge no" style="display:inline-block;margin-top:8px">Rejected</span>');
      lines.push('<p style="margin:8px 0 0;font-size:13px">' +
        (student.reject_reason
          ? 'Reason: ' + esc(student.reject_reason)
          : 'Contact the organisers to sort this out.') + '</p>');
      result.innerHTML = lines.join('<br>');
      return;
    }

    lines.push('<span class="badge wait" style="display:inline-block;margin-top:8px">Pending</span>');
    lines.push('<p style="margin:8px 0 0;font-size:13px">Your payment is being checked. Your ticket appears here once it is approved.</p>');
    result.innerHTML = lines.join('<br>');
  }

  function showTicket(student) {
    var box = $('ticketBox');
    $('ticketId').textContent = student.ticket_id;
    $('ticketName').textContent = student.full_name;
    $('ticketCollege').textContent = student.university_name;
    $('ticketType').textContent = student.university_type === 'geu' ? 'This university' : 'Visiting student';
    box.style.display = '';

    /* The QR holds the ticket ID, which is what the gate scans. */
    if (window.QR) {
      try {
        window.QR.draw($('ticketQr'), student.ticket_id, { size: 352, quiet: 4 });
      } catch (err) {
        /* Without the QR the ticket ID in large type still works. */
        $('ticketQr').style.display = 'none';
      }
    }
  }

  function downloadTicket(student) {
    var canvas = $('ticketQr');
    try {
      var link = document.createElement('a');
      link.download = ($('ticketId').textContent || 'daksham-ticket') + '.png';
      link.href = canvas.toDataURL('image/png');
      link.click();
    } catch (err) {
      window.print();
    }
  }

  /* ---------- page set-up ---------- */
  function render(config) {
    if (started) return;
    started = true;
    state.config = config || {};

    if (config) {
      var festName = config.fest_name || 'Daksham';
      $('regFestName').textContent = festName;
      document.title = 'Register · ' + festName;
      if (config.instructions) $('regIntro').textContent = config.instructions;

      $('metaFeeInternal').textContent = money(config.fee_internal);
      $('metaFeeExternal').textContent = money(config.fee_external);
      $('sideFeeInternal').textContent = money(config.fee_internal);
      $('sideFeeExternal').textContent = money(config.fee_external);
      $('geuFeeText').textContent = money(config.fee_internal) + ' · students of this university';
      $('otherFeeText').textContent = money(config.fee_external) + ' · any other college';
      if (config.college_name) $('geuLabel').textContent = config.college_name;

      /* UPI details, all set by the organisers in the admin panel. */
      $('payUpiId').textContent = config.upi_id || 'Not set yet';
      $('payPayee').textContent = config.upi_payee_name ? 'Paying to ' + config.upi_payee_name : '';
      var qr = $('payQr');
      if (config.upi_qr_url) {
        qr.src = config.upi_qr_url;
        qr.onerror = function () {
          qr.style.display = 'none';
          $('payQrMissing').style.display = 'grid';
        };
      } else {
        qr.style.display = 'none';
        $('payQrMissing').style.display = 'grid';
      }

      if (config.contact_email) {
        $('helpEmail').href = 'mailto:' + config.contact_email;
        $('helpEmail').textContent = config.contact_email;
      } else {
        $('helpEmail').style.display = 'none';
      }

      if (config.registration_open === false) {
        $('closedNote').style.display = 'block';
        $('regForm').style.display = 'none';
      }
    } else {
      /* The config could not be loaded: the form still works, and the server
         validates everything anyway. */
      $('payUpiId').textContent = 'Reload the page to load payment details';
    }

    syncType();

    /* events */
    Array.prototype.forEach.call(document.querySelectorAll('input[name="university_type"]'), function (input) {
      input.addEventListener('change', syncType);
    });
    $('fIdCard').addEventListener('change', function (e) { handleFile(e.target.files && e.target.files[0]); });
    $('regForm').addEventListener('submit', submit);
    $('statusBtn').addEventListener('click', checkStatus);
    $('printBtn').addEventListener('click', function () { window.print(); });
    $('printTicket').addEventListener('click', function () { window.print(); });
    $('downloadTicket').addEventListener('click', downloadTicket);
    $('copyUpi').addEventListener('click', function () {
      var id = $('payUpiId').textContent;
      if (!id || !navigator.clipboard) return;
      navigator.clipboard.writeText(id).then(function () {
        var button = $('copyUpi');
        button.textContent = 'Copied';
        setTimeout(function () { button.textContent = 'Copy'; }, 1500);
      }).catch(function () { /* clipboard refused: the ID is on screen anyway */ });
    });

    /* Pre-fill the status form for someone who registered on this device. */
    try {
      var saved = JSON.parse(localStorage.getItem('daksham-reg') || 'null');
      if (saved && saved.phone) {
        $('statusPhone').value = saved.phone;
        $('statusEmail').value = saved.email || '';
      }
    } catch (err) { /* nothing saved */ }
  }

  function boot() {
    apiFetch('/api/registration/config')
      .then(function (res) { return res.ok ? res.json() : null; })
      .then(render)
      .catch(function () { render(null); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
}());
