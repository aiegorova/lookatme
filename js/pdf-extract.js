// Извлечение картинок из PDF (презентации стилиста) с их положением на странице.
// Работает и в браузере, и в node (для проверки). Нужен pdfjsLib (pdfjs-dist 4.x).

function mul(m, n) {
  // m * n, матрицы в формате [a,b,c,d,e,f]
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

function getObj(page, id) {
  const store = id.startsWith("g_") ? page.commonObjs : page.objs;
  return new Promise((resolve) => {
    try {
      store.get(id, (o) => resolve(o));
    } catch (e) {
      resolve(null);
    }
  });
}

// Перевод данных картинки pdf.js в RGBA
function toRGBA(img) {
  if (!img || !img.data) return null;
  const { width: w, height: h, data, kind } = img;
  const out = new Uint8ClampedArray(w * h * 4);
  if (kind === 3) {
    out.set(data.subarray(0, w * h * 4));
  } else if (kind === 2) {
    for (let i = 0, j = 0; i < w * h; i++, j += 3) {
      out[i * 4] = data[j];
      out[i * 4 + 1] = data[j + 1];
      out[i * 4 + 2] = data[j + 2];
      out[i * 4 + 3] = 255;
    }
  } else if (kind === 1) {
    const rowBytes = (w + 7) >> 3;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const bit = (data[y * rowBytes + (x >> 3)] >> (7 - (x & 7))) & 1;
        const v = bit ? 255 : 0;
        const k = (y * w + x) * 4;
        out[k] = out[k + 1] = out[k + 2] = v;
        out[k + 3] = 255;
      }
  } else return null;
  return out;
}

// Точный отпечаток (одинаковая картинка внутри одного PDF)
export function exactHash(rgba, w, h) {
  let hsh = 2166136261 ^ w ^ (h << 16);
  const step = Math.max(4, Math.floor(rgba.length / 4 / 4000) * 4);
  for (let i = 0; i < rgba.length; i += step) {
    hsh ^= rgba[i] | (rgba[i + 1] << 8) | (rgba[i + 2] << 16);
    hsh = Math.imul(hsh, 16777619);
  }
  return (hsh >>> 0).toString(16) + "_" + w + "x" + h;
}

// Перцептивный отпечаток (dHash 16x16 на белом фоне) — для поиска уже известных вещей
export function perceptualHash(rgba, w, h) {
  const W = 17, H = 16;
  const g = new Float32Array(W * H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const x0 = Math.floor((x * w) / W), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * w) / W));
      const y0 = Math.floor((y * h) / H), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * h) / H));
      let s = 0, n = 0;
      const sx = Math.max(1, Math.floor((x1 - x0) / 4)), sy = Math.max(1, Math.floor((y1 - y0) / 4));
      for (let yy = y0; yy < y1; yy += sy)
        for (let xx = x0; xx < x1; xx += sx) {
          const k = (yy * w + xx) * 4;
          const a = rgba[k + 3] / 255;
          const lum = 0.299 * rgba[k] + 0.587 * rgba[k + 1] + 0.114 * rgba[k + 2];
          s += lum * a + 255 * (1 - a);
          n++;
        }
      g[y * W + x] = s / n;
    }
  let bits = "";
  for (let y = 0; y < H; y++) for (let x = 0; x < W - 1; x++) bits += g[y * W + x] > g[y * W + x + 1] ? "1" : "0";
  let hex = "";
  for (let i = 0; i < bits.length; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  return hex; // 256 бит = 64 hex-символа
}

export function hashDistance(a, b) {
  if (!a || !b || a.length !== b.length) return 999;
  let d = 0;
  for (let i = 0; i < a.length; i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) { d += x & 1; x >>= 1; }
  }
  return d;
}

// Обрезать прозрачные/почти белые поля вокруг вещи
export function trimBox(rgba, w, h) {
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const k = (y * w + x) * 4;
      if (rgba[k + 3] > 16) {
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
  if (maxX < 0) return { x: 0, y: 0, w, h };
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

/**
 * Возвращает { pages: [{ index, width, height, images: [...] }], uniques: Map }
 * images: { key, x, y, w, h (доли страницы, y сверху), z, imgW, imgH }
 * uniques: key -> { key, rgba, imgW, imgH, phash }
 */
export async function extractPdf(pdfjsLib, data, opts = {}) {
  const OPS = pdfjsLib.OPS;
  const doc = await pdfjsLib.getDocument({ data, isOffscreenCanvasSupported: false, ...(opts.docOptions || {}) }).promise;
  const pages = [];
  const uniques = new Map();
  const objCache = new Map();
  for (let p = 1; p <= doc.numPages; p++) {
    if (opts.onProgress) opts.onProgress(p, doc.numPages);
    const page = await doc.getPage(p);
    const [vx0, vy0, vx1, vy1] = page.view;
    const PW = vx1 - vx0, PH = vy1 - vy0;
    const ops = await page.getOperatorList();
    let ctm = [1, 0, 0, 1, 0, 0];
    const stack = [];
    const images = [];
    let z = 0;
    for (let i = 0; i < ops.fnArray.length; i++) {
      const fn = ops.fnArray[i], args = ops.argsArray[i];
      if (fn === OPS.save) stack.push(ctm);
      else if (fn === OPS.restore) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
      else if (fn === OPS.transform) ctm = mul(ctm, args);
      else if (fn === OPS.paintFormXObjectBegin) {
        stack.push(ctm);
        if (args && args[0] && args[0].length === 6) ctm = mul(ctm, args[0]);
      } else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
      else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject) {
        let img;
        const id = fn === OPS.paintImageXObject ? args[0] : null;
        if (id) {
          if (!objCache.has(p + ":" + id)) objCache.set(p + ":" + id, await getObj(page, id));
          img = objCache.get(p + ":" + id);
        } else img = args[0];
        if (!img || !img.width) continue;
        // углы единичного квадрата
        const pts = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([u, v]) => [ctm[0] * u + ctm[2] * v + ctm[4], ctm[1] * u + ctm[3] * v + ctm[5]]);
        const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
        const x0 = (Math.min(...xs) - vx0) / PW, x1 = (Math.max(...xs) - vx0) / PW;
        const yTop = 1 - (Math.max(...ys) - vy0) / PH, yBot = 1 - (Math.min(...ys) - vy0) / PH;
        const w = x1 - x0, h = yBot - yTop;
        if (w > 0.9 && h > 0.9) continue; // фон страницы
        if (w * h < 0.0004) continue; // мусор
        const rgba = toRGBA(img);
        if (!rgba) continue;
        const key = exactHash(rgba, img.width, img.height);
        if (!uniques.has(key)) {
          uniques.set(key, { key, rgba, imgW: img.width, imgH: img.height, phash: perceptualHash(rgba, img.width, img.height) });
        }
        images.push({ key, x: x0, y: yTop, w, h, z: z++, imgW: img.width, imgH: img.height, aspect: PW / PH });
      }
    }
    pages.push({ index: p, width: PW, height: PH, images });
    page.cleanup();
  }
  return { pages, uniques, numPages: doc.numPages };
}

// Разбить вещи на странице с образами на k образов (по горизонтали).
// Если k не задан — определяем автоматически по разрывам.
export function clusterOutfits(images, k) {
  const items = images.map((im, i) => ({ i, cx: im.x + im.w / 2, x0: im.x, x1: im.x + im.w }));
  if (!items.length) return [];
  if (!k) k = guessK(items);
  // 1D k-means по центрам, старт — равномерные полосы
  let centers = Array.from({ length: k }, (_, j) => (j + 0.5) / k);
  let assign = new Array(items.length).fill(0);
  for (let iter = 0; iter < 30; iter++) {
    assign = items.map((it) => {
      let best = 0, bd = 9;
      centers.forEach((c, j) => { const d = Math.abs(it.cx - c); if (d < bd) { bd = d; best = j; } });
      return best;
    });
    const nc = centers.map((c, j) => {
      const m = items.filter((_, t) => assign[t] === j);
      return m.length ? m.reduce((s, it) => s + it.cx, 0) / m.length : c;
    });
    if (nc.every((c, j) => Math.abs(c - centers[j]) < 1e-6)) break;
    centers = nc;
  }
  const groups = centers.map(() => []);
  items.forEach((it, t) => groups[assign[t]].push(images[it.i]));
  return groups.filter((g) => g.length);
}

function guessK(items) {
  // Перебираем k=1..5, берём то, где разделение лучше всего (силуэт по 1D)
  let bestK = 3, bestScore = -1;
  for (let k = 2; k <= 5; k++) {
    const groups = clusterOutfitsFixed(items, k);
    if (groups.some((g) => g.length < 2)) continue;
    // отношение межгрупповых разрывов к внутригрупповому разбросу
    const means = groups.map((g) => g.reduce((s, v) => s + v, 0) / g.length);
    const spread = groups.reduce((s, g, j) => s + g.reduce((a, v) => a + Math.abs(v - means[j]), 0), 0) / items.length;
    let minGap = 9;
    for (let j = 1; j < means.length; j++) minGap = Math.min(minGap, means[j] - means[j - 1]);
    const score = minGap / (spread + 0.01);
    if (score > bestScore) { bestScore = score; bestK = k; }
  }
  return bestK;
}

function clusterOutfitsFixed(items, k) {
  let centers = Array.from({ length: k }, (_, j) => (j + 0.5) / k);
  let assign;
  for (let iter = 0; iter < 30; iter++) {
    assign = items.map((it) => {
      let best = 0, bd = 9;
      centers.forEach((c, j) => { const d = Math.abs(it.cx - c); if (d < bd) { bd = d; best = j; } });
      return best;
    });
    centers = centers.map((c, j) => {
      const m = items.filter((_, t) => assign[t] === j);
      return m.length ? m.reduce((s, it) => s + it.cx, 0) / m.length : c;
    });
  }
  const groups = centers.map(() => []);
  items.forEach((it, t) => groups[assign[t]].push(it.cx));
  return groups.map((g) => g.sort((a, b) => a - b)).sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0));
}

// ---------- Сравнение картинок (поиск той же вещи, в т.ч. обрезанной половинки) ----------
export const SIG = 32;
// Подпись: картинка растянута в 32x32, наложена на белый фон, RGB
export function makeSig(rgba, W, H) {
  // сначала обрезаем прозрачные поля
  const tb = trimBox(rgba, W, H);
  const ox = tb.x, oy = tb.y, w = tb.w, h = tb.h;
  const out = new Uint8Array(SIG * SIG * 3);
  out.aspect = w / h;
  for (let y = 0; y < SIG; y++)
    for (let x = 0; x < SIG; x++) {
      const x0 = Math.floor((x * w) / SIG), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * w) / SIG));
      const y0 = Math.floor((y * h) / SIG), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * h) / SIG));
      let r = 0, g = 0, b = 0, n = 0;
      const sx = Math.max(1, Math.floor((x1 - x0) / 3)), sy = Math.max(1, Math.floor((y1 - y0) / 3));
      for (let yy = y0; yy < y1; yy += sy)
        for (let xx = x0; xx < x1; xx += sx) {
          const k = ((yy + oy) * W + xx + ox) * 4, a = rgba[k + 3] / 255;
          r += rgba[k] * a + 255 * (1 - a); g += rgba[k + 1] * a + 255 * (1 - a); b += rgba[k + 2] * a + 255 * (1 - a);
          n++;
        }
      const o = (y * SIG + x) * 3;
      out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n;
    }
  return out;
}

function cropCols(sig, from, to) {
  // взять столбцы [from,to) (в долях) и растянуть обратно до SIG
  const out = new Uint8Array(SIG * SIG * 3);
  for (let y = 0; y < SIG; y++)
    for (let x = 0; x < SIG; x++) {
      const sx = Math.min(SIG - 1, Math.floor((from + ((x + 0.5) / SIG) * (to - from)) * SIG));
      for (let c = 0; c < 3; c++) out[(y * SIG + x) * 3 + c] = sig[(y * SIG + sx) * 3 + c];
    }
  return out;
}

function sigDiff(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / a.length; // 0..255
}

// Расстояние между вещью-запросом и кандидатом (меньше — похожее). aspect = w/h
export function sigDistance(q, qAspect, c, cAspect) {
  let best = sigDiff(q, c) + Math.abs(Math.log(qAspect / cAspect)) * 20;
  const r = qAspect / cAspect;
  if (r < 0.85 && r > 0.2) {
    best = Math.min(best, sigDiff(q, cropCols(c, 0, r)) + 2, sigDiff(q, cropCols(c, 1 - r, 1)) + 2);
  }
  return best;
}

export function sigToB64(sig) {
  let s = "";
  for (let i = 0; i < sig.length; i++) s += String.fromCharCode(sig[i]);
  return typeof btoa === "function" ? btoa(s) : Buffer.from(sig).toString("base64");
}
export function sigFromB64(b64) {
  const s = typeof atob === "function" ? atob(b64) : Buffer.from(b64, "base64").toString("binary");
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

// Для каждого уникального изображения найти «родную» вещь среди кандидатов.
// candidates: [{ id, sig, aspect }]. Возвращает { id, dist } или null.
export function bestMatch(sig, aspect, candidates, threshold = 14) {
  let best = null;
  for (const c of candidates) {
    const d = sigDistance(sig, aspect, c.sig, c.aspect);
    if (!best || d < best.dist) best = { id: c.id, dist: d };
  }
  return best && best.dist <= threshold ? best : best ? { ...best, weak: true } : null;
}
