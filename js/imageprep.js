// Подготовка фото новой вещи: убрать однотонный фон (белый, серый, бежевый), обрезать поля, посчитать «отпечаток»
import { makeSig, sigToB64, trimBox } from "./pdf-extract.js";
import { downscaleCanvas, canvasToBlob, loadImage } from "./util.js";

export async function prepareImageFile(file, { removeWhite = true, maxSide = 900 } = {}) {
  const url = URL.createObjectURL(file);
  try {
    const im = await loadImage(url);
    let c = document.createElement("canvas");
    c.width = im.naturalWidth;
    c.height = im.naturalHeight;
    c.getContext("2d").drawImage(im, 0, 0);
    c = downscaleCanvas(c, maxSide);
    return prepareCanvas(c, { removeWhite });
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function prepareCanvas(c, { removeWhite = true } = {}) {
  const ctx = c.getContext("2d");
  const id = ctx.getImageData(0, 0, c.width, c.height);
  if (removeWhite) floodWhite(id.data, c.width, c.height);
  const tb = trimBox(id.data, c.width, c.height);
  const o = document.createElement("canvas");
  o.width = tb.w;
  o.height = tb.h;
  ctx.putImageData(id, 0, 0);
  o.getContext("2d").drawImage(c, tb.x, tb.y, tb.w, tb.h, 0, 0, tb.w, tb.h);
  const od = o.getContext("2d").getImageData(0, 0, tb.w, tb.h);
  const sig = makeSig(od.data, tb.w, tb.h);
  const blob = await canvasToBlob(o, "image/png");
  return { blob, canvas: o, sig: sigToB64(sig), aspect: tb.w / tb.h };
}

// Цвет фона: самый частый цвет на краях фото (белый, светло-серый, бежевый студийный фон и т.п.)
function edgeBackground(d, w, h) {
  const counts = new Map();
  let n = 0;
  const add = (p) => {
    const k = p * 4;
    if (d[k + 3] < 20) return;
    const key = ((d[k] >> 3) << 10) | ((d[k + 1] >> 3) << 5) | (d[k + 2] >> 3);
    const c = counts.get(key) || { n: 0, r: 0, g: 0, b: 0 };
    c.n++; c.r += d[k]; c.g += d[k + 1]; c.b += d[k + 2];
    counts.set(key, c);
    n++;
  };
  for (let x = 0; x < w; x++) { add(x); add((h - 1) * w + x); }
  for (let y = 1; y < h - 1; y++) { add(y * w); add(y * w + w - 1); }
  let best = null;
  for (const c of counts.values()) if (!best || c.n > best.n) best = c;
  if (!best) return null;
  // соседние оттенки (шум сжатия) тоже считаем фоном
  const r = best.r / best.n, g = best.g / best.n, b = best.b / best.n;
  let share = 0;
  for (const [key, c] of counts) {
    const cr = c.r / c.n, cg = c.g / c.n, cb = c.b / c.n;
    if (Math.max(Math.abs(cr - r), Math.abs(cg - g), Math.abs(cb - b)) <= 12) share += c.n;
  }
  // фон должен занимать заметную часть краёв и быть светлым — иначе это не студийное фото
  if (share / n < 0.35 || (r + g + b) / 3 < 150) return null;
  return [r, g, b];
}

// Заливка от краёв: пиксели цвета фона, связанные с краем, становятся прозрачными;
// на границе с вещью — полупрозрачными, чтобы не было светлой каймы
function floodWhite(d, w, h) {
  // если фон уже прозрачный — ничего не делаем
  let transparentEdge = 0;
  for (let x = 0; x < w; x++) if (d[x * 4 + 3] < 20) transparentEdge++;
  if (transparentEdge > w * 0.5) return;
  const bg = edgeBackground(d, w, h) || [255, 255, 255];
  const TOL = 12, SOFT = 28;
  const dist = (k) => Math.max(Math.abs(d[k] - bg[0]), Math.abs(d[k + 1] - bg[1]), Math.abs(d[k + 2] - bg[2]));
  const seen = new Uint8Array(w * h);
  const stack = [];
  for (let x = 0; x < w; x++) { stack.push(x, (h - 1) * w + x); }
  for (let y = 0; y < h; y++) { stack.push(y * w, y * w + w - 1); }
  const edge = [];
  while (stack.length) {
    const p = stack.pop();
    if (seen[p]) continue;
    seen[p] = 1;
    const k = p * 4;
    if (d[k + 3] === 0) continue;
    if (dist(k) > TOL) { edge.push(p); continue; }
    d[k + 3] = 0;
    const x = p % w, y = (p / w) | 0;
    if (x > 0) stack.push(p - 1);
    if (x < w - 1) stack.push(p + 1);
    if (y > 0) stack.push(p - w);
    if (y < h - 1) stack.push(p + w);
  }
  // сглаживание границы: близкие к фону пиксели на краю вещи делаем частично прозрачными
  for (const p of edge) {
    const k = p * 4;
    const dd = dist(k);
    if (dd < SOFT) d[k + 3] = Math.min(d[k + 3], Math.round((255 * (dd - TOL)) / (SOFT - TOL)));
  }
}
