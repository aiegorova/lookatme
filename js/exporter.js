// Экран «Выгрузка»: PDF как у стилиста и Excel со всеми вещами
import { el, toast, STATUS, collator, loadImage, downscaleCanvas } from "./util.js";

function loadScript(src) {
  return new Promise((res, rej) => {
    const s = document.createElement("script");
    s.src = new URL(src, import.meta.url).href;
    s.onload = res;
    s.onerror = () => rej(new Error("Не загрузился " + src));
    document.head.appendChild(s);
  });
}

export function viewExport(store, clientId, ctx) {
  const client = store.client.get(clientId);
  const outfits = store.outfitsOf(clientId);
  const full = outfits.filter((o) => !store.outfitItemIds(o.id).some((id) => store.item.get(id)?.status !== "have"));

  const title = el("input", { class: "input", value: "Гардероб" });
  const which = el("select", { class: "input auto" },
    el("option", { value: "all" }, `Все образы (${outfits.length})`),
    el("option", { value: "full" }, `Только где всё есть (${full.length})`),
    el("option", { value: "none" }, "Без образов"));
  const withCatalog = el("input", { type: "checkbox", checked: true });
  const catalogScope = el("select", { class: "input auto" },
    el("option", { value: "used" }, "вещи из выбранных образов"),
    el("option", { value: "all" }, "все вещи клиента"),
    el("option", { value: "have" }, "только вещи со статусом «Есть»"));
  const withStatus = el("input", { type: "checkbox" });
  const pdfMsg = el("span", { class: "muted" });
  const pdfBtn = el("button", { class: "btn primary", onclick: async () => {
    pdfBtn.disabled = true;
    try {
      const list = which.value === "all" ? outfits : which.value === "full" ? full : [];
      await exportPdf(store, client, { title: title.value.trim(), outfits: list, catalog: withCatalog.checked, catalogScope: catalogScope.value, statuses: withStatus.checked, onMsg: (m) => (pdfMsg.textContent = m) });
      pdfMsg.textContent = "Готово";
    } catch (e) {
      console.error(e);
      pdfMsg.textContent = "Ошибка: " + e.message;
    }
    pdfBtn.disabled = false;
  } }, "Скачать PDF");

  const allClients = el("input", { type: "checkbox" });
  const xlsBtn = el("button", { class: "btn primary", onclick: async () => {
    try {
      await exportXlsx(store, allClients.checked ? store.d.clients : [client]);
    } catch (e) {
      toast("Ошибка: " + e.message, "error");
    }
  } }, "Скачать Excel");

  return el("div", { class: "export" },
    el("h1", null, "Выгрузка"),
    el("section", { class: "panel" },
      el("h2", null, "PDF-презентация"),
      el("p", { class: "muted" }, "Такой же формат, как у стилиста: титульная страница, по 3 образа на странице, в конце — все вещи по отдельности по категориям. Этот PDF потом можно снова загрузить на сайт."),
      el("div", { class: "form narrow" },
        el("label", { class: "field" }, el("span", null, "Заголовок"), title),
        el("label", { class: "field" }, el("span", null, "Образы"), which),
        el("label", { class: "check" }, withCatalog, " Страницы с отдельными вещами: ", catalogScope),
        el("label", { class: "check" }, withStatus, " Подписать статус под вещами («Нет» — с причиной)")),
      el("div", { class: "row" }, pdfBtn, pdfMsg)),
    el("section", { class: "panel" },
      el("h2", null, "Файл со всеми вещами"),
      el("p", { class: "muted" }, "Excel: категория, подкатегория, название, статус, причина, заметка, ссылка, в скольких образах. Второй лист — список образов."),
      el("label", { class: "check" }, allClients, " Все клиенты (иначе только " + client.name + ")"),
      el("div", { class: "row" }, xlsBtn)));
}

// ---------------- Excel ----------------
async function exportXlsx(store, clients) {
  if (!window.XLSX) await loadScript("../vendor/xlsx.full.min.js");
  const X = window.XLSX;
  const c = collator();
  const items = [], outs = [];
  for (const cl of clients) {
    const list = store.itemsOf(cl.id).map((it) => {
      const sub = store.sub.get(it.subcategory_id);
      const cat = sub ? store.cat.get(sub.category_id) : null;
      return { it, sub, cat };
    });
    list.sort((a, b) => (a.cat?.sort ?? 99) - (b.cat?.sort ?? 99) || (a.sub?.sort ?? 999) - (b.sub?.sort ?? 999) || c.compare(a.it.name, b.it.name));
    for (const { it, sub, cat } of list)
      items.push({
        "Клиент": cl.name,
        "Категория": cat ? cat.name : "",
        "Подкатегория": sub ? sub.name : "",
        "Название": it.name,
        "Статус": STATUS[it.status]?.label || it.status,
        "Причина": it.status === "no" ? store.reason.get(it.reason_id)?.name || "" : "",
        "Заметка": it.note || "",
        "Ссылка": it.link || "",
        "В образах": (store.outfitsByItem.get(it.id) || new Set()).size,
        "Источник": it.source || "",
      });
    for (const o of store.outfitsOf(cl.id)) {
      const its = store.outfitItemIds(o.id).map((id) => store.item.get(id)).filter(Boolean);
      const miss = its.filter((i) => i.status !== "have");
      outs.push({
        "Клиент": cl.name,
        "Образ": o.name,
        "Вещи": its.map((i) => store.itemLabel(i)).join(", "),
        "Не хватает": miss.map((i) => `${store.itemLabel(i)} (${STATUS[i.status].label})`).join(", "),
      });
    }
  }
  if (clients.length === 1) { items.forEach((r) => delete r["Клиент"]); outs.forEach((r) => delete r["Клиент"]); }
  const wb = X.utils.book_new();
  const ws = X.utils.json_to_sheet(items);
  ws["!cols"] = Object.keys(items[0] || { a: 1 }).map((k) => ({ wch: { "Название": 36, "Причина": 24, "Заметка": 30, "Ссылка": 30 }[k] || 14 }));
  if (items.length) ws["!autofilter"] = { ref: ws["!ref"] };
  X.utils.book_append_sheet(wb, ws, "Вещи");
  const ws2 = X.utils.json_to_sheet(outs);
  ws2["!cols"] = [{ wch: 16 }, { wch: 90 }, { wch: 50 }];
  X.utils.book_append_sheet(wb, ws2, "Образы");
  const name = clients.length === 1 ? clients[0].name : "Все клиенты";
  X.writeFile(wb, `Вещи - ${name}.xlsx`);
}

// ---------------- PDF ----------------
const PW = 960, PH = 540; // как у PowerPoint 16:9
const BG_SCALE = 1.6;

function bgCanvas() {
  const c = document.createElement("canvas");
  c.width = PW * BG_SCALE;
  c.height = PH * BG_SCALE;
  const g = c.getContext("2d");
  const grad = g.createRadialGradient(c.width / 2, c.height / 2, 50, c.width / 2, c.height / 2, c.width * 0.65);
  grad.addColorStop(0, "#cfcfcf");
  grad.addColorStop(1, "#e9e9e9");
  g.fillStyle = grad;
  g.fillRect(0, 0, c.width, c.height);
  g.scale(BG_SCALE, BG_SCALE);
  return { c, g };
}

async function exportPdf(store, client, { title, outfits, catalog, catalogScope, statuses, onMsg }) {
  onMsg("Готовлю…");
  if (!window.jspdf) await loadScript("../vendor/jspdf.umd.min.js");
  const { jsPDF } = window.jspdf;
  await document.fonts.ready;
  const doc = new jsPDF({ orientation: "landscape", unit: "pt", format: [PW, PH], compress: true });
  const imgCache = new Map();
  let first = true;
  const newPage = () => { if (!first) doc.addPage([PW, PH], "landscape"); first = false; };
  const font = getComputedStyle(document.body).fontFamily;

  async function imgData(path) {
    if (imgCache.has(path)) return imgCache.get(path);
    const im = await loadImage(store.imgUrl(path));
    let c = document.createElement("canvas");
    c.width = im.naturalWidth; c.height = im.naturalHeight;
    c.getContext("2d").drawImage(im, 0, 0);
    c = downscaleCanvas(c, 600);
    const d = { data: c.toDataURL("image/png"), alias: "img_" + imgCache.size };
    imgCache.set(path, d);
    return d;
  }
  async function put(path, x, y, w, h) {
    const d = await imgData(path);
    doc.addImage(d.data, "PNG", x, y, w, h, d.alias, "FAST");
  }
  function putBg(c) {
    doc.addImage(c.toDataURL("image/jpeg", 0.85), "JPEG", 0, 0, PW, PH, undefined, "FAST");
  }

  // титульная
  newPage();
  {
    const { c, g } = bgCanvas();
    g.fillStyle = "#fff";
    g.font = `700 34px ${font}`;
    g.fillText(title || "Гардероб", 48, 300);
    g.fillStyle = "#555";
    g.font = `400 18px ${font}`;
    g.fillText(client.name, 50, 332);
    putBg(c);
  }

  // образы: по 3 на странице
  const boardH = PH - 60, boardW = boardH * 0.6, gap = (PW - 3 * boardW) / 4;
  for (let p = 0; p < outfits.length; p += 3) {
    onMsg(`Образы: ${Math.min(p + 3, outfits.length)} из ${outfits.length}`);
    newPage();
    const group = outfits.slice(p, p + 3);
    const { c, g } = bgCanvas();
    g.fillStyle = "#6b6b6b";
    g.font = `500 11px ${font}`;
    group.forEach((o, i) => g.fillText(o.name || "", gap + i * (boardW + gap), PH - 14));
    putBg(c);
    for (let i = 0; i < group.length; i++) {
      const bx = gap + i * (boardW + gap), by = 20;
      for (const e of store.entriesOf(group[i].id)) {
        const it = store.item.get(e.item_id);
        if (!it) continue;
        await put(e.image_path || it.image_path, bx + e.x * boardW, by + e.y * boardH, e.w * boardW, e.h * boardH);
      }
    }
  }

  // каталог по категориям
  if (catalog) {
    let items;
    if (catalogScope === "used") {
      const ids = new Set(outfits.flatMap((o) => store.outfitItemIds(o.id)));
      items = store.itemsOf(client.id).filter((i) => ids.has(i.id));
    } else if (catalogScope === "have") items = store.itemsOf(client.id).filter((i) => i.status === "have");
    else items = store.itemsOf(client.id);
    const c = collator();
    const groups = [...store.d.categories.map((ct) => ({ name: ct.name, id: ct.id })), { name: "Другое", id: null }].map((g) => ({
      ...g,
      items: items.filter((i) => (store.sub.get(i.subcategory_id)?.category_id ?? null) === g.id)
        .sort((a, b) => (store.sub.get(a.subcategory_id)?.sort ?? 999) - (store.sub.get(b.subcategory_id)?.sort ?? 999) || c.compare(a.name, b.name)),
    })).filter((g) => g.items.length);
    for (const grp of groups) {
      const nPages = Math.ceil(grp.items.length / 24), per = Math.ceil(grp.items.length / nPages);
      for (let s = 0; s < grp.items.length; s += per) {
        onMsg(`Каталог: ${grp.name}`);
        const chunk = grp.items.slice(s, s + per);
        newPage();
        const top = 50, left = 30, AW = PW - 60, AH = PH - top - 20;
        const labelH = statuses ? 16 : 0;
        let best = null;
        for (let cols = 1; cols <= 10; cols++) {
          const rows = Math.ceil(chunk.length / cols);
          const cw = AW / cols, ch = AH / rows;
          const size = Math.min(cw, (ch - labelH) / 1.15);
          if (!best || size > best.size) best = { cols, rows, cw, ch, size };
        }
        const { c: bc, g } = bgCanvas();
        g.fillStyle = "#4a4a4a";
        g.font = `600 18px ${font}`;
        g.fillText(grp.name, left, 34);
        const cells = chunk.map((it, k) => {
          const col = k % best.cols, row = Math.floor(k / best.cols);
          return { it, x: left + col * best.cw, y: top + row * best.ch };
        });
        if (statuses) {
          g.font = `500 10px ${font}`;
          g.textAlign = "center";
          for (const { it, x, y } of cells) {
            const st = STATUS[it.status];
            let t = st.label;
            if (it.status === "no" && it.reason_id) t += ": " + (store.reason.get(it.reason_id)?.name || "");
            g.fillStyle = it.status === "have" ? "#2e7d4f" : it.status === "wait" ? "#a86a00" : "#b3261e";
            g.fillText(t, x + best.cw / 2, y + best.ch - 5, best.cw - 6);
          }
          g.textAlign = "left";
        }
        putBg(bc);
        for (const { it, x, y } of cells) {
          const pad = 6;
          const boxW = best.cw - 2 * pad, boxH = best.ch - labelH - 2 * pad;
          const a = it.aspect || 0.8;
          let w = boxW, h = w / a;
          if (h > boxH) { h = boxH; w = h * a; }
          await put(it.image_path, x + (best.cw - w) / 2, y + pad + (boxH - h) / 2, w, h);
        }
      }
    }
  }
  onMsg("Сохраняю файл…");
  doc.save(`${title || "Гардероб"} - ${client.name}.pdf`);
}
