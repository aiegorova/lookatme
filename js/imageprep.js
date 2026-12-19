// Подготовка фото новой вещи: убрать белый фон, обрезать поля, посчитать «отпечаток»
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

// Заливка от краёв: почти белые пиксели, связанные с краем, становятся прозрачными
function floodWhite(d, w, h) {
  // если фон уже прозрачный — ничего не делаем
  let transparentEdge = 0;
  for (let x = 0; x < w; x++) if (d[x * 4 + 3] < 20) transparentEdge++;
  if (transparentEdge > w * 0.5) return;
  const isBg = (k) => d[k + 3] > 0 && d[k] > 235 && d[k + 1] > 235 && d[k + 2] > 235;
  const seen = new Uint8Array(w * h);
  const stack = [];
  for (let x = 0; x < w; x++) { stack.push(x, (h - 1) * w + x); }
  for (let y = 0; y < h; y++) { stack.push(y * w, y * w + w - 1); }
  while (stack.length) {
    const p = stack.pop();
    if (seen[p]) continue;
    seen[p] = 1;
    const k = p * 4;
    if (!isBg(k)) continue;
    d[k + 3] = 0;
    const x = p % w, y = (p / w) | 0;
    if (x > 0) stack.push(p - 1);
    if (x < w - 1) stack.push(p + 1);
    if (y > 0) stack.push(p - w);
    if (y < h - 1) stack.push(p + w);
  }
}
