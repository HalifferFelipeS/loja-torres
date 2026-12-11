import { getProductsMeta, getProductById, addProductToDB, deleteProductFromDB, calculateProfit } from './modules/adminProducts.js';
import { getInteractionStats } from './modules/adminStats.js';
import { getBanners, saveBannerToDB, toggleBannerActiveInDB, deleteBannerFromDB } from './modules/banners.js';

document.addEventListener('DOMContentLoaded', () => {
    let editingProduct = null;
    let editingBanner = null;
    let currentBannerImage = '';
    let allBanners = [];
    let allProducts = [];
    let currentPage = 1;
    const itemsPerPage = 15;
    let searchTerm = "";
    let bannerEventsInitialized = false;
    let searchPaginationInitialized = false;
    let bannerFrame = { zoom: 100, posX: 50, posY: 50 };

    const loginSection = document.getElementById('login-section');
    const registerSection = document.getElementById('register-section');
    const dashboard = document.getElementById('admin-dashboard');
    const logoutBtn = document.getElementById('logout-button');
    const loginForm = document.getElementById('admin-login-form');
    const registerForm = document.getElementById('admin-register-form');
    
    // Navegação
    document.getElementById('show-register')?.addEventListener('click', (e) => {
        e.preventDefault(); loginSection.classList.add('hidden'); registerSection.classList.remove('hidden');
    });
    document.getElementById('show-login')?.addEventListener('click', (e) => {
        e.preventDefault(); registerSection.classList.add('hidden'); loginSection.classList.remove('hidden');
    });
    document.getElementById('logout-button')?.addEventListener('click', (e) => {
        e.preventDefault(); localStorage.removeItem('adminLoggedIn'); window.location.reload();
    });

    checkLoginStatus();

    // --- LOGIN COM BLOQUEIO PROGRESSIVO ---
    let loginLockTimer = null;
    function startLoginCountdown(seconds, baseMessage) {
        const msgEl = document.getElementById('login-lockout-msg');
        const btn = loginForm?.querySelector('button[type="submit"]');
        if (loginLockTimer) clearInterval(loginLockTimer);

        let remaining = Math.max(1, parseInt(seconds, 10) || 120);
        const render = () => {
            const mins = Math.floor(remaining / 60);
            const secs = remaining % 60;
            const timeStr = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
            if (msgEl) {
                msgEl.textContent = `${baseMessage || 'Acesso bloqueado temporariamente.'} Tente novamente em ${timeStr}.`;
                msgEl.classList.remove('hidden');
            }
            if (btn) {
                btn.disabled = true;
                btn.innerText = `Bloqueado (${timeStr})`;
            }
        };

        render();
        loginLockTimer = setInterval(() => {
            remaining--;
            if (remaining <= 0) {
                clearInterval(loginLockTimer);
                loginLockTimer = null;
                if (msgEl) msgEl.classList.add('hidden');
                if (btn) {
                    btn.disabled = false;
                    btn.innerText = 'Entrar';
                }
            } else {
                render();
            }
        }, 1000);
    }

    if (loginForm) {
        loginForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const email = document.getElementById('admin-username').value.trim();
            const password = document.getElementById('admin-password').value;
            const msgEl = document.getElementById('login-lockout-msg');
            const btn = loginForm.querySelector('button');
            if (msgEl) msgEl.classList.add('hidden');
            btn.innerText = 'Verificando...';
            btn.disabled = true;
            let locked = false;
            try {
                const res = await fetch('/api/auth', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ action: 'login', email, password })
                });
                const data = await res.json().catch(() => ({}));
                if (res.ok && data.success) {
                    localStorage.setItem('adminLoggedIn', 'true');
                    checkLoginStatus();
                } else if (res.status === 429 && data.retryAfterSeconds) {
                    locked = true;
                    startLoginCountdown(data.retryAfterSeconds, 'Muitas tentativas inválidas.');
                } else {
                    if (msgEl) {
                        msgEl.textContent = data.error || 'Email ou senha incorretos.';
                        msgEl.classList.remove('hidden');
                    } else {
                        alert(data.error || 'Email ou senha incorretos.');
                    }
                }
            } catch (err) {
                console.error(err);
                alert('Erro de conexão.');
            } finally {
                if (!locked) {
                    btn.innerText = 'Entrar';
                    btn.disabled = false;
                }
            }
        });
    }

    // --- REGISTRO ---
    if(registerForm) {
        registerForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const email = document.getElementById('register-admin-email').value;
            const password = document.getElementById('register-admin-password').value;
            const confirm = document.getElementById('register-admin-password-confirm').value;
            if(password !== confirm) return alert('Senhas não batem.');
            const btn = registerForm.querySelector('button');
            btn.innerText = "Criando..."; btn.disabled = true;
            try {
                const res = await fetch('/api/auth', { method: 'POST', body: JSON.stringify({ action: 'register', email, password }) });
                const data = await res.json();
                if(res.ok) { alert('Admin criado!'); registerSection.classList.add('hidden'); loginSection.classList.remove('hidden'); }
                else { alert('Erro: ' + (data.error || 'Falha ao cadastrar.')); }
            } catch(e) { alert('Erro de conexão.'); }
            finally { btn.innerText = "Registrar e Entrar"; btn.disabled = false; }
        });
    }

    function checkLoginStatus() {
        const isLogged = localStorage.getItem('adminLoggedIn') === 'true';
        if(isLogged) {
            loginSection.classList.add('hidden'); registerSection.classList.add('hidden');
            dashboard.classList.remove('hidden'); logoutBtn.classList.remove('hidden');
            loadDashboardData();
        } else {
            loginSection.classList.remove('hidden'); dashboard.classList.add('hidden');
            logoutBtn.classList.add('hidden');
        }
    }

    async function loadDashboardData() {
        setupProductForm();
        setupBannerForm();
        setupSearchAndPagination();

        // Carrega produtos (somente metadados, ~10KB), estatísticas e banners em paralelo
        const [products, stats] = await Promise.all([
            getProductsMeta(),
            getInteractionStats(),
            loadBannersData()
        ]);

        allProducts = products.sort((a, b) => {
            const groupA = (a.group || a.group_name || '').toLowerCase();
            const groupB = (b.group || b.group_name || '').toLowerCase();
            if (groupA < groupB) return -1;
            if (groupA > groupB) return 1;
            return a.name.localeCompare(b.name);
        });

        filterAndRenderTable();
        updateGroupSelect(allProducts);
        updateStats(stats, allProducts);
    }

    function setupSearchAndPagination() {
        if (searchPaginationInitialized) return;
        searchPaginationInitialized = true;
        const searchInput = document.getElementById('admin-search-input');
        const prevBtn = document.getElementById('prev-page');
        const nextBtn = document.getElementById('next-page');

        searchInput.addEventListener('input', (e) => {
            searchTerm = e.target.value.toLowerCase();
            currentPage = 1;
            filterAndRenderTable();
        });
        prevBtn.addEventListener('click', () => { if (currentPage > 1) { currentPage--; filterAndRenderTable(); } });
        nextBtn.addEventListener('click', () => { currentPage++; filterAndRenderTable(); });
    }

    const TRASH_SVG = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" style="display:block; pointer-events:none;"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6"></path><path d="M14 11v6"></path><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path></svg>`;

    function filterAndRenderTable() {
        const filtered = allProducts.filter(p => {
            const name = p.name.toLowerCase();
            const group = (p.group || p.group_name || '').toLowerCase();
            return name.includes(searchTerm) || group.includes(searchTerm);
        });
        const totalPages = Math.ceil(filtered.length / itemsPerPage) || 1;
        if (currentPage > totalPages) currentPage = totalPages;
        const start = (currentPage - 1) * itemsPerPage;
        const end = start + itemsPerPage;
        const visibleItems = filtered.slice(start, end);

        const tbody = document.querySelector('#product-table tbody');
        tbody.innerHTML = visibleItems.map(p => `
            <tr>
                <td title="${p.group || '-'}">${p.group || p.group_name || '-'}</td>
                <td title="${p.name}">${p.name}</td>
                <td>R$ ${parseFloat(p.price).toFixed(2)}</td>
                <td>
                   <div class="admin-actions-wrap">
                     <button class="action-btn btn-edit" data-id="${p.id}">Editar</button>
                     <button class="action-btn btn-delete" data-id="${p.id}" title="Excluir" aria-label="Excluir">${TRASH_SVG}</button>
                   </div>
                </td>
            </tr>
        `).join('');

        document.getElementById('page-info').innerText = `Página ${currentPage} de ${totalPages}`;
        document.getElementById('prev-page').disabled = currentPage === 1;
        document.getElementById('next-page').disabled = currentPage === totalPages;
        attachTableEvents(visibleItems);
    }

    function attachTableEvents(currentItems) {
        const tbody = document.querySelector('#product-table tbody');
        tbody.querySelectorAll('.btn-delete').forEach(btn => {
            btn.addEventListener('click', async () => {
                if(confirm('Apagar produto?')) {
                    await deleteProductFromDB(btn.dataset.id);
                    loadDashboardData();
                }
            });
        });
        tbody.querySelectorAll('.btn-edit').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                const button = e.currentTarget;
                const id = button.dataset.id;
                const originalText = button.innerText;
                button.innerText = '...';
                button.disabled = true;
                try {
                    const fullProduct = await getProductById(id, true);
                    const fallbackProduct = currentItems.find(p => String(p.id) === String(id));
                    if (fullProduct || fallbackProduct) fillFormForEdit(fullProduct || fallbackProduct);
                } finally {
                    button.innerText = originalText;
                    button.disabled = false;
                }
            });
        });
    }

    function fillFormForEdit(product) {
        editingProduct = product;
        document.getElementById('product-name').value = product.name;
        document.getElementById('product-price').value = product.price;
        document.getElementById('product-description').value = product.description;
        
        const select = document.getElementById('product-group');
        const groupName = product.group || product.group_name;
        select.value = groupName;
        if(select.value !== groupName) document.getElementById('new-group').value = groupName;

        const previewDiv = document.getElementById('image-preview');
        previewDiv.innerHTML = '';
        
        if(product.images && product.images.length) {
            product.images.forEach((url, index) => {
                addThumbnailToPreview(url, index + 1);
            });
        }
        
        // Valida logo de cara para garantir que está tudo certo
        validateOrder();

        const formBtn = document.querySelector('#product-form button[type="submit"]');
        formBtn.innerText = "Salvar Alterações (Modo Edição)";
        formBtn.style.backgroundColor = "#F59E0B"; 
        document.getElementById('product-form').scrollIntoView({ behavior: 'smooth' });
    }

    // --- FUNÇÃO DE VALIDAÇÃO DE NÚMEROS REPETIDOS ---
    function validateOrder() {
        const inputs = document.querySelectorAll('.order-input');
        const saveBtn = document.querySelector('#product-form button[type="submit"]');
        
        // 1. Coleta os valores
        const values = {};
        let hasDuplicates = false;

        inputs.forEach(input => {
            const val = input.value;
            if(values[val]) {
                values[val]++;
                hasDuplicates = true;
            } else {
                values[val] = 1;
            }
        });

        // 2. Marca os erros (bordas vermelhas)
        inputs.forEach(input => {
            if(values[input.value] > 1) {
                input.classList.add('input-error');
            } else {
                input.classList.remove('input-error');
            }
        });

        // 3. Bloqueia ou libera o botão
        if(hasDuplicates) {
            saveBtn.disabled = true;
            saveBtn.innerText = "Números Duplicados! Corrija para Salvar.";
            saveBtn.style.backgroundColor = "#ff4444";
        } else {
            saveBtn.disabled = false;
            // Restaura o texto original
            if (editingProduct) {
                saveBtn.innerText = "Salvar Alterações (Modo Edição)";
                saveBtn.style.backgroundColor = "#F59E0B";
            } else {
                saveBtn.innerText = "Salvar Produto";
                saveBtn.style.backgroundColor = ""; // Cor padrão do CSS
            }
        }
    }

    function addThumbnailToPreview(base64Url, orderNumber) {
        const previewDiv = document.getElementById('image-preview');
        const itemDiv = document.createElement('div');
        itemDiv.className = 'preview-item';
        
        const imgBox = document.createElement('div');
        imgBox.className = 'preview-image-box';
        imgBox.style.backgroundImage = `url('${base64Url}')`;
        itemDiv.setAttribute('data-url', base64Url);

        const label = document.createElement('span');
        label.className = 'order-label';
        label.innerText = 'Ordem';

        const input = document.createElement('input');
        input.type = 'number';
        input.className = 'order-input';
        input.value = orderNumber || (previewDiv.children.length + 1);
        
        // --- ESCUTA MUDANÇAS PARA VALIDAR NA HORA ---
        input.addEventListener('input', validateOrder);
        input.addEventListener('keyup', validateOrder);

        const removeBtn = document.createElement('div');
        removeBtn.className = 'remove-btn';
        removeBtn.innerHTML = '×';
        removeBtn.onclick = function(e) {
            itemDiv.remove();
            validateOrder(); // Revalida ao remover
        };

        itemDiv.appendChild(imgBox);
        itemDiv.appendChild(label);
        itemDiv.appendChild(input);
        itemDiv.appendChild(removeBtn);
        previewDiv.appendChild(itemDiv);
    }

    // Validação rigorosa de arquivo no cliente (MIME + extensão + tamanho + assinatura binária / magic bytes)
    async function validateImageFileClient(file) {
        const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
        const ALLOWED_EXT = /\.(jpe?g|png|webp)$/i;
        const MAX_SIZE_BYTES = 8 * 1024 * 1024; // 8 MB

        if (!file) return { valid: false, reason: 'Arquivo inválido.' };
        if (!ALLOWED_TYPES.includes(file.type) || !ALLOWED_EXT.test(file.name)) {
            return { valid: false, reason: `Arquivo "${file.name}" bloqueado. Envie apenas imagens JPG, PNG ou WEBP.` };
        }
        if (file.size > MAX_SIZE_BYTES) {
            return { valid: false, reason: `Arquivo "${file.name}" excede o limite de 8 MB.` };
        }

        try {
            const buf = await file.slice(0, 12).arrayBuffer();
            const b = new Uint8Array(buf);
            const isJpeg = b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF;
            const isPng = b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47 &&
                          b[4] === 0x0D && b[5] === 0x0A && b[6] === 0x1A && b[7] === 0x0A;
            const isWebp = b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
                           b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50;

            if (!isJpeg && !isPng && !isWebp) {
                return { valid: false, reason: `Arquivo "${file.name}" bloqueado: conteúdo interno não é uma imagem válida.` };
            }
        } catch (e) {
            return { valid: false, reason: 'Não foi possível verificar o arquivo.' };
        }

        return { valid: true };
    }

    function fileToBase64(file) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.readAsDataURL(file);
            reader.onload = (event) => {
                const img = new Image();
                img.src = event.target.result;
                img.onload = () => {
                    const canvas = document.createElement('canvas');
                    const ctx = canvas.getContext('2d');
                    const MAX_WIDTH = 800; const MAX_HEIGHT = 800;
                    let width = img.width; let height = img.height;
                    if (width > height) { if (width > MAX_WIDTH) { height *= MAX_WIDTH / width; width = MAX_WIDTH; } } 
                    else { if (height > MAX_HEIGHT) { width *= MAX_HEIGHT / height; height = MAX_HEIGHT; } }
                    canvas.width = width; canvas.height = height;
                    ctx.drawImage(img, 0, 0, width, height);
                    resolve(canvas.toDataURL('image/jpeg', 0.7));
                };
            };
            reader.onerror = error => reject(error);
        });
    }

    function setupProductForm() {
        const form = document.querySelector('#product-form form');
        const newForm = form.cloneNode(true);
        form.parentNode.replaceChild(newForm, form);

        const imageInput = newForm.querySelector('#product-images');
        
        imageInput.addEventListener('change', async function() {
            const files = Array.from(this.files);
            let orderOffset = document.getElementById('image-preview').children.length;
            for (const file of files) {
                const check = await validateImageFileClient(file);
                if (!check.valid) {
                    alert(check.reason);
                    continue;
                }
                const base64 = await fileToBase64(file);
                orderOffset++;
                addThumbnailToPreview(base64, orderOffset);
            }
            this.value = '';
        });

        newForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const btn = newForm.querySelector('button');
            const originalText = btn.innerText;
            btn.innerText = "Processando..."; btn.disabled = true;

            try {
                const name = document.getElementById('product-name').value;
                const priceVal = document.getElementById('product-price').value;
                const price = priceVal === "" ? 0 : parseFloat(priceVal);
                const desc = document.getElementById('product-description').value;
                const group = document.getElementById('new-group').value || document.getElementById('product-group').value || 'Geral';
                
                const previewItems = Array.from(document.querySelectorAll('.preview-item'));
                
                const itemsWithOrder = previewItems.map(item => {
                    return {
                        url: item.getAttribute('data-url'),
                        order: parseInt(item.querySelector('.order-input').value) || 999
                    };
                });

                itemsWithOrder.sort((a, b) => a.order - b.order);
                const images = itemsWithOrder.map(item => item.url);

                const id = editingProduct ? editingProduct.id : Date.now().toString();
                const newProd = { id, name, price, description: desc, group, images };
                
                await addProductToDB(newProd);
                
                alert('Salvo com sucesso!');
                newForm.reset();
                document.getElementById('image-preview').innerHTML = '';
                editingProduct = null;
                btn.innerText = "Salvar Produto";
                btn.style.backgroundColor = "";
                loadDashboardData();
            } catch(e) {
                alert('Erro: ' + e.message);
                btn.innerText = originalText;
            } finally {
                btn.disabled = false;
                validateOrder(); // Re-checa o botão
            }
        });
    }

    function updateGroupSelect(products) {
        let groups = Array.from(new Set(products.map(p => p.group || p.group_name))).filter(Boolean);
        groups.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
        const select = document.getElementById('product-group');
        select.innerHTML = '<option value="">Selecione...</option>';
        groups.forEach(g => { select.innerHTML += `<option value="${g}">${g}</option>`; });

        const bannerGroupSelect = document.getElementById('banner-group');
        if (bannerGroupSelect) {
            const prevVal = bannerGroupSelect.value;
            bannerGroupSelect.innerHTML = '<option value="">Todos os produtos (sem filtro)</option>';
            groups.forEach(g => { bannerGroupSelect.innerHTML += `<option value="${g}">${g}</option>`; });
            if (prevVal) bannerGroupSelect.value = prevVal;
        }
    }

    // =========================================
    // GERENCIAMENTO DE BANNERS (CARROSSEL HERO)
    // =========================================
    function bannerFileToBase64(file) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.readAsDataURL(file);
            reader.onload = (event) => {
                const img = new Image();
                img.src = event.target.result;
                img.onload = () => {
                    const canvas = document.createElement('canvas');
                    const ctx = canvas.getContext('2d');
                    const MAX_WIDTH = 1920;
                    const MAX_HEIGHT = 900;
                    let width = img.width;
                    let height = img.height;
                    if (width > MAX_WIDTH) {
                        height *= MAX_WIDTH / width;
                        width = MAX_WIDTH;
                    }
                    if (height > MAX_HEIGHT) {
                        width *= MAX_HEIGHT / height;
                        height = MAX_HEIGHT;
                    }
                    canvas.width = Math.round(width);
                    canvas.height = Math.round(height);
                    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                    resolve(canvas.toDataURL('image/jpeg', 0.85));
                };
            };
            reader.onerror = error => reject(error);
        });
    }

    async function loadBannersData() {
        allBanners = await getBanners(false);
        renderBannerTable();
    }

    function applyBannerPreviewTransform() {
        const img = document.getElementById('banner-preview-img');
        const zoomInput = document.getElementById('banner-zoom');
        const posXInput = document.getElementById('banner-pos-x');
        const posYInput = document.getElementById('banner-pos-y');
        const zoomVal = document.getElementById('banner-zoom-val');
        const posXVal = document.getElementById('banner-pos-x-val');
        const posYVal = document.getElementById('banner-pos-y-val');

        if (zoomInput) zoomInput.value = bannerFrame.zoom;
        if (posXInput) posXInput.value = bannerFrame.posX;
        if (posYInput) posYInput.value = bannerFrame.posY;
        if (zoomVal) zoomVal.textContent = `${bannerFrame.zoom}%`;
        if (posXVal) posXVal.textContent = `${bannerFrame.posX}%`;
        if (posYVal) posYVal.textContent = `${bannerFrame.posY}%`;

        if (img) {
            img.style.objectPosition = `${bannerFrame.posX}% ${bannerFrame.posY}%`;
            img.style.transformOrigin = `${bannerFrame.posX}% ${bannerFrame.posY}%`;
            img.style.transform = `scale(${bannerFrame.zoom / 100})`;
        }
    }

    function updateBannerPreview(url, frame = null) {
        currentBannerImage = url || '';
        if (frame) {
            bannerFrame = {
                zoom: parseInt(frame.zoom, 10) || 100,
                posX: frame.posX !== undefined ? parseInt(frame.posX, 10) : 50,
                posY: frame.posY !== undefined ? parseInt(frame.posY, 10) : 50
            };
        }
        const box = document.getElementById('banner-image-preview');
        const img = document.getElementById('banner-preview-img');
        if (!box || !img) return;
        if (currentBannerImage) {
            img.src = currentBannerImage;
            box.style.display = 'block';
            applyBannerPreviewTransform();
        } else {
            img.src = '';
            box.style.display = 'none';
        }
    }

    function resetBannerForm() {
        editingBanner = null;
        const form = document.getElementById('banner-form');
        if (form) form.reset();
        const activeCheckbox = document.getElementById('banner-active');
        if (activeCheckbox) activeCheckbox.checked = true;
        const btnText = document.getElementById('banner-btn-text');
        if (btnText) btnText.value = 'VER PRODUTOS';
        const orderInput = document.getElementById('banner-order');
        if (orderInput) orderInput.value = (allBanners.length + 1);
        bannerFrame = { zoom: 100, posX: 50, posY: 50 };
        updateBannerPreview('');
        const saveBtn = document.getElementById('banner-save-btn');
        if (saveBtn) {
            saveBtn.innerText = 'Salvar Banner';
            saveBtn.style.backgroundColor = '';
        }
        document.getElementById('banner-cancel-btn')?.classList.add('hidden');
    }

    function setupBannerForm() {
        if (bannerEventsInitialized) return;
        const form = document.getElementById('banner-form');
        if (!form) return;
        bannerEventsInitialized = true;

        const imgInput = document.getElementById('banner-image');
        const removeImgBtn = document.getElementById('banner-remove-img');
        const resetFrameBtn = document.getElementById('banner-reset-frame');
        const cancelBtn = document.getElementById('banner-cancel-btn');
        const zoomInput = document.getElementById('banner-zoom');
        const posXInput = document.getElementById('banner-pos-x');
        const posYInput = document.getElementById('banner-pos-y');
        const stage = document.getElementById('banner-crop-stage');

        imgInput?.addEventListener('change', async function () {
            const file = this.files[0];
            if (!file) return;
            const check = await validateImageFileClient(file);
            if (!check.valid) {
                alert(check.reason);
                this.value = '';
                return;
            }
            const base64 = await bannerFileToBase64(file);
            bannerFrame = { zoom: 100, posX: 50, posY: 50 };
            updateBannerPreview(base64, bannerFrame);
            this.value = '';
        });

        zoomInput?.addEventListener('input', (e) => {
            bannerFrame.zoom = parseInt(e.target.value, 10) || 100;
            applyBannerPreviewTransform();
        });
        posXInput?.addEventListener('input', (e) => {
            bannerFrame.posX = parseInt(e.target.value, 10);
            applyBannerPreviewTransform();
        });
        posYInput?.addEventListener('input', (e) => {
            bannerFrame.posY = parseInt(e.target.value, 10);
            applyBannerPreviewTransform();
        });

        resetFrameBtn?.addEventListener('click', () => {
            bannerFrame = { zoom: 100, posX: 50, posY: 50 };
            applyBannerPreviewTransform();
        });

        // Arrastar a imagem dentro do retângulo de prévia para ajustar posição X/Y
        if (stage) {
            let isDragging = false;
            let startX = 0;
            let startY = 0;
            let startPosX = 50;
            let startPosY = 50;

            const onPointerDown = (clientX, clientY) => {
                isDragging = true;
                startX = clientX;
                startY = clientY;
                startPosX = bannerFrame.posX;
                startPosY = bannerFrame.posY;
                stage.classList.add('dragging');
            };

            const onPointerMove = (clientX, clientY) => {
                if (!isDragging) return;
                const rect = stage.getBoundingClientRect();
                const dx = ((clientX - startX) / rect.width) * 100;
                const dy = ((clientY - startY) / rect.height) * 100;
                bannerFrame.posX = Math.round(Math.min(100, Math.max(0, startPosX - dx)));
                bannerFrame.posY = Math.round(Math.min(100, Math.max(0, startPosY - dy)));
                applyBannerPreviewTransform();
            };

            const onPointerUp = () => {
                isDragging = false;
                stage.classList.remove('dragging');
            };

            stage.addEventListener('mousedown', (e) => { e.preventDefault(); onPointerDown(e.clientX, e.clientY); });
            window.addEventListener('mousemove', (e) => onPointerMove(e.clientX, e.clientY));
            window.addEventListener('mouseup', onPointerUp);

            stage.addEventListener('touchstart', (e) => {
                if (e.touches.length === 1) onPointerDown(e.touches[0].clientX, e.touches[0].clientY);
            }, { passive: true });
            window.addEventListener('touchmove', (e) => {
                if (isDragging && e.touches.length === 1) onPointerMove(e.touches[0].clientX, e.touches[0].clientY);
            }, { passive: true });
            window.addEventListener('touchend', onPointerUp);
        }

        removeImgBtn?.addEventListener('click', () => updateBannerPreview(''));
        cancelBtn?.addEventListener('click', () => resetBannerForm());

        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const titleVal = document.getElementById('banner-title').value.trim();
            if (!titleVal && !currentBannerImage) {
                alert('Informe um título ou adicione uma imagem para o banner.');
                return;
            }

            const saveBtn = document.getElementById('banner-save-btn');
            const originalText = saveBtn.innerText;
            saveBtn.innerText = 'Salvando...';
            saveBtn.disabled = true;

            try {
                const payload = {
                    id: editingBanner ? editingBanner.id : Date.now().toString(),
                    title: titleVal,
                    highlight: document.getElementById('banner-highlight').value.trim(),
                    subtitle: document.getElementById('banner-subtitle').value.trim(),
                    buttonText: document.getElementById('banner-btn-text').value.trim(),
                    group: document.getElementById('banner-group').value,
                    order: parseInt(document.getElementById('banner-order').value, 10) || 1,
                    active: document.getElementById('banner-active').checked,
                    image: currentBannerImage,
                    imageZoom: bannerFrame.zoom,
                    imagePosX: bannerFrame.posX,
                    imagePosY: bannerFrame.posY
                };

                await saveBannerToDB(payload);
                alert('Banner salvo com sucesso!');
                await loadBannersData();
                resetBannerForm();
            } catch (err) {
                alert('Erro ao salvar banner: ' + err.message);
                saveBtn.innerText = originalText;
            } finally {
                saveBtn.disabled = false;
            }
        });
    }

    function renderBannerTable() {
        const tbody = document.querySelector('#banner-table tbody');
        if (!tbody) return;

        if (!allBanners.length) {
            tbody.innerHTML = '<tr><td colspan="4" style="text-align:center; color:#888; padding:20px;">Nenhum banner cadastrado ainda. O banner padrão será exibido na loja.</td></tr>';
            return;
        }

        tbody.innerHTML = allBanners.map(b => {
            const thumb = b.image ? `<img src="${b.image}" alt="" style="width:56px; height:36px; object-fit:cover; border-radius:6px; background:#111;">` : '<span style="color:#999; font-size:0.75rem;">Sem foto</span>';
            const statusBadge = b.active
                ? '<span style="color:#16a34a; font-weight:700; font-size:0.82rem;">Ativo</span>'
                : '<span style="color:#6b7280; font-weight:700; font-size:0.82rem;">Inativo</span>';
            const toggleLabel = b.active ? 'Inativar' : 'Ativar';
            const toggleColor = b.active ? '#6b7280' : '#16a34a';
            const fullTitle = (`${b.title}${b.highlight ? ' ' + b.highlight : ''}`).trim() || '(Banner somente imagem)';
            const groupLabel = b.group ? `Grupo: ${b.group}` : 'Todos os produtos';

            return `
                <tr>
                    <td>${thumb}</td>
                    <td title="${fullTitle} — ${groupLabel}">
                        <strong style="display:block; overflow:hidden; text-overflow:ellipsis;">${fullTitle}</strong>
                        <small style="color:#666;">${groupLabel}</small>
                    </td>
                    <td style="text-align:center;">${statusBadge}</td>
                    <td style="white-space: normal;">
                        <div class="admin-actions-wrap">
                            <button class="action-btn btn-banner-toggle" data-id="${b.id}" data-active="${b.active}" style="color:${toggleColor};">${toggleLabel}</button>
                            <button class="action-btn btn-edit btn-banner-edit" data-id="${b.id}">Editar</button>
                            <button class="action-btn btn-delete btn-banner-delete" data-id="${b.id}" title="Excluir" aria-label="Excluir">${TRASH_SVG}</button>
                        </div>
                    </td>
                </tr>
            `;
        }).join('');

        tbody.querySelectorAll('.btn-banner-toggle').forEach(btn => {
            btn.addEventListener('click', async () => {
                const id = btn.dataset.id;
                const nextActive = btn.dataset.active !== 'true';
                btn.disabled = true;
                try {
                    await toggleBannerActiveInDB(id, nextActive);
                    await loadBannersData();
                } catch (err) {
                    alert(err.message);
                    btn.disabled = false;
                }
            });
        });

        tbody.querySelectorAll('.btn-banner-edit').forEach(btn => {
            btn.addEventListener('click', () => {
                const banner = allBanners.find(b => String(b.id) === String(btn.dataset.id));
                if (!banner) return;
                editingBanner = banner;
                document.getElementById('banner-title').value = banner.title || '';
                document.getElementById('banner-highlight').value = banner.highlight || '';
                document.getElementById('banner-subtitle').value = banner.subtitle || '';
                document.getElementById('banner-btn-text').value = banner.buttonText !== undefined ? banner.buttonText : 'VER PRODUTOS';
                document.getElementById('banner-group').value = banner.group || '';
                document.getElementById('banner-order').value = banner.order || 1;
                document.getElementById('banner-active').checked = Boolean(banner.active);
                updateBannerPreview(banner.image || '', {
                    zoom: banner.imageZoom || 100,
                    posX: banner.imagePosX !== undefined ? banner.imagePosX : 50,
                    posY: banner.imagePosY !== undefined ? banner.imagePosY : 50
                });

                const saveBtn = document.getElementById('banner-save-btn');
                saveBtn.innerText = 'Salvar Alterações do Banner';
                saveBtn.style.backgroundColor = '#F59E0B';
                document.getElementById('banner-cancel-btn')?.classList.remove('hidden');
                document.getElementById('banner-manager').scrollIntoView({ behavior: 'smooth' });
            });
        });

        tbody.querySelectorAll('.btn-banner-delete').forEach(btn => {
            btn.addEventListener('click', async () => {
                if (!confirm('Apagar este banner?')) return;
                try {
                    await deleteBannerFromDB(btn.dataset.id);
                    await loadBannersData();
                } catch (err) {
                    alert(err.message);
                }
            });
        });
    }

    async function updateStats(prefetchedStats = null, prefetchedProducts = null) {
        const stats = prefetchedStats || await getInteractionStats();
        const profit = await calculateProfit(prefetchedProducts || allProducts);
        document.getElementById('total-clicks').innerText = stats.clicks || 0;
        document.getElementById('total-views').innerText = stats.views || 0;
        document.getElementById('profit-display').innerText = `R$ ${profit.toFixed(2)}`;
    }
});
