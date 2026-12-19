// Доска образа: просмотр и редактирование (перетаскивание, масштаб, порядок слоёв)
import { el, clear } from "./util.js";
import { OUTER } from "./store.js";

export const ASPECT = 0.6; // ширина / высота

// Только просмотр. entries: [{item_id,image_path,x,y,w,h,z}]
export function renderBoard(store, entries, { highlight } = {}) {
  const b = el("div", { class: "board" });
  [...entries].sort((a, b) => a.z - b.z).forEach((e, i) => {
    const it = store.item.get(e.item_id);
    if (!it) return;
    const img = el("img", {
      src: store.imgUrl(e.image_path || it.image_path),
      alt: store.itemLabel(it),
      title: store.itemLabel(it),
      loading: "lazy",
      draggable: false,
      class: (it.status !== "have" ? "missing " : "") + (highlight && highlight === e.item_id ? "hl" : ""),
      style: { left: e.x * 100 + "%", top: e.y * 100 + "%", width: e.w * 100 + "%", height: e.h * 100 + "%", zIndex: i + 1 },
    });
    b.appendChild(img);
  });
  return b;
}

// Куда поставить новую вещь в образе — по категории
export function autoPlace(store, item, entries) {
  const sub = store.sub.get(item.subcategory_id);
  const cat = sub ? store.cat.get(sub.category_id) : null;
  const subName = sub ? sub.name : "";
  const catName = cat ? cat.name : "";
  const aspect = item.aspect || 0.8;
  let x = 0.3, y = 0.3, w = 0.4;
  if (catName === "Верх" && OUTER.has(subName)) { x = 0.02; y = 0.1; w = 0.5; }
  else if (catName === "Верх") { x = 0.38; y = 0.1; w = 0.5; }
  else if (catName === "Низ" && subName === "Платье") { x = 0.3; y = 0.1; w = 0.4; }
  else if (catName === "Низ") { x = 0.28; y = 0.4; w = 0.42; }
  else if (catName === "Обувь") { x = 0.55; y = 0.8; w = 0.38; }
  else if (subName === "Сумка") { x = 0.02; y = 0.55; w = 0.35; }
  else if (subName === "Ремень") { x = 0.3; y = 0.4; w = 0.42; }
  else if (catName === "Аксессуары") { x = 0.5; y = 0.12; w = 0.22; }
  let h = (w * ASPECT) / aspect;
  if (h > 0.62) { const k = 0.62 / h; h *= k; w *= k; }
  if (y + h > 0.99) y = Math.max(0, 0.99 - h);
  // немного сдвигаем, если место уже занято такой же категорией
  const same = entries.filter((e) => Math.abs(e.x - x) < 0.05 && Math.abs(e.y - y) < 0.05).length;
  x = Math.min(0.95 - w, x + same * 0.06);
  y = Math.min(0.99 - h, y + same * 0.04);
  return { x, y, w, h };
}

// Редактор. entries изменяются на месте. onChange вызывается после каждой правки.
export function boardEditor(store, entries, onChange) {
  const wrap = el("div", { class: "board editor" });
  let selected = -1;
  const toolbar = el("div", { class: "board-tools" });

  function redraw() {
    clear(wrap);
    entries.forEach((e, i) => {
      const it = store.item.get(e.item_id);
      if (!it) return;
      const box = el("div", {
        class: "piece" + (i === selected ? " sel" : "") + (it.status !== "have" ? " missing" : ""),
        style: { left: e.x * 100 + "%", top: e.y * 100 + "%", width: e.w * 100 + "%", height: e.h * 100 + "%", zIndex: i + 1 },
        title: store.itemLabel(it),
      });
      box.appendChild(el("img", { src: store.imgUrl(e.image_path || it.image_path), draggable: false, alt: "" }));
      if (i === selected) {
        const handle = el("div", { class: "handle", title: "Потяните, чтобы изменить размер" });
        handle.addEventListener("pointerdown", (ev) => startResize(ev, i));
        box.appendChild(handle);
      }
      box.addEventListener("pointerdown", (ev) => startMove(ev, i));
      wrap.appendChild(box);
    });
    renderTools();
  }

  function renderTools() {
    clear(toolbar);
    if (selected < 0 || !entries[selected]) {
      toolbar.appendChild(el("span", { class: "muted" }, entries.length ? "Нажмите на вещь, чтобы двигать её, менять размер и слой" : "Добавьте вещи из каталога справа"));
      return;
    }
    const e = entries[selected];
    const it = store.item.get(e.item_id);
    toolbar.append(
      el("b", null, store.itemLabel(it)),
      el("button", { class: "btn sm", onclick: () => move(1), title: "На передний план" }, "▲ Выше"),
      el("button", { class: "btn sm", onclick: () => move(-1), title: "На задний план" }, "▼ Ниже"),
      el("button", { class: "btn sm", onclick: () => scale(1.1) }, "＋"),
      el("button", { class: "btn sm", onclick: () => scale(1 / 1.1) }, "－"),
      e.image_path ? el("button", { class: "btn sm", title: "Показать вещь целиком, а не фрагмент из презентации", onclick: () => { e.image_path = null; fixAspect(e); changed(); } }, "Целиком") : null,
      el("button", { class: "btn sm danger", onclick: removeSel }, "Убрать")
    );
  }

  function fixAspect(e) {
    const it = store.item.get(e.item_id);
    const a = it.aspect || 0.8;
    e.h = (e.w * ASPECT) / a;
  }

  function changed() {
    redraw();
    onChange && onChange();
  }
  function move(dir) {
    const j = selected + dir;
    if (j < 0 || j >= entries.length) return;
    [entries[selected], entries[j]] = [entries[j], entries[selected]];
    selected = j;
    changed();
  }
  function scale(k) {
    const e = entries[selected];
    const cx = e.x + e.w / 2, cy = e.y + e.h / 2;
    e.w *= k; e.h *= k;
    e.x = cx - e.w / 2; e.y = cy - e.h / 2;
    changed();
  }
  function removeSel() {
    entries.splice(selected, 1);
    selected = -1;
    changed();
  }

  function startMove(ev, i) {
    if (ev.button !== 0) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (selected !== i) { selected = i; redraw(); }
    const rect = wrap.getBoundingClientRect();
    const e = entries[i];
    const sx = ev.clientX, sy = ev.clientY, ox = e.x, oy = e.y;
    const node = wrap.children[i];
    const mv = (m) => {
      e.x = ox + (m.clientX - sx) / rect.width;
      e.y = oy + (m.clientY - sy) / rect.height;
      node.style.left = e.x * 100 + "%";
      node.style.top = e.y * 100 + "%";
    };
    const up = () => {
      window.removeEventListener("pointermove", mv);
      window.removeEventListener("pointerup", up);
      onChange && onChange();
    };
    window.addEventListener("pointermove", mv);
    window.addEventListener("pointerup", up);
  }

  function startResize(ev, i) {
    ev.preventDefault();
    ev.stopPropagation();
    const rect = wrap.getBoundingClientRect();
    const e = entries[i];
    const ratio = e.h / e.w;
    const node = wrap.children[i];
    const mv = (m) => {
      const w = Math.max(0.05, (m.clientX - rect.left) / rect.width - e.x);
      e.w = w; e.h = w * ratio;
      node.style.width = e.w * 100 + "%";
      node.style.height = e.h * 100 + "%";
    };
    const up = () => {
      window.removeEventListener("pointermove", mv);
      window.removeEventListener("pointerup", up);
      onChange && onChange();
    };
    window.addEventListener("pointermove", mv);
    window.addEventListener("pointerup", up);
  }

  wrap.addEventListener("pointerdown", (ev) => {
    if (ev.target === wrap) { selected = -1; redraw(); }
  });
  const onKey = (ev) => {
    if (!document.body.contains(wrap)) return document.removeEventListener("keydown", onKey);
    if (selected < 0 || /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
    if (ev.key === "Delete" || ev.key === "Backspace") { ev.preventDefault(); removeSel(); }
  };
  document.addEventListener("keydown", onKey);

  redraw();
  return {
    node: el("div", { class: "board-wrap" }, toolbar, wrap),
    add(item) {
      const pos = autoPlace(store, item, entries);
      entries.push({ item_id: item.id, image_path: null, ...pos });
      selected = entries.length - 1;
      changed();
    },
    redraw,
  };
}
