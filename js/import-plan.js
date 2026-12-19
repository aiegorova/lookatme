// Раскладка PDF стилиста на вещи и образы.
// На входе — результат extractPdf, на выходе — план: новые вещи, совпадения с базой, образы с позициями.
import { clusterOutfits, makeSig, bestMatch, trimBox } from "./pdf-extract.js";

export const BOARD_ASPECT = 0.6; // ширина/высота «доски» одного образа

function cropRGBA(rgba, W, tb) {
  const out = new Uint8ClampedArray(tb.w * tb.h * 4);
  for (let y = 0; y < tb.h; y++) {
    const src = ((tb.y + y) * W + tb.x) * 4;
    out.set(rgba.subarray(src, src + tb.w * 4), y * tb.w * 4);
  }
  return out;
}

/**
 * @param ex       результат extractPdf
 * @param existing [{id, sig: Uint8Array, aspect}] — вещи клиента, уже лежащие в базе
 * @param opts     { catalogPages=4, kPerPage: {page: k} }
 */
export function planImport(ex, existing = [], opts = {}) {
  const N = ex.numPages;
  const catCount = Math.max(0, Math.min(N, opts.catalogPages ?? 4));
  const catalogPageSet = new Set();
  for (let p = N - catCount + 1; p <= N; p++) catalogPageSet.add(p);

  // Подготовка уникальных картинок: обрезка полей + подпись
  const prep = new Map();
  const getPrep = (key) => {
    if (prep.has(key)) return prep.get(key);
    const u = ex.uniques.get(key);
    const tb = trimBox(u.rgba, u.imgW, u.imgH);
    const rgba = cropRGBA(u.rgba, u.imgW, tb);
    const sig = makeSig(rgba, tb.w, tb.h);
    const r = { key, tb, rgba, w: tb.w, h: tb.h, sig, aspect: tb.w / tb.h, imgW: u.imgW, imgH: u.imgH };
    prep.set(key, r);
    return r;
  };

  const items = []; // вещи плана
  const byKey = new Map(); // key -> запись items
  const existingCands = existing.filter((e) => e.sig).map((e) => ({ id: "db:" + e.id, sig: e.sig, aspect: e.aspect || 1 }));

  // 1) Каталожные страницы
  for (const page of ex.pages) {
    if (!catalogPageSet.has(page.index)) continue;
    const sorted = [...page.images].sort((a, b) => (Math.abs(a.y - b.y) > 0.08 ? a.y - b.y : a.x - b.x));
    for (const im of sorted) {
      if (byKey.has(im.key)) continue;
      const pr = getPrep(im.key);
      const m = bestMatch(pr.sig, pr.aspect, existingCands);
      const rec = {
        ref: m && !m.weak ? m.id : "new:" + im.key,
        key: im.key, source: "catalog", page: page.index,
        isNew: !(m && !m.weak), matchDist: m ? m.dist : null,
        weakId: m && m.weak && m.dist < 22 ? m.id : null,
        rgba: pr.rgba, w: pr.w, h: pr.h, sig: pr.sig, aspect: pr.aspect,
        count: 0,
      };
      items.push(rec);
      byKey.set(im.key, rec);
    }
  }

  // Кандидаты для сопоставления картинок из образов
  const newCands = () => items.filter((r) => r.isNew).map((r) => ({ id: r.ref, sig: r.sig, aspect: r.aspect }));

  // 2) Страницы с образами
  const outfits = [];
  const overrides = new Map(); // key -> {rgba,w,h} — особая картинка вещи в этом образе (например, половинка)
  for (const page of ex.pages) {
    if (catalogPageSet.has(page.index)) continue;
    if (page.images.length < 3) continue; // титульная и пустые страницы
    const k = opts.kPerPage && opts.kPerPage[page.index];
    const groups = clusterOutfits(page.images, k);
    const PW = page.width, PH = page.height;
    groups.forEach((g, gi) => {
      const entries = [];
      for (const im of g) {
        const pr = getPrep(im.key);
        let ref, overrideKey = null, weak = false;
        if (byKey.has(im.key)) ref = byKey.get(im.key).ref;
        else {
          const m = bestMatch(pr.sig, pr.aspect, [...newCands(), ...existingCands]);
          if (m && !m.weak) {
            ref = m.id;
            overrideKey = im.key;
            if (!overrides.has(im.key)) overrides.set(im.key, { key: im.key, rgba: pr.rgba, w: pr.w, h: pr.h });
          } else {
            // вещь есть только в образах — заводим новую
            const rec = {
              ref: "new:" + im.key, key: im.key, source: "outfit", page: page.index, isNew: true,
              matchDist: m ? m.dist : null, weakId: m && m.dist < 22 ? m.id : null,
              rgba: pr.rgba, w: pr.w, h: pr.h, sig: pr.sig, aspect: pr.aspect, count: 0,
            };
            items.push(rec);
            byKey.set(im.key, rec);
            ref = rec.ref;
            weak = true;
          }
        }
        // положение с учётом обрезки полей, в пунктах страницы
        const bx = (im.x + (im.w * pr.tb.x) / pr.imgW) * PW;
        const by = (im.y + (im.h * pr.tb.y) / pr.imgH) * PH;
        const bw = ((im.w * pr.tb.w) / pr.imgW) * PW;
        const bh = ((im.h * pr.tb.h) / pr.imgH) * PH;
        entries.push({ ref, overrideKey, bx, by, bw, bh, z: im.z, weak });
      }
      // переносим в координаты доски образа
      const gx0 = Math.min(...entries.map((e) => e.bx));
      const gx1 = Math.max(...entries.map((e) => e.bx + e.bw));
      const gy0 = Math.min(0, ...entries.map((e) => e.by));
      const gy1 = Math.max(PH, ...entries.map((e) => e.by + e.bh));
      const gw = gx1 - gx0, gh = gy1 - gy0;
      const Hc = PH, Wc = BOARD_ASPECT * PH;
      const s = Math.min(Wc / gw, Hc / gh, 1);
      const ox = (Wc - gw * s) / 2 - gx0 * s;
      const oy = (Hc - gh * s) / 2 - gy0 * s;
      const zs = entries.map((e) => e.z).sort((a, b) => a - b);
      outfits.push({
        page: page.index, index: gi,
        name: `Образ ${outfits.length + 1}`,
        entries: entries.map((e) => ({
          ref: e.ref, overrideKey: e.overrideKey,
          x: (e.bx * s + ox) / Wc, y: (e.by * s + oy) / Hc,
          w: (e.bw * s) / Wc, h: (e.bh * s) / Hc,
          z: zs.indexOf(e.z),
        })),
      });
    });
  }
  // счётчик использований
  const byRef = new Map(items.map((r) => [r.ref, r]));
  outfits.forEach((o) => new Set(o.entries.map((e) => e.ref)).forEach((r) => { if (byRef.has(r)) byRef.get(r).count++; }));
  return { items, overrides: [...overrides.values()], outfits, catalogPages: [...catalogPageSet] };
}

// Сколько последних страниц — «каталог» (вещи не перекрывают друг друга)
export function detectCatalogPages(ex) {
  let n = 0;
  for (let i = ex.pages.length - 1; i >= 0; i--) {
    const ims = ex.pages[i].images;
    if (!ims.length) break;
    let inter = 0, total = 0;
    for (let a = 0; a < ims.length; a++) {
      total += ims[a].w * ims[a].h;
      for (let b = a + 1; b < ims.length; b++) {
        const A = ims[a], B = ims[b];
        const ix = Math.max(0, Math.min(A.x + A.w, B.x + B.w) - Math.max(A.x, B.x));
        const iy = Math.max(0, Math.min(A.y + A.h, B.y + B.h) - Math.max(A.y, B.y));
        inter += ix * iy;
      }
    }
    const dupKeys = ims.length - new Set(ims.map((m) => m.key)).size;
    if (inter / total > 0.3 || dupKeys > 0) break;
    n++;
  }
  return n;
}
