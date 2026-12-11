const BANNERS_IDB_NAME = 'loja_torres_banners_cache_v1';
const BANNERS_STORE = 'banners';
const BANNERS_KEY = 'active_banners';

let bannersDbPromise = null;
function openBannersDB() {
  if (bannersDbPromise) return bannersDbPromise;
  bannersDbPromise = new Promise((resolve) => {
    if (!window.indexedDB) return resolve(null);
    const req = indexedDB.open(BANNERS_IDB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(BANNERS_STORE)) {
        req.result.createObjectStore(BANNERS_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
  return bannersDbPromise;
}

export async function getCachedBanners() {
  const db = await openBannersDB();
  if (!db) return null;
  return new Promise((resolve) => {
    const tx = db.transaction(BANNERS_STORE, 'readonly');
    const req = tx.objectStore(BANNERS_STORE).get(BANNERS_KEY);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => resolve(null);
  });
}

export async function saveCachedBanners(banners) {
  const db = await openBannersDB();
  if (!db) return;
  try {
    const tx = db.transaction(BANNERS_STORE, 'readwrite');
    tx.objectStore(BANNERS_STORE).put(banners, BANNERS_KEY);
  } catch (e) {}
}

export async function getBanners(onlyActive = false) {
  try {
    const url = onlyActive ? '/api/banners?active=true' : '/api/banners';
    const res = await fetch(url);
    if (!res.ok) return [];
    return await res.json();
  } catch (e) {
    console.error('Erro ao buscar banners:', e);
    return [];
  }
}

export async function saveBannerToDB(banner) {
  const res = await fetch('/api/banners', {
    method: 'POST',
    body: JSON.stringify(banner),
    headers: { 'Content-Type': 'application/json' }
  });
  if (!res.ok) {
    const text = await res.text();
    let msg = res.statusText;
    try {
      const json = JSON.parse(text);
      if (json.error) msg = json.error;
    } catch (e) {
      if (text) msg = text;
    }
    throw new Error(`${res.status} - ${msg}`);
  }
  return await res.json();
}

export async function toggleBannerActiveInDB(id, active) {
  const res = await fetch('/api/banners', {
    method: 'PATCH',
    body: JSON.stringify({ id, active }),
    headers: { 'Content-Type': 'application/json' }
  });
  if (!res.ok) throw new Error('Erro ao atualizar status do banner');
  return await res.json();
}

export async function deleteBannerFromDB(id) {
  const res = await fetch('/api/banners', {
    method: 'DELETE',
    body: JSON.stringify({ id }),
    headers: { 'Content-Type': 'application/json' }
  });
  if (!res.ok) throw new Error('Erro ao deletar banner');
  return await res.json();
}
