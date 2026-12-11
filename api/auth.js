const { neon } = require('@neondatabase/serverless');
const {
    applySecurityHeaders,
    getClientIp,
    detectSuspiciousInput,
    hashPassword,
    verifyPassword,
    ensureSecurityTables,
    logSecurityEvent
} = require('./_security');

// Escalonamento progressivo de bloqueio (em minutos): 2 -> 4 -> 8 -> 15 -> 30 -> 60
const LOCKOUT_MINUTES_STEPS = [2, 4, 8, 15, 30, 60];
const MAX_ATTEMPTS_BEFORE_FIRST_LOCK = 3;

function getLockoutMinutes(level) {
    const idx = Math.min(Math.max(level - 1, 0), LOCKOUT_MINUTES_STEPS.length - 1);
    return LOCKOUT_MINUTES_STEPS[idx];
}

function formatWaitTime(seconds) {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    if (mins > 0 && secs > 0) return `${mins} min e ${secs}s`;
    if (mins > 0) return `${mins} minuto${mins > 1 ? 's' : ''}`;
    return `${secs} segundos`;
}

module.exports = async (req, res) => {
    applySecurityHeaders(res);
    res.setHeader('Access-Control-Allow-Credentials', true);
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS,PATCH,DELETE,POST,PUT');
    res.setHeader(
        'Access-Control-Allow-Headers',
        'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version'
    );
    res.setHeader('Cache-Control', 'no-store');

    if (req.method === 'OPTIONS') return res.status(200).end();

    if (!process.env.DATABASE_URL) {
        return res.status(500).json({ error: 'DATABASE_URL não configurada na Vercel' });
    }
    const sql = neon(process.env.DATABASE_URL);

    let body = req.body;
    if (typeof body === 'string') {
        try {
            body = JSON.parse(body);
        } catch (e) {
            return res.status(400).json({ error: 'JSON inválido' });
        }
    }

    const ip = getClientIp(req);
    const userAgent = String(req.headers['user-agent'] || '').slice(0, 250);
    const rawEmail = body?.email ? String(body.email).trim().slice(0, 150) : '';
    const email = rawEmail.toLowerCase();
    const password = body?.password ? String(body.password).slice(0, 200) : '';
    const action = body?.action ? String(body.action).trim() : '';

    try {
        if (req.method !== 'POST') {
            return res.status(405).json({ error: 'Método não permitido' });
        }

        await sql`
            CREATE TABLE IF NOT EXISTS admins (
                id SERIAL PRIMARY KEY,
                email TEXT UNIQUE NOT NULL,
                password TEXT NOT NULL
            )
        `;
        await ensureSecurityTables(sql);

        const identifier = `ip:${ip}`;

        // 1. Verifica se o IP já está em período de bloqueio (timeout ativo)
        const lockRows = await sql`
            SELECT failed_attempts, lockout_level, locked_until
            FROM login_lockouts
            WHERE identifier = ${identifier}
            LIMIT 1
        `;
        const currentLock = lockRows[0] || { failed_attempts: 0, lockout_level: 0, locked_until: null };

        if (currentLock.locked_until) {
            const lockedUntilMs = new Date(currentLock.locked_until).getTime();
            const nowMs = Date.now();
            if (lockedUntilMs > nowMs) {
                const retryAfterSeconds = Math.ceil((lockedUntilMs - nowMs) / 1000);
                await logSecurityEvent(sql, {
                    eventType: 'LOGIN_BLOCKED_ACTIVE_TIMEOUT',
                    ip,
                    email,
                    userAgent,
                    details: `Tentativa durante bloqueio ativo (nível ${currentLock.lockout_level}, restam ${retryAfterSeconds}s).`
                });
                return res.status(429).json({
                    error: `Muitas tentativas inválidas. Aguarde ${formatWaitTime(retryAfterSeconds)} para tentar novamente.`,
                    locked: true,
                    retryAfterSeconds,
                    lockedUntil: currentLock.locked_until
                });
            }
        }

        // 2. Detecta tentativa de SQL Injection / XSS nos campos enviados
        if (detectSuspiciousInput(rawEmail) || detectSuspiciousInput(password)) {
            const nextLevel = (parseInt(currentLock.lockout_level, 10) || 0) + 1;
            const lockMinutes = getLockoutMinutes(nextLevel);
            const lockedUntil = new Date(Date.now() + lockMinutes * 60 * 1000).toISOString();

            await sql`
                INSERT INTO login_lockouts (identifier, ip_address, email, failed_attempts, lockout_level, locked_until, last_attempt_at)
                VALUES (${identifier}, ${ip}, ${email}, ${MAX_ATTEMPTS_BEFORE_FIRST_LOCK}, ${nextLevel}, ${lockedUntil}, NOW())
                ON CONFLICT (identifier) DO UPDATE SET
                    email = EXCLUDED.email,
                    failed_attempts = login_lockouts.failed_attempts + 1,
                    lockout_level = ${nextLevel},
                    locked_until = ${lockedUntil},
                    last_attempt_at = NOW()
            `;

            await logSecurityEvent(sql, {
                eventType: 'SQLI_ATTEMPT_BLOCKED',
                ip,
                email,
                userAgent,
                details: `Padrão suspeito de injeção detectado. Bloqueado por ${lockMinutes} min (nível ${nextLevel}).`
            });

            return res.status(429).json({
                error: `Tentativa suspeita bloqueada e registrada. Aguarde ${formatWaitTime(lockMinutes * 60)}.`,
                locked: true,
                retryAfterSeconds: lockMinutes * 60,
                lockedUntil
            });
        }

        // --- LOGIN ---
        if (action === 'login') {
            if (!email || !password) {
                return res.status(400).json({ error: 'Informe email e senha.' });
            }

            const users = await sql`SELECT id, email, password FROM admins WHERE LOWER(email) = ${email} LIMIT 1`;
            const user = users[0];
            const check = user ? verifyPassword(password, user.password) : { valid: false, needsUpgrade: false };

            if (check.valid) {
                // Atualiza senha antiga em texto puro para hash scrypt automaticamente
                if (check.needsUpgrade) {
                    const hashed = hashPassword(password);
                    await sql`UPDATE admins SET password = ${hashed} WHERE id = ${user.id}`;
                }

                // Zera contador de bloqueio após login bem-sucedido
                await sql`
                    INSERT INTO login_lockouts (identifier, ip_address, email, failed_attempts, lockout_level, locked_until, last_attempt_at)
                    VALUES (${identifier}, ${ip}, ${email}, 0, 0, NULL, NOW())
                    ON CONFLICT (identifier) DO UPDATE SET
                        email = EXCLUDED.email,
                        failed_attempts = 0,
                        lockout_level = 0,
                        locked_until = NULL,
                        last_attempt_at = NOW()
                `;

                await logSecurityEvent(sql, {
                    eventType: 'LOGIN_SUCCESS',
                    ip,
                    email,
                    userAgent,
                    details: 'Login administrativo autenticado com sucesso.'
                });

                return res.status(200).json({ success: true });
            }

            // Login falhou -> incrementa tentativas e aplica bloqueio progressivo
            const nextFailed = (parseInt(currentLock.failed_attempts, 10) || 0) + 1;
            const prevLevel = parseInt(currentLock.lockout_level, 10) || 0;

            // Se já passou do limite inicial (3 erros) ou já teve bloqueio anterior, aplica timeout progressivo
            const shouldLock = nextFailed >= MAX_ATTEMPTS_BEFORE_FIRST_LOCK || prevLevel > 0;

            if (shouldLock) {
                const nextLevel = prevLevel + 1;
                const lockMinutes = getLockoutMinutes(nextLevel);
                const lockedUntil = new Date(Date.now() + lockMinutes * 60 * 1000).toISOString();

                await sql`
                    INSERT INTO login_lockouts (identifier, ip_address, email, failed_attempts, lockout_level, locked_until, last_attempt_at)
                    VALUES (${identifier}, ${ip}, ${email}, ${nextFailed}, ${nextLevel}, ${lockedUntil}, NOW())
                    ON CONFLICT (identifier) DO UPDATE SET
                        email = EXCLUDED.email,
                        failed_attempts = ${nextFailed},
                        lockout_level = ${nextLevel},
                        locked_until = ${lockedUntil},
                        last_attempt_at = NOW()
                `;

                await logSecurityEvent(sql, {
                    eventType: 'LOGIN_LOCKED',
                    ip,
                    email,
                    userAgent,
                    details: `Bloqueio progressivo ativado após ${nextFailed} falhas. Nível ${nextLevel}: ${lockMinutes} min.`
                });

                return res.status(429).json({
                    error: `Acesso temporariamente bloqueado por tentativas inválidas. Aguarde ${formatWaitTime(lockMinutes * 60)}.`,
                    locked: true,
                    retryAfterSeconds: lockMinutes * 60,
                    lockedUntil
                });
            }

            // Ainda abaixo do limite de bloqueio -> registra falha no banco
            await sql`
                INSERT INTO login_lockouts (identifier, ip_address, email, failed_attempts, lockout_level, locked_until, last_attempt_at)
                VALUES (${identifier}, ${ip}, ${email}, ${nextFailed}, 0, NULL, NOW())
                ON CONFLICT (identifier) DO UPDATE SET
                    email = EXCLUDED.email,
                    failed_attempts = ${nextFailed},
                    last_attempt_at = NOW()
            `;

            await logSecurityEvent(sql, {
                eventType: 'LOGIN_FAILED',
                ip,
                email,
                userAgent,
                details: `Senha ou email incorretos (tentativa ${nextFailed} de ${MAX_ATTEMPTS_BEFORE_FIRST_LOCK}).`
            });

            const remaining = MAX_ATTEMPTS_BEFORE_FIRST_LOCK - nextFailed;
            return res.status(401).json({
                error: `Email ou senha incorretos. Restam ${remaining} tentativa${remaining > 1 ? 's' : ''} antes do bloqueio temporário.`
            });
        }

        // --- REGISTRO (CRIAR NOVO ADMIN) ---
        if (action === 'register') {
            if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
                return res.status(400).json({ error: 'Informe um email válido.' });
            }
            if (!password || password.length < 6) {
                return res.status(400).json({ error: 'A senha deve ter pelo menos 6 caracteres.' });
            }

            const existing = await sql`SELECT email FROM admins WHERE LOWER(email) = ${email} LIMIT 1`;
            if (existing.length > 0) {
                return res.status(400).json({ error: 'Este email já está cadastrado como admin.' });
            }

            const hashed = hashPassword(password);
            await sql`INSERT INTO admins (email, password) VALUES (${email}, ${hashed})`;

            await logSecurityEvent(sql, {
                eventType: 'ADMIN_REGISTERED',
                ip,
                email,
                userAgent,
                details: 'Novo administrador cadastrado com senha criptografada.'
            });

            return res.status(200).json({ success: true, message: 'Administrador criado com sucesso!' });
        }

        return res.status(400).json({ error: 'Ação inválida' });
    } catch (error) {
        console.error('Erro API Auth:', error);
        return res.status(500).json({ error: 'Erro interno no servidor.' });
    }
};
