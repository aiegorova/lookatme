// Экран «Загрузить PDF»: разбор презентации стилиста на вещи и образы
import { el, clear, toast, STATUS, uuid, rgbaToCanvas, canvasToBlob, downscaleCanvas } from "./util.js";
import { extractPdf, sigFromB64, sigToB64 } from "./pdf-extract.js";
import { planImport, detectCatalogPages } from "./import-plan.js";

let pdfjs = null;
async function getPdfjs() {
  if (pdfjs) return pdfjs;
  pdfjs = await import("../vendor/pdf.min.js");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("../vendor/pdf.worker.min.js", import.meta.url).href;
  return pdfjs;
}

// состояние экрана живёт между перерисовками
const S = { ex: null, fileName: "", catalogPages: 4, kPerPage: {}, plan: null, edits: new Map(), pageCat: {}, urls: new Map(), target: null, forceDup: new Set() };

export function viewImport(store, clientId, ctx) {
  const root = el("div", { class: "import" });
  S.target = S.target && store.client.get(S.target) ? S.target : clientId;
  draw();
  return root;

  function draw() {
    clear(root);
    root.appendChild(el("h1", null, "Загрузить PDF от стилиста"));
    root.appendChild(el("p", { class: "muted" },
      "Сайт сам найдёт вещи на последних страницах (где вещи показаны по отдельности) и соберёт образы с остальных страниц. Вещи, которые уже есть в базе, распознаются и не дублируются."));
    const file = el("input", { type: "file", accept: "application/pdf", class: "input" });
    const pagesIn = el("input", { type: "number", min: 0, max: 30, value: S.ex && !S.autoPages ? S.catalogPages : "", placeholder: S.ex ? String(S.catalogPages) : "авто", class: "input num", title: "Оставьте пустым — определится автоматически" });
    const clientSel = el("select", { class: "input auto", onchange: (e) => { S.target = e.target.value; if (S.ex) { S.edits = new Map(); S.forceDup = new Set(); replan(); draw(); } } }, store.d.clients.map((c) => el("option", { value: c.id, selected: c.id === S.target }, c.name)));
    const status = el("p", { class: "muted" });
    const go = async () => {
      const f = file.files[0];
      if (!f) { toast("Выберите PDF-файл", "error"); return; }
      S.autoPages = pagesIn.value === "";
      S.catalogPages = Math.max(0, +pagesIn.value || 0);
      S.target = clientSel.value;
      S.fileName = f.name.replace(/\.pdf$/i, "");
      S.kPerPage = {}; S.edits = new Map(); S.pageCat = {}; S.forceDup = new Set();
      S.urls.forEach((u) => URL.revokeObjectURL(u)); S.urls = new Map();
      S.plan = null; S.ex = null;
      root.querySelector(".import-review")?.remove();
      btn.disabled = true;
      try {
        const lib = await getPdfjs();
        const data = new Uint8Array(await f.arrayBuffer());
        S.ex = await extractPdf(lib, data, { onProgress: (p, n) => (status.textContent = `Читаю страницу ${p} из ${n}…`) });
        if (pagesIn.value === "" || S.autoPages) { S.catalogPages = detectCatalogPages(S.ex); S.autoPages = true; }
        replan();
        draw();
      } catch (e) {
        console.error(e);
        status.textContent = "Не получилось прочитать PDF: " + e.message;
        btn.disabled = false;
      }
    };
    const btn = el("button", { class: "btn primary", onclick: go }, "Разобрать");
    root.appendChild(el("div", { class: "panel" },
      el("div", { class: "row wrap" },
        el("label", { class: "field" }, el("span", null, "Файл"), file),
        el("label", { class: "field" }, el("span", null, "Страниц с отдельными вещами в конце"), pagesIn, S.ex ? el("small", { class: "muted" }, `сейчас: ${S.catalogPages}${S.autoPages ? " (определено автоматически)" : ""}`) : null),
        el("label", { class: "field" }, el("span", null, "Клиент"), clientSel),
        btn),
      status));
    if (S.plan) root.appendChild(review());
  }

  function replan() {
    const existing = store.itemsOf(S.target).filter((i) => i.sig).map((i) => ({ id: i.id, sig: sigFromB64(i.sig), aspect: i.aspect || 1 }));
    S.plan = planImport(S.ex, existing, { catalogPages: S.catalogPages, kPerPage: S.kPerPage });
  }

  function urlFor(key) {
    if (S.urls.has(key)) return S.urls.get(key);
    const rec = S.plan.items.find((i) => i.key === key) || S.plan.overrides.find((o) => o.key === key);
    if (!rec) return "";
    const u = rgbaToCanvas(rec.rgba, rec.w, rec.h).toDataURL("image/png");
    S.urls.set(key, u);
    return u;
  }
  function edit(key) {
    if (!S.edits.has(key)) S.edits.set(key, { name: "", subId: "", status: "have", sameAs: null });
    return S.edits.get(key);
  }
  function refImage(ref, overrideKey) {
    if (overrideKey) return urlFor(overrideKey);
    if (ref.startsWith("db:")) return store.imgUrl(store.item.get(ref.slice(3))?.image_path);
    return urlFor(ref.slice(4));
  }

  // Образ уже есть в базе (тот же набор вещей)?
  function resolvedId(ref) {
    if (ref.startsWith("db:")) return ref.slice(3);
    const ed = S.edits.get(ref.slice(4));
    return ed && ed.sameAs ? ed.sameAs : null;
  }
  function isDup(o) {
    const ids = o.entries.map((e) => resolvedId(e.ref));
    if (ids.some((x) => !x)) return false;
    const key = [...new Set(ids)].sort().join(",");
    return store.outfitsOf(S.target).some((ex) => store.outfitItemIds(ex.id).sort().join(",") === key);
  }
  function outfitKey(o) { return o.page + ":" + o.index; }
  function skipped(o) { return isDup(o) && !S.forceDup.has(outfitKey(o)); }

  function subSelect(value, onchange, catId) {
    const cats = catId ? store.d.categories.filter((c) => c.id === catId) : store.d.categories;
    return el("select", { class: "input", onchange },
      el("option", { value: "" }, "— категория —"),
      cats.map((c) => el("optgroup", { label: c.name }, store.subsOf(c.id).map((s) => el("option", { value: s.id, selected: s.id === value }, s.name)))));
  }

  function review() {
    const P = S.plan;
    const newItems = P.items.filter((i) => i.isNew);
    const known = P.items.filter((i) => !i.isNew);
    const box = el("div", { class: "import-review" });
    box.appendChild(el("div", { class: "summary" },
      el("b", null, `Новых вещей: ${newItems.length}`), " · ",
      `уже есть в базе: ${known.length}`, " · ",
      el("b", null, `образов: ${P.outfits.length}`),
      P.outfits.some(isDup) ? ` (из них уже есть в базе: ${P.outfits.filter(isDup).length} — их не добавляем)` : ""));
    if (!P.outfits.length && !P.items.length) box.appendChild(el("p", { class: "error" }, "Не нашлось картинок. Возможно, PDF состоит из сплошных сканов страниц — такой файл автоматически не разложить."));

    // --- вещи по страницам ---
    const pages = [...new Set(P.items.map((i) => i.page))];
    for (const pg of pages) {
      const its = P.items.filter((i) => i.page === pg);
      const fromOutfits = its[0].source === "outfit";
      const catSel = el("select", { class: "input auto", onchange: (e) => { S.pageCat[pg] = e.target.value; its.filter((i) => i.isNew).forEach((i) => { const ed = edit(i.key); const s = store.sub.get(ed.subId); if (!s || s.category_id !== e.target.value) ed.subId = ""; }); draw(); } },
        el("option", { value: "" }, "— любая —"),
        store.d.categories.map((c) => el("option", { value: c.id, selected: S.pageCat[pg] === c.id }, c.name)));
      box.appendChild(el("h3", null, fromOutfits ? `Вещи, которые есть только в образах (стр. ${pg})` : `Страница ${pg}`,
        fromOutfits ? null : el("span", { class: "inline-field" }, " Категория вещей на странице: ", catSel)));
      const grid = el("div", { class: "grid import-items" });
      for (const it of its) grid.appendChild(importCard(it, S.pageCat[pg] || ""));
      box.appendChild(grid);
    }

    // --- образы ---
    box.appendChild(el("h2", null, "Образы"));
    const opages = [...new Set(P.outfits.map((o) => o.page))];
    for (const pg of opages) {
      const os = P.outfits.filter((o) => o.page === pg);
      const kSel = el("select", { class: "input auto", onchange: (e) => { S.kPerPage[pg] = +e.target.value; replan(); draw(); } },
        [1, 2, 3, 4, 5, 6].map((k) => el("option", { value: k, selected: k === os.length }, k)));
      box.appendChild(el("div", { class: "row page-head" }, el("b", null, `Страница ${pg}`), el("span", { class: "muted" }, "образов на странице:"), kSel));
      box.appendChild(el("div", { class: "grid outfits small" }, os.map((o) => el("div", { class: "card" + (skipped(o) ? " dup" : "") }, planBoard(o),
        isDup(o) ? el("label", { class: "check small dup-note" }, el("input", { type: "checkbox", checked: S.forceDup.has(outfitKey(o)), onchange: (e) => { e.target.checked ? S.forceDup.add(outfitKey(o)) : S.forceDup.delete(outfitKey(o)); draw(); } }), " уже есть — всё равно добавить") : null))));
    }

    const bar = el("div", { class: "progress" }, el("div"));
    const msg = el("span", { class: "muted" });
    const saveBtn = el("button", { class: "btn primary big", onclick: () => save(saveBtn, bar, msg) }, `Сохранить в базу: ${newItems.filter((i) => !edit(i.key).sameAs).length} вещей и ${P.outfits.filter((o) => !skipped(o)).length} образов`);
    box.appendChild(el("div", { class: "save-bar" }, saveBtn, bar, msg));
    return box;
  }

  function importCard(it, pageCatId) {
    if (!it.isNew) {
      const ex = store.item.get(it.ref.slice(3));
      return el("div", { class: "card import-card known" },
        el("div", { class: "thumb" }, el("img", { src: urlFor(it.key), alt: "" })),
        el("div", { class: "card-body" }, el("div", { class: "muted small" }, "Уже в базе:"), el("b", null, ex ? store.itemLabel(ex) : "?")));
    }
    const ed = edit(it.key);
    const body = el("div", { class: "card-body" });
    const drawBody = () => {
      clear(body);
      if (it.weakId) {
        const sim = store.item.get(it.weakId.replace(/^db:/, ""));
        if (sim) body.appendChild(el("label", { class: "check similar" },
          el("input", { type: "checkbox", checked: ed.sameAs === sim.id, onchange: (e) => { ed.sameAs = e.target.checked ? sim.id : null; draw(); } }),
          el("img", { src: store.imgUrl(sim.image_path), alt: "" }), ` Это «${store.itemLabel(sim)}» из базы`));
      }
      if (ed.sameAs) return;
      body.append(
        el("input", { class: "input", placeholder: "Название", value: ed.name, oninput: (e) => (ed.name = e.target.value) }),
        subSelect(ed.subId, (e) => (ed.subId = e.target.value), pageCatId || null),
        el("select", { class: "input", onchange: (e) => (ed.status = e.target.value) },
          Object.entries(STATUS).filter(([k]) => k !== "no").map(([k, s]) => el("option", { value: k, selected: ed.status === k }, s.label))),
        el("div", { class: "muted small" }, `в образах: ${it.count}`));
    };
    drawBody();
    return el("div", { class: "card import-card" }, el("div", { class: "thumb" }, el("img", { src: urlFor(it.key), alt: "" })), body);
  }

  function planBoard(o) {
    const b = el("div", { class: "board" });
    [...o.entries].sort((a, b) => a.z - b.z).forEach((e, i) => {
      b.appendChild(el("img", { src: refImage(e.ref, e.overrideKey), alt: "", style: { left: e.x * 100 + "%", top: e.y * 100 + "%", width: e.w * 100 + "%", height: e.h * 100 + "%", zIndex: i + 1 } }));
    });
    return b;
  }

  async function save(btn, bar, msg) {
    const P = S.plan;
    const cid = S.target;
    btn.disabled = true;
    bar.style.display = "block";
    const toUpload = P.items.filter((i) => i.isNew && !edit(i.key).sameAs);
    const total = toUpload.length + P.overrides.length + 2;
    let done = 0;
    const tick = (m) => { done++; bar.firstChild.style.width = (done / total) * 100 + "%"; msg.textContent = m; };
    try {
      const idByRef = new Map();
      P.items.forEach((i) => { if (!i.isNew) idByRef.set(i.ref, i.ref.slice(3)); else if (edit(i.key).sameAs) idByRef.set(i.ref, edit(i.key).sameAs); });
      // вещи без подкатегории, но с выбранной категорией страницы — в подкатегорию «Другое» этой категории
      const otherSub = new Map();
      const subFor = async (it, ed) => {
        if (ed.subId) return ed.subId;
        const catId = it.source === "catalog" ? S.pageCat[it.page] : "";
        const cat = catId && store.cat.get(catId);
        if (!cat) return null;
        if (!otherSub.has(cat.id)) otherSub.set(cat.id, await store.ensureSub(cat.name, "Другое"));
        return otherSub.get(cat.id);
      };
      const rows = [];
      for (const it of toUpload) {
        const ed = edit(it.key);
        const subId = await subFor(it, ed);
        const id = uuid();
        const c = downscaleCanvas(rgbaToCanvas(it.rgba, it.w, it.h), 900);
        const path = `${cid}/items/${id}.png`;
        await store.api.upload(path, await canvasToBlob(c, "image/png"));
        rows.push({ id, client_id: cid, subcategory_id: subId, name: ed.name.trim(), image_path: path, sig: sigToB64(it.sig), aspect: it.aspect, status: ed.status, source: S.fileName });
        idByRef.set(it.ref, id);
        tick("Загружаю вещи…");
      }
      if (rows.length) await store.api.insert("items", rows);
      const viewPath = new Map();
      for (const ov of P.overrides) {
        const path = `${cid}/views/${uuid()}.png`;
        const c = downscaleCanvas(rgbaToCanvas(ov.rgba, ov.w, ov.h), 900);
        await store.api.upload(path, await canvasToBlob(c, "image/png"));
        viewPath.set(ov.key, path);
        tick("Загружаю фрагменты образов…");
      }
      const startSort = Math.max(0, ...store.outfitsOf(cid).map((o) => o.sort || 0));
      const startN = store.outfitsOf(cid).length;
      const outfits = [], entries = [];
      P.outfits.filter((o) => !skipped(o)).forEach((o, i) => {
        const id = uuid();
        outfits.push({ id, client_id: cid, name: `Образ ${startN + i + 1}`, source: S.fileName, sort: startSort + i + 1 });
        o.entries.forEach((e) => {
          const itemId = idByRef.get(e.ref);
          if (itemId) entries.push({ id: uuid(), outfit_id: id, item_id: itemId, image_path: e.overrideKey ? viewPath.get(e.overrideKey) : null, x: e.x, y: e.y, w: e.w, h: e.h, z: e.z });
        });
      });
      if (outfits.length) await store.api.insert("outfits", outfits);
      tick("Сохраняю образы…");
      if (entries.length) await store.api.insert("outfit_items", entries);
      tick("Готово");
      await store.load();
      store.emit();
      toast(`Добавлено вещей: ${rows.length}, образов: ${outfits.length}`);
      S.plan = null; S.ex = null;
      ctx.go("#/items");
    } catch (e) {
      console.error(e);
      msg.textContent = "Ошибка: " + e.message + ". Часть данных могла сохраниться — проверьте каталог.";
      btn.disabled = false;
    }
  }
}
