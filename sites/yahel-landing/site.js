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

// מאיפה הגיע המבקר (UTM). נשמר לביקור הזה, כדי שלא יאבד במעבר בין עמודים.
var yahelSource = (function () {
  var q = new URLSearchParams(location.search), d = {};
  ['utm_source', 'utm_campaign', 'utm_content'].forEach(function (k) { var v = q.get(k); if (v) d[k] = v.slice(0, 60); });
  if (!d.utm_source && q.get('fbclid')) d.utm_source = 'fb';
  try {
    if (Object.keys(d).length) sessionStorage.setItem('yahel_src', JSON.stringify(d));
    else d = JSON.parse(sessionStorage.getItem('yahel_src') || '{}');
  } catch (e) {}
  return d;
})();

// הפיקסל של Meta: נטען רק בעמוד שיש בו <meta name="meta-pixel"> עם מזהה.
(function () {
  var m = document.querySelector('meta[name="meta-pixel"]');
  var id = m ? m.content.trim() : '';
  if (!/^\d{10,20}$/.test(id) || window.fbq) return;
  var n = window.fbq = function () { n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments); };
  if (!window._fbq) window._fbq = n;
  n.push = n; n.loaded = true; n.version = '2.0'; n.queue = [];
  var t = document.createElement('script');
  t.async = true; t.src = 'https://connect.facebook.net/en_US/fbevents.js';
  document.head.appendChild(t);
  // no automatic collection of clicks or form metadata; privacy.html promises that form details stay out of the pixel
  window.fbq('set', 'autoConfig', false, id);
  window.fbq('init', id);
  window.fbq('track', 'PageView');
})();

// הכותרת והמסלול בטופס לפי הקמפיין שממנו הגיעו.
(function () {
  var h = document.getElementById('heroTitle'), p = document.getElementById('heroLead');
  if (!h || !p) return;
  var V = {
    menahalim: ['המוקד מצליח בזכותכם.', 'אז למה הוא לא שלכם?', 'אתם יודעים לבנות צוות ולהוביל אותו. אפשר לפתוח מוקד תחת ההרשאות של יהל תקשורת, למכור מוצרים של yes, בזק ופלאפון מכל מקום בארץ, ולקבל מערכות מוכנות והכשרה מלאה מרחוק.', 1],
    tikshoret: ['אתם מוכרים.', 'המערכות לצידכם.', 'מוצרים של yes, בזק ופלאפון תחת קורת גג אחת, ומערכות שעוזרות במהלך השיחה, עוקבות ומזכירות. עובדים כעצמאים, מהבית ומכל מקום בארץ.', 0],
    mechirot: ['למכור אתם כבר יודעים.', 'את המוצר נלמד אתכם.', 'מוכרים מוצרי תקשורת כעצמאים, מהבית ומכל מקום בארץ, עם הכשרה מלאה מרחוק וליווי עד העסקה הראשונה, גם בלי ניסיון בתקשורת.', 3],
    moked: ['יש לכם מוקד?', 'בואו תראו מה הוא יכול לקבל אצלנו.', 'עוזר בזמן אמת לנציגים במהלך השיחה, לידים שאנחנו מספקים, אקדמיה ולומדות לכל הצוות. הכול מרחוק, מכל מקום בארץ.', 2],
    bayit: ['עוד בוקר בפקק.', 'בשביל מי?', 'דמיינו בוקר אחר: מכינים קפה, פותחים מחשב, מקלידים שם משתמש וסיסמה, ואתם בעבודה. בעסק שלכם, מהבית, עם הכשרה מלאה מרחוק וליווי עד העסקה הראשונה.', 0]
  };
  var v = V[yahelSource.utm_campaign];
  if (!v) return;
  var s = document.createElement('span'); s.textContent = v[1];
  h.textContent = v[0]; h.appendChild(document.createElement('br')); h.appendChild(s);
  p.textContent = v[2];
  var track = document.querySelector('form[data-lead] select[name="track"]');
  if (track) track.selectedIndex = v[3];
})();

// טפסים. טופס עם data-lead נשמר בגיליון דרך Make; אם השמירה נכשלה, נפתח וואטסאפ עם הפרטים.
// טופס בלי data-lead פותח הודעת וואטסאפ מוכנה, והמבקר לוחץ "שליחה".
(function () {
  var WHATSAPP = '972542607144';
  var LEADS = 'https://hook.eu2.make.com/w6hpvegsq4bhcu1grczzovj29la610pj';
  var forms = document.querySelectorAll('form.form');
  Array.prototype.forEach.call(forms, function (form) {
    var msg = form.querySelector('.formmsg');
    var button = form.querySelector('button[type="submit"]');
    var sending = false;
    function say(text, cls) { if (msg) { msg.textContent = text; msg.className = 'formmsg ' + cls; } }
    function waUrl() {
      var title = form.querySelector('h3');
      var lines = ['פנייה מהאתר' + (title ? ' – ' + title.textContent.trim() : '')];
      Array.prototype.forEach.call(form.querySelectorAll('label.field'), function (label) {
        var field = label.querySelector('input,select,textarea');
        var value = field && field.value.trim();
        if (value) lines.push(label.firstChild.textContent.trim() + ': ' + value);
      });
      return 'https://wa.me/' + WHATSAPP + '?text=' + encodeURIComponent(lines.join('\n'));
    }
    function save(phone) {
      var source = [yahelSource.utm_source, yahelSource.utm_campaign, yahelSource.utm_content].filter(Boolean).join(' / ') || 'אתר';
      var val = function (n) { return form.elements[n] ? form.elements[n].value.trim() : ''; };
      var body = new URLSearchParams({ form: form.getAttribute('data-lead'), name: val('name'), phone: phone, track: val('track'), about: val('about'), source: source, website: val('website') });
      var stop = new AbortController();
      var timer = setTimeout(function () { stop.abort(); }, 15000);
      return fetch(LEADS, { method: 'POST', body: body, signal: stop.signal })
        .then(function (r) { return r.json(); })
        .then(function (j) { if (!j || j.ok !== true) throw new Error('not saved'); })
        .finally(function () { clearTimeout(timer); });
    }
    function thanks() {
      var box = document.createElement('div'); box.className = 'thanks'; box.tabIndex = -1; box.setAttribute('role', 'status');
      var h = document.createElement('h3'); h.textContent = 'קיבלנו, תודה!';
      var p = document.createElement('p'); p.textContent = 'נחזור אליכם לשיחת היכרות קצרה, בימים א׳–ה׳ בין השעות 09:30 ל-17:30.';
      box.appendChild(h); box.appendChild(p);
      form.replaceChildren(box); box.focus();
    }
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (sending) return;
      var name = form.elements.name, phone = form.elements.phone;
      var digits = phone.value.replace(/\D/g, '').replace(/^(00)?972/, '0').replace(/^00/, '0');
      var okName = name.value.trim().length >= 2;
      var okPhone = /^0\d{8,9}$/.test(digits);
      name.setAttribute('aria-invalid', okName ? 'false' : 'true');
      phone.setAttribute('aria-invalid', okPhone ? 'false' : 'true');
      if (!okName) { say('נא לכתוב שם מלא.', 'err'); name.focus(); return; }
      if (!okPhone) { say('נא לכתוב מספר טלפון תקין.', 'err'); phone.focus(); return; }
      if (!form.hasAttribute('data-lead')) {
        say('וואטסאפ נפתח עם הפרטים. לחצו שם על "שליחה" כדי להשלים את הפנייה.', 'ok');
        var win = window.open(waUrl(), '_blank');
        if (win) win.opener = null; else window.location.href = waUrl();
        return;
      }
      sending = true; button.disabled = true; say('שולחים…', 'ok');
      save(digits).then(function () {
        if (window.fbq) window.fbq('track', 'Lead', { content_name: form.getAttribute('data-lead'), content_category: form.elements.track ? form.elements.track.value : '' });
        thanks();
      }, function () {
        sending = false; button.disabled = false;
        say('השליחה לא הצליחה. ', 'err');
        var a = document.createElement('a'); a.href = waUrl(); a.target = '_blank'; a.rel = 'noopener'; a.textContent = 'לשליחת הפרטים בוואטסאפ';
        msg.appendChild(a);
      });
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
