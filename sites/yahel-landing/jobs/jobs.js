// /jobs – מקור הפנייה, וואטסאפ, טופס מועמדות (wa-gateway /jobs/apply) וסרטוני אינסטגרם בלחיצה.
(function () {
  var body = document.body;
  var API = body.getAttribute('data-api') || '';
  var WA = body.getAttribute('data-wa') || '';
  var SOURCES = ['ig', 'tt', 'fb', 'ads', 'friend', 'jobsite', 'qr'];

  // ---- source: ?src=ig|tt|fb|ads|friend|jobsite|qr (&ref=name for friend). Kept for the visit in sessionStorage. ----
  var qs = new URLSearchParams(location.search);
  var src = (qs.get('src') || '').toLowerCase();
  var ref = (qs.get('ref') || '').trim().slice(0, 40);
  if (SOURCES.indexOf(src) < 0) src = '';
  // Paid traffic that arrives without src (ad URL mistyped): utm_medium=paid/cpc or a TikTok ad click id counts as ads.
  if (!src && (/^(paid|cpc|ads?)$/i.test(qs.get('utm_medium') || '') || qs.get('ttclid'))) src = 'ads';
  try {
    if (src) sessionStorage.setItem('yj_src', JSON.stringify({ src: src, ref: ref }));
    else { var kept = JSON.parse(sessionStorage.getItem('yj_src') || 'null'); if (kept) { src = kept.src; ref = kept.ref || ''; } }
  } catch (e) {}
  if (src !== 'friend') ref = '';
  var utm = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content'].map(function (k) { return qs.get(k) || ''; }).join('|').replace(/^\|+$/, '');

  // ---- WhatsApp links with the source in the text, so the bot can record it ----
  var waText = 'היי, אשמח לשמוע על העבודה במוקד' + (src ? ' (מקור: ' + src + (ref ? ', חבר: ' + ref : '') + ')' : '');
  Array.prototype.forEach.call(document.querySelectorAll('.js-wa'), function (a) {
    a.href = 'https://wa.me/' + WA + '?text=' + encodeURIComponent(waText);
    a.target = '_blank'; a.rel = 'noopener';
    a.addEventListener('click', function () { track('Contact'); });
  });

  function track(ev) {
    try { if (window.fbq) window.fbq('track', ev); } catch (e) {}
    try { if (window.ttq) window.ttq.track(ev === 'Lead' ? 'SubmitForm' : 'Contact'); } catch (e) {}
  }

  // ---- application form ----
  var form = document.querySelector('.jform');
  if (form) {
    var msg = form.querySelector('.formmsg');
    var say = function (t, cls) { msg.textContent = t; msg.className = 'formmsg ' + cls; };
    var normPhone = function (v) { var d = v.replace(/\D/g, ''); if (d.indexOf('972') === 0) d = '0' + d.slice(3); return d; };
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var f = form.elements, name = f.name.value.trim(), phone = normPhone(f.phone.value), city = f.city.value.trim();
      var availEl = form.querySelector('input[name=avail]:checked'), avail = availEl ? availEl.value : '';
      var fs = form.querySelector('.avail');
      f.name.setAttribute('aria-invalid', name.length >= 2 ? 'false' : 'true');
      f.phone.setAttribute('aria-invalid', /^05\d{8}$/.test(phone) ? 'false' : 'true');
      f.city.setAttribute('aria-invalid', city ? 'false' : 'true');
      fs.setAttribute('aria-invalid', avail ? 'false' : 'true');
      if (name.length < 2) { say('נא למלא שם מלא.', 'err'); f.name.focus(); return; }
      if (!/^05\d{8}$/.test(phone)) { say('נא למלא מספר נייד תקין, למשל 050-1234567.', 'err'); f.phone.focus(); return; }
      if (!city) { say('נא למלא עיר מגורים.', 'err'); f.city.focus(); return; }
      if (!avail) { say('נא לבחור מתי נוח לך לעבוד.', 'err'); return; }
      var btn = form.querySelector('button[type=submit]'); btn.disabled = true; say('שולח…', 'ok');
      fetch(API + '/jobs/apply', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name, phone: phone, city: city, avail: avail, src: src, ref: ref, utm: utm, website: f.website.value }) })
        .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { j._s = r.status; return j; }); })
        .then(function (j) {
          btn.disabled = false;
          if (j.ok) {
            track('Lead');
            form.innerHTML = '<div class="jdone"><h3>קיבלנו, תודה!</h3><p>תוך דקה תגיע אליך הודעת וואטסאפ מיהל תקשורת עם כמה שאלות קצרות.</p><p>שווה לשמור את המספר <bdi dir="ltr" style="white-space:nowrap">050-5392232</bdi> כדי שההודעה לא תתפספס.</p></div>';
            return;
          }
          if (j._s === 400) { say({ name: 'נא למלא שם מלא.', phone: 'נא למלא מספר נייד תקין.', city: 'נא למלא עיר מגורים.', avail: 'נא לבחור מתי נוח לך לעבוד.' }[j.error] || 'חסר פרט בטופס.', 'err'); return; }
          if (j._s === 429) { say('נשלחו יותר מדי פניות מהמכשיר הזה. אפשר לכתוב לנו בוואטסאפ.', 'err'); return; }
          throw new Error('x');
        })
        .catch(function () {
          btn.disabled = false; say('משהו השתבש בשליחה. אפשר לשלוח לנו את הפרטים בוואטסאפ:', 'err');
          var a = document.createElement('a');
          a.href = 'https://wa.me/' + WA + '?text=' + encodeURIComponent(waText + '\nשם: ' + name + '\nטלפון: ' + phone + '\nעיר: ' + city);
          a.textContent = 'פתיחת וואטסאפ'; a.target = '_blank'; a.rel = 'noopener'; msg.appendChild(a);
        });
    });
  }

  // ---- Instagram reels: load the embed only on click (keeps the page fast) ----
  Array.prototype.forEach.call(document.querySelectorAll('.reel[data-reel]'), function (b) {
    b.addEventListener('click', function () {
      if (b.classList.contains('on')) return;
      var id = b.getAttribute('data-reel');
      b.classList.add('on'); b.innerHTML = '';
      var f = document.createElement('iframe');
      f.src = 'https://www.instagram.com/reel/' + encodeURIComponent(id) + '/embed/';
      f.title = 'סרטון מהאינסטגרם של יהל'; f.allow = 'autoplay; encrypted-media';
      b.appendChild(f);
    });
  });
})();
