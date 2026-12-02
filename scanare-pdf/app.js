// Scanare PDF – poză la factură/bon → document îndreptat → PDF.
// Totul rulează în telefon; pozele nu pleacă nicăieri.
"use strict";

const MAX_SRC = 2400;   // latura maximă a pozei de lucru
const MAX_OUT = 2400;   // latura maximă a documentului îndreptat
const $ = s => document.querySelector(s);

const pages = [];       // {src, quad, filter, raw, out, thumb}
let ed = null;          // starea editorului

/* ---------- încărcare poză ---------- */

function loadImage(file) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); res(img); };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error("Poza nu a putut fi citită")); };
    img.src = url;
  });
}

function toCanvas(img) {
  const w0 = img.naturalWidth || img.width, h0 = img.naturalHeight || img.height;
  const k = Math.min(1, MAX_SRC / Math.max(w0, h0));
  const c = document.createElement("canvas");
  c.width = Math.round(w0 * k); c.height = Math.round(h0 * k);
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  return c;
}

function rotateCanvas(src) { // 90° în sensul acelor de ceasornic
  const c = document.createElement("canvas");
  c.width = src.height; c.height = src.width;
  const x = c.getContext("2d");
  x.translate(c.width, 0); x.rotate(Math.PI / 2); x.drawImage(src, 0, 0);
  return c;
}

/* ---------- detectarea colțurilor ---------- */

function otsu(hist, total) {
  let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sB = 0, wB = 0, best = 0, t = 128;
  for (let i = 0; i < 256; i++) {
    wB += hist[i]; if (!wB) continue;
    const wF = total - wB; if (!wF) break;
    sB += i * hist[i];
    const mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) * (mB - mF);
    if (v > best) { best = v; t = i; }
  }
  return t;
}

function boxBlur(a, w, h, r) {
  const t = new Float32Array(w * h), o = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0, n = 0;
    for (let k = -r; k <= r; k++) { const xx = x + k; if (xx >= 0 && xx < w) { s += a[y * w + xx]; n++; } }
    t[y * w + x] = s / n;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0, n = 0;
    for (let k = -r; k <= r; k++) { const yy = y + k; if (yy >= 0 && yy < h) { s += t[yy * w + x]; n++; } }
    o[y * w + x] = s / n;
  }
  return o;
}

function convexHull(pts) {
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const p of pts) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
  for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
  up.pop(); lo.pop();
  return lo.concat(up);
}

function polyArea(p) {
  let a = 0;
  for (let i = 0; i < p.length; i++) { const q = p[i], r = p[(i + 1) % p.length]; a += q[0] * r[1] - r[0] * q[1]; }
  return Math.abs(a) / 2;
}

function simplifyClosed(hull, eps) { // Douglas–Peucker pe un poligon închis
  const n = hull.length;
  let i0 = 0, i1 = 0, dm = -1;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const d = (hull[i][0] - hull[j][0]) ** 2 + (hull[i][1] - hull[j][1]) ** 2;
    if (d > dm) { dm = d; i0 = i; i1 = j; }
  }
  const dp = arr => {
    if (arr.length < 3) return arr;
    const a = arr[0], b = arr[arr.length - 1], L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    let idx = 0, md = 0;
    for (let i = 1; i < arr.length - 1; i++) {
      const d = Math.abs((b[0] - a[0]) * (a[1] - arr[i][1]) - (a[0] - arr[i][0]) * (b[1] - a[1])) / L;
      if (d > md) { md = d; idx = i; }
    }
    if (md <= eps) return [a, b];
    const l = dp(arr.slice(0, idx + 1)), r = dp(arr.slice(idx));
    return l.slice(0, -1).concat(r);
  };
  const A = hull.slice(i0, i1 + 1), B = hull.slice(i1).concat(hull.slice(0, i0 + 1));
  return dp(A).slice(0, -1).concat(dp(B).slice(0, -1));
}

function maxQuad(poly) {
  const n = poly.length; let best = null, ba = -1;
  for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) for (let c = b + 1; c < n; c++) for (let d = c + 1; d < n; d++) {
    const q = [poly[a], poly[b], poly[c], poly[d]], ar = polyArea(q);
    if (ar > ba) { ba = ar; best = q; }
  }
  return best;
}

function orderQuad(q) { // TL, TR, BR, BL
  const cx = q.reduce((s, p) => s + p[0], 0) / 4, cy = q.reduce((s, p) => s + p[1], 0) / 4;
  const s = q.slice().sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
  let k = 0, m = Infinity;
  s.forEach((p, i) => { if (p[0] + p[1] < m) { m = p[0] + p[1]; k = i; } });
  return [0, 1, 2, 3].map(i => s[(k + i) % 4].slice());
}

function fullQuad(c, inset = 0) {
  const ix = c.width * inset, iy = c.height * inset;
  return [[ix, iy], [c.width - ix, iy], [c.width - ix, c.height - iy], [ix, c.height - iy]];
}

function detectQuad(src) {
  const k = Math.min(1, 420 / Math.max(src.width, src.height));
  const w = Math.max(8, Math.round(src.width * k)), h = Math.max(8, Math.round(src.height * k));
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(src, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h).data;
  // „albeața”: hârtia e deschisă și fără culoare → canalul minim e mare
  const g = new Float32Array(w * h);
  for (let i = 0, j = 0; j < g.length; i += 4, j++) {
    const mn = Math.min(d[i], d[i + 1], d[i + 2]), mx = Math.max(d[i], d[i + 1], d[i + 2]);
    g[j] = mn * 0.75 + (255 - (mx - mn)) * 0.05 + mx * 0.2;
  }
  const b = boxBlur(boxBlur(g, w, h, 2), w, h, 2);
  const hist = new Uint32Array(256);
  for (let i = 0; i < b.length; i++) hist[Math.min(255, b[i] | 0)]++;
  const t = otsu(hist, b.length);
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < b.length; i++) mask[i] = b[i] > t ? 1 : 0;

  // cea mai mare zonă luminoasă legată
  const lab = new Int32Array(w * h), stack = new Int32Array(w * h);
  let bestId = 0, bestN = 0, id = 0;
  for (let s = 0; s < mask.length; s++) {
    if (!mask[s] || lab[s]) continue;
    id++; let sp = 0, n = 0; stack[sp++] = s; lab[s] = id;
    while (sp) {
      const p = stack[--sp]; n++;
      const px = p % w, py = (p / w) | 0;
      if (px > 0 && mask[p - 1] && !lab[p - 1]) { lab[p - 1] = id; stack[sp++] = p - 1; }
      if (px < w - 1 && mask[p + 1] && !lab[p + 1]) { lab[p + 1] = id; stack[sp++] = p + 1; }
      if (py > 0 && mask[p - w] && !lab[p - w]) { lab[p - w] = id; stack[sp++] = p - w; }
      if (py < h - 1 && mask[p + w] && !lab[p + w]) { lab[p + w] = id; stack[sp++] = p + w; }
    }
    if (n > bestN) { bestN = n; bestId = id; }
  }
  if (!bestId || bestN < w * h * 0.06 || bestN > w * h * 0.97) return null;

  const pts = [];
  for (let y = 0; y < h; y++) {
    let l = -1, r = -1;
    for (let xx = 0; xx < w; xx++) if (lab[y * w + xx] === bestId) { if (l < 0) l = xx; r = xx; }
    if (l >= 0) { pts.push([l, y]); pts.push([r + 1, y]); }
  }
  for (let xx = 0; xx < w; xx++) {
    let tp = -1, bt = -1;
    for (let y = 0; y < h; y++) if (lab[y * w + xx] === bestId) { if (tp < 0) tp = y; bt = y; }
    if (tp >= 0) { pts.push([xx, tp]); pts.push([xx, bt + 1]); }
  }
  let hull = convexHull(pts);
  if (hull.length < 4) return null;
  let eps = 1, poly = hull;
  while (poly.length > 22 && eps < 40) { poly = simplifyClosed(hull, eps); eps *= 1.5; }
  if (poly.length < 4) poly = hull;
  if (poly.length > 30) poly = poly.filter((_, i) => i % Math.ceil(poly.length / 30) === 0);
  const q = maxQuad(poly);
  if (!q || polyArea(q) < w * h * 0.05) return null;
  // puțin spre interior, ca să nu rămână o dungă din fundal pe margini
  const cx = q.reduce((s, p) => s + p[0], 0) / 4, cy = q.reduce((s, p) => s + p[1], 0) / 4;
  return orderQuad(q.map(p => [(p[0] + (cx - p[0]) * 0.012) / k, (p[1] + (cy - p[1]) * 0.012) / k]));
}

/* ---------- îndreptare (perspectivă) ---------- */

function solve(A, bv) { // eliminare Gauss, 8×8
  const n = bv.length, M = A.map((r, i) => r.concat(bv[i]));
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) if (r !== c) {
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((r, i) => r[n] / r[i]);
}

function homography(from, to) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = from[i], [u, v] = to[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  return solve(A, b);
}

function warp(src, quad) {
  const q = orderQuad(quad);
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  let W = Math.max(dist(q[0], q[1]), dist(q[3], q[2]));
  let H = Math.max(dist(q[0], q[3]), dist(q[1], q[2]));
  const k = Math.min(1, MAX_OUT / Math.max(W, H));
  W = Math.max(16, Math.round(W * k)); H = Math.max(16, Math.round(H * k));
  const Hm = homography([[0, 0], [W, 0], [W, H], [0, H]], q);

  const sw = src.width, sh = src.height;
  const sd = src.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, sw, sh).data;
  const out = document.createElement("canvas"); out.width = W; out.height = H;
  const ox = out.getContext("2d"), id = ox.createImageData(W, H), od = id.data;
  const [a, b, c, d, e, f, g, hh] = Hm;
  let o = 0;
  for (let y = 0; y < H; y++) {
    const yy = y + 0.5;
    for (let x = 0; x < W; x++, o += 4) {
      const xx = x + 0.5, z = g * xx + hh * yy + 1;
      let sx = (a * xx + b * yy + c) / z - 0.5, sy = (d * xx + e * yy + f) / z - 0.5;
      if (sx < 0) sx = 0; else if (sx > sw - 1.001) sx = sw - 1.001;
      if (sy < 0) sy = 0; else if (sy > sh - 1.001) sy = sh - 1.001;
      const x0 = sx | 0, y0 = sy | 0, fx = sx - x0, fy = sy - y0;
      const i00 = (y0 * sw + x0) * 4, i10 = i00 + 4, i01 = i00 + sw * 4, i11 = i01 + 4;
      const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
      od[o] = sd[i00] * w00 + sd[i10] * w10 + sd[i01] * w01 + sd[i11] * w11;
      od[o + 1] = sd[i00 + 1] * w00 + sd[i10 + 1] * w10 + sd[i01 + 1] * w01 + sd[i11 + 1] * w11;
      od[o + 2] = sd[i00 + 2] * w00 + sd[i10 + 2] * w10 + sd[i01 + 2] * w01 + sd[i11 + 2] * w11;
      od[o + 3] = 255;
    }
  }
  ox.putImageData(id, 0, 0);
  return out;
}

/* ---------- filtre „scanat” ---------- */

function applyFilter(raw, mode) {
  const W = raw.width, H = raw.height;
  const out = document.createElement("canvas"); out.width = W; out.height = H;
  const ox = out.getContext("2d");
  ox.drawImage(raw, 0, 0);
  if (mode === "orig") return out;
  const img = ox.getImageData(0, 0, W, H), p = img.data;

  // fundalul (hârtia cu umbre) estimat pe blocuri, apoi netezit
  const B = Math.max(8, Math.round(Math.max(W, H) / 90));
  const bw = Math.ceil(W / B), bh = Math.ceil(H / B);
  let bg = new Float32Array(bw * bh);
  for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
    const hist = new Uint16Array(64); let n = 0;
    for (let y = by * B; y < Math.min(H, by * B + B); y += 2) for (let x = bx * B; x < Math.min(W, bx * B + B); x += 2) {
      const i = (y * W + x) * 4; hist[((p[i] * 0.299 + p[i + 1] * 0.587 + p[i + 2] * 0.114) | 0) >> 2]++; n++;
    }
    let acc = 0, v = 63; const lim = n * 0.1; // percentila 90: hârtia, nu scrisul
    for (; v > 0; v--) { acc += hist[v]; if (acc >= lim) break; }
    bg[by * bw + bx] = v * 4 + 2;
  }
  const dil = new Float32Array(bw * bh);
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
    let m = 0;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const xx = x + i, yy = y + j; if (xx >= 0 && yy >= 0 && xx < bw && yy < bh) m = Math.max(m, bg[yy * bw + xx]);
    }
    dil[y * bw + x] = m;
  }
  bg = boxBlur(boxBlur(dil, bw, bh, 1), bw, bh, 1);
  for (let i = 0; i < bg.length; i++) bg[i] = Math.max(40, bg[i]);

  const lut = new Uint8Array(1001); // contrast: hârtia → alb, scrisul → închis
  for (let i = 0; i <= 1000; i++) {
    const v = i / 1000, t = Math.min(1, Math.max(0, (v - 0.32) / (0.86 - 0.32)));
    lut[i] = Math.round(255 * Math.pow(t, 1.6));
  }
  for (let y = 0; y < H; y++) {
    const gy = Math.min(bh - 1.001, Math.max(0, y / B - 0.5)), y0 = gy | 0, fy = gy - y0;
    for (let x = 0; x < W; x++) {
      const gx = Math.min(bw - 1.001, Math.max(0, x / B - 0.5)), x0 = gx | 0, fx = gx - x0;
      const k0 = y0 * bw + x0;
      const bgv = bg[k0] * (1 - fx) * (1 - fy) + bg[k0 + 1] * fx * (1 - fy) + bg[k0 + bw] * (1 - fx) * fy + bg[k0 + bw + 1] * fx * fy;
      const i = (y * W + x) * 4;
      if (mode === "color") {
        for (let c = 0; c < 3; c++) p[i + c] = lut[Math.min(1000, (p[i + c] / bgv * 1000) | 0)];
      } else {
        const l = p[i] * 0.299 + p[i + 1] * 0.587 + p[i + 2] * 0.114;
        let v = lut[Math.min(1000, (l / bgv * 1000) | 0)];
        if (mode === "bw") v = v < 150 ? 0 : 255;
        p[i] = p[i + 1] = p[i + 2] = v;
      }
    }
  }
  ox.putImageData(img, 0, 0);
  return out;
}

/* ---------- miniaturi și lista de pagini ---------- */

function pageLayout(w, h, size) {
  if (size === "fit") { const pw = w > h ? 297 : 210; return { pw, ph: pw * h / w, x: 0, y: 0, iw: pw, ih: pw * h / w, land: w > h }; }
  const land = w > h * 1.15, pw = land ? 297 : 210, ph = land ? 210 : 297, m = 10;
  const s = Math.min((pw - 2 * m) / w, (ph - 2 * m) / h), iw = w * s, ih = h * s;
  return { pw, ph, x: (pw - iw) / 2, y: (ph - ih) / 2, iw, ih, land };
}

function makeThumb(out) {
  const L = pageLayout(out.width, out.height, $("#psize").value);
  const S = 3, c = document.createElement("canvas");
  c.width = Math.round(L.pw * S); c.height = Math.round(L.ph * S);
  const x = c.getContext("2d");
  x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height);
  x.drawImage(out, L.x * S, L.y * S, L.iw * S, L.ih * S);
  return c.toDataURL("image/jpeg", 0.8);
}

const ICON = {
  edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>',
  left: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 6-6 6 6 6"/></svg>',
  del: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>'
};

function render() {
  const box = $("#pages");
  box.innerHTML = "";
  $("#empty").classList.toggle("hidden", pages.length > 0);
  $("#save").disabled = !pages.length;
  pages.forEach((pg, i) => {
    const el = document.createElement("div"); el.className = "pg";
    el.innerHTML = `<img alt="Pagina ${i + 1}"><div class="n">Pagina ${i + 1}</div><div class="acts">
      <button class="ib" data-a="edit" title="Modifică">${ICON.edit}</button>
      ${i ? `<button class="ib" data-a="left" title="Mută mai în față">${ICON.left}</button>` : ""}
      <button class="ib" data-a="del" title="Șterge">${ICON.del}</button></div>`;
    el.querySelector("img").src = pg.thumb;
    el.querySelector("img").onclick = () => { $("#preview img").src = pg.thumb; $("#preview").classList.remove("hidden"); };
    el.querySelector(".acts").onclick = e => {
      const a = e.target.closest("button")?.dataset.a;
      if (a === "edit") openEditor(pg);
      else if (a === "left") { [pages[i - 1], pages[i]] = [pages[i], pages[i - 1]]; render(); }
      else if (a === "del" && confirm(`Ștergi pagina ${i + 1}?`)) { pages.splice(i, 1); render(); }
    };
    box.appendChild(el);
  });
}

/* ---------- editorul de colțuri ---------- */

const cv = $("#cv"), stage = $("#stage");

function openEditor(pg) {
  ed = { pg, src: pg.src, quad: pg.quad.map(p => p.slice()), filter: pg.filter, drag: -1, isNew: !pages.includes(pg) };
  document.querySelectorAll("#filters button").forEach(b => b.classList.toggle("on", b.dataset.f === ed.filter));
  $("#editor").classList.remove("hidden");
  document.body.style.overflow = "hidden";
  layout();
}

function closeEditor() {
  $("#editor").classList.add("hidden");
  document.body.style.overflow = "";
  ed = null;
}

function layout() {
  if (!ed) return;
  const dpr = window.devicePixelRatio || 1, W = stage.clientWidth, H = stage.clientHeight, m = 26;
  cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
  cv.style.width = W + "px"; cv.style.height = H + "px";
  const s = Math.min((W - 2 * m) / ed.src.width, (H - 2 * m) / ed.src.height);
  ed.view = { s, ox: (W - ed.src.width * s) / 2, oy: (H - ed.src.height * s) / 2, dpr, W, H };
  draw();
}

function toScreen(p) { const v = ed.view; return [v.ox + p[0] * v.s, v.oy + p[1] * v.s]; }
function toImage(x, y) {
  const v = ed.view;
  return [Math.min(ed.src.width, Math.max(0, (x - v.ox) / v.s)), Math.min(ed.src.height, Math.max(0, (y - v.oy) / v.s))];
}

function draw() {
  const v = ed.view, x = cv.getContext("2d");
  x.setTransform(v.dpr, 0, 0, v.dpr, 0, 0);
  x.fillStyle = "#111"; x.fillRect(0, 0, v.W, v.H);
  x.imageSmoothingQuality = "high";
  x.drawImage(ed.src, v.ox, v.oy, ed.src.width * v.s, ed.src.height * v.s);
  const P = ed.quad.map(toScreen);
  x.beginPath(); x.rect(0, 0, v.W, v.H);
  x.moveTo(P[0][0], P[0][1]); for (let i = 3; i >= 1; i--) x.lineTo(P[i][0], P[i][1]); x.closePath();
  x.fillStyle = "rgba(0,0,0,.5)"; x.fill("evenodd");
  x.beginPath(); P.forEach((p, i) => i ? x.lineTo(p[0], p[1]) : x.moveTo(p[0], p[1])); x.closePath();
  x.lineWidth = 2.5; x.strokeStyle = "#ff4f86"; x.stroke();
  P.forEach((p, i) => {
    x.beginPath(); x.arc(p[0], p[1], i === ed.drag ? 17 : 14, 0, Math.PI * 2);
    x.fillStyle = "rgba(255,255,255,.35)"; x.fill();
    x.lineWidth = 3; x.strokeStyle = "#fff"; x.stroke();
  });
  if (ed.drag >= 0) { // lupă
    const p = ed.quad[ed.drag], sp = P[ed.drag], R = 62, Z = 2.2 * v.s;
    const cx = sp[0] < v.W / 2 ? v.W - R - 12 : R + 12, cy = R + 12;
    x.save(); x.beginPath(); x.arc(cx, cy, R, 0, Math.PI * 2); x.clip();
    x.fillStyle = "#111"; x.fillRect(cx - R, cy - R, 2 * R, 2 * R);
    x.drawImage(ed.src, cx - p[0] * Z, cy - p[1] * Z, ed.src.width * Z, ed.src.height * Z);
    x.strokeStyle = "#ff4f86"; x.lineWidth = 1.5;
    x.beginPath(); x.moveTo(cx - 14, cy); x.lineTo(cx + 14, cy); x.moveTo(cx, cy - 14); x.lineTo(cx, cy + 14); x.stroke();
    x.restore();
    x.beginPath(); x.arc(cx, cy, R, 0, Math.PI * 2); x.lineWidth = 3; x.strokeStyle = "#fff"; x.stroke();
  }
}

function pos(e) { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }

cv.addEventListener("pointerdown", e => {
  if (!ed) return;
  const [x, y] = pos(e), P = ed.quad.map(toScreen);
  let k = -1, md = 48;
  P.forEach((p, i) => { const d = Math.hypot(p[0] - x, p[1] - y); if (d < md) { md = d; k = i; } });
  if (k < 0) return;
  ed.drag = k; ed.off = [P[k][0] - x, P[k][1] - y];
  cv.setPointerCapture(e.pointerId); draw(); e.preventDefault();
});
cv.addEventListener("pointermove", e => {
  if (!ed || ed.drag < 0) return;
  const [x, y] = pos(e);
  ed.quad[ed.drag] = toImage(x + ed.off[0], y + ed.off[1]); draw();
});
const endDrag = () => { if (ed && ed.drag >= 0) { ed.drag = -1; draw(); } };
cv.addEventListener("pointerup", endDrag);
cv.addEventListener("pointercancel", endDrag);
window.addEventListener("resize", layout);

$("#filters").onclick = e => {
  const b = e.target.closest("button"); if (!b || !ed) return;
  ed.filter = b.dataset.f;
  document.querySelectorAll("#filters button").forEach(x => x.classList.toggle("on", x === b));
};
$("#edAuto").onclick = () => { ed.quad = detectQuad(ed.src) || fullQuad(ed.src, 0.04); draw(); };
$("#edFull").onclick = () => { ed.quad = fullQuad(ed.src); draw(); };
$("#edRot").onclick = () => {
  const h = ed.src.height;
  ed.src = rotateCanvas(ed.src);
  ed.quad = ed.quad.map(([x, y]) => [h - y, x]);
  ed.quad = orderQuad(ed.quad);
  layout();
};
$("#edCancel").onclick = closeEditor;
$("#edOk").onclick = () => busy(async () => {
  const pg = ed.pg;
  const same = pg.raw && pg.src === ed.src && JSON.stringify(pg.quad) === JSON.stringify(ed.quad);
  pg.src = ed.src; pg.quad = ed.quad; pg.filter = ed.filter;
  if (!same) pg.raw = warp(pg.src, pg.quad);
  pg.out = applyFilter(pg.raw, pg.filter);
  pg.thumb = makeThumb(pg.out);
  if (ed.isNew) pages.push(pg);
  closeEditor(); render();
  next();
});

/* ---------- coadă de poze noi ---------- */

const queue = [];
async function addFiles(files) {
  for (const f of files) queue.push(f);
  if (!ed) next();
}
function next() {
  const f = queue.shift(); if (!f) return;
  busy(async () => {
    try {
      const src = toCanvas(await loadImage(f));
      const quad = detectQuad(src) || fullQuad(src, 0.04);
      openEditor({ src, quad, filter: "doc" });
    } catch (e) { status(e.message); next(); }
  });
}

$("#inCam").onchange = e => { addFiles([...e.target.files]); e.target.value = ""; };
$("#inGal").onchange = e => { addFiles([...e.target.files]); e.target.value = ""; };

/* ---------- PDF ---------- */

function fileName() {
  const n = ($("#fname").value.trim() || defaultName()).replace(/[\\/:*?"<>|]+/g, "_").replace(/\.pdf$/i, "");
  return n + ".pdf";
}
function defaultName() { const d = new Date(), z = n => String(n).padStart(2, "0"); return `factura_${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`; }

function buildPdf() {
  const { jsPDF } = window.jspdf, size = $("#psize").value;
  let doc = null;
  for (const pg of pages) {
    const L = pageLayout(pg.out.width, pg.out.height, size);
    const fmt = size === "fit" ? [L.pw, L.ph] : "a4", ori = L.pw > L.ph ? "landscape" : "portrait";
    if (!doc) doc = new jsPDF({ unit: "mm", format: fmt, orientation: ori, compress: true });
    else doc.addPage(fmt, ori);
    const jpg = pg.out.toDataURL("image/jpeg", pg.filter === "orig" || pg.filter === "color" ? 0.85 : 0.8);
    doc.addImage(jpg, "JPEG", L.x, L.y, L.iw, L.ih, undefined, "FAST");
  }
  doc.setProperties({ title: fileName().replace(/\.pdf$/, ""), creator: "Scanare PDF" });
  return doc.output("blob");
}

$("#save").onclick = () => busy(async () => {
  const blob = buildPdf(), name = fileName();
  if (window.Android && Android.savePdf) { // în aplicația Android (APK)
    const b64 = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(String(fr.result).split(",")[1]); fr.readAsDataURL(blob); });
    const res = Android.savePdf(b64, name);
    const st = $("#status");
    if (res === "ok" || res === "share") {
      st.innerHTML = "";
      st.append(res === "ok" ? `${name} salvat în Descărcări › Scanare PDF (${kb(blob)}). ` : `${name} gata (${kb(blob)}). `);
      const b = document.createElement("button");
      b.className = "btn"; b.style.marginTop = "8px"; b.textContent = "Trimite (WhatsApp, e-mail…)";
      b.onclick = () => Android.sharePdf();
      st.append(document.createElement("br"), b);
      if (res === "share") Android.sharePdf();
    } else status(res);
    return;
  }
  const file = new File([blob], name, { type: "application/pdf" });
  const mobile = matchMedia("(pointer:coarse)").matches;
  if (mobile && navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); status(`${name} – gata (${kb(blob)}).`); return; }
    catch (e) { if (e.name === "AbortError") { status("Trimiterea a fost anulată. Apasă din nou ca să salvezi."); return; } }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  status(`${name} salvat (${kb(blob)}).`);
});

$("#psize").onchange = () => { pages.forEach(pg => pg.thumb = makeThumb(pg.out)); render(); };
$("#preview").onclick = () => $("#preview").classList.add("hidden");

/* ---------- mărunțișuri ---------- */

function kb(b) { return b.size > 1e6 ? (b.size / 1e6).toFixed(1) + " MB" : Math.round(b.size / 1e3) + " KB"; }
function status(t) { $("#status").textContent = t; }
async function busy(fn) {
  $("#busy").classList.remove("hidden");
  await new Promise(r => requestAnimationFrame(() => setTimeout(r, 30)));
  try { await fn(); } catch (e) { console.error(e); status("Eroare: " + e.message); }
  finally { $("#busy").classList.add("hidden"); }
}

$("#fname").placeholder = defaultName();
render();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});

// butonul „înapoi” din Android: închide întâi previzualizarea / editorul
window.__back = () => {
  if (!$("#preview").classList.contains("hidden")) { $("#preview").classList.add("hidden"); return true; }
  if (ed) { closeEditor(); queue.length = 0; return true; }
  return false;
};

// pentru teste
window.__scan = { detectQuad, warp, applyFilter, pages };
