// Данные приложения в памяти + операции записи
import { uuid, collator } from "./util.js";

export const DEFAULT_CATEGORIES = [
  ["Верх", ["Футболка", "Майка", "Топ", "Боди", "Лонгслив", "Блузка", "Рубашка", "Поло", "Свитер", "Водолазка", "Худи", "Кардиган", "Жилет", "Жакет", "Куртка", "Пальто"]],
  ["Низ", ["Джинсы", "Брюки", "Юбка", "Шорты", "Платье"]],
  ["Обувь", ["Кроссовки", "Кеды", "Балетки", "Лоферы", "Туфли", "Ботинки", "Сапоги"]],
  ["Аксессуары", ["Сумка", "Ремень", "Украшение", "Платок", "Головной убор"]],
];
export const DEFAULT_REASONS = ["Отсутствует в магазине", "Не нравится", "Не подошёл размер", "Слишком дорого", "Похожая вещь уже есть"];

// Верхняя одежда — для автоматической раскладки в конструкторе
export const OUTER = new Set(["Куртка", "Пальто", "Жакет", "Кардиган", "Жилет"]);

export class Store {
  constructor(backend) {
    this.api = backend;
    this.d = null;
    this.listeners = new Set();
  }
  onChange(fn) {
    this.listeners.add(fn);
  }
  emit() {
    this.reindex();
    this.listeners.forEach((f) => f());
  }
  async load() {
    this.d = await this.api.loadAll();
    this.reindex();
  }
  reindex() {
    const d = this.d;
    const by = (arr) => new Map(arr.map((r) => [r.id, r]));
    this.cat = by(d.categories);
    this.sub = by(d.subcategories);
    this.reason = by(d.reasons);
    this.item = by(d.items);
    this.outfit = by(d.outfits);
    this.client = by(d.clients);
    this.oiByOutfit = new Map();
    this.outfitsByItem = new Map();
    for (const oi of d.outfit_items) {
      if (!this.oiByOutfit.has(oi.outfit_id)) this.oiByOutfit.set(oi.outfit_id, []);
      this.oiByOutfit.get(oi.outfit_id).push(oi);
      if (!this.outfitsByItem.has(oi.item_id)) this.outfitsByItem.set(oi.item_id, new Set());
      this.outfitsByItem.get(oi.item_id).add(oi.outfit_id);
    }
    const c = collator();
    d.categories.sort((a, b) => a.sort - b.sort || c.compare(a.name, b.name));
    d.subcategories.sort((a, b) => a.sort - b.sort || c.compare(a.name, b.name));
    d.reasons.sort((a, b) => a.sort - b.sort || c.compare(a.name, b.name));
    d.clients.sort((a, b) => c.compare(a.name, b.name));
  }

  // ---- выборки ----
  subsOf(catId) {
    return this.d.subcategories.filter((s) => s.category_id === catId);
  }
  catOfItem(it) {
    const s = this.sub.get(it.subcategory_id);
    return s ? this.cat.get(s.category_id) : null;
  }
  itemsOf(clientId) {
    return this.d.items.filter((i) => i.client_id === clientId);
  }
  outfitsOf(clientId) {
    return this.d.outfits
      .filter((o) => o.client_id === clientId)
      .sort((a, b) => a.sort - b.sort || String(a.created_at).localeCompare(String(b.created_at)));
  }
  entriesOf(outfitId) {
    return (this.oiByOutfit.get(outfitId) || []).slice().sort((a, b) => a.z - b.z);
  }
  outfitItemIds(outfitId) {
    return [...new Set(this.entriesOf(outfitId).map((e) => e.item_id))];
  }
  imgUrl(path) {
    return this.api.url(path);
  }
  itemLabel(it) {
    const s = this.sub.get(it.subcategory_id);
    return it.name || (s ? s.name : "Без названия");
  }

  // ---- запись ----
  async insert(table, rows) {
    rows = rows.map((r) => ({ id: uuid(), ...r }));
    await this.api.insert(table, rows);
    const now = new Date().toISOString();
    this.d[table].push(...rows.map((r) => ({ created_at: now, ...r })));
    this.emit();
    return rows;
  }
  async update(table, id, patch) {
    await this.api.update(table, id, patch);
    const r = this.d[table].find((x) => x.id === id);
    if (r) Object.assign(r, patch);
    this.emit();
  }
  async remove(table, id) {
    const files = this.filesOf(table, id);
    await this.api.remove(table, id);
    await this.load(); // каскадные удаления проще перечитать
    this.emit();
    // картинки, которые больше никому не нужны, убираем из хранилища
    const still = new Set([...this.d.items.map((i) => i.image_path), ...this.d.outfit_items.map((e) => e.image_path)]);
    const gone = files.filter((p) => p && !still.has(p));
    if (gone.length) this.api.removeFiles(gone).catch(() => {});
  }
  // какие файлы исчезнут вместе с записью (с учётом каскада)
  filesOf(table, id) {
    const d = this.d;
    const ois = (pred) => d.outfit_items.filter(pred).map((e) => e.image_path);
    if (table === "items") return [this.item.get(id)?.image_path, ...ois((e) => e.item_id === id)];
    if (table === "outfits") return ois((e) => e.outfit_id === id);
    if (table === "clients") {
      const items = new Set(this.itemsOf(id).map((i) => i.id));
      return [...this.itemsOf(id).map((i) => i.image_path), ...ois((e) => items.has(e.item_id))];
    }
    return [];
  }
  async saveOutfit(outfit, entries) {
    // outfit: {id?, client_id, name, note}; entries: [{item_id, image_path, x,y,w,h,z}]
    let id = outfit.id;
    let oldRows = [];
    if (!id) {
      const maxSort = Math.max(0, ...this.outfitsOf(outfit.client_id).map((o) => o.sort || 0));
      [{ id }] = await this.insert("outfits", [{ client_id: outfit.client_id, name: outfit.name, note: outfit.note || null, source: "конструктор", sort: maxSort + 1 }]);
    } else {
      await this.api.update("outfits", id, { name: outfit.name, note: outfit.note || null });
      Object.assign(this.outfit.get(id), { name: outfit.name, note: outfit.note || null });
      oldRows = this.d.outfit_items.filter((x) => x.outfit_id === id);
    }
    const rows = entries.map((e, i) => ({
      id: uuid(), outfit_id: id, item_id: e.item_id, image_path: e.image_path || null,
      x: e.x, y: e.y, w: e.w, h: e.h, z: i,
    }));
    // сначала записываем новый состав, потом удаляем старый: при ошибке образ не останется пустым
    if (rows.length) await this.api.insert("outfit_items", rows);
    if (oldRows.length) await this.api.removeIds("outfit_items", oldRows.map((x) => x.id));
    const oldIds = new Set(oldRows.map((x) => x.id));
    this.d.outfit_items = this.d.outfit_items.filter((x) => !oldIds.has(x.id));
    this.d.outfit_items.push(...rows);
    this.emit();
    // фрагменты картинок, которые убрали из образа (кнопка «Целиком»), больше не нужны
    const still = new Set(this.d.outfit_items.map((e) => e.image_path));
    const gone = oldRows.map((x) => x.image_path).filter((p) => p && !still.has(p));
    if (gone.length) this.api.removeFiles(gone).catch(() => {});
    return id;
  }

  async ensureDefaults() {
    if (!this.d.categories.length) {
      const cats = DEFAULT_CATEGORIES.map(([name], i) => ({ id: uuid(), name, sort: i }));
      await this.api.insert("categories", cats);
      const subs = [];
      DEFAULT_CATEGORIES.forEach(([, list], i) => list.forEach((name, j) => subs.push({ id: uuid(), category_id: cats[i].id, name, sort: j })));
      await this.api.insert("subcategories", subs);
    }
    if (!this.d.reasons.length) {
      await this.api.insert("reasons", DEFAULT_REASONS.map((name, i) => ({ id: uuid(), name, sort: i })));
    }
    await this.load();
  }

  // Найти/создать подкатегорию по названиям
  async ensureSub(catName, subName) {
    if (!catName) return null;
    let cat = this.d.categories.find((c) => c.name.toLowerCase() === catName.toLowerCase());
    if (!cat) [cat] = await this.insert("categories", [{ name: catName, sort: this.d.categories.length }]);
    if (!subName) subName = "Другое";
    let sub = this.d.subcategories.find((s) => s.category_id === cat.id && s.name.toLowerCase() === subName.toLowerCase());
    if (!sub) [sub] = await this.insert("subcategories", [{ category_id: cat.id, name: subName, sort: 100 }]);
    return sub.id;
  }
}
