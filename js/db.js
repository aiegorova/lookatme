// Хранилище данных: Supabase (общая база) или демо-режим (данные только в этом браузере)

export const TABLES = ["clients", "categories", "subcategories", "reasons", "items", "outfits", "outfit_items"];
const BUCKET = "wardrobe";

export async function createBackend(cfg) {
  if (cfg && cfg.supabaseUrl && cfg.supabaseAnonKey) return supabaseBackend(cfg);
  return localBackend();
}

// ---------------- Supabase ----------------
async function supabaseBackend(cfg) {
  const { createClient } = await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.49.4/+esm");
  const sb = createClient(cfg.supabaseUrl.trim(), cfg.supabaseAnonKey.trim());
  const check = ({ error }) => {
    if (error) throw new Error(error.message || String(error));
  };
  return {
    mode: "supabase",
    async getUser() {
      const { data } = await sb.auth.getSession();
      return data.session ? data.session.user : null;
    },
    async login(email, password) {
      const { error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw new Error(error.message === "Invalid login credentials" ? "Неверная почта или пароль" : error.message);
    },
    async logout() {
      await sb.auth.signOut();
    },
    async loadAll() {
      const out = {};
      await Promise.all(
        TABLES.map(async (t) => {
          const rows = [];
          for (let from = 0; ; from += 1000) {
            const res = await sb.from(t).select("*").range(from, from + 999);
            check(res);
            rows.push(...res.data);
            if (res.data.length < 1000) break;
          }
          out[t] = rows;
        })
      );
      return out;
    },
    async insert(table, rows) {
      for (let i = 0; i < rows.length; i += 400) check(await sb.from(table).insert(rows.slice(i, i + 400)));
    },
    async update(table, id, patch) {
      check(await sb.from(table).update(patch).eq("id", id));
    },
    async remove(table, id) {
      check(await sb.from(table).delete().eq("id", id));
    },
    async removeWhere(table, col, value) {
      check(await sb.from(table).delete().eq(col, value));
    },
    async removeIds(table, ids) {
      for (let i = 0; i < ids.length; i += 200) check(await sb.from(table).delete().in("id", ids.slice(i, i + 200)));
    },
    async upload(path, blob) {
      check(await sb.storage.from(BUCKET).upload(path, blob, { contentType: blob.type || "image/png", upsert: true }));
      return path;
    },
    async removeFiles(paths) {
      if (paths.length) await sb.storage.from(BUCKET).remove(paths);
    },
    url(path) {
      if (!path) return "";
      return sb.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
    },
  };
}

// ---------------- Демо-режим (IndexedDB) ----------------
function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open("wardrobe-demo", 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore("rows");
      r.result.createObjectStore("files");
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
function tx(db, store, mode, fn) {
  return new Promise((res, rej) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    const out = fn(s);
    t.oncomplete = () => res(out instanceof IDBRequest ? out.result : out);
    t.onerror = () => rej(t.error);
  });
}

async function localBackend() {
  const db = await idb();
  const data = {};
  for (const t of TABLES) data[t] = (await tx(db, "rows", "readonly", (s) => s.get(t))) || [];
  const urls = new Map();
  const keys = await tx(db, "files", "readonly", (s) => s.getAllKeys());
  for (const k of keys) {
    const blob = await tx(db, "files", "readonly", (s) => s.get(k));
    if (blob) urls.set(k, URL.createObjectURL(blob));
  }
  const save = (t) => tx(db, "rows", "readwrite", (s) => s.put(data[t], t));
  const FK = {
    subcategories: [["category_id", "categories", "cascade"]],
    items: [["client_id", "clients", "cascade"], ["subcategory_id", "subcategories", "null"], ["reason_id", "reasons", "null"]],
    outfits: [["client_id", "clients", "cascade"]],
    outfit_items: [["outfit_id", "outfits", "cascade"], ["item_id", "items", "cascade"]],
  };
  async function cascade(table, ids) {
    for (const [child, fks] of Object.entries(FK))
      for (const [col, parent, how] of fks) {
        if (parent !== table) continue;
        const hit = data[child].filter((r) => ids.has(r[col]));
        if (!hit.length) continue;
        if (how === "null") hit.forEach((r) => (r[col] = null));
        else {
          data[child] = data[child].filter((r) => !ids.has(r[col]));
          await cascade(child, new Set(hit.map((r) => r.id)));
        }
        await save(child);
      }
  }
  return {
    mode: "local",
    async getUser() {
      return { email: "демо" };
    },
    async login() {},
    async logout() {},
    async loadAll() {
      return JSON.parse(JSON.stringify(data));
    },
    async insert(table, rows) {
      const now = new Date().toISOString();
      data[table].push(...rows.map((r) => ({ created_at: now, ...JSON.parse(JSON.stringify(r)) })));
      await save(table);
    },
    async update(table, id, patch) {
      const r = data[table].find((x) => x.id === id);
      if (r) Object.assign(r, JSON.parse(JSON.stringify(patch)));
      await save(table);
    },
    async remove(table, id) {
      data[table] = data[table].filter((x) => x.id !== id);
      await save(table);
      await cascade(table, new Set([id]));
    },
    async removeIds(table, ids) {
      const gone = new Set(ids);
      data[table] = data[table].filter((x) => !gone.has(x.id));
      await save(table);
      await cascade(table, gone);
    },
    async removeWhere(table, col, value) {
      const gone = new Set(data[table].filter((x) => x[col] === value).map((x) => x.id));
      data[table] = data[table].filter((x) => x[col] !== value);
      await save(table);
      await cascade(table, gone);
    },
    async upload(path, blob) {
      await tx(db, "files", "readwrite", (s) => s.put(blob, path));
      if (urls.has(path)) URL.revokeObjectURL(urls.get(path));
      urls.set(path, URL.createObjectURL(blob));
      return path;
    },
    async removeFiles(paths) {
      for (const p of paths) {
        await tx(db, "files", "readwrite", (s) => s.delete(p));
        urls.delete(p);
      }
    },
    url(path) {
      return urls.get(path) || "";
    },
  };
}
