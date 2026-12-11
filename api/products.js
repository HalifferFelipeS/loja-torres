const { neon } = require('@neondatabase/serverless');
const {
    applySecurityHeaders,
    getClientIp,
    detectSuspiciousInput,
    validateImagePayload,
    logSecurityEvent
} = require('./_security');

module.exports = async (req, res) => {
    // 1. Segurança & CORS
    applySecurityHeaders(res);
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
        return res.status(200).end();
    }

    // 2. Conexão
    if (!process.env.DATABASE_URL) {
        return res.status(500).json({ error: "Conexão com Banco não configurada" });
    }
    const sql = neon(process.env.DATABASE_URL);

    // 3. Tratamento de corpo da requisição
    let body = req.body;
    if (typeof body === 'string') {
        try {
            body = JSON.parse(body);
        } catch (e) {}
    }

    try {
        // --- LEITURA (GET) ---
        if (req.method === 'GET') {
            const query = req.query || {};
            const nocache = query.nocache === '1' || query.nocache === 'true';

            if (!nocache) {
                res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
            } else {
                res.setHeader('Cache-Control', 'no-store');
            }

            // Modo 1: Produto único completo (para modal, carrossel do card ou edição no admin)
            if (query.id) {
                const rows = await sql`SELECT * FROM products WHERE id = ${String(query.id)} LIMIT 1`;
                if (!rows.length) return res.status(404).json({ error: 'Produto não encontrado' });
                const p = rows[0];
                const imgs = p.images ? (typeof p.images === 'string' ? JSON.parse(p.images) : p.images) : [];
                return res.status(200).json({
                    id: p.id,
                    name: p.name,
                    price: parseFloat(p.price),
                    description: p.description,
                    group: p.group_name,
                    images: imgs,
                    imageCount: imgs.length
                });
            }

            // Modo 1b: Capas (thumbs) em 1 única requisição (thumbs=all ou lista de IDs)
            if (query.thumbs) {
                let rows;
                if (query.thumbs === 'all') {
                    rows = await sql`SELECT id, images->0 AS thumb FROM products`;
                } else {
                    const ids = String(query.thumbs).split(',').map(s => s.trim()).filter(Boolean);
                    if (!ids.length) return res.status(200).json({});
                    rows = await sql`SELECT id, images->0 AS thumb FROM products WHERE id = ANY(${ids})`;
                }
                const map = {};
                rows.forEach(r => { map[r.id] = r.thumb || ''; });
                return res.status(200).json(map);
            }

            // Modo 2: Apenas metadados sem imagens (super leve para tabela do Admin e 1ª pintura instantânea)
            if (query.meta === '1' || query.meta === 'true') {
                const rows = await sql`
                    SELECT id, name, price, description, group_name,
                           jsonb_array_length(COALESCE(images, '[]'::jsonb)) AS img_count
                    FROM products
                `;
                const products = rows.map(p => ({
                    id: p.id,
                    name: p.name,
                    price: parseFloat(p.price),
                    description: p.description,
                    group: p.group_name,
                    images: [],
                    imageCount: parseInt(p.img_count, 10) || 0
                }));
                return res.status(200).json(products);
            }

            // Modo 3: Lite para a vitrine (apenas a 1ª foto de capa + contagem, reduz payload pela metade)
            if (query.lite === '1' || query.lite === 'true') {
                const rows = await sql`
                    SELECT id, name, price, description, group_name,
                           images->0 AS thumb,
                           jsonb_array_length(COALESCE(images, '[]'::jsonb)) AS img_count
                    FROM products
                `;
                const products = rows.map(p => ({
                    id: p.id,
                    name: p.name,
                    price: parseFloat(p.price),
                    description: p.description,
                    group: p.group_name,
                    images: p.thumb ? [p.thumb] : [],
                    imageCount: parseInt(p.img_count, 10) || 0
                }));
                return res.status(200).json(products);
            }

            // Modo padrão (completo)
            const rows = await sql`SELECT * FROM products`;
            const products = rows.map(p => {
                const imgs = p.images ? (typeof p.images === 'string' ? JSON.parse(p.images) : p.images) : [];
                return {
                    id: p.id,
                    name: p.name,
                    price: parseFloat(p.price),
                    description: p.description,
                    group: p.group_name,
                    images: imgs,
                    imageCount: imgs.length
                };
            });

            return res.status(200).json(products);
        }

        // --- CRIAÇÃO E EDIÇÃO (POST) ---
        if (req.method === 'POST') {
            if (!body || !body.name) return res.status(400).json({ error: "Dados do produto inválidos" });

            const ip = getClientIp(req);
            const userAgent = String(req.headers['user-agent'] || '').slice(0, 250);

            const id = String(body.id || Date.now()).slice(0, 64);
            const name = String(body.name).trim().slice(0, 200);
            const description = String(body.description || '').trim().slice(0, 4000);
            const groupName = String(body.group || 'Geral').trim().slice(0, 100);
            const price = Number.isFinite(parseFloat(body.price)) ? Math.max(0, parseFloat(body.price)) : 0;

            if (detectSuspiciousInput(name) || detectSuspiciousInput(description) || detectSuspiciousInput(groupName)) {
                await logSecurityEvent(sql, {
                    eventType: 'SQLI_PRODUCT_BLOCKED',
                    ip,
                    userAgent,
                    details: `Entrada suspeita bloqueada no cadastro de produto: ${name.slice(0, 80)}`
                });
                return res.status(400).json({ error: 'Conteúdo não permitido detectado nos campos do produto.' });
            }

            const imagesArray = Array.isArray(body.images) ? body.images.slice(0, 10) : [];
            for (const img of imagesArray) {
                const check = validateImagePayload(img, 1500000);
                if (!check.valid) {
                    await logSecurityEvent(sql, {
                        eventType: 'MALICIOUS_UPLOAD_BLOCKED',
                        ip,
                        userAgent,
                        details: `Upload de imagem bloqueado em produto (${name.slice(0, 60)}): ${check.reason}`
                    });
                    return res.status(400).json({ error: check.reason });
                }
            }

            const imagesString = JSON.stringify(imagesArray);

            await sql`
                INSERT INTO products (id, name, price, description, group_name, images)
                VALUES (${id}, ${name}, ${price}, ${description}, ${groupName}, ${imagesString})
                ON CONFLICT (id) DO UPDATE SET
                    name = EXCLUDED.name,
                    price = EXCLUDED.price,
                    description = EXCLUDED.description,
                    group_name = EXCLUDED.group_name,
                    images = EXCLUDED.images
            `;
            return res.status(200).json({ message: "Salvo com sucesso" });
        }

        // --- EXCLUSÃO (DELETE) ---
        if (req.method === 'DELETE') {
            if (!body || !body.id) return res.status(400).json({ error: "ID necessário" });

            await sql`DELETE FROM products WHERE id = ${String(body.id)}`;
            return res.status(200).json({ message: "Deletado" });
        }

    } catch (error) {
        console.error("Erro API Products:", error);
        return res.status(500).json({ error: error.message });
    }

    return res.status(405).json({ error: "Método não permitido" });
};
