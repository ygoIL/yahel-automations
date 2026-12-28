// The morning picture of the contest: top 20 on one portrait image (SVG → PNG, no browser needed).
const fs = require('fs'), path = require('path');
const A = path.join(__dirname, 'assets');
const FONTS = ['Karantina-Bold.ttf', 'Rubik-Bold.ttf', 'Rubik-Black.ttf'].map((f) => path.join(A, f));
const C = { or: '#ff5a1f', ink: '#17130f', cream: '#fff1dc', co: '#2138ff', ye: '#ffc21a' };
const esc = (s) => String(s).replace(/([א-ת])'/g, '$1׳').replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
let prizes = null;
const art = () => prizes || (prizes = 'data:image/png;base64,' + fs.readFileSync(path.join(A, 'prizes.png')).toString('base64'));

// rows: [{ place, name, points, move }] (move: places gained since the last picture, null = not known), at most 20
function svg({ title, sub, rows, foot }) {
  const W = 1080; const o = [];
  const t = (x, y, s, size, fill, { font = 'Rubik Bold', anchor = 'end', max = 0 } = {}) => {
    const fit = max ? Math.min(size, Math.floor(max / (Math.max(1, String(s).length) * 0.6))) : size; // long names get smaller, never cut
    o.push(`<text x="${x}" y="${y}" font-family="${font}" font-size="${fit}" fill="${fill}" text-anchor="${anchor}">${esc(s)}</text>`);
  };
  const box = (x, y, w, h, r, fill) => o.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}"/>`);
  const move = (x, y, m, up, down) => { if (!m) return; const c = m > 0 ? up : down; o.push(`<path d="${m > 0 ? `M${x} ${y}l11 -17l11 17z` : `M${x} ${y - 17}l11 17l11 -17z`}" fill="${c}"/>`); t(x + 28, y + 1, Math.abs(m), 26, c, { anchor: 'start' }); };
  const top = rows.slice(0, 3), rest = rows.slice(3, 20); const half = Math.ceil(rest.length / 2);
  const y0 = 880, rh = 78; const H = y0 + (rest.length ? half * rh + 40 : 0) + (foot ? 120 : 30);
  o.push(`<rect width="${W}" height="${H}" fill="${C.cream}"/><rect width="${W}" height="520" fill="${C.or}"/>`);
  o.push(`<g fill="none" stroke="#ff8a55" stroke-width="8"><circle cx="270" cy="330" r="250"/><path d="M0 330H1080"/></g><rect y="520" width="${W}" height="${H - 520}" fill="${C.cream}"/>`);
  o.push(`<image href="${art()}" x="20" y="70" width="540" height="395"/>`);
  t(1030, 215, title[0], 190, C.cream, { font: 'Karantina' }); t(1030, 370, title[1], 190, C.ink, { font: 'Karantina' }); t(1030, 440, sub, 38, C.cream);
  // the first three: 1 in the middle and higher
  const slot = [{ x: 375, w: 330, y: 490, h: 350, bg: C.ye, fg: C.ink }, { x: 715, w: 320, y: 550, h: 290, bg: C.co, fg: C.cream }, { x: 45, w: 320, y: 550, h: 290, bg: C.ink, fg: C.cream }];
  top.forEach((r, i) => {
    const s = slot[i]; const cx = s.x + s.w / 2; box(s.x, s.y, s.w, s.h, 28, s.bg);
    t(cx, s.y + (i ? 88 : 112), r.place, i ? 84 : 112, s.fg, { font: 'Rubik Black', anchor: 'middle' });
    t(cx, s.y + (i ? 160 : 194), r.name, i ? 52 : 60, s.fg, { font: 'Rubik Black', anchor: 'middle', max: s.w - 30 });
    t(cx, s.y + (i ? 232 : 280), r.points, i ? 66 : 80, s.fg, { font: 'Rubik Black', anchor: 'middle' }); t(cx, s.y + (i ? 268 : 322), 'נקודות', 28, s.fg, { anchor: 'middle' });
    move(s.x + 22, s.y + 46, r.move, s.fg, s.fg);
  });
  rest.forEach((r, i) => { // right column first
    const c = i < half ? 0 : 1; const y = y0 + (i - c * half) * rh; const x = c ? 45 : 555; const w = 480; box(x, y, w, 66, 16, '#ffffff');
    box(x + w - 72, y, 72, 66, 16, C.or); t(x + w - 36, y + 45, r.place, 34, C.cream, { font: 'Rubik Black', anchor: 'middle' });
    t(x + w - 92, y + 46, r.name, 36, C.ink, { max: 230 }); t(x + 20, y + 47, r.points, 38, C.co, { font: 'Rubik Black', anchor: 'start' }); move(x + 112, y + 44, r.move, '#138a43', '#c92f08');
  });
  if (foot) { const y = H - 100; box(0, y, W, 100, 0, C.ink); t(W / 2, y + 65, foot, 42, C.ye, { anchor: 'middle' }); }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${o.join('')}</svg>`;
}
function png(d) {
  const { Resvg } = require('@resvg/resvg-js');
  return Buffer.from(new Resvg(svg(d), { font: { fontFiles: FONTS, loadSystemFonts: false, defaultFontFamily: 'Rubik Bold' }, fitTo: { mode: 'width', value: 1440 } }).render().asPng());
}
module.exports = { svg, png };
