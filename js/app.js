import { el, clear, toast, modal, confirmDialog, promptDialog, STATUS, collator, uuid } from "./util.js";
import { createBackend } from "./db.js";
import { Store } from "./store.js";
import { renderBoard, boardEditor } from "./board.js";
import { prepareImageFile } from "./imageprep.js";
import { loadSeed } from "./seed.js";

const app = document.getElementById("app");
let store;
let clientId = localStorage.getItem("wardrobe.client") || null;
let dirty = false; // несохранённый образ
let suppressHash = false, lastHash = "";

// фильтры сохраняются между переходами
const F = { cat: "all", sub: "all", status: "all", q: "", outfitFilter: "all", pickCat: "all", pickQ: "", pickHave: false };

// ---------------- старт ----------------
async function start() {
  const cfg = window.WARDROBE_CONFIG || {};
  let backend;
  try {
    backend = await createBackend(cfg);
  } catch (e) {
    clear(app).appendChild(el("div", { class: "center-box" }, el("h1", null, "Не удалось подключиться"), el("p", null, String(e.message || e))));
    return;
  }
  const user = await backend.getUser();
  if (!user) return showLogin(backend);
  await boot(backend, user);
}

function showLogin(backend) {
  const email = el("input", { class: "input", type: "email", placeholder: "Почта", autocomplete: "username" });
  const pass = el("input", { class: "input", type: "password", placeholder: "Пароль", autocomplete: "current-password" });
  const err = el("p", { class: "error" });
  const go = async () => {
    err.textContent = "";
    try {
      await backend.login(email.value.trim(), pass.value);
      await boot(backend, await backend.getUser());
    } catch (e) {
      err.textContent = e.message;
    }
  };
  pass.addEventListener("keydown", (e) => e.key === "Enter" && go());
  clear(app).appendChild(
    el("div", { class: "center-box" },
      el("div", { class: "logo big" }, "Гардероб"),
      el("p", { class: "muted" }, "Войдите, чтобы открыть каталог"),
      email, pass,
      el("button", { class: "btn primary wide", onclick: go }, "Войти"),
      err)
  );
  email.focus();
}

async function boot(backend, user) {
  store = new Store(backend);
  clear(app).appendChild(el("div", { class: "center-box" }, el("p", { class: "muted" }, "Загрузка…")));
  try {
    await store.load();
    await store.ensureDefaults();
  } catch (e) {
    clear(app).appendChild(el("div", { class: "center-box" }, el("h1", null, "Ошибка базы"), el("p", null, e.message),
      el("p", { class: "muted" }, "Проверьте, что SQL из файла supabase/schema.sql выполнен в Supabase.")));
    return;
  }
  store.user = user;
  window.addEventListener("hashchange", () => {
    if (suppressHash) { suppressHash = false; return; }
    if (dirty) {
      if (!confirm("Образ не сохранён. Уйти без сохранения?")) { suppressHash = true; location.hash = lastHash; return; }
      dirty = false;
    }
    route();
  });
  window.addEventListener("beforeunload", (e) => { if (dirty) { e.preventDefault(); e.returnValue = ""; } });
  // подтягиваем изменения второго пользователя при возвращении на вкладку
  document.addEventListener("visibilitychange", async () => {
    if (document.visibilityState === "visible" && !dirty && !busy() && !document.querySelector(".modal-back")) {
      try { await store.load(); route(); } catch {}
    }
  });
  route();
}

function pickClient() {
  const cs = store.d.clients;
  if (!cs.length) return null;
  if (!clientId || !store.client.get(clientId)) clientId = cs[0].id;
  localStorage.setItem("wardrobe.client", clientId);
  return clientId;
}

// на экранах загрузки и выгрузки не перерисовываем страницу сами: там может идти долгая работа
const busy = () => /^#\/?(import|export)/.test(location.hash);

// ошибки, которые не поймал конкретный обработчик, показываем, а не теряем молча
window.addEventListener("unhandledrejection", (e) => toast("Ошибка: " + (e.reason?.message || e.reason), "error"));

// ---------------- каркас ----------------
const NAV = [
  ["items", "Вещи", "items"],
  ["outfits", "Образы", "outfits"],
  ["outfit/new", "Новый образ", "new"],
  ["import", "Загрузить PDF", "import"],
  ["export", "Выгрузка", "export"],
  ["settings", "Настройки", "settings"],
];

function shell(active, content) {
  const sel = el("select", { class: "client-select", title: "Клиент", onchange: (e) => { clientId = e.target.value; localStorage.setItem("wardrobe.client", clientId); route(); } },
    store.d.clients.map((c) => el("option", { value: c.id, selected: c.id === clientId }, c.name)));
  const header = el("header", { class: "top" },
    el("a", { class: "logo", href: "#/items" }, "Гардероб"),
    sel,
    el("nav", null, NAV.map(([h, t, k]) => el("a", { href: "#/" + h, class: active === k ? "on" : "" }, t))),
    el("div", { class: "user" },
      store.api.mode === "local" ? el("span", { class: "demo-tag", title: "Данные хранятся только в этом браузере. Подключите Supabase в config.js" }, "демо-режим") : el("span", { class: "muted" }, store.user?.email || ""),
      store.api.mode === "supabase" ? el("button", { class: "btn sm", onclick: async () => { await store.api.logout(); location.reload(); } }, "Выйти") : null)
  );
  clear(app).append(header, el("main", null, content));
}

function route() {
  const hash = location.hash.replace(/^#\/?/, "") || "items";
  const [path, qs] = hash.split("?");
  const params = new URLSearchParams(qs || "");
  const parts = path.split("/");
  lastHash = location.hash;
  if (!pickClient()) return welcome();
  window.scrollTo(0, 0);
  switch (parts[0]) {
    case "outfits": return viewOutfits(params.get("item"));
    case "outfit": return viewOutfitEditor(parts[1], params.get("item"));
    case "import": return import("./importer.js").then((m) => shell("import", m.viewImport(store, clientId, ctx)));
    case "export": return import("./exporter.js").then((m) => shell("export", m.viewExport(store, clientId, ctx)));
    case "settings": return viewSettings();
    default: return viewItems();
  }
}

// контекст для модулей импорта/выгрузки
const ctx = {
  go: (h) => (location.hash = h),
  refresh: () => route(),
  itemThumb: (it) => itemThumb(it),
};

// ---------------- первый запуск ----------------
function welcome() {
  const bar = el("div", { class: "progress" }, el("div"));
  const msg = el("p", { class: "muted" });
  const run = async () => {
    btns.style.display = "none";
    bar.style.display = "block";
    try {
      clientId = await loadSeed(store, "seed/alena/", (p, m) => { bar.firstChild.style.width = p * 100 + "%"; msg.textContent = m; });
      localStorage.setItem("wardrobe.client", clientId);
      toast("Данные Алены загружены");
      location.hash = "#/items";
      route();
    } catch (e) {
      msg.textContent = "Ошибка: " + e.message;
      btns.style.display = "";
    }
  };
  const btns = el("div", { class: "col" },
    el("button", { class: "btn primary wide", onclick: run }, "Загрузить Алену Ермилову из презентации (52 вещи, 61 образ)"),
    el("button", { class: "btn wide", onclick: async () => {
      const name = await promptDialog("Имя клиента", "", "Создать");
      if (!name) return;
      const [c] = await store.insert("clients", [{ name }]);
      clientId = c.id;
      route();
    } }, "Начать с пустого клиента"));
  clear(app).appendChild(el("div", { class: "center-box" },
    el("div", { class: "logo big" }, "Гардероб"),
    el("p", null, "База пока пустая."),
    btns, bar, msg));
}

// ---------------- вещи ----------------
function statusPill(it) {
  const s = STATUS[it.status] || STATUS.have;
  return el("span", { class: "pill " + s.cls }, s.label);
}

function itemThumb(it, { onclick, small } = {}) {
  return el("div", { class: "thumb" + (small ? " small" : ""), onclick },
    el("img", { src: store.imgUrl(it.image_path), alt: "", loading: "lazy", draggable: false }));
}

function filteredItems() {
  const c = collator();
  let list = store.itemsOf(clientId);
  if (F.cat === "none") list = list.filter((i) => !store.sub.get(i.subcategory_id));
  else if (F.cat !== "all") list = list.filter((i) => store.sub.get(i.subcategory_id)?.category_id === F.cat);
  if (F.sub !== "all") list = list.filter((i) => i.subcategory_id === F.sub);
  if (F.status !== "all") list = list.filter((i) => i.status === F.status);
  if (F.q) {
    const q = F.q.toLowerCase();
    list = list.filter((i) => [i.name, i.note, store.sub.get(i.subcategory_id)?.name, store.reason.get(i.reason_id)?.name].join(" ").toLowerCase().includes(q));
  }
  const catSort = (i) => { const s = store.sub.get(i.subcategory_id); const ct = s && store.cat.get(s.category_id); return [ct ? ct.sort : 99, s ? s.sort : 999]; };
  return list.sort((a, b) => { const A = catSort(a), B = catSort(b); return A[0] - B[0] || A[1] - B[1] || c.compare(a.name, b.name); });
}

function viewItems() {
  const all = store.itemsOf(clientId);
  const grid = el("div", { class: "grid items" });
  const countEl = el("span", { class: "muted" });

  const drawGrid = () => {
    clear(grid);
    const list = filteredItems();
    countEl.textContent = `${list.length} из ${all.length}`;
    if (!list.length) grid.appendChild(el("p", { class: "muted" }, "Ничего не найдено"));
    for (const it of list) grid.appendChild(itemCard(it, () => viewItems()));
  };

  const cats = store.d.categories;
  const catTabs = el("div", { class: "tabs" },
    [["all", "Все"], ...cats.map((c) => [c.id, c.name]), ...(all.some((i) => !store.sub.get(i.subcategory_id)) ? [["none", "Без категории"]] : [])].map(([id, name]) => {
      const n = id === "all" ? all.length : id === "none" ? all.filter((i) => !store.sub.get(i.subcategory_id)).length : all.filter((i) => store.sub.get(i.subcategory_id)?.category_id === id).length;
      return el("button", { class: "tab" + (F.cat === id ? " on" : ""), onclick: () => { F.cat = id; F.sub = "all"; viewItems(); } }, name, el("small", null, n));
    }));
  let subChips = null;
  if (F.cat !== "all" && F.cat !== "none") {
    const subs = store.subsOf(F.cat).filter((s) => all.some((i) => i.subcategory_id === s.id));
    subChips = el("div", { class: "chips" },
      el("button", { class: "chip" + (F.sub === "all" ? " on" : ""), onclick: () => { F.sub = "all"; viewItems(); } }, "Все"),
      subs.map((s) => el("button", { class: "chip" + (F.sub === s.id ? " on" : ""), onclick: () => { F.sub = s.id; viewItems(); } }, s.name, el("small", null, all.filter((i) => i.subcategory_id === s.id).length))));
  }
  const statusChips = el("div", { class: "chips" },
    [["all", "Любой статус"], ["have", "Есть"], ["wait", "Ждём"], ["no", "Нет"]].map(([k, t]) =>
      el("button", { class: "chip" + (F.status === k ? " on" : "") + (k !== "all" ? " " + STATUS[k].cls : ""), onclick: () => { F.status = k; viewItems(); } }, t,
        k !== "all" ? el("small", null, all.filter((i) => i.status === k).length) : null)));
  const search = el("input", { class: "input search", placeholder: "Поиск по названию, причине, заметке", value: F.q, oninput: (e) => { F.q = e.target.value; drawGrid(); } });

  shell("items", el("div", null,
    el("div", { class: "toolbar" }, search, statusChips, el("div", { class: "spacer" }), countEl,
      el("button", { class: "btn primary", onclick: () => itemDialog(null) }, "+ Добавить вещь")),
    catTabs, subChips, grid));
  drawGrid();
}

function itemCard(it, redraw) {
  const nOut = (store.outfitsByItem.get(it.id) || new Set()).size;
  const sub = store.sub.get(it.subcategory_id);
  const statusSel = el("select", { class: "status-select " + STATUS[it.status].cls, title: "Статус", onclick: (e) => e.stopPropagation(),
    onchange: async (e) => {
      const v = e.target.value;
      if (v === "no") {
        e.target.value = it.status;
        const r = await reasonDialog(it);
        if (!r) return;
        await store.update("items", it.id, { status: "no", reason_id: r });
      } else await store.update("items", it.id, { status: v, reason_id: null });
      redraw();
    } },
    Object.entries(STATUS).map(([k, s]) => el("option", { value: k, selected: it.status === k }, s.label)));
  return el("div", { class: "card item-card" },
    itemThumb(it, { onclick: () => itemDialog(it) }),
    el("div", { class: "card-body" },
      el("div", { class: "name", onclick: () => itemDialog(it) }, store.itemLabel(it)),
      el("div", { class: "meta" }, sub ? sub.name : "без категории"),
      el("div", { class: "row between" }, statusSel,
        nOut ? el("a", { class: "link", href: "#/outfits?item=" + it.id }, `${nOut} ${plural(nOut, "образ", "образа", "образов")}`) : el("span", { class: "muted small" }, "нет в образах")),
      it.status === "no" && it.reason_id ? el("div", { class: "reason" }, store.reason.get(it.reason_id)?.name || "") : null));
}

function plural(n, a, b, c) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return a;
  if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return b;
  return c;
}

// Выбор причины «Нет» (с добавлением новой)
function reasonDialog(it) {
  return new Promise((resolve) => {
    let done = false;
    const list = el("div", { class: "col" });
    const draw = () => {
      clear(list);
      store.d.reasons.forEach((r) => list.appendChild(el("button", { class: "btn wide left" + (it && it.reason_id === r.id ? " primary" : ""), onclick: () => { done = true; m.close(); resolve(r.id); } }, r.name)));
      list.appendChild(el("button", { class: "btn wide left ghost", onclick: async () => {
        const name = await promptDialog("Новая причина", "", "Добавить");
        if (!name) return;
        const [r] = await store.insert("reasons", [{ name, sort: store.d.reasons.length }]);
        done = true; m.close(); resolve(r.id);
      } }, "+ Другая причина…"));
    };
    draw();
    const m = modal("Почему нет?", list, { onClose: () => { if (!done) resolve(null); } });
  });
}

function subSelect(value, onchange) {
  return el("select", { class: "input", onchange },
    el("option", { value: "" }, "— без категории —"),
    store.d.categories.map((c) => el("optgroup", { label: c.name }, store.subsOf(c.id).map((s) => el("option", { value: s.id, selected: s.id === value }, s.name)))));
}

// Карточка вещи: просмотр / редактирование / добавление
function itemDialog(it) {
  const isNew = !it;
  const v = it ? { ...it } : { name: "", subcategory_id: F.sub !== "all" ? F.sub : "", status: "have", reason_id: null, note: "", link: "" };
  let prepared = null;
  const img = el("img", { src: it ? store.imgUrl(it.image_path) : "", alt: "" });
  const imgBox = el("div", { class: "big-thumb" + (it ? "" : " empty") }, img, it ? null : el("span", null, "Выберите фото"));
  const removeBg = el("input", { type: "checkbox", checked: true });
  const file = el("input", { type: "file", accept: "image/*", style: { display: "none" }, onchange: async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    prepared = await prepareImageFile(f, { removeWhite: removeBg.checked });
    img.src = prepared.canvas.toDataURL();
    imgBox.classList.remove("empty");
    imgBox.querySelector("span")?.remove();
  } });
  imgBox.addEventListener("click", () => file.click());

  const name = el("input", { class: "input", value: v.name, placeholder: "Например: Джинсы прямые голубые" });
  const sub = subSelect(v.subcategory_id);
  const reasonSel = el("select", { class: "input" },
    el("option", { value: "" }, "— выберите причину —"),
    store.d.reasons.map((r) => el("option", { value: r.id, selected: r.id === v.reason_id }, r.name)));
  const addReason = el("button", { class: "btn sm", onclick: async () => {
    const n = await promptDialog("Новая причина", "", "Добавить");
    if (!n) return;
    const [r] = await store.insert("reasons", [{ name: n, sort: store.d.reasons.length }]);
    reasonSel.appendChild(el("option", { value: r.id, selected: true }, r.name));
  } }, "+ причина");
  const reasonRow = el("div", { class: "field" }, el("label", null, "Причина"), el("div", { class: "row" }, reasonSel, addReason));
  const statusSeg = el("div", { class: "seg" });
  const drawSeg = () => {
    clear(statusSeg);
    Object.entries(STATUS).forEach(([k, s]) => statusSeg.appendChild(el("button", { class: (v.status === k ? "on " : "") + s.cls, onclick: () => { v.status = k; drawSeg(); } }, s.label)));
    reasonRow.style.display = v.status === "no" ? "" : "none";
  };
  drawSeg();
  const note = el("textarea", { class: "input", rows: 2, placeholder: "Размер, цвет, магазин…" }, v.note || "");
  const link = el("input", { class: "input", value: v.link || "", placeholder: "https://…" });

  const save = async () => {
    if (v.status === "no" && !reasonSel.value) { toast("Укажите причину, почему вещи нет", "error"); return; }
    if (isNew && !prepared) { toast("Добавьте фото вещи", "error"); return; }
    const patch = { name: name.value.trim(), subcategory_id: sub.value || null, status: v.status, reason_id: v.status === "no" ? reasonSel.value : null, note: note.value.trim() || null, link: link.value.trim() || null };
    try {
      saveBtn.disabled = true;
      if (prepared) {
        const id = it ? it.id : uuid();
        const path = `${clientId}/items/${id}-${Date.now().toString(36)}.png`;
        await store.api.upload(path, prepared.blob);
        Object.assign(patch, { image_path: path, sig: prepared.sig, aspect: prepared.aspect });
        if (isNew) await store.insert("items", [{ id, client_id: clientId, source: "вручную", ...patch }]);
        else { const old = it.image_path; await store.update("items", it.id, patch); if (old) store.api.removeFiles([old]).catch(() => {}); }
      } else await store.update("items", it.id, patch);
      m.close();
      toast("Сохранено");
      route();
    } catch (e) {
      saveBtn.disabled = false;
      toast("Ошибка: " + e.message, "error");
    }
  };
  const saveBtn = el("button", { class: "btn primary", onclick: save }, isNew ? "Добавить" : "Сохранить");
  const nOut = it ? (store.outfitsByItem.get(it.id) || new Set()).size : 0;
  const m = modal(isNew ? "Новая вещь" : store.itemLabel(it), el("div", { class: "item-dialog" },
    el("div", null, imgBox, file,
      el("label", { class: "check" }, removeBg, " убирать белый фон у нового фото"),
      el("button", { class: "btn sm", onclick: () => file.click() }, it ? "Заменить фото" : "Выбрать фото")),
    el("div", { class: "form" },
      el("div", { class: "field" }, el("label", null, "Название"), name),
      el("div", { class: "field" }, el("label", null, "Категория"), sub),
      el("div", { class: "field" }, el("label", null, "Статус"), statusSeg),
      reasonRow,
      el("div", { class: "field" }, el("label", null, "Заметка"), note),
      el("div", { class: "field" }, el("label", null, "Ссылка на магазин"), link, v.link && /^https:\/\//.test(v.link) ? el("a", { class: "link small", href: v.link, target: "_blank", rel: "noopener" }, "открыть") : null),
      it ? el("div", { class: "row wrap" },
        el("a", { class: "btn", href: "#/outfits?item=" + it.id, onclick: () => m.close() }, `Образы с этой вещью (${nOut})`),
        el("a", { class: "btn", href: "#/outfit/new?item=" + it.id, onclick: () => m.close() }, "Составить образ с ней")) : null,
      el("div", { class: "row end" },
        it ? el("button", { class: "btn danger ghost", onclick: async () => {
          if (!(await confirmDialog(`Удалить «${store.itemLabel(it)}»?${nOut ? ` Вещь пропадёт из ${nOut} ${plural(nOut, "образа", "образов", "образов")}.` : ""}`))) return;
          await store.remove("items", it.id);
          m.close(); toast("Удалено"); route();
        } }, "Удалить") : null,
        el("div", { class: "spacer" }),
        saveBtn))), { wide: true });
  if (isNew) setTimeout(() => name.focus(), 30);
}

// ---------------- образы ----------------
function missingCount(outfitId) {
  return store.outfitItemIds(outfitId).filter((id) => store.item.get(id)?.status !== "have").length;
}

function outfitCard(o, highlight) {
  const miss = missingCount(o.id);
  return el("a", { class: "card outfit-card", href: "#/outfit/" + o.id },
    renderBoard(store, store.entriesOf(o.id), { highlight }),
    el("div", { class: "card-body row between" },
      el("span", { class: "name" }, o.name || "Без названия"),
      miss ? el("span", { class: "pill st-no", title: "Вещей со статусом «Нет» или «Ждём»" }, `не хватает ${miss}`) : el("span", { class: "pill st-have" }, "всё есть")));
}

function viewOutfits(itemId) {
  const item = itemId ? store.item.get(itemId) : null;
  let list = store.outfitsOf(clientId);
  if (item) list = list.filter((o) => (store.outfitsByItem.get(item.id) || new Set()).has(o.id));
  if (F.outfitFilter === "full") list = list.filter((o) => !missingCount(o.id));
  if (F.outfitFilter === "missing") list = list.filter((o) => missingCount(o.id));
  const grid = el("div", { class: "grid outfits" }, list.map((o) => outfitCard(o, item?.id)));
  if (!list.length) grid.appendChild(el("p", { class: "muted" }, item ? "С этой вещью образов пока нет." : "Образов пока нет."));
  const filterSel = el("select", { class: "input auto", onchange: (e) => { F.outfitFilter = e.target.value; viewOutfits(itemId); } },
    [["all", "Все образы"], ["full", "Только где всё есть"], ["missing", "Где чего-то не хватает"]].map(([k, t]) => el("option", { value: k, selected: F.outfitFilter === k }, t)));
  shell("outfits", el("div", null,
    el("div", { class: "toolbar" },
      item ? el("div", { class: "filter-item" }, itemThumb(item, { small: true }),
        el("div", null, el("div", { class: "muted small" }, "Образы с вещью"), el("b", null, store.itemLabel(item)), " ", statusPill(item)),
        el("a", { class: "icon-btn", href: "#/outfits", title: "Сбросить" }, "✕"))
        : el("button", { class: "btn", onclick: async () => { const it = await pickItemDialog(); if (it) location.hash = "#/outfits?item=" + it.id; } }, "Образы с конкретной вещью…"),
      filterSel,
      el("div", { class: "spacer" }),
      el("span", { class: "muted" }, `${list.length} ${plural(list.length, "образ", "образа", "образов")}`),
      el("a", { class: "btn primary", href: "#/outfit/new" + (item ? "?item=" + item.id : "") }, "+ Новый образ")),
    grid));
}

// Панель выбора вещей (для конструктора и диалога)
function itemPicker(onPick, { markIds } = {}) {
  const box = el("div", { class: "picker" });
  const grid = el("div", { class: "picker-grid" });
  const draw = () => {
    clear(grid);
    const c = collator();
    let list = store.itemsOf(clientId);
    if (F.pickCat !== "all") list = list.filter((i) => store.sub.get(i.subcategory_id)?.category_id === F.pickCat);
    if (F.pickHave) list = list.filter((i) => i.status === "have");
    if (F.pickQ) { const q = F.pickQ.toLowerCase(); list = list.filter((i) => (i.name + " " + (store.sub.get(i.subcategory_id)?.name || "")).toLowerCase().includes(q)); }
    const key = (i) => { const s = store.sub.get(i.subcategory_id); return [s ? store.cat.get(s.category_id)?.sort ?? 99 : 99, s ? s.sort : 999]; };
    list.sort((a, b) => { const A = key(a), B = key(b); return A[0] - B[0] || A[1] - B[1] || c.compare(a.name, b.name); });
    for (const it of list) {
      grid.appendChild(el("button", { class: "pick" + (it.status !== "have" ? " missing" : "") + (markIds && markIds().has(it.id) ? " used" : ""), title: store.itemLabel(it) + " — " + STATUS[it.status].label, onclick: () => { onPick(it); draw(); } },
        el("img", { src: store.imgUrl(it.image_path), loading: "lazy", alt: "", draggable: false }),
        it.status !== "have" ? el("span", { class: "pill tiny " + STATUS[it.status].cls }, STATUS[it.status].label) : null));
    }
    if (!list.length) grid.appendChild(el("p", { class: "muted" }, "Нет вещей"));
  };
  box.append(
    el("div", { class: "tabs small" }, [["all", "Все"], ...store.d.categories.map((c) => [c.id, c.name])].map(([id, n]) =>
      el("button", { class: "tab" + (F.pickCat === id ? " on" : ""), onclick: (e) => { F.pickCat = id; box.querySelectorAll(".tab").forEach((t) => t.classList.remove("on")); e.currentTarget.classList.add("on"); draw(); } }, n))),
    el("div", { class: "row" },
      el("input", { class: "input", placeholder: "Поиск", value: F.pickQ, oninput: (e) => { F.pickQ = e.target.value; draw(); } }),
      el("label", { class: "check nowrap" }, el("input", { type: "checkbox", checked: F.pickHave, onchange: (e) => { F.pickHave = e.target.checked; draw(); } }), " только «Есть»")),
    grid);
  draw();
  box.redraw = draw;
  return box;
}

function pickItemDialog() {
  return new Promise((resolve) => {
    let done = false;
    const m = modal("Выберите вещь", itemPicker((it) => { done = true; m.close(); resolve(it); }), { wide: true, onClose: () => { if (!done) resolve(null); } });
  });
}

function viewOutfitEditor(id, withItem) {
  const isNew = !id || id === "new";
  const o = isNew ? { client_id: clientId, name: "" } : store.outfit.get(id);
  if (!o) { location.hash = "#/outfits"; return; }
  const entries = isNew ? [] : store.entriesOf(o.id).filter((e) => store.item.get(e.item_id)).map((e) => ({ item_id: e.item_id, image_path: e.image_path, x: e.x, y: e.y, w: e.w, h: e.h }));
  dirty = false;
  const listBox = el("div", { class: "outfit-list" });
  const drawList = () => {
    clear(listBox);
    const ids = [...new Set(entries.map((e) => e.item_id))];
    ids.forEach((iid) => {
      const it = store.item.get(iid);
      if (!it) return;
      listBox.appendChild(el("div", { class: "row li" }, itemThumb(it, { small: true }), el("span", { class: "grow" }, store.itemLabel(it)), statusPill(it),
        it.status === "no" && it.reason_id ? el("span", { class: "muted small" }, store.reason.get(it.reason_id)?.name) : null));
    });
  };
  const ed = boardEditor(store, entries, () => { dirty = true; drawList(); picker.redraw(); });
  const usedIds = () => new Set(entries.map((e) => e.item_id));
  const picker = itemPicker((it) => ed.add(it), { markIds: usedIds });
  if (isNew && withItem && store.item.get(withItem)) { ed.add(store.item.get(withItem)); dirty = false; }
  const name = el("input", { class: "input title-input", value: o.name || "", placeholder: "Название образа", oninput: () => (dirty = true) });

  const save = async () => {
    if (!entries.length) { toast("Добавьте хотя бы одну вещь", "error"); return; }
    try {
      const nm = name.value.trim() || `Образ ${store.outfitsOf(clientId).length + (isNew ? 1 : 0)}`;
      const newId = await store.saveOutfit({ id: isNew ? null : o.id, client_id: clientId, name: nm }, entries);
      dirty = false;
      toast("Образ сохранён");
      if (isNew) location.hash = "#/outfit/" + newId;
    } catch (e) {
      toast("Ошибка: " + e.message, "error");
    }
  };
  drawList();
  shell(isNew ? "new" : "outfits", el("div", { class: "editor-layout" },
    el("div", { class: "editor-main" },
      el("div", { class: "toolbar" },
        el("a", { class: "btn", href: "#/outfits" }, "← Образы"),
        name,
        el("button", { class: "btn primary", onclick: save }, "Сохранить"),
        !isNew ? el("button", { class: "btn", onclick: async () => {
          const nid = await store.saveOutfit({ client_id: clientId, name: (name.value || o.name) + " (копия)" }, entries.map((e) => ({ ...e })));
          dirty = false; toast("Копия создана"); location.hash = "#/outfit/" + nid;
        } }, "Копия") : null,
        !isNew ? el("button", { class: "btn danger ghost", onclick: async () => {
          if (!(await confirmDialog("Удалить этот образ?"))) return;
          dirty = false;
          await store.remove("outfits", o.id);
          toast("Образ удалён"); location.hash = "#/outfits";
        } }, "Удалить") : null),
      ed.node,
      el("h3", null, "Вещи в образе"), listBox),
    el("aside", { class: "editor-side" }, el("h3", null, "Каталог — нажмите, чтобы добавить"), picker)));
}

// ---------------- настройки ----------------
function viewSettings() {
  const section = (title, ...c) => el("section", { class: "panel" }, el("h2", null, title), ...c);
  const rowItem = (label, onRename, onDelete, extra) => el("div", { class: "row li" }, el("span", { class: "grow" }, label), extra,
    el("button", { class: "btn sm", onclick: onRename }, "Переименовать"),
    onDelete ? el("button", { class: "btn sm danger ghost", onclick: onDelete }, "Удалить") : null);

  const clients = section("Клиенты",
    store.d.clients.map((c) => rowItem(c.name,
      async () => { const n = await promptDialog("Имя клиента", c.name); if (n) { await store.update("clients", c.id, { name: n }); viewSettings(); } },
      async () => {
        const n = store.itemsOf(c.id).length;
        if (!(await confirmDialog(`Удалить клиента «${c.name}» вместе с ${n} вещами и всеми образами?`))) return;
        await store.remove("clients", c.id); if (clientId === c.id) clientId = null; route();
      },
      el("span", { class: "muted small" }, `${store.itemsOf(c.id).length} вещей, ${store.outfitsOf(c.id).length} образов`))),
    el("button", { class: "btn", onclick: async () => { const n = await promptDialog("Имя клиента", "", "Добавить"); if (n) { const [c] = await store.insert("clients", [{ name: n }]); clientId = c.id; localStorage.setItem("wardrobe.client", c.id); viewSettings(); } } }, "+ Клиент"));

  const usedSub = (sid) => store.d.items.filter((i) => i.subcategory_id === sid).length;
  const cats = section("Категории и подкатегории",
    store.d.categories.map((c) => el("div", { class: "cat-block" },
      rowItem(el("b", null, c.name),
        async () => { const n = await promptDialog("Категория", c.name); if (n) { await store.update("categories", c.id, { name: n }); viewSettings(); } },
        async () => { if (!(await confirmDialog(`Удалить категорию «${c.name}»? Вещи из неё останутся «без категории».`))) return; await store.remove("categories", c.id); viewSettings(); }),
      el("div", { class: "chips" },
        store.subsOf(c.id).map((s) => el("span", { class: "chip static" },
          el("span", { class: "clickable", title: "Переименовать", onclick: async () => { const n = await promptDialog("Подкатегория", s.name); if (n) { await store.update("subcategories", s.id, { name: n }); viewSettings(); } } }, s.name),
          el("small", null, usedSub(s.id)),
          el("button", { class: "x", title: "Удалить", onclick: async () => {
            const u = usedSub(s.id);
            if (!(await confirmDialog(`Удалить подкатегорию «${s.name}»?${u ? ` ${u} вещей останутся без категории.` : ""}`))) return;
            await store.remove("subcategories", s.id); viewSettings();
          } }, "✕"))),
        el("button", { class: "chip add", onclick: async () => { const n = await promptDialog(`Новая подкатегория в «${c.name}»`, "", "Добавить"); if (n) { await store.insert("subcategories", [{ category_id: c.id, name: n, sort: store.subsOf(c.id).length }]); viewSettings(); } } }, "+ подкатегория")))),
    el("button", { class: "btn", onclick: async () => { const n = await promptDialog("Новая категория", "", "Добавить"); if (n) { await store.insert("categories", [{ name: n, sort: store.d.categories.length }]); viewSettings(); } } }, "+ Категория"));

  const reasons = section("Причины для статуса «Нет»",
    store.d.reasons.map((r) => rowItem(r.name,
      async () => { const n = await promptDialog("Причина", r.name); if (n) { await store.update("reasons", r.id, { name: n }); viewSettings(); } },
      async () => { if (!(await confirmDialog(`Удалить причину «${r.name}»?`))) return; await store.remove("reasons", r.id); viewSettings(); },
      el("span", { class: "muted small" }, store.d.items.filter((i) => i.reason_id === r.id).length || ""))),
    el("button", { class: "btn", onclick: async () => { const n = await promptDialog("Новая причина", "", "Добавить"); if (n) { await store.insert("reasons", [{ name: n, sort: store.d.reasons.length }]); viewSettings(); } } }, "+ Причина"));

  shell("settings", el("div", { class: "settings" }, clients, cats, reasons));
}

start();
