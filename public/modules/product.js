const fullProductCache = new Map();

// Busca produtos completos da Vercel API (Banco de Dados)
export async function getProducts() {
  try {
    const res = await fetch('/api/products');
    if (!res.ok) throw new Error('Falha ao buscar produtos');
    return await res.json();
  } catch (e) {
    console.error(e);
    return [];
  }
}

// Busca versão leve (apenas 1ª foto de capa + contagem) para carregamento rápido da vitrine
export async function getProductsLite() {
  try {
    const res = await fetch('/api/products?lite=1');
    if (!res.ok) throw new Error('Falha ao buscar produtos');
    return await res.json();
  } catch (e) {
    console.error(e);
    return [];
  }
}

// Busca apenas metadados sem imagens (ultra leve: ~10KB)
export async function getProductsMeta(nocache = true) {
  try {
    const url = nocache ? '/api/products?meta=1&nocache=1' : '/api/products?meta=1';
    const res = await fetch(url);
    if (!res.ok) throw new Error('Falha ao buscar produtos');
    return await res.json();
  } catch (e) {
    console.error(e);
    return [];
  }
}

// Busca lote de capas (thumbnails) em 1 única requisição
export async function getProductThumbsBatch(ids) {
  try {
    const param = ids === 'all' ? 'all' : (ids && ids.length ? ids.join(',') : '');
    if (!param) return {};
    const res = await fetch(`/api/products?thumbs=${encodeURIComponent(param)}`);
    if (!res.ok) return {};
    return await res.json();
  } catch (e) {
    console.error(e);
    return {};
  }
}

// Cache local rápido em IndexedDB para capas e fotos completas dos produtos
const IDB_NAME = 'loja_torres_cache_v2';
const IDB_THUMBS = 'thumbs';
const IDB_FULL = 'full_images';
const META_CACHE_KEY = 'loja_torres_meta_v1';

let dbPromise = null;
function openThumbDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    if (!window.indexedDB) return resolve(null);
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_THUMBS)) db.createObjectStore(IDB_THUMBS);
      if (!db.objectStoreNames.contains(IDB_FULL)) db.createObjectStore(IDB_FULL);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
  return dbPromise;
}

export function getCachedMeta() {
  try {
    const raw = localStorage.getItem(META_CACHE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

export function saveCachedMeta(products) {
  try {
    localStorage.setItem(META_CACHE_KEY, JSON.stringify(products));
  } catch (e) {}
}

export async function getCachedThumbs(ids) {
  const db = await openThumbDB();
  if (!db) return {};
  return new Promise((resolve) => {
    const tx = db.transaction(IDB_THUMBS, 'readonly');
    const store = tx.objectStore(IDB_THUMBS);
    const result = {};
    let pending = ids.length;
    if (!pending) return resolve(result);
    ids.forEach(id => {
      const r = store.get(String(id));
      r.onsuccess = () => {
        if (r.result) result[String(id)] = r.result;
        if (--pending === 0) resolve(result);
      };
      r.onerror = () => {
        if (--pending === 0) resolve(result);
      };
    });
  });
}

export async function saveCachedThumbs(thumbMap) {
  const db = await openThumbDB();
  if (!db) return;
  try {
    const tx = db.transaction(IDB_THUMBS, 'readwrite');
    const store = tx.objectStore(IDB_THUMBS);
    Object.entries(thumbMap).forEach(([id, dataUrl]) => {
      if (dataUrl) store.put(dataUrl, String(id));
    });
  } catch (e) {}
}

async function getCachedFullImages(id) {
  const db = await openThumbDB();
  if (!db) return null;
  return new Promise((resolve) => {
    const tx = db.transaction(IDB_FULL, 'readonly');
    const req = tx.objectStore(IDB_FULL).get(String(id));
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => resolve(null);
  });
}

async function saveCachedFullImages(id, images) {
  const db = await openThumbDB();
  if (!db || !images || !images.length) return;
  try {
    const tx = db.transaction(IDB_FULL, 'readwrite');
    tx.objectStore(IDB_FULL).put(images, String(id));
  } catch (e) {}
}

const inflightProductFetches = new Map();

// Busca produto completo por ID (com todas as fotos) com cache em memória + IndexedDB
export async function getProductById(id, bypassCache = false) {
  const key = String(id);
  if (!bypassCache && fullProductCache.has(key)) {
    return fullProductCache.get(key);
  }

  if (!bypassCache) {
    const cachedImgs = await getCachedFullImages(key);
    if (cachedImgs && cachedImgs.length) {
      const obj = { id: key, images: cachedImgs };
      fullProductCache.set(key, obj);
      return obj;
    }
  }

  if (!bypassCache && inflightProductFetches.has(key)) {
    return inflightProductFetches.get(key);
  }

  const fetchPromise = (async () => {
    try {
      const url = bypassCache
        ? `/api/products?id=${encodeURIComponent(key)}&nocache=1`
        : `/api/products?id=${encodeURIComponent(key)}`;
      const res = await fetch(url);
      if (!res.ok) return null;
      const data = await res.json();
      fullProductCache.set(key, data);
      if (data.images && data.images.length) {
        saveCachedFullImages(key, data.images);
      }
      return data;
    } catch (e) {
      console.error(e);
      return null;
    } finally {
      inflightProductFetches.delete(key);
    }
  })();

  if (!bypassCache) inflightProductFetches.set(key, fetchPromise);
  return fetchPromise;
}

export async function getGroups() {
  const products = await getProducts();
  const groups = new Set(products.map(p => p.group));
  return Array.from(groups);
}

// Renderiza na tela (HTML)
export function renderProducts(products) {
  const productList = document.getElementById('product-list');
  if (!productList) return;

  productList.innerHTML = '';

  const groupedProducts = {};
  products.forEach(product => {
    // Ajuste para pegar group ou group_name dependendo de como vem do banco
    const gName = product.group || product.group_name || 'Geral';
    if (!groupedProducts[gName]) groupedProducts[gName] = [];
    groupedProducts[gName].push(product);
  });

  Object.entries(groupedProducts).forEach(([group, groupProducts]) => {
    const groupSection = document.createElement('div');
    groupSection.className = 'product-group';
    groupSection.innerHTML = `<div class="group-header"><h2 class="group-title">${group}</h2></div>`;

    // Container para o slider funcionar
    const sliderContainer = document.createElement('div');
    sliderContainer.className = 'slider-container';

    const productsGrid = document.createElement('div');
    productsGrid.className = 'products-grid';

    groupProducts.forEach(product => {
      const card = document.createElement('div');
      card.className = 'product-card';
      const carousel = createCarousel(product);
      
      card.innerHTML = `
        ${carousel}
        <div class="product-info">
          <h3>${product.name}</h3>
          <p class="price">R$ ${parseFloat(product.price).toFixed(2)}</p>
          <button class="buy-button" data-id="${product.id}">Solicitar Produto</button>
        </div>
      `;

      productsGrid.appendChild(card);
      initializeCarousel(card, product.images ? product.images.length : 0);
    });

    sliderContainer.appendChild(productsGrid);
    groupSection.appendChild(sliderContainer);
    productList.appendChild(groupSection);
  });
}

// Funções auxiliares visuais e Carrossel
function createCarousel(product) {
  if (!product.images || !product.images.length) {
       // Imagem padrão se não houver
       return `<div class="product-carousel" data-product-id="${product.id}"><img src="https://via.placeholder.com/150" alt="${product.name}"></div>`;
  }
  
  return `
    <div class="product-carousel" data-product-id="${product.id}">
      <div class="carousel-images" style="width: ${product.images.length * 100}%">
        ${product.images.map(url => `
          <img src="${url}" alt="${product.name}" style="width: ${100 / product.images.length}%">
        `).join('')}
      </div>
      ${product.images.length > 1 ? `
        <button class="slider-btn prev" style="left:5px">&lt;</button>
        <button class="slider-btn next" style="right:5px">&gt;</button>
      ` : ''}
    </div>
  `;
}

function initializeCarousel(cardElement, imageCount) {
  if (imageCount <= 1) return;
  const carousel = cardElement.querySelector('.carousel-images');
  const prevBtn = cardElement.querySelector('.slider-btn.prev');
  const nextBtn = cardElement.querySelector('.slider-btn.next');
  let currentIndex = 0;

  function update() {
    carousel.style.transform = `translateX(-${currentIndex * (100 / imageCount)}%)`;
  }
  // Use stopPropagation para clicar na seta não abrir o modal
  prevBtn?.addEventListener('click', (e) => { e.stopPropagation(); currentIndex = (currentIndex - 1 + imageCount) % imageCount; update(); });
  nextBtn?.addEventListener('click', (e) => { e.stopPropagation(); currentIndex = (currentIndex + 1) % imageCount; update(); });
}