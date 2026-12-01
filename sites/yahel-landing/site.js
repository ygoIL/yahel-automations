// יהל תקשורת – תפריט נייד
(function () {
  var nav = document.querySelector('.nav');
  var btn = document.querySelector('.navtoggle');
  if (!nav || !btn) return;
  function set(open) {
    nav.classList.toggle('open', open);
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    btn.setAttribute('aria-label', open ? 'סגירת התפריט' : 'פתיחת התפריט');
  }
  btn.addEventListener('click', function () { set(!nav.classList.contains('open')); });
  nav.addEventListener('click', function (e) { if (e.target.closest('a')) set(false); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') set(false); });
})();

// טפסים: הפרטים נפתחים כהודעת וואטסאפ מוכנה, והמבקר לוחץ "שליחה".
(function () {
  var WHATSAPP = '972542607144';
  var forms = document.querySelectorAll('form.form:not(.lead-form):not(.bk-form)');
  Array.prototype.forEach.call(forms, function (form) {
    var msg = form.querySelector('.formmsg');
    function say(text, cls) { if (msg) { msg.textContent = text; msg.className = 'formmsg ' + cls; } }
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var name = form.elements.name, phone = form.elements.phone;
      var digits = phone.value.replace(/\D/g, '');
      var okName = name.value.trim().length >= 2;
      var okPhone = digits.length >= 9 && digits.length <= 12;
      name.setAttribute('aria-invalid', okName ? 'false' : 'true');
      phone.setAttribute('aria-invalid', okPhone ? 'false' : 'true');
      if (!okName) { say('נא למלא שם מלא.', 'err'); name.focus(); return; }
      if (!okPhone) { say('נא למלא מספר טלפון תקין.', 'err'); phone.focus(); return; }
      var title = form.querySelector('h3');
      var lines = ['פנייה מהאתר' + (title ? ' – ' + title.textContent.trim() : '')];
      Array.prototype.forEach.call(form.querySelectorAll('label.field'), function (label) {
        var field = label.querySelector('input,select,textarea');
        var value = field && field.value.trim();
        if (value) lines.push(label.firstChild.textContent.trim() + ': ' + value);
      });
      var url = 'https://wa.me/' + WHATSAPP + '?text=' + encodeURIComponent(lines.join('\n'));
      say('וואטסאפ נפתח עם הפרטים. לחצו שם על "שליחה" כדי להשלים את הפנייה.', 'ok');
      var win = window.open(url, '_blank');
      if (win) win.opener = null; else window.location.href = url;
    });
  });
})();

// זרקור שעוקב אחרי העכבר בכרטיסים
(function () {
  if (!window.matchMedia || !matchMedia('(hover:hover) and (pointer:fine)').matches) return;
  if (matchMedia('(prefers-reduced-motion:reduce)').matches) return;
  document.addEventListener('pointermove', function (e) {
    var el = e.target.closest && e.target.closest('.pane,.cell,.card,.form');
    if (!el) return;
    var r = el.getBoundingClientRect();
    el.style.setProperty('--mx', (e.clientX - r.left) + 'px');
    el.style.setProperty('--my', (e.clientY - r.top) + 'px');
  }, { passive: true });
})();
