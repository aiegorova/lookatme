// Загрузка стартовых данных (разобранная презентация Алены Ермиловой)
import { uuid } from "./util.js";

export async function loadSeed(store, base, onProgress = () => {}) {
  const seed = await (await fetch(base + "seed.json")).json();
  const [client] = await store.insert("clients", [{ name: seed.client.name }]);
  const cid = client.id;
  const total = seed.items.length + seed.overrides.length + 2;
  let done = 0;
  const step = (msg) => onProgress(++done / total, msg);

  const fetchBlob = async (file) => {
    const r = await fetch(base + file);
    if (!r.ok) throw new Error("Нет файла " + file);
    return r.blob();
  };
  const idByKey = new Map();
  const itemRows = [];
  for (const it of seed.items) {
    const id = uuid();
    const path = `${cid}/items/${id}.png`;
    await store.api.upload(path, await fetchBlob(it.file));
    const subId = await store.ensureSub(it.category, it.subcategory);
    itemRows.push({ id, client_id: cid, subcategory_id: subId, name: it.name, image_path: path, sig: it.sig, aspect: it.aspect, status: it.status || "have", source: seed.title || "PDF" });
    idByKey.set(it.key, id);
    step("Вещи: " + it.name);
  }
  await store.api.insert("items", itemRows);
  const viewPath = new Map();
  for (const ov of seed.overrides) {
    const path = `${cid}/views/${uuid()}.png`;
    await store.api.upload(path, await fetchBlob(ov.file));
    viewPath.set(ov.key, path);
    step("Фрагменты образов");
  }
  const outfits = [], entries = [];
  seed.outfits.forEach((o, i) => {
    const id = uuid();
    outfits.push({ id, client_id: cid, name: o.name, source: seed.title || "PDF", sort: i + 1 });
    o.entries.forEach((e) =>
      entries.push({ id: uuid(), outfit_id: id, item_id: idByKey.get(e.item), image_path: e.override ? viewPath.get(e.override) : null, x: e.x, y: e.y, w: e.w, h: e.h, z: e.z })
    );
  });
  await store.api.insert("outfits", outfits);
  step("Образы");
  await store.api.insert("outfit_items", entries.filter((e) => e.item_id));
  step("Готово");
  await store.load();
  store.emit();
  return cid;
}
