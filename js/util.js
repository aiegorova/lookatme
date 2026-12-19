// Мелкие помощники интерфейса

// Создание DOM-элемента: el("div", {class:"x", onclick: fn}, "текст", child, [дети])
export function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === "class") node.className = v;
      else if (k === "style" && typeof v === "object") Object.assign(node.style, v);
      else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2), v);
      else if (k === "dataset") Object.assign(node.dataset, v);
      else if (k in node && typeof v !== "string") node[k] = v;
      else if (k === "value") node.value = v;
      else node.setAttribute(k, v === true ? "" : v);
    }
  }
  append(node, children);
  return node;
}

function append(node, children) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(node, c);
    else if (c instanceof Node) node.appendChild(c);
    else node.appendChild(document.createTextNode(String(c)));
  }
}

export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
  return node;
}

export const uuid = () =>
  crypto.randomUUID
    ? crypto.randomUUID()
    : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        return (c === "x" ? r : (r & 3) | 8).toString(16);
      });

let toastTimer;
export function toast(msg, kind = "") {
  let t = document.getElementById("toast");
  if (!t) {
    t = el("div", { id: "toast" });
    document.body.appendChild(t);
  }
  t.textContent = msg;
  t.className = "show " + kind;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = ""), kind === "error" ? 6000 : 2500);
}

// Модальное окно. Возвращает {close, body}
export function modal(title, content, { wide = false, onClose } = {}) {
  const back = el("div", { class: "modal-back" });
  const close = () => {
    back.remove();
    document.removeEventListener("keydown", onKey);
    if (onClose) onClose();
  };
  const onKey = (e) => {
    // Esc закрывает только верхнее окно (например, «Новая причина» поверх «Почему нет?»)
    const all = document.querySelectorAll(".modal-back");
    if (e.key === "Escape" && all[all.length - 1] === back) close();
  };
  document.addEventListener("keydown", onKey);
  const box = el(
    "div",
    { class: "modal" + (wide ? " wide" : "") },
    el("div", { class: "modal-head" }, el("h2", null, title), el("button", { class: "icon-btn", title: "Закрыть", onclick: close }, "✕")),
    el("div", { class: "modal-body" }, content)
  );
  back.addEventListener("mousedown", (e) => {
    if (e.target === back) close();
  });
  back.appendChild(box);
  document.body.appendChild(back);
  return { close, box };
}

export function confirmDialog(text, okLabel = "Удалить") {
  return new Promise((resolve) => {
    let done = false;
    const m = modal(
      "Подтвердите",
      el(
        "div",
        null,
        el("p", null, text),
        el(
          "div",
          { class: "row end" },
          el("button", { class: "btn", onclick: () => { done = true; m.close(); resolve(false); } }, "Отмена"),
          el("button", { class: "btn danger", onclick: () => { done = true; m.close(); resolve(true); } }, okLabel)
        )
      ),
      { onClose: () => { if (!done) resolve(false); } }
    );
  });
}

export function promptDialog(title, value = "", okLabel = "Сохранить") {
  return new Promise((resolve) => {
    let done = false;
    const input = el("input", { class: "input", value });
    const ok = () => { done = true; m.close(); resolve(input.value.trim()); };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") ok(); });
    const m = modal(
      title,
      el("div", null, input, el("div", { class: "row end", style: { marginTop: "14px" } },
        el("button", { class: "btn", onclick: () => { done = true; m.close(); resolve(null); } }, "Отмена"),
        el("button", { class: "btn primary", onclick: ok }, okLabel))),
      { onClose: () => { if (!done) resolve(null); } }
    );
    setTimeout(() => input.focus(), 30);
  });
}

export const STATUS = {
  have: { label: "Есть", cls: "st-have" },
  no: { label: "Нет", cls: "st-no" },
  wait: { label: "Ждём", cls: "st-wait" },
};

export function collator() {
  return new Intl.Collator("ru", { sensitivity: "base", numeric: true });
}

// RGBA → PNG Blob (через canvas)
export function rgbaToCanvas(rgba, w, h) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d");
  const id = ctx.createImageData(w, h);
  id.data.set(rgba);
  ctx.putImageData(id, 0, 0);
  return c;
}

export function canvasToBlob(c, type = "image/png", q) {
  return new Promise((res) => c.toBlob(res, type, q));
}

// Уменьшить картинку до maxSide (для экономии места)
export function downscaleCanvas(c, maxSide) {
  const s = Math.min(1, maxSide / Math.max(c.width, c.height));
  if (s >= 1) return c;
  const o = document.createElement("canvas");
  o.width = Math.round(c.width * s);
  o.height = Math.round(c.height * s);
  const ctx = o.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(c, 0, 0, o.width, o.height);
  return o;
}

export function loadImage(src) {
  return new Promise((res, rej) => {
    const im = new Image();
    im.crossOrigin = "anonymous";
    im.onload = () => res(im);
    im.onerror = () => rej(new Error("Не удалось загрузить картинку " + src));
    im.src = src;
  });
}
