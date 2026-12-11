import {
  getProductsMeta,
  getProductThumbsBatch,
  getCachedMeta,
  saveCachedMeta,
  getCachedThumbs,
  saveCachedThumbs,
  getProductById
} from './modules/product.js';
import { incrementClicks, incrementViews } from './modules/adminStats.js';
import { getBanners, getCachedBanners, saveCachedBanners } from './modules/banners.js';

const WHATSAPP_NUMBER = '554832428800';
const CART_STORAGE_KEY = 'loja_torres_cart';
const INITIAL_GROUPS_COUNT = 3;
const GROUPS_PER_STEP = 3;

let allProductsGlobal = [];
let activeGroupFilter = '';
let cart = loadCartFromStorage();
let globalClicksInitialized = false;
let searchInitialized = false;
let pendingGroupEntries = [];
let renderedGroupsCount = 0;
let infiniteScrollObserver = null;
let heroAutoTimer = null;
let lastBannersSignature = '';

document.addEventListener('DOMContentLoaded', () => {
  // Inicializa UI interativa imediatamente
  initializeMobileDrawer();
  initializeFilterBar();
  initializeCart();
  setupAdminSecret();
  setupGlobalClicks();

  // Conta visualização sem bloquear a interface
  incrementViews();

  // 1. Se houver cache local, pinta os primeiros grupos imediatamente (< 50ms)
  const cachedMeta = getCachedMeta();
  if (cachedMeta && cachedMeta.length) {
    allProductsGlobal = cachedMeta;
    renderProductSliders(cachedMeta);
    initializeCategories(cachedMeta);
    initializeSearch();
  } else {
    renderLoadingSkeletons();
  }

  // 2. Carrega carrossel do cache local (IndexedDB) imediatamente e atualiza em segundo plano
  getCachedBanners().then(cachedBanners => {
    if (cachedBanners !== null) {
      lastBannersSignature = JSON.stringify(cachedBanners);
      initializeHeroCarousel(cachedBanners);
    }
  });

  getBanners(true).then(freshBanners => {
    saveCachedBanners(freshBanners);
    const sig = JSON.stringify(freshBanners);
    if (sig !== lastBannersSignature) {
      lastBannersSignature = sig;
      initializeHeroCarousel(freshBanners);
    }
  });

  // 3. Atualiza metadados frescos do banco em segundo plano
  getProductsMeta(false).then((freshProducts) => {
    if (!freshProducts.length) return;
    saveCachedMeta(freshProducts);

    const changed = !cachedMeta || cachedMeta.length !== freshProducts.length ||
      JSON.stringify(cachedMeta.map(p => `${p.id}:${p.name}:${p.price}:${p.group}:${p.imageCount}`)) !==
      JSON.stringify(freshProducts.map(p => `${p.id}:${p.name}:${p.price}:${p.group}:${p.imageCount}`));

    if (changed) {
      allProductsGlobal = freshProducts;
      renderProductSliders(freshProducts);
      initializeCategories(freshProducts);
      initializeSearch();
    }
  });
});

function applyThumbnailToDOM(productId, dataUrl) {
  if (!dataUrl) return;
  const prod = allProductsGlobal.find(p => String(p.id) === String(productId));
  if (prod && (!prod.images || !prod.images.length)) {
    prod.images = [dataUrl];
  }

  document.querySelectorAll(`.product-carousel[data-id="${productId}"]`).forEach(carousel => {
    carousel.classList.remove('img-loading');
    const firstImg = carousel.querySelector('.carousel-images img');
    if (firstImg) {
      firstImg.src = dataUrl;
      firstImg.style.opacity = '1';
    }
  });

  document.querySelectorAll(`.mobile-cat-circle img[data-rep-id="${productId}"]`).forEach(img => {
    img.src = dataUrl;
  });
}

async function hydrateProductThumbnails(products) {
  const ids = products.map(p => String(p.id));

  // 1. Pinta todas as capas já salvas no IndexedDB instantaneamente (0ms)
  const cached = await getCachedThumbs(ids);
  const missingIds = [];
  ids.forEach(id => {
    if (cached[id]) {
      applyThumbnailToDOM(id, cached[id]);
    } else {
      missingIds.push(id);
    }
  });

  if (!missingIds.length) return;

  // 2. Busca apenas as capas faltantes deste bloco em 1 única requisição leve
  const thumbMap = await getProductThumbsBatch(missingIds);
  Object.entries(thumbMap).forEach(([id, url]) => {
    if (url) applyThumbnailToDOM(id, url);
  });
  saveCachedThumbs(thumbMap);
}

function renderLoadingSkeletons() {
  const productList = document.getElementById('product-list');
  if (productList) {
    const cards = Array.from({ length: 5 }, () => `
      <div class="skeleton-card">
        <div class="skeleton-box skeleton-img"></div>
        <div class="skeleton-box skeleton-line"></div>
        <div class="skeleton-box skeleton-line short"></div>
        <div class="skeleton-box skeleton-btn"></div>
      </div>
    `).join('');

    productList.innerHTML = `
      <div class="product-group">
        <div class="group-header"><div class="skeleton-box skeleton-title"></div></div>
        <div class="products-grid">${cards}</div>
      </div>
    `;
  }
}

function toGroupId(group) {
  return `group-${group.replace(/[^a-zA-Z0-9]/g, '-').toLowerCase()}`;
}

function scrollToElement(element) {
  if (!element) return;
  const offset = window.innerWidth <= 768 ? 76 : 136;
  const offsetPosition = element.getBoundingClientRect().top + window.pageYOffset - offset;
  window.scrollTo({ top: offsetPosition, behavior: 'smooth' });
}

function scrollToGroup(targetId) {
  if (activeGroupFilter) {
    clearGroupFilter(true);
  }
  let element = document.getElementById(targetId);
  if (!element && pendingGroupEntries.length > renderedGroupsCount) {
    const targetIdx = pendingGroupEntries.findIndex(entry => entry.groupId === targetId);
    if (targetIdx >= renderedGroupsCount) {
      appendNextGroups(targetIdx - renderedGroupsCount + 1);
      element = document.getElementById(targetId);
    }
  }
  scrollToElement(element);
}

// =========================================
// CARROSSEL INFINITO DO HERO (MESMA DIREÇÃO)
// =========================================
function createBannerSlideHTML(banner) {
  const hasTitle = Boolean(banner.title || banner.highlight);
  const hasSubtitle = Boolean(banner.subtitle);
  const hasBtn = Boolean(banner.buttonText);
  const hasAnyText = hasTitle || hasSubtitle || hasBtn;

  const zoom = parseInt(banner.imageZoom, 10) || 100;
  const posX = banner.imagePosX !== undefined ? parseInt(banner.imagePosX, 10) : 50;
  const posY = banner.imagePosY !== undefined ? parseInt(banner.imagePosY, 10) : 50;

  const imgStyle = `object-position: ${posX}% ${posY}%; transform-origin: ${posX}% ${posY}%; transform: scale(${zoom / 100});`;
  const bgImageHTML = banner.image
    ? `<img src="${banner.image}" alt="${banner.title || 'Banner Loja Torres'}" class="hero-bg-img" style="${imgStyle}">`
    : '';

  const overlayHTML = (banner.image && hasAnyText)
    ? `<div class="hero-overlay"></div>`
    : '';

  const highlightHTML = banner.highlight
    ? ` <span class="highlight">${banner.highlight}</span>`
    : '';
  const titleHTML = hasTitle
    ? `<h1>${banner.title || ''}${highlightHTML}</h1>`
    : '';
  const subtitleHTML = hasSubtitle
    ? `<p>${banner.subtitle}</p>`
    : '';
  const ctaHTML = hasBtn
    ? `<button type="button" class="hero-cta">${banner.buttonText}</button>`
    : '';

  const contentHTML = hasAnyText
    ? `
      <div class="hero-inner">
        <div class="hero-text">
          ${titleHTML}
          ${subtitleHTML}
          ${ctaHTML}
        </div>
      </div>
    `
    : '';

  return `
    <div class="hero-slide" data-group="${banner.group || ''}">
      ${bgImageHTML}
      ${overlayHTML}
      ${contentHTML}
    </div>
  `;
}

function initializeHeroCarousel(banners) {
  const track = document.getElementById('hero-carousel-track');
  const dotsContainer = document.getElementById('hero-carousel-dots');
  const section = document.getElementById('hero-carousel-section');
  if (!track) return;

  if (heroAutoTimer) {
    clearInterval(heroAutoTimer);
    heroAutoTimer = null;
  }
  track.style.transition = 'none';
  track.style.transform = 'translateX(0%)';

  const fallbackBanners = [
    {
      id: 'default-1',
      title: 'Qualidade, variedade<br>e',
      highlight: 'confiança',
      subtitle: 'Tudo que você precisa,<br>em um só lugar.',
      buttonText: 'VER PRODUTOS',
      image: 'hero-tools.jpg',
      group: ''
    }
  ];

  const activeBanners = (banners && banners.length > 0) ? banners : fallbackBanners;
  const totalReal = activeBanners.length;

  // Se houver mais de 1 banner, clonamos o primeiro no final para loop infinito na mesma direção
  const slidesToRender = totalReal > 1
    ? [...activeBanners, activeBanners[0]]
    : activeBanners;

  track.innerHTML = slidesToRender.map(createBannerSlideHTML).join('');

  // Clique em qualquer slide ou botão leva para o grupo vinculado (ou para a lista)
  track.querySelectorAll('.hero-slide').forEach(slide => {
    slide.addEventListener('click', () => {
      const group = slide.getAttribute('data-group') || '';
      if (group) {
        filterByGroup(group);
      } else {
        clearGroupFilter(true);
        scrollToElement(document.getElementById('product-list'));
      }
    });
  });

  if (totalReal <= 1) {
    if (dotsContainer) dotsContainer.innerHTML = '';
    return;
  }

  // Dots de indicação
  if (dotsContainer) {
    dotsContainer.innerHTML = activeBanners
      .map((_, i) => `<button type="button" class="hero-dot ${i === 0 ? 'active' : ''}" data-index="${i}" aria-label="Banner ${i + 1}"></button>`)
      .join('');
  }

  let currentIndex = 0;
  let isTransitioning = false;
  let transitionFallback = null;

  const updateDots = (idx) => {
    if (!dotsContainer) return;
    const realIdx = idx % totalReal;
    dotsContainer.querySelectorAll('.hero-dot').forEach((dot, i) => {
      dot.classList.toggle('active', i === realIdx);
    });
  };

  const handleLoopReset = () => {
    isTransitioning = false;
    if (transitionFallback) {
      clearTimeout(transitionFallback);
      transitionFallback = null;
    }
    // Ao chegar no clone do primeiro slide, volta instantaneamente para o índice 0 sem animação
    if (currentIndex >= totalReal) {
      track.style.transition = 'none';
      track.style.transform = 'translateX(0%)';
      currentIndex = 0;
      void track.offsetWidth; // força reflow para o próximo deslize animar normalmente
    }
  };

  const goToSlide = (index, animate = true) => {
    if (animate) {
      if (track.style.transition === 'none') {
        void track.offsetWidth;
      }
      track.style.transition = 'transform 0.85s cubic-bezier(0.4, 0, 0.2, 1)';
    } else {
      track.style.transition = 'none';
    }
    track.style.transform = `translateX(-${index * 100}%)`;
    currentIndex = index;
    updateDots(currentIndex);
  };

  const nextSlide = () => {
    if (isTransitioning) return;
    isTransitioning = true;
    goToSlide(currentIndex + 1, true);
    transitionFallback = setTimeout(handleLoopReset, 950);
  };

  track.ontransitionend = (e) => {
    if (e.target !== track || e.propertyName !== 'transform') return;
    handleLoopReset();
  };

  const startAutoPlay = () => {
    stopAutoPlay();
    heroAutoTimer = setInterval(nextSlide, 5000);
  };

  const stopAutoPlay = () => {
    if (heroAutoTimer) {
      clearInterval(heroAutoTimer);
      heroAutoTimer = null;
    }
  };

  dotsContainer?.querySelectorAll('.hero-dot').forEach(dot => {
    dot.addEventListener('click', (e) => {
      e.stopPropagation();
      const idx = parseInt(dot.getAttribute('data-index'), 10);
      isTransitioning = false;
      goToSlide(idx, true);
      startAutoPlay();
    });
  });

  // Suporte a deslizar com o dedo (swipe) no celular
  let touchStartX = 0;
  let touchDeltaX = 0;
  track.addEventListener('touchstart', (e) => {
    if (e.touches.length === 1) {
      touchStartX = e.touches[0].clientX;
      touchDeltaX = 0;
      stopAutoPlay();
    }
  }, { passive: true });

  track.addEventListener('touchmove', (e) => {
    if (e.touches.length === 1) {
      touchDeltaX = e.touches[0].clientX - touchStartX;
    }
  }, { passive: true });

  track.addEventListener('touchend', () => {
    if (Math.abs(touchDeltaX) > 45) {
      if (touchDeltaX < 0) {
        nextSlide();
      } else {
        const prevIdx = (currentIndex - 1 + totalReal) % totalReal;
        isTransitioning = false;
        goToSlide(prevIdx, true);
      }
    }
    startAutoPlay();
  });

  if (section) {
    section.onmouseenter = stopAutoPlay;
    section.onmouseleave = startAutoPlay;
  }

  startAutoPlay();
}

// =========================================
// FILTRO POR GRUPO (VÍNCULO DO BANNER)
// =========================================
function initializeFilterBar() {
  document.getElementById('clear-filter-btn')?.addEventListener('click', () => {
    clearGroupFilter(true);
  });
}

function filterByGroup(groupName) {
  activeGroupFilter = groupName;
  const desktopInput = document.getElementById('search-input');
  const mobileInput = document.getElementById('mobile-search-input');
  if (desktopInput) desktopInput.value = '';
  if (mobileInput) mobileInput.value = '';

  const filtered = allProductsGlobal.filter(p => {
    const g = (p.group || p.group_name || '').toLowerCase();
    return g === groupName.toLowerCase();
  });

  const bar = document.getElementById('active-filter-bar');
  const label = document.getElementById('active-filter-label');
  if (bar && label) {
    label.textContent = `Exibindo departamento: ${groupName} (${filtered.length} ${filtered.length === 1 ? 'item' : 'itens'})`;
    bar.classList.remove('hidden');
  }

  renderProductSliders(filtered.length ? filtered : allProductsGlobal);
  scrollToElement(document.getElementById('active-filter-bar') || document.getElementById('product-list'));
}

function clearGroupFilter(rerender = true) {
  activeGroupFilter = '';
  document.getElementById('active-filter-bar')?.classList.add('hidden');
  if (rerender) {
    renderProductSliders(allProductsGlobal);
  }
}

// =========================================
// RENDERIZAÇÃO PROGRESSIVA DE PRODUTOS POR PARTES
// =========================================
function createGroupSectionElement(group, groupId, groupProducts) {
  const groupSection = document.createElement('div');
  groupSection.className = 'product-group';
  groupSection.id = groupId;

  const expandBtnHTML = groupProducts.length > 4
    ? `<button type="button" class="group-expand-btn" aria-expanded="false" aria-label="Ver todos os itens" title="Ver todos (${groupProducts.length})">
         <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
           <polyline points="6 9 12 15 18 9"></polyline>
         </svg>
       </button>`
    : '';

  groupSection.innerHTML = `
    <div class="group-header">
      <h2 class="group-title">${group}</h2>
      ${expandBtnHTML}
    </div>
  `;

  const sliderContainer = document.createElement('div');
  sliderContainer.className = 'slider-container';

  const fadeLeft = document.createElement('div');
  fadeLeft.className = 'slider-fade-left';
  const fadeRight = document.createElement('div');
  fadeRight.className = 'slider-fade-right';

  const prevBtn = document.createElement('button');
  prevBtn.className = 'slider-btn prev';
  prevBtn.innerHTML = '&#10094;';
  const nextBtn = document.createElement('button');
  nextBtn.className = 'slider-btn next';
  nextBtn.innerHTML = '&#10095;';

  const gridDiv = document.createElement('div');
  gridDiv.className = 'products-grid';

  prevBtn.onclick = () => gridDiv.scrollBy({ left: -320, behavior: 'smooth' });
  nextBtn.onclick = () => gridDiv.scrollBy({ left: 320, behavior: 'smooth' });

  groupProducts.forEach(product => {
    const card = document.createElement('div');
    card.className = 'product-card';

    const hasThumb = product.images && product.images.length > 0;
    const images = hasThumb ? product.images : [''];
    const totalImages = Math.max(hasThumb ? images.length : 0, product.imageCount || 0);
    const hasMultiple = totalImages > 1;

    let imagesHTML = `<div class="carousel-images" style="width: ${images.length * 100}%;">`;
    images.forEach(img => {
      if (img) {
        imagesHTML += `<img src="${img}" alt="${product.name}" loading="lazy" decoding="async" style="width: ${100 / images.length}%">`;
      } else {
        imagesHTML += `<img src="Logo.png" alt="${product.name}" loading="lazy" decoding="async" style="width: 100%; opacity: 0.15;">`;
      }
    });
    imagesHTML += `</div>`;

    let controlsHTML = '';
    if (hasMultiple) {
      controlsHTML = `
        <div class="slider-btn prev" data-action="prev" style="left: 5px;">&lt;</div>
        <div class="slider-btn next" data-action="next" style="right: 5px;">&gt;</div>
      `;
    }

    const priceVal = parseFloat(product.price);
    let priceHTML = (priceVal > 0) ? `<p class="price">R$ ${priceVal.toFixed(2)}</p>` : `<p class="price" style="visibility:hidden">.</p>`;

    card.innerHTML = `
      <div class="product-carousel ${hasThumb ? '' : 'img-loading'}" data-id="${product.id}" data-total="${totalImages || 1}" data-loaded="${(hasThumb && images.length >= totalImages) ? '1' : '0'}">
        ${imagesHTML}
        ${controlsHTML}
      </div>
      <div class="product-info">
        <h3>${product.name}</h3>
        ${priceHTML}
        <button class="buy-button" data-id="${product.id}">Adicionar ao Carrinho</button>
      </div>
    `;
    gridDiv.appendChild(card);
  });

  if (groupProducts.length > 4) {
    sliderContainer.appendChild(prevBtn);
    sliderContainer.appendChild(nextBtn);
  }
  sliderContainer.appendChild(fadeLeft);
  sliderContainer.appendChild(gridDiv);
  sliderContainer.appendChild(fadeRight);
  groupSection.appendChild(sliderContainer);

  const updateScrollFades = () => {
    if (groupSection.classList.contains('expanded')) return;
    const maxScroll = gridDiv.scrollWidth - gridDiv.clientWidth;
    const canLeft = gridDiv.scrollLeft > 8;
    const canRight = maxScroll > 8 && gridDiv.scrollLeft < maxScroll - 8;
    sliderContainer.classList.toggle('can-scroll-left', canLeft);
    sliderContainer.classList.toggle('can-scroll-right', canRight);
    prevBtn.style.opacity = canLeft ? '1' : '0';
    prevBtn.style.pointerEvents = canLeft ? 'auto' : 'none';
    nextBtn.style.opacity = canRight ? '1' : '0';
    nextBtn.style.pointerEvents = canRight ? 'auto' : 'none';
  };

  gridDiv.addEventListener('scroll', updateScrollFades, { passive: true });
  window.addEventListener('resize', updateScrollFades);
  requestAnimationFrame(updateScrollFades);

  const expandBtn = groupSection.querySelector('.group-expand-btn');
  if (expandBtn) {
    expandBtn.addEventListener('click', () => {
      const isExpanded = groupSection.classList.toggle('expanded');
      expandBtn.setAttribute('aria-expanded', String(isExpanded));
      expandBtn.title = isExpanded ? 'Recolher' : `Ver todos (${groupProducts.length})`;
      if (!isExpanded) requestAnimationFrame(updateScrollFades);
    });
  }

  return groupSection;
}

function appendNextGroups(count) {
  const productList = document.getElementById('product-list');
  const sentinel = document.getElementById('scroll-sentinel');
  if (!productList || renderedGroupsCount >= pendingGroupEntries.length) return;

  const end = Math.min(renderedGroupsCount + count, pendingGroupEntries.length);
  const batchProducts = [];
  const fragment = document.createDocumentFragment();

  for (let i = renderedGroupsCount; i < end; i++) {
    const entry = pendingGroupEntries[i];
    const sectionEl = createGroupSectionElement(entry.group, entry.groupId, entry.items);
    fragment.appendChild(sectionEl);
    batchProducts.push(...entry.items);
  }

  if (sentinel && sentinel.parentNode === productList) {
    productList.insertBefore(fragment, sentinel);
  } else {
    productList.appendChild(fragment);
  }

  renderedGroupsCount = end;

  // Se já renderizou tudo, remove o sentinela
  if (renderedGroupsCount >= pendingGroupEntries.length) {
    if (infiniteScrollObserver) {
      infiniteScrollObserver.disconnect();
      infiniteScrollObserver = null;
    }
    sentinel?.remove();
  }

  setupScrollObserver();
  setupCardCarouselEvents();

  // Carrega somente as capas dos grupos recém-adicionados
  if (batchProducts.length) {
    hydrateProductThumbnails(batchProducts);
  }
}

function renderProductSliders(products) {
  const productList = document.getElementById('product-list');
  productList.innerHTML = '';

  if (infiniteScrollObserver) {
    infiniteScrollObserver.disconnect();
    infiniteScrollObserver = null;
  }

  if (!products.length) {
    pendingGroupEntries = [];
    renderedGroupsCount = 0;
    productList.innerHTML = `
      <div class="product-group" style="text-align:center; padding: 3rem 1rem; color: #666;">
        <p style="font-size: 1.05rem; font-weight: 600;">Nenhum produto encontrado.</p>
      </div>
    `;
    return;
  }

  const groupedProducts = {};
  products.forEach(product => {
    const groupName = product.group || product.group_name || 'Geral';
    if (!groupedProducts[groupName]) groupedProducts[groupName] = [];
    groupedProducts[groupName].push(product);
  });

  const sortedGroups = Object.keys(groupedProducts).sort((a, b) => a.localeCompare(b));
  pendingGroupEntries = sortedGroups.map(group => ({
    group,
    groupId: toGroupId(group),
    items: groupedProducts[group]
  }));
  renderedGroupsCount = 0;

  // Sentinela invisível que antecipa o carregamento ~950px antes de chegar no fim
  const sentinel = document.createElement('div');
  sentinel.id = 'scroll-sentinel';
  sentinel.style.height = '1px';
  productList.appendChild(sentinel);

  // Renderiza apenas os primeiros 3 grupos inicialmente
  appendNextGroups(INITIAL_GROUPS_COUNT);

  if (renderedGroupsCount < pendingGroupEntries.length) {
    infiniteScrollObserver = new IntersectionObserver((entries) => {
      if (entries.some(e => e.isIntersecting)) {
        appendNextGroups(GROUPS_PER_STEP);
      }
    }, { rootMargin: '950px 0px' });
    infiniteScrollObserver.observe(sentinel);
  }
}

// =========================================
// CARRINHO DE COMPRAS -> WHATSAPP
// =========================================
function loadCartFromStorage() {
  try {
    const raw = localStorage.getItem(CART_STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch (e) {
    return [];
  }
}

function saveCartToStorage() {
  try {
    localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(cart));
  } catch (e) {}
}

function openCartDrawer() {
  document.getElementById('cart-drawer')?.classList.add('open');
  document.getElementById('cart-overlay')?.classList.add('open');
}

function closeCartDrawer() {
  document.getElementById('cart-drawer')?.classList.remove('open');
  document.getElementById('cart-overlay')?.classList.remove('open');
}

function addToCart(product, triggerButton = null) {
  const existing = cart.find(item => String(item.id) === String(product.id));
  if (existing) {
    existing.qty += 1;
  } else {
    cart.push({
      id: product.id,
      name: product.name,
      price: parseFloat(product.price) || 0,
      image: (product.images && product.images.length) ? product.images[0] : 'Logo.png',
      qty: 1
    });
  }

  saveCartToStorage();
  renderCart(true);

  if (triggerButton) {
    const originalHTML = triggerButton.innerHTML;
    triggerButton.innerHTML = `<span style="display:inline-flex; align-items:center; justify-content:center; gap:6px;">Adicionado <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg></span>`;
    triggerButton.classList.add('added');
    setTimeout(() => {
      triggerButton.innerHTML = originalHTML;
      triggerButton.classList.remove('added');
    }, 1100);
  }
}

function updateCartItemQty(id, delta) {
  const item = cart.find(i => String(i.id) === String(id));
  if (!item) return;
  item.qty += delta;
  if (item.qty <= 0) {
    cart = cart.filter(i => String(i.id) !== String(id));
  }
  saveCartToStorage();
  renderCart();
}

function removeCartItem(id) {
  cart = cart.filter(i => String(i.id) !== String(id));
  saveCartToStorage();
  renderCart();
}

function clearCart() {
  cart = [];
  saveCartToStorage();
  renderCart();
}

function renderCart(animateBadge = false) {
  const totalQty = cart.reduce((sum, item) => sum + item.qty, 0);
  const badges = [
    document.getElementById('desktop-cart-count'),
    document.getElementById('mobile-cart-count')
  ].filter(Boolean);

  badges.forEach(badge => {
    badge.textContent = totalQty;
    if (totalQty > 0) {
      badge.classList.remove('hidden');
      if (animateBadge) {
        badge.classList.remove('pop');
        void badge.offsetWidth;
        badge.classList.add('pop');
      }
    } else {
      badge.classList.add('hidden');
    }
  });

  const container = document.getElementById('cart-items-container');
  const totalEl = document.getElementById('cart-total-value');
  const consultNote = document.getElementById('cart-consult-note');
  const checkoutBtn = document.getElementById('cart-whatsapp-checkout');
  const clearBtn = document.getElementById('cart-clear-btn');

  if (!container) return;

  if (!cart.length) {
    container.innerHTML = `
      <div class="cart-empty">
        <p>Seu carrinho está vazio.</p>
        <p style="margin-top:6px; font-size:0.85rem;">Adicione produtos da loja para enviar seu pedido pelo WhatsApp!</p>
      </div>
    `;
    if (totalEl) totalEl.textContent = 'R$ 0,00';
    consultNote?.classList.add('hidden');
    if (checkoutBtn) checkoutBtn.disabled = true;
    clearBtn?.classList.add('hidden');
    return;
  }

  let subtotal = 0;
  let hasConsultItem = false;

  container.innerHTML = cart.map(item => {
    const priceVal = parseFloat(item.price) || 0;
    if (priceVal > 0) subtotal += priceVal * item.qty;
    else hasConsultItem = true;

    const priceLabel = priceVal > 0
      ? `R$ ${priceVal.toFixed(2)}`
      : 'Preço a consultar';

    return `
      <div class="cart-item" data-id="${item.id}">
        <img src="${item.image}" alt="${item.name}" class="cart-item-img">
        <div class="cart-item-info">
          <div class="cart-item-name" title="${item.name}">${item.name}</div>
          <div class="cart-item-price">${priceLabel}</div>
          <div class="cart-qty-controls">
            <button type="button" class="cart-qty-btn" data-action="dec" data-id="${item.id}">−</button>
            <span class="cart-qty-val">${item.qty}</span>
            <button type="button" class="cart-qty-btn" data-action="inc" data-id="${item.id}">+</button>
            <button type="button" class="cart-item-remove" data-action="remove" data-id="${item.id}" title="Remover">&times;</button>
          </div>
        </div>
      </div>
    `;
  }).join('');

  if (totalEl) totalEl.textContent = `R$ ${subtotal.toFixed(2)}`;
  if (consultNote) consultNote.classList.toggle('hidden', !hasConsultItem);
  if (checkoutBtn) checkoutBtn.disabled = false;
  clearBtn?.classList.remove('hidden');
}

function checkoutCartToWhatsApp() {
  if (!cart.length) return;

  incrementClicks();

  let subtotal = 0;
  let hasConsultItem = false;
  const lines = ['Olá! Gostaria de fazer um pedido pelo site da *Loja Torres*:', ''];

  cart.forEach(item => {
    const priceVal = parseFloat(item.price) || 0;
    if (priceVal > 0) {
      const itemTotal = priceVal * item.qty;
      subtotal += itemTotal;
      const unitInfo = item.qty > 1
        ? `R$ ${priceVal.toFixed(2)} cada (Subtotal: R$ ${itemTotal.toFixed(2)})`
        : `R$ ${priceVal.toFixed(2)}`;
      lines.push(`• ${item.qty}x ${item.name} — ${unitInfo}`);
    } else {
      hasConsultItem = true;
      lines.push(`• ${item.qty}x ${item.name} — (Preço a consultar)`);
    }
  });

  lines.push('');
  if (subtotal > 0) {
    lines.push(`*Total estimado: R$ ${subtotal.toFixed(2)}*${hasConsultItem ? ' (+ itens a consultar)' : ''}`);
  } else {
    lines.push('*Aguardo orçamento dos itens acima.*');
  }

  const obs = document.getElementById('cart-obs-input')?.value.trim();
  if (obs) {
    lines.push('');
    lines.push(`*Observação / Cliente:* ${obs}`);
  }

  const message = encodeURIComponent(lines.join('\n'));
  window.open(`https://wa.me/${WHATSAPP_NUMBER}?text=${message}`, '_blank');
}

function initializeCart() {
  document.getElementById('desktop-cart-btn')?.addEventListener('click', openCartDrawer);
  document.getElementById('mobile-cart-btn')?.addEventListener('click', openCartDrawer);
  document.getElementById('cart-close-btn')?.addEventListener('click', closeCartDrawer);
  document.getElementById('cart-overlay')?.addEventListener('click', closeCartDrawer);
  document.getElementById('cart-whatsapp-checkout')?.addEventListener('click', checkoutCartToWhatsApp);
  document.getElementById('cart-clear-btn')?.addEventListener('click', () => {
    if (confirm('Deseja limpar todos os itens do carrinho?')) clearCart();
  });

  document.getElementById('cart-items-container')?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const id = btn.getAttribute('data-id');
    const action = btn.getAttribute('data-action');
    if (action === 'inc') updateCartItemQty(id, 1);
    else if (action === 'dec') updateCartItemQty(id, -1);
    else if (action === 'remove') removeCartItem(id);
  });

  renderCart();
}

// =========================================
// CATEGORIAS, DRAWER, CARROSSEL DE CARD E MODAL
// =========================================
function initializeCategories(products) {
  const desktopNav = document.getElementById('desktop-categories');
  const expandCatBtn = document.getElementById('cat-expand-btn');
  const mobileGrid = document.getElementById('mobile-categories-grid');
  const drawerGroups = document.getElementById('mobile-drawer-groups');

  const groupMap = {};
  products.forEach(p => {
    const g = p.group || p.group_name;
    if (!g) return;
    if (!groupMap[g]) {
      const firstImg = (p.images && p.images.length) ? p.images[0] : 'Logo.png';
      groupMap[g] = { thumb: firstImg, repId: p.id };
    }
  });

  const groups = Object.keys(groupMap).sort((a, b) => a.localeCompare(b));

  if (desktopNav) {
    desktopNav.innerHTML = groups.map(g => {
      const groupId = toGroupId(g);
      return `<a href="#${groupId}" class="cat-nav-item" data-target="${groupId}">${g}</a>`;
    }).join('');

    desktopNav.querySelectorAll('.cat-nav-item').forEach(link => {
      link.addEventListener('click', (e) => {
        e.preventDefault();
        // Fecha o menu expandido ao escolher um grupo
        if (desktopNav.classList.contains('expanded')) {
          desktopNav.classList.remove('expanded');
          expandCatBtn?.classList.remove('expanded');
          expandCatBtn?.setAttribute('aria-expanded', 'false');
          if (expandCatBtn) expandCatBtn.title = 'Ver todos os grupos';
        }
        scrollToGroup(link.getAttribute('data-target'));
      });
    });

    // Verifica se há mais grupos do que cabem em 1 linha e exibe a setinha de expandir
    const checkCategoryOverflow = () => {
      if (!expandCatBtn) return;
      const isOverflowing = desktopNav.scrollHeight > 54;
      expandCatBtn.classList.toggle('hidden', !isOverflowing && !desktopNav.classList.contains('expanded'));
    };

    if (expandCatBtn && !expandCatBtn.dataset.bound) {
      expandCatBtn.dataset.bound = '1';
      expandCatBtn.addEventListener('click', () => {
        const expanded = desktopNav.classList.toggle('expanded');
        expandCatBtn.classList.toggle('expanded', expanded);
        expandCatBtn.setAttribute('aria-expanded', String(expanded));
        expandCatBtn.title = expanded ? 'Recolher grupos' : 'Ver todos os grupos';
      });
    }

    requestAnimationFrame(checkCategoryOverflow);
    window.addEventListener('resize', checkCategoryOverflow);
  }

  if (mobileGrid) {
    mobileGrid.innerHTML = groups.map(g => {
      const groupId = toGroupId(g);
      const { thumb, repId } = groupMap[g];
      return `
        <a href="#${groupId}" class="mobile-cat-card" data-target="${groupId}">
          <div class="mobile-cat-circle">
            <img src="${thumb}" data-rep-id="${repId}" alt="${g}" loading="lazy" decoding="async">
          </div>
          <span class="mobile-cat-label">${g}</span>
        </a>
      `;
    }).join('');

    mobileGrid.querySelectorAll('.mobile-cat-card').forEach(card => {
      card.addEventListener('click', (e) => {
        e.preventDefault();
        scrollToGroup(card.getAttribute('data-target'));
      });
    });
  }

  if (drawerGroups) {
    drawerGroups.innerHTML = groups.map(g => {
      const groupId = toGroupId(g);
      return `<a href="#${groupId}" class="drawer-group-item" data-target="${groupId}">${g}</a>`;
    }).join('');

    drawerGroups.querySelectorAll('.drawer-group-item').forEach(link => {
      link.addEventListener('click', (e) => {
        e.preventDefault();
        closeMobileDrawer();
        scrollToGroup(link.getAttribute('data-target'));
      });
    });
  }
}

function closeMobileDrawer() {
  document.getElementById('mobile-drawer')?.classList.remove('open');
  document.getElementById('mobile-drawer-overlay')?.classList.remove('open');
}

function initializeMobileDrawer() {
  const openBtn = document.getElementById('mobile-menu-btn');
  const closeBtn = document.getElementById('mobile-drawer-close');
  const overlay = document.getElementById('mobile-drawer-overlay');
  const drawer = document.getElementById('mobile-drawer');

  if (openBtn && drawer && overlay) {
    openBtn.addEventListener('click', () => {
      drawer.classList.add('open');
      overlay.classList.add('open');
    });
  }
  closeBtn?.addEventListener('click', closeMobileDrawer);
  overlay?.addEventListener('click', closeMobileDrawer);
}

function setupCardCarouselEvents() {
  document.querySelectorAll('.product-carousel').forEach(carousel => {
    if (carousel.dataset.carouselBound === '1') return;
    carousel.dataset.carouselBound = '1';
    const track = carousel.querySelector('.carousel-images');
    const id = carousel.getAttribute('data-id');
    let total = parseInt(carousel.getAttribute('data-total'), 10) || 1;
    let current = 0;

    const ensureFullImagesLoaded = async () => {
      if (carousel.getAttribute('data-loaded') === '1' || total <= 1) return;
      carousel.setAttribute('data-loaded', '1');
      const full = await getProductById(id);
      if (full && full.images && full.images.length) {
        total = full.images.length;
        carousel.setAttribute('data-total', String(total));
        track.style.width = `${total * 100}%`;
        track.innerHTML = full.images
          .map(img => `<img src="${img}" alt="${full.name || ''}" decoding="async" style="width: ${100 / total}%">`)
          .join('');
        const cachedItem = allProductsGlobal.find(p => String(p.id) === String(id));
        if (cachedItem) cachedItem.images = full.images;
      }
    };

    // Pré-carrega as demais fotos assim que o mouse encosta no card (0ms ao clicar na seta ou abrir modal!)
    if (total > 1) {
      carousel.addEventListener('pointerenter', () => {
        ensureFullImagesLoaded();
      }, { once: true });
    }

    carousel.querySelectorAll('.slider-btn').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const action = btn.getAttribute('data-action');
        await ensureFullImagesLoaded();

        if (action === 'next') current = (current + 1) % total;
        else current = (current - 1 + total) % total;
        track.style.transform = `translateX(-${current * (100 / total)}%)`;
      });
    });
  });
}

function setupGlobalClicks() {
  if (globalClicksInitialized) return;
  globalClicksInitialized = true;
  if (!document.getElementById('product-modal')) {
    const modalHTML = `
      <div id="product-modal" class="modal">
        <div class="modal-content">
          <button class="modal-close">&times;</button>
          <div class="modal-carousel">
            <button class="modal-btn prev hidden">&lt;</button>
            <img class="modal-image" src="">
            <button class="modal-btn next hidden">&gt;</button>
          </div>
          <div class="modal-details"></div>
        </div>
      </div>`;
    document.body.insertAdjacentHTML('beforeend', modalHTML);
  }

  const modal = document.getElementById('product-modal');
  const modalImg = modal.querySelector('.modal-image');
  const modalDetails = modal.querySelector('.modal-details');
  const prevBtn = modal.querySelector('.modal-btn.prev');
  const nextBtn = modal.querySelector('.modal-btn.next');

  let currentModalImages = [];
  let currentModalIndex = 0;

  modal.querySelector('.modal-close').onclick = () => modal.style.display = 'none';
  modal.onclick = (e) => { if (e.target === modal) modal.style.display = 'none'; };

  const updateModalImage = () => {
    modalImg.src = currentModalImages[currentModalIndex];
  };

  prevBtn.onclick = () => {
    currentModalIndex = (currentModalIndex - 1 + currentModalImages.length) % currentModalImages.length;
    updateModalImage();
  };
  nextBtn.onclick = () => {
    currentModalIndex = (currentModalIndex + 1) % currentModalImages.length;
    updateModalImage();
  };

  document.getElementById('product-list').addEventListener('click', (e) => {
    const target = e.target;

    // 1. CLIQUE NO BOTÃO DO CARD -> ADICIONAR AO CARRINHO
    if (target.classList.contains('buy-button')) {
      const id = target.getAttribute('data-id');
      const product = allProductsGlobal.find(p => String(p.id) === String(id));
      if (product) addToCart(product, target);
      return;
    }

    // 2. ABRIR MODAL
    const carouselClick = target.closest('.product-carousel');
    if (carouselClick && !target.classList.contains('slider-btn')) {
      const id = carouselClick.getAttribute('data-id');
      const product = allProductsGlobal.find(p => String(p.id) === String(id));

      if (product) {
        currentModalImages = (product.images && product.images.length) ? [...product.images] : ['https://via.placeholder.com/150'];
        currentModalIndex = 0;

        const hasMoreToLoad = (product.imageCount || 0) > currentModalImages.length;
        if (currentModalImages.length > 1 || hasMoreToLoad) {
          prevBtn.classList.remove('hidden');
          nextBtn.classList.remove('hidden');
        } else {
          prevBtn.classList.add('hidden');
          nextBtn.classList.add('hidden');
        }
        updateModalImage();

        const priceVal = parseFloat(product.price);
        const priceText = (priceVal > 0) ? `R$ ${priceVal.toFixed(2)}` : '';

        modalDetails.innerHTML = `
          <h3>${product.name}</h3>
          <p class="price">${priceText}</p>
          <p>${product.description || 'Sem descrição.'}</p>
          <div class="modal-actions">
            <button id="modal-add-cart-btn" class="buy-button">Adicionar ao Carrinho</button>
            <button id="modal-whatsapp-btn" class="whatsapp-direct-btn">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;">
                <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"></path>
              </svg>
              <span>WhatsApp</span>
            </button>
          </div>
        `;

        document.getElementById('modal-add-cart-btn').onclick = (ev) => {
          addToCart(product, ev.currentTarget);
        };

        document.getElementById('modal-whatsapp-btn').onclick = () => {
          redirectToWhatsApp(product);
        };

        modal.style.display = 'flex';

        // Carrega as demais fotos em segundo plano para o modal
        if (hasMoreToLoad) {
          getProductById(product.id).then(full => {
            if (full && full.images && full.images.length) {
              product.images = full.images;
              currentModalImages = [...full.images];
              if (currentModalImages.length <= 1) {
                prevBtn.classList.add('hidden');
                nextBtn.classList.add('hidden');
              }
            }
          });
        }
      }
    }
  });
}

function redirectToWhatsApp(product) {
  incrementClicks();

  const priceVal = parseFloat(product.price);
  const priceMsg = (priceVal > 0) ? `(R$ ${priceVal.toFixed(2)})` : '(Preço a consultar)';
  const message = encodeURIComponent(`Olá, vi no site e tenho interesse em: ${product.name} ${priceMsg}`);

  window.open(`https://wa.me/${WHATSAPP_NUMBER}?text=${message}`, '_blank');
}

function setupScrollObserver() {
  const observer = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
      if (entry.isIntersecting) {
        document.querySelectorAll('.cat-nav-item.active').forEach(el => el.classList.remove('active'));
        const activeLink = document.querySelector(`.cat-nav-item[data-target="${entry.target.id}"]`);
        if (activeLink) activeLink.classList.add('active');
      }
    });
  }, { rootMargin: '-20% 0px -60% 0px' });

  document.querySelectorAll('.product-group').forEach(section => observer.observe(section));
}

function initializeSearch() {
  if (searchInitialized) return;
  searchInitialized = true;
  const desktopInput = document.getElementById('search-input');
  const mobileInput = document.getElementById('mobile-search-input');
  const searchBtn = document.getElementById('search-submit-btn');

  const applyFilter = (rawTerm) => {
    const term = rawTerm.toLowerCase().trim();
    if (activeGroupFilter) {
      clearGroupFilter(false);
    }
    if (!term) {
      renderProductSliders(allProductsGlobal);
      return;
    }
    const filtered = allProductsGlobal.filter(p =>
      p.name.toLowerCase().includes(term) ||
      (p.group || p.group_name || '').toLowerCase().includes(term)
    );
    renderProductSliders(filtered);
  };

  if (desktopInput) {
    desktopInput.addEventListener('input', (e) => {
      if (mobileInput) mobileInput.value = e.target.value;
      applyFilter(e.target.value);
    });
    desktopInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        scrollToElement(document.getElementById('product-list'));
      }
    });
  }

  if (searchBtn) {
    searchBtn.addEventListener('click', () => {
      scrollToElement(document.getElementById('product-list'));
    });
  }

  if (mobileInput) {
    mobileInput.addEventListener('input', (e) => {
      if (desktopInput) desktopInput.value = e.target.value;
      applyFilter(e.target.value);
    });
    mobileInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        closeMobileDrawer();
        scrollToElement(document.getElementById('product-list'));
      }
    });
  }
}

function setupAdminSecret() {
  const triggers = [
    document.getElementById('brand-title-trigger'),
    document.getElementById('mobile-brand-trigger')
  ].filter(Boolean);

  const adminBtns = [
    document.getElementById('admin-secret-btn'),
    document.getElementById('admin-secret-btn-mobile')
  ].filter(Boolean);

  let clicks = 0;
  let timer;

  triggers.forEach(trigger => {
    trigger.addEventListener('click', () => {
      clicks++;
      clearTimeout(timer);
      timer = setTimeout(() => { clicks = 0; }, 1000);
      if (clicks === 3) {
        adminBtns.forEach(btn => btn.classList.add('revealed'));
        alert('Modo Administrador Revelado!');
        clicks = 0;
      }
    });
  });
}
