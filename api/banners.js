const { neon } = require('@neondatabase/serverless');
const {
    applySecurityHeaders,
    getClientIp,
    detectSuspiciousInput,
    validateImagePayload,
    logSecurityEvent
} = require('./_security');

async function ensureBannersTable(sql) {
    await sql`
        CREATE TABLE IF NOT EXISTS hero_banners (
            id TEXT PRIMARY KEY,
            title TEXT DEFAULT '',
            highlight TEXT DEFAULT '',
            subtitle TEXT DEFAULT '',
            button_text TEXT DEFAULT 'VER PRODUTOS',
            image TEXT DEFAULT '',
            group_name TEXT DEFAULT '',
            active BOOLEAN DEFAULT true,
            sort_order INTEGER DEFAULT 0,
            image_zoom INTEGER DEFAULT 100,
            image_pos_x INTEGER DEFAULT 50,
            image_pos_y INTEGER DEFAULT 50
        )
    `;
    await sql`ALTER TABLE hero_banners ADD COLUMN IF NOT EXISTS image_zoom INTEGER DEFAULT 100`;
    await sql`ALTER TABLE hero_banners ADD COLUMN IF NOT EXISTS image_pos_x INTEGER DEFAULT 50`;
    await sql`ALTER TABLE hero_banners ADD COLUMN IF NOT EXISTS image_pos_y INTEGER DEFAULT 50`;
}

module.exports = async (req, res) => {
    applySecurityHeaders(res);
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
        return res.status(200).end();
    }

    if (!process.env.DATABASE_URL) {
        return res.status(500).json({ error: 'Conexão com Banco não configurada' });
    }
    const sql = neon(process.env.DATABASE_URL);

    let body = req.body;
    if (typeof body === 'string') {
        try {
            body = JSON.parse(body);
        } catch (e) {}
    }

    try {
        if (req.method === 'GET') {
            const query = req.query || {};
            const onlyActive = query.active === 'true' || query.active === '1';

            if (onlyActive) {
                res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
            } else {
                res.setHeader('Cache-Control', 'no-store');
            }

            let rows;
            try {
                rows = onlyActive
                    ? await sql`SELECT * FROM hero_banners WHERE active = true ORDER BY sort_order ASC, id ASC`
                    : await sql`SELECT * FROM hero_banners ORDER BY sort_order ASC, id ASC`;
            } catch (err) {
                // Tabela ainda não foi criada: retorna vazio rapidamente sem atrasar o carregamento
                if (err && err.code === '42P01') {
                    return res.status(200).json([]);
                }
                throw err;
            }

            const banners = rows.map(b => ({
                id: b.id,
                title: b.title || '',
                highlight: b.highlight || '',
                subtitle: b.subtitle || '',
                buttonText: b.button_text !== null && b.button_text !== undefined ? b.button_text : 'VER PRODUTOS',
                image: b.image || '',
                group: b.group_name || '',
                active: Boolean(b.active),
                order: parseInt(b.sort_order, 10) || 0,
                imageZoom: parseInt(b.image_zoom, 10) || 100,
                imagePosX: b.image_pos_x !== null && b.image_pos_x !== undefined ? parseInt(b.image_pos_x, 10) : 50,
                imagePosY: b.image_pos_y !== null && b.image_pos_y !== undefined ? parseInt(b.image_pos_y, 10) : 50
            }));

            return res.status(200).json(banners);
        }

        if (req.method === 'POST') {
            if (!body || (!body.title && !body.image)) {
                return res.status(400).json({ error: 'Informe um título ou selecione uma imagem para o banner' });
            }

            const ip = getClientIp(req);
            const userAgent = String(req.headers['user-agent'] || '').slice(0, 250);

            const id = String(body.id || Date.now()).slice(0, 64);
            const title = String(body.title || '').trim().slice(0, 200);
            const highlight = String(body.highlight || '').trim().slice(0, 120);
            const subtitle = String(body.subtitle || '').trim().slice(0, 300);
            const buttonText = body.buttonText !== undefined ? String(body.buttonText).trim().slice(0, 60) : 'VER PRODUTOS';
            const image = String(body.image || '');
            const groupName = String(body.group || '').trim().slice(0, 100);
            const active = body.active !== undefined ? Boolean(body.active) : true;
            const sortOrder = parseInt(body.order, 10) || 0;
            const imageZoom = Math.min(250, Math.max(50, parseInt(body.imageZoom, 10) || 100));
            const imagePosX = Math.min(100, Math.max(0, body.imagePosX !== undefined ? parseInt(body.imagePosX, 10) : 50));
            const imagePosY = Math.min(100, Math.max(0, body.imagePosY !== undefined ? parseInt(body.imagePosY, 10) : 50));

            if (detectSuspiciousInput(title) || detectSuspiciousInput(highlight) || detectSuspiciousInput(subtitle) || detectSuspiciousInput(groupName)) {
                await logSecurityEvent(sql, {
                    eventType: 'SQLI_BANNER_BLOCKED',
                    ip,
                    userAgent,
                    details: `Entrada suspeita bloqueada no cadastro de banner: ${title.slice(0, 80)}`
                });
                return res.status(400).json({ error: 'Conteúdo não permitido detectado nos campos do banner.' });
            }

            if (image) {
                const imgCheck = validateImagePayload(image, 2500000);
                if (!imgCheck.valid) {
                    await logSecurityEvent(sql, {
                        eventType: 'MALICIOUS_UPLOAD_BLOCKED',
                        ip,
                        userAgent,
                        details: `Upload de banner bloqueado: ${imgCheck.reason}`
                    });
                    return res.status(400).json({ error: imgCheck.reason });
                }
            }

            await ensureBannersTable(sql);

            await sql`
                INSERT INTO hero_banners (id, title, highlight, subtitle, button_text, image, group_name, active, sort_order, image_zoom, image_pos_x, image_pos_y)
                VALUES (${id}, ${title}, ${highlight}, ${subtitle}, ${buttonText}, ${image}, ${groupName}, ${active}, ${sortOrder}, ${imageZoom}, ${imagePosX}, ${imagePosY})
                ON CONFLICT (id) DO UPDATE SET
                    title = EXCLUDED.title,
                    highlight = EXCLUDED.highlight,
                    subtitle = EXCLUDED.subtitle,
                    button_text = EXCLUDED.button_text,
                    image = EXCLUDED.image,
                    group_name = EXCLUDED.group_name,
                    active = EXCLUDED.active,
                    sort_order = EXCLUDED.sort_order,
                    image_zoom = EXCLUDED.image_zoom,
                    image_pos_x = EXCLUDED.image_pos_x,
                    image_pos_y = EXCLUDED.image_pos_y
            `;

            return res.status(200).json({ message: 'Banner salvo com sucesso', id });
        }

        if (req.method === 'PATCH') {
            if (!body || !body.id) {
                return res.status(400).json({ error: 'ID do banner é obrigatório' });
            }
            const active = Boolean(body.active);
            await sql`UPDATE hero_banners SET active = ${active} WHERE id = ${String(body.id)}`;
            return res.status(200).json({ message: 'Status atualizado', active });
        }

        if (req.method === 'DELETE') {
            if (!body || !body.id) {
                return res.status(400).json({ error: 'ID necessário' });
            }
            await sql`DELETE FROM hero_banners WHERE id = ${String(body.id)}`;
            return res.status(200).json({ message: 'Banner removido' });
        }
    } catch (error) {
        console.error('Erro API Banners:', error);
        return res.status(500).json({ error: error.message });
    }

    return res.status(405).json({ error: 'Método não permitido' });
};
