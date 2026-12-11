const crypto = require('crypto');

// =========================================
// HEADERS DE SEGURANÇA PADRÃO
// =========================================
function applySecurityHeaders(res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-XSS-Protection', '1; mode=block');
}

// =========================================
// IDENTIFICAÇÃO DE IP DO CLIENTE
// =========================================
function getClientIp(req) {
    const forwarded = req.headers['x-forwarded-for'] || req.headers['x-real-ip'];
    if (forwarded) {
        return String(forwarded).split(',')[0].trim().slice(0, 64);
    }
    return String(req.socket?.remoteAddress || 'unknown').slice(0, 64);
}

// =========================================
// DETECÇÃO DE PADRÕES DE SQL INJECTION / XSS
// =========================================
const SQLI_PATTERNS = [
    /(\b(union|select|insert|update|delete|drop|alter|create|truncate|exec|execute)\b[\s\S]*\b(from|into|table|database|where|set)\b)/i,
    /(['"`]\s*(or|and)\s*['"`]?\d+['"`]?\s*=\s*['"`]?\d+)/i,
    /(--|\/\*|\*\/|;\s*(drop|delete|insert|update|select|alter))/i,
    /\b(sleep|pg_sleep|benchmark|waitfor\s+delay)\s*\(/i,
    /<\s*script\b/i,
    /javascript\s*:/i
];

function detectSuspiciousInput(value) {
    if (typeof value !== 'string' || !value) return false;
    return SQLI_PATTERNS.some((pattern) => pattern.test(value));
}

// =========================================
// HASH SEGURO DE SENHA (SCRYPT + TIMING-SAFE)
// =========================================
function hashPassword(password) {
    const salt = crypto.randomBytes(16).toString('hex');
    const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
    return `scrypt$${salt}$${derived}`;
}

function verifyPassword(plainPassword, storedPassword) {
    if (!plainPassword || !storedPassword) return { valid: false, needsUpgrade: false };
    const stored = String(storedPassword);

    if (stored.startsWith('scrypt$')) {
        const parts = stored.split('$');
        if (parts.length !== 3) return { valid: false, needsUpgrade: false };
        const [, salt, storedHashHex] = parts;
        const derived = crypto.scryptSync(String(plainPassword), salt, 64);
        const storedBuf = Buffer.from(storedHashHex, 'hex');
        if (derived.length !== storedBuf.length) return { valid: false, needsUpgrade: false };
        return { valid: crypto.timingSafeEqual(derived, storedBuf), needsUpgrade: false };
    }

    // Compatibilidade com senhas legadas em texto puro (atualiza automaticamente para hash após login)
    const a = Buffer.from(String(plainPassword));
    const b = Buffer.from(stored);
    const valid = a.length === b.length && crypto.timingSafeEqual(a, b);
    return { valid, needsUpgrade: valid };
}

// =========================================
// VALIDAÇÃO RIGOROSA DE IMAGENS (MAGIC BYTES)
// =========================================
const ALLOWED_MIME_REGEX = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/;
const SAFE_LOCAL_ASSET_REGEX = /^[a-zA-Z0-9._-]+\.(jpg|jpeg|png|webp)$/i;

function hasValidImageMagicBytes(buffer) {
    if (!buffer || buffer.length < 12) return false;
    // JPEG: FF D8 FF
    if (buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF) return true;
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
        buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47 &&
        buffer[4] === 0x0D && buffer[5] === 0x0A && buffer[6] === 0x1A && buffer[7] === 0x0A
    ) return true;
    // WEBP: RIFF....WEBP
    if (
        buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46 &&
        buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50
    ) return true;
    return false;
}

function validateImagePayload(imageStr, maxBytes = 1500000) {
    if (!imageStr) return { valid: true };
    if (typeof imageStr !== 'string') {
        return { valid: false, reason: 'Formato de imagem inválido.' };
    }

    // Permite assets locais estáticos seguros (ex: hero-tools.jpg, Logo.png)
    if (SAFE_LOCAL_ASSET_REGEX.test(imageStr.trim())) {
        return { valid: true };
    }

    // Bloqueia expressamente SVG, HTML, scripts e protocolos perigosos
    if (/data:image\/svg|data:text\/|<script|javascript:/i.test(imageStr)) {
        return { valid: false, reason: 'Tipo de arquivo não permitido (possível conteúdo malicioso).' };
    }

    const match = imageStr.match(ALLOWED_MIME_REGEX);
    if (!match) {
        return { valid: false, reason: 'Apenas imagens JPG, PNG ou WEBP válidas são aceitas.' };
    }

    const base64Data = match[2];
    const estimatedBytes = Math.floor((base64Data.length * 3) / 4);
    if (estimatedBytes > maxBytes) {
        return { valid: false, reason: `Imagem excede o limite permitido (${Math.round(maxBytes / 1024 / 1024 * 10) / 10} MB).` };
    }

    try {
        // Decodifica os primeiros bytes para validar a assinatura real (magic bytes)
        const headerBuf = Buffer.from(base64Data.slice(0, 32), 'base64');
        if (!hasValidImageMagicBytes(headerBuf)) {
            return { valid: false, reason: 'Assinatura binária da imagem inválida ou arquivo adulterado.' };
        }
    } catch (e) {
        return { valid: false, reason: 'Conteúdo Base64 corrompido.' };
    }

    return { valid: true };
}

// =========================================
// TABELAS E LOGS DE SEGURANÇA NO NEON
// =========================================
async function ensureSecurityTables(sql) {
    await sql`
        CREATE TABLE IF NOT EXISTS login_lockouts (
            identifier TEXT PRIMARY KEY,
            ip_address TEXT NOT NULL,
            email TEXT DEFAULT '',
            failed_attempts INT DEFAULT 0,
            lockout_level INT DEFAULT 0,
            locked_until TIMESTAMPTZ,
            last_attempt_at TIMESTAMPTZ DEFAULT NOW()
        )
    `;
    await sql`
        CREATE TABLE IF NOT EXISTS security_logs (
            id SERIAL PRIMARY KEY,
            event_type TEXT NOT NULL,
            ip_address TEXT NOT NULL,
            email TEXT DEFAULT '',
            user_agent TEXT DEFAULT '',
            details TEXT DEFAULT '',
            created_at TIMESTAMPTZ DEFAULT NOW()
        )
    `;
}

async function logSecurityEvent(sql, { eventType, ip, email = '', userAgent = '', details = '' }) {
    try {
        await ensureSecurityTables(sql);
        await sql`
            INSERT INTO security_logs (event_type, ip_address, email, user_agent, details)
            VALUES (
                ${String(eventType).slice(0, 60)},
                ${String(ip || 'unknown').slice(0, 64)},
                ${String(email || '').slice(0, 150)},
                ${String(userAgent || '').slice(0, 250)},
                ${String(details || '').slice(0, 500)}
            )
        `;
    } catch (e) {
        console.error('Erro ao registrar log de segurança:', e.message);
    }
}

module.exports = {
    applySecurityHeaders,
    getClientIp,
    detectSuspiciousInput,
    hashPassword,
    verifyPassword,
    validateImagePayload,
    ensureSecurityTables,
    logSecurityEvent
};
