// עמוד שותפים: טופס לידים אמיתי + קביעת שיחת Teams עם ירדן מול היומן (wa-gateway /recruit/*)
(function () {
  var API = document.body.getAttribute('data-api') || '';
  var qs = new URLSearchParams(location.search);
  var src = ['utm_source', 'utm_campaign', 'utm_content'].map(function (k) { return qs.get(k) || ''; }).filter(Boolean).join('/') || (document.referrer ? 'ref:' + document.referrer.replace(/^https?:\/\//, '').split('/')[0] : 'ישיר');
  function px(ev, data) { try { if (window.fbq) window.fbq('track', ev, data || {}); } catch (e) {} }
  function say(form, text, cls) { var m = form.querySelector('.formmsg'); if (m) { m.textContent = text; m.className = 'formmsg ' + cls; } }
  function check(form) {
    var name = form.elements.name, phone = form.elements.phone;
    var d = phone.value.replace(/\D/g, '');
    var okName = name.value.trim().length >= 2, okPhone = /^0(5\d{8}|[2-9]\d{7})$/.test(d.indexOf('972') === 0 ? '0' + d.slice(3) : d);
    name.setAttribute('aria-invalid', okName ? 'false' : 'true'); phone.setAttribute('aria-invalid', okPhone ? 'false' : 'true');
    if (!okName) { say(form, 'נא למלא שם מלא.', 'err'); name.focus(); return false; }
    if (!okPhone) { say(form, 'נא למלא מספר טלפון תקין.', 'err'); phone.focus(); return false; }
    return true;
  }
  function payload(form, extra) {
    var o = { src: src };
    Array.prototype.forEach.call(form.elements, function (el) { if (el.name) o[el.name] = el.value.trim(); });
    for (var k in extra) o[k] = extra[k];
    return o;
  }
  function postJSON(path, body) {
    return fetch(API + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { j._status = r.status; return j; }); });
  }
  function waFallback(form) {
    var lines = ['פנייה מהאתר – שותפים'];
    Array.prototype.forEach.call(form.querySelectorAll('label.field'), function (l) { var f = l.querySelector('input,select,textarea'); if (f && f.value.trim()) lines.push(l.firstChild.textContent.trim() + ': ' + f.value.trim()); });
    return 'https://wa.me/972542607144?text=' + encodeURIComponent(lines.join('\n'));
  }

  // ---- lead form ----
  var lf = document.querySelector('.lead-form');
  if (lf) lf.addEventListener('submit', function (e) {
    e.preventDefault(); if (!check(lf)) return;
    var btn = lf.querySelector('button[type=submit]'); btn.disabled = true; say(lf, 'שולח…', 'ok');
    postJSON('/recruit/lead', payload(lf)).then(function (j) {
      btn.disabled = false;
      if (j.ok) { px('Lead'); lf.reset(); say(lf, 'תודה! קיבלנו את הפרטים, ונציג מהצוות יחזור אליך בהקדם. רוצה לחסוך את השיחה? אפשר לקבוע שיחת וידאו עם ירדן כבר עכשיו, למעלה בעמוד.', 'ok'); }
      else if (j._status === 400) say(lf, j.error === 'phone' ? 'נא למלא מספר טלפון תקין.' : 'נא למלא שם מלא.', 'err');
      else throw new Error('x');
    }).catch(function () { btn.disabled = false; say(lf, 'משהו השתבש בשליחה. אפשר לשלוח לנו את הפרטים בוואטסאפ: ', 'err'); var a = document.createElement('a'); a.href = waFallback(lf); a.textContent = 'פתיחת וואטסאפ'; a.target = '_blank'; a.rel = 'noopener'; lf.querySelector('.formmsg').appendChild(a); });
  });

  // ---- booking ----
  var bk = document.querySelector('.booking'); if (!bk) return;
  var st = bk.querySelector('.bk-status'), daysEl = bk.querySelector('.bk-days'), timesEl = bk.querySelector('.bk-times'), bf = bk.querySelector('.bk-form'), chosenEl = bk.querySelector('.bk-chosen');
  var byDay = {}, order = [], chosen = null;
  function hideBooking() {
    document.getElementById('zoom').hidden = true;
    Array.prototype.forEach.call(document.querySelectorAll('a[href="#zoom"]'), function (a) { a.setAttribute('href', '#contact'); if (/קביעת/.test(a.textContent)) a.textContent = a.classList.contains('btn-sm') ? 'השארת פרטים' : 'לתיאום שיחת היכרות'; });
  }
  function chip(text, cls, on) { var b = document.createElement('button'); b.type = 'button'; b.className = cls; b.textContent = text; b.addEventListener('click', on); return b; }
  function showDay(key) {
    Array.prototype.forEach.call(daysEl.children, function (c) { c.setAttribute('aria-pressed', c.dataset.k === key ? 'true' : 'false'); });
    timesEl.innerHTML = '';
    byDay[key].forEach(function (s) {
      var c = chip(s.time, 'bk-chip', function () {
        chosen = s;
        Array.prototype.forEach.call(timesEl.children, function (x) { x.setAttribute('aria-pressed', x === c ? 'true' : 'false'); });
        chosenEl.textContent = 'יום ' + s.day + ', ' + s.date + ' בשעה ' + s.time + ' · שיחת וידאו של 30 דקות';
        bf.hidden = false; say(bf, '', ''); bf.elements.name.focus({ preventScroll: true });
        bf.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
      c.setAttribute('aria-pressed', 'false'); timesEl.appendChild(c);
    });
  }
  function load() {
    st.textContent = 'טוען זמנים פנויים…'; daysEl.innerHTML = ''; timesEl.innerHTML = ''; byDay = {}; order = [];
    fetch(API + '/recruit/slots').then(function (r) { return r.json(); }).then(function (j) {
      if (!j.enabled) return hideBooking();
      if (!j.slots.length) { st.textContent = 'אין כרגע זמנים פנויים בימים הקרובים. השאירו פרטים ונחזור אליכם.'; return; }
      j.slots.forEach(function (s) { if (!byDay[s.key]) { byDay[s.key] = []; order.push(s.key); } byDay[s.key].push(s); });
      st.textContent = 'בחרו יום ושעה:';
      order.forEach(function (k) { var s0 = byDay[k][0]; var c = chip('', 'bk-day', function () { showDay(k); }); c.dataset.k = k; c.innerHTML = '<b>' + s0.day + '</b><span>' + s0.date + '</span>'; daysEl.appendChild(c); });
      showDay(order[0]);
    }).catch(hideBooking);
  }
  bf.addEventListener('submit', function (e) {
    e.preventDefault(); if (!chosen) return; if (!check(bf)) return;
    var btn = bf.querySelector('button[type=submit]'); btn.disabled = true; say(bf, 'קובע את השיחה…', 'ok');
    postJSON('/recruit/book', payload(bf, { at: chosen.at })).then(function (j) {
      btn.disabled = false;
      if (j.ok) {
        px('Schedule'); px('Lead');
        bk.innerHTML = '<div class="bk-done"><h3>השיחה נקבעה ✓</h3><p>יום ' + j.day + ', ' + j.date + ' בשעה ' + j.time + ' עם ירדן מיהל תקשורת, ב-Microsoft Teams.</p><p>האישור עם הקישור נשלח אליך עכשיו בוואטסאפ, ותזכורת תגיע שעה לפני. נכנסים מהדפדפן, בלי חשבון ובלי התקנה.</p></div>';
        return;
      }
      if (j._status === 409) { say(bf, 'השעה הזו נתפסה הרגע. בחרו שעה אחרת.', 'err'); bf.hidden = true; load(); return; }
      if (j._status === 400) { say(bf, j.error === 'phone' ? 'נא למלא מספר טלפון תקין.' : 'נא למלא שם מלא.', 'err'); return; }
      say(bf, 'לא הצלחנו לקבוע את השיחה כרגע. קיבלנו את הפרטים, ונחזור אליך לתאם.', 'err');
    }).catch(function () { btn.disabled = false; say(bf, 'משהו השתבש. נסו שוב, או השאירו פרטים בטופס למטה.', 'err'); });
  });
  load();
})();
