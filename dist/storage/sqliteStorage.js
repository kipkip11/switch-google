"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.SqliteStorage = void 0;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const os_1 = __importDefault(require("os"));
const crypto_1 = __importDefault(require("crypto"));
let DatabaseSyncClass = null;
if (!process.env.TEST_FALLBACK_SQLITE) {
    try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const sqliteMod = require('node:sqlite');
        DatabaseSyncClass = sqliteMod.DatabaseSync;
    }
    catch (_) {
        // Node.js version < 22.5.0 (Sẽ dùng FallbackSqliteDb)
    }
}
/**
 * Fallback Database Engine cho các phiên bản Node.js < 22.5.0
 * Tương thích 100% interface DatabaseSync của SQLite
 */
class FallbackSqliteDb {
    filePath;
    data;
    constructor(filePath) {
        this.filePath = filePath;
        this.data = {
            profiles: {},
            virtual_keys: {},
            model_combos: {},
            settings: {},
            usage_logs: []
        };
        this.loadFromFile();
    }
    loadFromFile() {
        try {
            if (fs_1.default.existsSync(this.filePath)) {
                const raw = fs_1.default.readFileSync(this.filePath, 'utf8');
                if (raw.trim().startsWith('{')) {
                    const parsed = JSON.parse(raw);
                    this.data = {
                        profiles: parsed.profiles || {},
                        virtual_keys: parsed.virtual_keys || {},
                        model_combos: parsed.model_combos || {},
                        settings: parsed.settings || {},
                        usage_logs: parsed.usage_logs || []
                    };
                    return;
                }
            }
        }
        catch (_) { }
        this.persist();
    }
    persist() {
        try {
            fs_1.default.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), 'utf8');
        }
        catch (_) { }
    }
    exec(_sql) {
        if (_sql.includes('DELETE FROM usage_logs;')) {
            this.data.usage_logs = [];
            this.persist();
        }
    }
    close() {
        this.persist();
    }
    prepare(sql) {
        const s = sql.trim().replace(/\s+/g, ' ');
        return {
            run: (...args) => {
                // Settings
                if (s.startsWith('INSERT OR REPLACE INTO settings')) {
                    this.data.settings[args[0]] = String(args[1]);
                    this.persist();
                    return { changes: 1 };
                }
                // Profiles
                if (s.startsWith('INSERT OR REPLACE INTO profiles')) {
                    this.data.profiles[args[0]] = {
                        name: args[0],
                        email: args[1],
                        type: args[2],
                        api_key: args[3],
                        cookies: args[4] || null,
                        tokens_json: args[5],
                        created_at: args[6],
                        updated_at: args[7],
                        is_blocked_antigravity: args[8] !== undefined ? args[8] : 0,
                        plan_tier: args[9] !== undefined ? args[9] : null,
                        plan_expires_at: args[10] !== undefined ? args[10] : null,
                        banned_until: args[11] !== undefined ? args[11] : null,
                        device_profile_json: args[12] !== undefined ? args[12] : null,
                        block_type: args[13] !== undefined ? args[13] : null,
                        original_type: args[14] !== undefined ? args[14] : null,
                        original_tokens_json: args[15] !== undefined ? args[15] : null,
                        block_reason: args[16] !== undefined ? args[16] : null,
                        blocked_at: args[17] !== undefined ? args[17] : null,
                        appeal_submitted_at: args[18] !== undefined ? args[18] : null,
                        next_probe_at: args[19] !== undefined ? args[19] : null,
                        probe_count: args[20] !== undefined ? args[20] : null,
                        fallback_profile: args[21] !== undefined ? args[21] : null
                    };
                    this.persist();
                    return { changes: 1 };
                }
                if (s.startsWith('DELETE FROM profiles WHERE name = ?')) {
                    const existed = Boolean(this.data.profiles[args[0]]);
                    delete this.data.profiles[args[0]];
                    this.persist();
                    return { changes: existed ? 1 : 0 };
                }
                // Virtual Keys
                if (s.startsWith('INSERT OR REPLACE INTO virtual_keys')) {
                    this.data.virtual_keys[args[0]] = {
                        id: args[0],
                        name: args[1],
                        key: args[2],
                        created_at: args[3],
                        last_used_at: args[4]
                    };
                    this.persist();
                    return { changes: 1 };
                }
                if (s.startsWith('DELETE FROM virtual_keys')) {
                    let count = 0;
                    for (const [id, k] of Object.entries(this.data.virtual_keys)) {
                        if (id === args[0] || k.key === args[0] || (args[1] && (id === args[1] || k.key === args[1]))) {
                            delete this.data.virtual_keys[id];
                            count++;
                        }
                    }
                    this.persist();
                    return { changes: count };
                }
                if (s.startsWith('UPDATE virtual_keys SET last_used_at = ? WHERE key = ?')) {
                    for (const k of Object.values(this.data.virtual_keys)) {
                        if (k.key === args[1]) {
                            k.last_used_at = args[0];
                        }
                    }
                    this.persist();
                    return { changes: 1 };
                }
                // Model Combos
                if (s.startsWith('UPDATE model_combos SET is_active = 0')) {
                    for (const c of Object.values(this.data.model_combos)) {
                        c.is_active = 0;
                    }
                    this.persist();
                    return { changes: Object.keys(this.data.model_combos).length };
                }
                if (s.startsWith('INSERT OR REPLACE INTO model_combos')) {
                    this.data.model_combos[args[0]] = {
                        id: args[0],
                        name: args[1],
                        strategy: args[2],
                        models_json: args[3],
                        active_model: args[4] || null,
                        is_active: args[5] ? 1 : 0,
                        strict_official_only: args[6] ? 1 : 0,
                        sticky_pinning: args[7] === undefined ? 1 : (args[7] ? 1 : 0),
                        created_at: args[8] || Date.now()
                    };
                    this.persist();
                    return { changes: 1 };
                }
                if (s.startsWith('DELETE FROM model_combos')) {
                    let count = 0;
                    for (const [id, c] of Object.entries(this.data.model_combos)) {
                        if (id === args[0] || c.name === args[0] || (args[1] && (id === args[1] || c.name === args[1]))) {
                            delete this.data.model_combos[id];
                            count++;
                        }
                    }
                    this.persist();
                    return { changes: count };
                }
                // Usage Logs
                if (s.startsWith('INSERT INTO usage_logs') || s.startsWith('INSERT OR IGNORE INTO usage_logs')) {
                    if (s.startsWith('INSERT OR IGNORE') && this.data.usage_logs.some((l) => l.id === args[0])) {
                        return { changes: 0 };
                    }
                    this.data.usage_logs.unshift({
                        id: args[0],
                        timestamp: args[1],
                        profile: args[2],
                        email: args[3],
                        model: args[4],
                        virtual_key: args[5],
                        prompt_tokens: args[6],
                        completion_tokens: args[7],
                        total_tokens: args[8],
                        latency_ms: args[9],
                        status_code: args[10],
                        stream: args[11]
                    });
                    if (this.data.usage_logs.length > 5000) {
                        this.data.usage_logs = this.data.usage_logs.slice(0, 5000);
                    }
                    this.persist();
                    return { changes: 1 };
                }
                return { changes: 0 };
            },
            get: (...args) => {
                // Settings
                if (s.startsWith('SELECT value FROM settings WHERE key = ?')) {
                    const val = this.data.settings[args[0]];
                    return val !== undefined ? { value: val } : null;
                }
                // Profiles
                if (s.startsWith('SELECT COUNT(*) as count FROM profiles')) {
                    return { count: Object.keys(this.data.profiles).length };
                }
                if (s.startsWith('SELECT * FROM profiles WHERE name = ?')) {
                    return this.data.profiles[args[0]] || null;
                }
                // Model Combos
                if (s.startsWith('SELECT * FROM model_combos WHERE id = ? OR name = ?')) {
                    for (const c of Object.values(this.data.model_combos)) {
                        if (c.id === args[0] || c.name === args[1] || c.id === args[1] || c.name === args[0]) {
                            return c;
                        }
                    }
                    return null;
                }
                // Usage Logs count
                if (s.startsWith('SELECT COUNT(*) as count FROM usage_logs')) {
                    return { count: this.data.usage_logs.length };
                }
                return null;
            },
            all: (...args) => {
                // Profiles
                if (s.startsWith('SELECT * FROM profiles ORDER BY name ASC')) {
                    return Object.values(this.data.profiles).sort((a, b) => a.name.localeCompare(b.name));
                }
                // Virtual Keys
                if (s.startsWith('SELECT * FROM virtual_keys ORDER BY created_at DESC')) {
                    return Object.values(this.data.virtual_keys).sort((a, b) => b.created_at - a.created_at);
                }
                // Model Combos
                if (s.startsWith('SELECT * FROM model_combos ORDER BY created_at ASC')) {
                    return Object.values(this.data.model_combos).sort((a, b) => a.created_at - b.created_at);
                }
                // Usage Logs
                if (s.startsWith('SELECT * FROM usage_logs WHERE timestamp >= ? ORDER BY timestamp ASC')) {
                    const cutoff = Number(args[0]) || 0;
                    return this.data.usage_logs
                        .filter((l) => l.timestamp >= cutoff)
                        .sort((a, b) => a.timestamp - b.timestamp);
                }
                if (s.startsWith('SELECT * FROM usage_logs ORDER BY timestamp DESC LIMIT ?')) {
                    const limit = Number(args[0]) || 100;
                    return this.data.usage_logs.slice(0, limit);
                }
                return [];
            }
        };
    }
}
class SqliteStorage {
    static instance;
    db;
    dbPath;
    baseDir;
    isNativeSqlite = true;
    constructor(customBaseDir) {
        const isTest = Boolean(process.env.JEST_WORKER_ID !== undefined || process.env.NODE_ENV === 'test');
        if (!customBaseDir && isTest) {
            const workerId = process.env.JEST_WORKER_ID || '0';
            this.baseDir = path_1.default.join(os_1.default.tmpdir(), `switch-google-test-isolated-${workerId}`);
        }
        else {
            this.baseDir = customBaseDir || path_1.default.join(os_1.default.homedir(), '.switch-google');
        }
        if (!fs_1.default.existsSync(this.baseDir)) {
            fs_1.default.mkdirSync(this.baseDir, { recursive: true, mode: 0o700 });
        }
        this.dbPath = path_1.default.join(this.baseDir, 'switch_google.sqlite');
        this.reinitializeDatabase();
    }
    reinitializeDatabase() {
        try {
            if (this.db) {
                this.db.close();
            }
        }
        catch (_) { }
        let fallbackDataToMigrate = null;
        if (DatabaseSyncClass) {
            // Kiểm tra file hiện tại có phải là SQLite binary thật sự không
            let isBinarySqlite = false;
            if (fs_1.default.existsSync(this.dbPath) && fs_1.default.statSync(this.dbPath).size > 0) {
                try {
                    const fd = fs_1.default.openSync(this.dbPath, 'r');
                    const header = Buffer.alloc(16);
                    fs_1.default.readSync(fd, header, 0, 16, 0);
                    fs_1.default.closeSync(fd);
                    if (header.toString('utf8', 0, 15) === 'SQLite format 3') {
                        isBinarySqlite = true;
                    }
                }
                catch (_) { }
                if (!isBinarySqlite) {
                    // File hiện tại không phải SQLite binary (có thể là file JSON của FallbackSqliteDb)
                    try {
                        const raw = fs_1.default.readFileSync(this.dbPath, 'utf8');
                        if (raw.trim().startsWith('{')) {
                            fallbackDataToMigrate = JSON.parse(raw);
                        }
                    }
                    catch (_) { }
                    // Sao lưu file không tương thích và khởi tạo file SQLite binary mới
                    try {
                        fs_1.default.copyFileSync(this.dbPath, this.dbPath + '.fallback.bak');
                        fs_1.default.unlinkSync(this.dbPath);
                    }
                    catch (_) { }
                }
            }
            try {
                this.db = new DatabaseSyncClass(this.dbPath);
                this.isNativeSqlite = true;
            }
            catch (err) {
                console.error('[SQLite] Lỗi mở DatabaseSync, tự động dọn dẹp và thử lại:', err);
                try {
                    if (fs_1.default.existsSync(this.dbPath)) {
                        fs_1.default.copyFileSync(this.dbPath, this.dbPath + '.corrupt.bak');
                        fs_1.default.unlinkSync(this.dbPath);
                    }
                    this.db = new DatabaseSyncClass(this.dbPath);
                    this.isNativeSqlite = true;
                }
                catch (_) {
                    this.db = new FallbackSqliteDb(this.dbPath);
                    this.isNativeSqlite = false;
                }
            }
        }
        else {
            this.db = new FallbackSqliteDb(this.dbPath);
            this.isNativeSqlite = false;
        }
        this.initTables();
        if (this.isNativeSqlite && this.db) {
            try {
                this.db.exec('PRAGMA journal_mode = WAL;');
                this.db.exec('PRAGMA busy_timeout = 5000;');
            }
            catch (_) { }
        }
        // Nếu có dữ liệu từ Fallback JSON cần migrate sang Native SQLite
        if (fallbackDataToMigrate && this.isNativeSqlite) {
            this.importFallbackData(fallbackDataToMigrate);
        }
        this.migrateFromLegacyIfNeeded();
    }
    importFallbackData(fallbackDataToMigrate) {
        try {
            if (fallbackDataToMigrate.profiles) {
                for (const p of Object.values(fallbackDataToMigrate.profiles)) {
                    const tokens = typeof p.tokens === 'object' && p.tokens !== null
                        ? p.tokens
                        : (p.tokens_json ? JSON.parse(p.tokens_json) : {});
                    this.saveProfile({
                        name: p.name,
                        email: p.email || p.name,
                        type: p.type || 'oauth',
                        apiKey: p.api_key || p.apiKey || undefined,
                        cookies: p.cookies || undefined,
                        tokens,
                        createdAt: p.created_at || p.createdAt || Date.now(),
                        updatedAt: p.updated_at || p.updatedAt || Date.now()
                    });
                }
            }
            if (fallbackDataToMigrate.virtual_keys) {
                for (const k of Object.values(fallbackDataToMigrate.virtual_keys)) {
                    this.saveApiKey({
                        id: k.id,
                        name: k.name,
                        key: k.key,
                        createdAt: k.created_at || k.createdAt || Date.now(),
                        lastUsedAt: k.last_used_at || k.lastUsedAt || undefined
                    });
                }
            }
            if (fallbackDataToMigrate.model_combos) {
                for (const c of Object.values(fallbackDataToMigrate.model_combos)) {
                    const models = typeof c.models_json === 'string'
                        ? JSON.parse(c.models_json)
                        : (Array.isArray(c.models) ? c.models : []);
                    this.saveCombo({
                        id: c.id,
                        name: c.name,
                        strategy: c.strategy || 'fallback',
                        models,
                        createdAt: c.created_at || c.createdAt || Date.now()
                    });
                }
            }
            if (fallbackDataToMigrate.settings) {
                for (const [key, val] of Object.entries(fallbackDataToMigrate.settings)) {
                    this.setSetting(key, String(val));
                }
            }
            console.log('[SQLite] Đã tự động khôi phục và chuyển đổi toàn bộ dữ liệu từ Fallback JSON sang SQLite binary thành công!');
        }
        catch (migErr) {
            console.error('[SQLite] Lỗi khi chuyển đổi dữ liệu từ Fallback JSON:', migErr);
        }
    }
    ensureValidDb() {
        try {
            this.db.prepare('SELECT 1').get();
        }
        catch (e) {
            const msg = String(e?.message || '');
            if (msg.includes('not a database') || msg.includes('corrupt') || msg.includes('closed') || msg.includes('no such table')) {
                console.warn('[SQLite] Đang tự động kết nối lại và chữa lành cơ sở dữ liệu:', msg);
                this.reinitializeDatabase();
            }
        }
    }
    static getInstance(customBaseDir) {
        if (customBaseDir) {
            return new SqliteStorage(customBaseDir);
        }
        if (!SqliteStorage.instance) {
            SqliteStorage.instance = new SqliteStorage();
        }
        return SqliteStorage.instance;
    }
    close() {
        try {
            this.db.close();
        }
        catch (_) { }
    }
    getDbPath() {
        return this.dbPath;
    }
    initTables() {
        // Tạo bảng profiles
        this.db.exec(`
      CREATE TABLE IF NOT EXISTS profiles (
        name TEXT PRIMARY KEY,
        email TEXT,
        type TEXT,
        api_key TEXT,
        cookies TEXT,
        is_blocked_antigravity INTEGER DEFAULT 0,
        tokens_json TEXT,
        device_profile_json TEXT,
        block_type TEXT,
        original_type TEXT,
        original_tokens_json TEXT,
        block_reason TEXT,
        blocked_at INTEGER,
        appeal_submitted_at INTEGER,
        next_probe_at INTEGER,
        probe_count INTEGER,
        fallback_profile TEXT,
        created_at INTEGER,
        updated_at INTEGER
      );
    `);
        try {
            this.db.exec(`ALTER TABLE profiles ADD COLUMN plan_tier TEXT;`);
        }
        catch (_) { }
        try {
            this.db.exec(`ALTER TABLE profiles ADD COLUMN plan_expires_at TEXT;`);
        }
        catch (_) { }
        try {
            this.db.exec(`ALTER TABLE profiles ADD COLUMN banned_until INTEGER;`);
        }
        catch (_) { }
        try {
            this.db.exec(`ALTER TABLE profiles ADD COLUMN device_profile_json TEXT;`);
        }
        catch (_) { }
        try {
            this.db.exec(`ALTER TABLE profiles ADD COLUMN block_type TEXT;`);
        }
        catch (_) { }
        try {
            this.db.exec(`ALTER TABLE profiles ADD COLUMN original_type TEXT;`);
        }
        catch (_) { }
        try {
            this.db.exec(`ALTER TABLE profiles ADD COLUMN original_tokens_json TEXT;`);
        }
        catch (_) { }
        try {
            this.db.exec(`ALTER TABLE profiles ADD COLUMN block_reason TEXT;`);
        }
        catch (_) { }
        try {
            this.db.exec(`ALTER TABLE profiles ADD COLUMN blocked_at INTEGER;`);
        }
        catch (_) { }
        try {
            this.db.exec(`ALTER TABLE profiles ADD COLUMN appeal_submitted_at INTEGER;`);
        }
        catch (_) { }
        try {
            this.db.exec(`ALTER TABLE profiles ADD COLUMN next_probe_at INTEGER;`);
        }
        catch (_) { }
        try {
            this.db.exec(`ALTER TABLE profiles ADD COLUMN probe_count INTEGER;`);
        }
        catch (_) { }
        try {
            this.db.exec(`ALTER TABLE profiles ADD COLUMN fallback_profile TEXT;`);
        }
        catch (_) { }
        // Tạo bảng virtual_keys
        this.db.exec(`
      CREATE TABLE IF NOT EXISTS virtual_keys (
        id TEXT PRIMARY KEY,
        name TEXT,
        key TEXT UNIQUE,
        created_at INTEGER,
        last_used_at INTEGER
      );
    `);
        // Tạo bảng model_combos
        this.db.exec(`
      CREATE TABLE IF NOT EXISTS model_combos (
        id TEXT PRIMARY KEY,
        name TEXT UNIQUE,
        strategy TEXT,
        models_json TEXT,
        active_model TEXT,
        is_active INTEGER DEFAULT 0,
        strict_official_only INTEGER DEFAULT 0,
        sticky_pinning INTEGER DEFAULT 1,
        created_at INTEGER
      );
    `);
        try {
            this.db.exec(`ALTER TABLE model_combos ADD COLUMN active_model TEXT;`);
        }
        catch (_) { }
        try {
            this.db.exec(`ALTER TABLE model_combos ADD COLUMN is_active INTEGER DEFAULT 0;`);
        }
        catch (_) { }
        try {
            this.db.exec(`ALTER TABLE model_combos ADD COLUMN strict_official_only INTEGER DEFAULT 0;`);
        }
        catch (_) { }
        try {
            this.db.exec(`ALTER TABLE model_combos ADD COLUMN sticky_pinning INTEGER DEFAULT 1;`);
        }
        catch (_) { }
        // Tạo bảng settings
        this.db.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT
      );
    `);
        // Tạo bảng usage_logs
        this.db.exec(`
      CREATE TABLE IF NOT EXISTS usage_logs (
        id TEXT PRIMARY KEY,
        timestamp INTEGER,
        profile TEXT,
        email TEXT,
        model TEXT,
        virtual_key TEXT,
        prompt_tokens INTEGER,
        completion_tokens INTEGER,
        total_tokens INTEGER,
        latency_ms INTEGER,
        status_code INTEGER,
        stream INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_usage_timestamp ON usage_logs(timestamp);
      CREATE INDEX IF NOT EXISTS idx_usage_profile ON usage_logs(profile);
    `);
    }
    migrateFromLegacyIfNeeded() {
        try {
            // 1. Migrate JSON profiles if table is empty
            const countRow = this.db.prepare('SELECT COUNT(*) as count FROM profiles').get();
            if (countRow && countRow.count === 0) {
                const legacyFile = path_1.default.join(this.baseDir, 'profiles.enc.json');
                const keyFile = path_1.default.join(this.baseDir, 'master.key');
                if (fs_1.default.existsSync(legacyFile) && fs_1.default.existsSync(keyFile)) {
                    const encKey = fs_1.default.readFileSync(keyFile);
                    const ciphertext = fs_1.default.readFileSync(legacyFile, 'utf8');
                    const parts = ciphertext.split(':');
                    if (parts.length === 3) {
                        const iv = Buffer.from(parts[0], 'hex');
                        const authTag = Buffer.from(parts[1], 'hex');
                        const enc = parts[2];
                        const decipher = crypto_1.default.createDecipheriv('aes-256-gcm', encKey, iv);
                        decipher.setAuthTag(authTag);
                        let dec = decipher.update(enc, 'hex', 'utf8');
                        dec += decipher.final('utf8');
                        const data = JSON.parse(dec);
                        if (data.profiles) {
                            for (const p of Object.values(data.profiles)) {
                                this.saveProfile(p);
                            }
                        }
                        if (data.activeProfile) {
                            this.setSetting('active_profile', data.activeProfile);
                        }
                        if (Array.isArray(data.apiKeys)) {
                            for (const k of data.apiKeys) {
                                this.saveApiKey(k);
                            }
                        }
                        if (Array.isArray(data.combos)) {
                            for (const c of data.combos) {
                                this.saveCombo(c);
                            }
                        }
                        console.log('[SQLite] Đã tự động di chuyển dữ liệu từ profiles.enc.json sang switch_google.sqlite thành công!');
                    }
                }
            }
            // 2. Migrate usage logs if empty
            const logsCount = this.db.prepare('SELECT COUNT(*) as count FROM usage_logs').get();
            if (logsCount && logsCount.count === 0) {
                const logsFile = path_1.default.join(this.baseDir, 'usage_logs.json');
                if (fs_1.default.existsSync(logsFile)) {
                    const raw = fs_1.default.readFileSync(logsFile, 'utf8');
                    const logs = JSON.parse(raw);
                    if (Array.isArray(logs)) {
                        const stmt = this.db.prepare(`
              INSERT OR REPLACE INTO usage_logs 
              (id, timestamp, profile, email, model, virtual_key, prompt_tokens, completion_tokens, total_tokens, latency_ms, status_code, stream)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `);
                        for (const r of logs) {
                            stmt.run(r.id, r.timestamp, r.profile || '', r.email || '', r.model || '', r.virtualKey || '', r.promptTokens || 0, r.completionTokens || 0, r.totalTokens || 0, r.latencyMs || 0, r.statusCode || 200, r.stream ? 1 : 0);
                        }
                        console.log(`[SQLite] Đã di chuyển ${logs.length} bản ghi nhật ký sang switch_google.sqlite.`);
                    }
                }
            }
        }
        catch (e) {
            console.warn('[SQLite] Cảnh báo di chuyển dữ liệu cũ:', e.message);
        }
    }
    // Settings
    getSetting(key, defaultValue = '') {
        this.ensureValidDb();
        try {
            const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
            return row ? row.value : defaultValue;
        }
        catch (_) {
            return defaultValue;
        }
    }
    setSetting(key, value) {
        this.ensureValidDb();
        try {
            this.db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, value);
        }
        catch (err) {
            console.error('[SQLite] Lỗi setSetting:', err);
        }
    }
    getAllSettings() {
        this.ensureValidDb();
        const out = {};
        try {
            const rows = this.db.prepare('SELECT key, value FROM settings').all();
            for (const r of rows) {
                if (r && r.key) {
                    out[r.key] = r.value;
                }
            }
        }
        catch (_) { }
        return out;
    }
    getRotationConfig() {
        const reqStr = this.getSetting('rotation_requests_per_turn', '1');
        const tokStr = this.getSetting('rotation_tokens_per_turn', '50000');
        const strat = this.getSetting('rotation_strategy', 'round-robin');
        const safeGuardStr = this.getSetting('rotation_safeguard_enabled', 'true');
        const maxRpmStr = this.getSetting('rotation_max_rpm_per_account', '12');
        const minPacingStr = this.getSetting('rotation_min_pacing_seconds', '3');
        const maxConcStr = this.getSetting('rotation_max_concurrent_per_account', '1');
        const fixedPolicyStr = this.getSetting('rotation_fixed_fallback_policy', 'strict');
        return {
            requestsPerTurn: Math.max(1, parseInt(reqStr, 10) || 1),
            tokensPerTurn: Math.max(1000, parseInt(tokStr, 10) || 50000),
            strategy: ['round-robin', 'least-traffic', 'fallback', 'fixed'].includes(strat) ? strat : 'round-robin',
            safeGuardEnabled: safeGuardStr !== 'false',
            maxRpmPerAccount: Math.max(1, parseInt(maxRpmStr, 10) || 12),
            minPacingSeconds: Math.max(0, parseInt(minPacingStr, 10) || 0),
            maxConcurrentPerAccount: Math.max(1, parseInt(maxConcStr, 10) || 1),
            fixedFallbackPolicy: fixedPolicyStr === 'resilient' ? 'resilient' : 'strict'
        };
    }
    setRotationConfig(config) {
        if (config.requestsPerTurn !== undefined) {
            this.setSetting('rotation_requests_per_turn', String(Math.max(1, config.requestsPerTurn)));
        }
        if (config.tokensPerTurn !== undefined) {
            this.setSetting('rotation_tokens_per_turn', String(Math.max(1000, config.tokensPerTurn)));
        }
        if (config.strategy !== undefined) {
            this.setSetting('rotation_strategy', config.strategy);
        }
        if (config.safeGuardEnabled !== undefined) {
            this.setSetting('rotation_safeguard_enabled', config.safeGuardEnabled ? 'true' : 'false');
        }
        if (config.maxRpmPerAccount !== undefined) {
            this.setSetting('rotation_max_rpm_per_account', String(Math.max(1, Math.min(120, Number(config.maxRpmPerAccount) || 12))));
        }
        if (config.minPacingSeconds !== undefined) {
            this.setSetting('rotation_min_pacing_seconds', String(Math.max(0, Math.min(60, Number(config.minPacingSeconds) || 0))));
        }
        if (config.maxConcurrentPerAccount !== undefined) {
            this.setSetting('rotation_max_concurrent_per_account', String(Math.max(1, Math.min(10, Number(config.maxConcurrentPerAccount) || 1))));
        }
        if (config.fixedFallbackPolicy !== undefined) {
            this.setSetting('rotation_fixed_fallback_policy', config.fixedFallbackPolicy === 'resilient' ? 'resilient' : 'strict');
        }
    }
    // Profiles
    mapProfileRow(r) {
        const blockType = r.block_type === 'policy' || r.block_type === 'time' ? r.block_type : undefined;
        return {
            name: r.name,
            email: r.email,
            type: r.type,
            apiKey: r.api_key || undefined,
            cookies: r.cookies || undefined,
            isBlockedAntigravity: r.is_blocked_antigravity === 1,
            bannedUntil: typeof r.banned_until === 'number' && r.banned_until > 0 ? r.banned_until : undefined,
            blockType,
            originalType: r.original_type || undefined,
            originalTokens: r.original_tokens_json ? JSON.parse(r.original_tokens_json) : undefined,
            blockReason: r.block_reason || undefined,
            blockedAt: typeof r.blocked_at === 'number' && r.blocked_at > 0 ? r.blocked_at : undefined,
            appealSubmittedAt: typeof r.appeal_submitted_at === 'number' && r.appeal_submitted_at > 0 ? r.appeal_submitted_at : undefined,
            nextProbeAt: typeof r.next_probe_at === 'number' && r.next_probe_at > 0 ? r.next_probe_at : undefined,
            probeCount: typeof r.probe_count === 'number' && r.probe_count > 0 ? r.probe_count : undefined,
            fallbackProfile: r.fallback_profile || undefined,
            planTier: r.plan_tier || undefined,
            planExpiresAt: r.plan_expires_at || undefined,
            deviceProfile: r.device_profile_json ? JSON.parse(r.device_profile_json) : undefined,
            tokens: r.tokens_json ? JSON.parse(r.tokens_json) : {},
            createdAt: r.created_at,
            updatedAt: r.updated_at
        };
    }
    getAllProfiles() {
        this.ensureValidDb();
        try {
            const rows = this.db.prepare('SELECT * FROM profiles ORDER BY name ASC').all();
            return rows.map((r) => this.mapProfileRow(r));
        }
        catch (err) {
            console.error('[SQLite] Lỗi getAllProfiles, tự động phục hồi kết nối:', err);
            this.reinitializeDatabase();
            try {
                const rows = this.db.prepare('SELECT * FROM profiles ORDER BY name ASC').all();
                return rows.map((r) => this.mapProfileRow(r));
            }
            catch (_) {
                return [];
            }
        }
    }
    getProfile(name) {
        this.ensureValidDb();
        try {
            const r = this.db.prepare('SELECT * FROM profiles WHERE name = ?').get(name);
            if (!r)
                return null;
            return this.mapProfileRow(r);
        }
        catch (_) {
            this.reinitializeDatabase();
            try {
                const r = this.db.prepare('SELECT * FROM profiles WHERE name = ?').get(name);
                if (!r)
                    return null;
                return this.mapProfileRow(r);
            }
            catch (_) {
                return null;
            }
        }
    }
    saveProfile(profile) {
        try {
            this.db.prepare('ALTER TABLE profiles ADD COLUMN cookies TEXT;').run();
        }
        catch (_) { }
        try {
            this.db.prepare('ALTER TABLE profiles ADD COLUMN is_blocked_antigravity INTEGER DEFAULT 0;').run();
        }
        catch (_) { }
        try {
            this.db.prepare('ALTER TABLE profiles ADD COLUMN plan_tier TEXT;').run();
        }
        catch (_) { }
        try {
            this.db.prepare('ALTER TABLE profiles ADD COLUMN plan_expires_at TEXT;').run();
        }
        catch (_) { }
        try {
            this.db.prepare('ALTER TABLE profiles ADD COLUMN banned_until INTEGER;').run();
        }
        catch (_) { }
        try {
            this.db.prepare('ALTER TABLE profiles ADD COLUMN device_profile_json TEXT;').run();
        }
        catch (_) { }
        try {
            this.db.prepare('ALTER TABLE profiles ADD COLUMN block_type TEXT;').run();
        }
        catch (_) { }
        try {
            this.db.prepare('ALTER TABLE profiles ADD COLUMN original_type TEXT;').run();
        }
        catch (_) { }
        try {
            this.db.prepare('ALTER TABLE profiles ADD COLUMN original_tokens_json TEXT;').run();
        }
        catch (_) { }
        try {
            this.db.prepare('ALTER TABLE profiles ADD COLUMN block_reason TEXT;').run();
        }
        catch (_) { }
        try {
            this.db.prepare('ALTER TABLE profiles ADD COLUMN blocked_at INTEGER;').run();
        }
        catch (_) { }
        try {
            this.db.prepare('ALTER TABLE profiles ADD COLUMN appeal_submitted_at INTEGER;').run();
        }
        catch (_) { }
        try {
            this.db.prepare('ALTER TABLE profiles ADD COLUMN next_probe_at INTEGER;').run();
        }
        catch (_) { }
        try {
            this.db.prepare('ALTER TABLE profiles ADD COLUMN probe_count INTEGER;').run();
        }
        catch (_) { }
        try {
            this.db.prepare('ALTER TABLE profiles ADD COLUMN fallback_profile TEXT;').run();
        }
        catch (_) { }
        const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO profiles 
      (name, email, type, api_key, cookies, tokens_json, created_at, updated_at, is_blocked_antigravity, plan_tier, plan_expires_at, banned_until, device_profile_json, block_type, original_type, original_tokens_json, block_reason, blocked_at, appeal_submitted_at, next_probe_at, probe_count, fallback_profile)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
        stmt.run(profile.name, profile.email || '', profile.type || 'oauth', profile.apiKey || null, profile.cookies || null, JSON.stringify(profile.tokens || {}), profile.createdAt || Date.now(), profile.updatedAt || Date.now(), profile.isBlockedAntigravity ? 1 : 0, profile.planTier || null, profile.planExpiresAt || null, profile.bannedUntil || null, profile.deviceProfile ? JSON.stringify(profile.deviceProfile) : null, profile.blockType || null, profile.originalType || null, profile.originalTokens ? JSON.stringify(profile.originalTokens) : null, profile.blockReason || null, profile.blockedAt || null, profile.appealSubmittedAt || null, profile.nextProbeAt || null, profile.probeCount || null, profile.fallbackProfile || null);
    }
    deleteProfile(name) {
        const res = this.db.prepare('DELETE FROM profiles WHERE name = ?').run(name);
        const active = this.getSetting('active_profile');
        if (active === name) {
            const remaining = this.getAllProfiles();
            this.setSetting('active_profile', remaining.length > 0 ? remaining[0].name : '');
        }
        return res.changes > 0;
    }
    getActiveProfile() {
        const active = this.getSetting('active_profile');
        if (active && (active.startsWith('ext:') || this.getProfile(active)))
            return active;
        const all = this.getAllProfiles();
        return all.length > 0 ? all[0].name : null;
    }
    setActiveProfile(name) {
        this.setSetting('active_profile', name);
    }
    // Virtual API Keys
    getApiKeys() {
        const rows = this.db.prepare('SELECT * FROM virtual_keys ORDER BY created_at DESC').all();
        return rows.map((r) => ({
            id: r.id,
            name: r.name,
            key: r.key,
            createdAt: r.created_at,
            lastUsedAt: r.last_used_at || undefined
        }));
    }
    saveApiKey(k) {
        this.db.prepare(`
      INSERT OR REPLACE INTO virtual_keys (id, name, key, created_at, last_used_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(k.id, k.name, k.key, k.createdAt, k.lastUsedAt || null);
    }
    createApiKey(name) {
        const randomHex = crypto_1.default.randomBytes(24).toString('hex');
        const newKey = {
            id: 'key_' + Date.now().toString(36),
            name: name.trim(),
            key: `sk-switch-${randomHex}`,
            createdAt: Date.now()
        };
        this.saveApiKey(newKey);
        return newKey;
    }
    deleteApiKey(id) {
        const res = this.db.prepare('DELETE FROM virtual_keys WHERE id = ? OR key = ?').run(id, id);
        return res.changes > 0;
    }
    touchApiKey(keyString) {
        this.db.prepare('UPDATE virtual_keys SET last_used_at = ? WHERE key = ?').run(Date.now(), keyString);
    }
    // Model Combos
    getCombos() {
        const rows = this.db.prepare('SELECT * FROM model_combos ORDER BY created_at ASC').all();
        return rows.map((r) => {
            const models = r.models_json ? JSON.parse(r.models_json) : [];
            return {
                id: r.id,
                name: r.name,
                strategy: r.strategy,
                models,
                activeModel: r.active_model || (models.length > 0 ? models[0] : undefined),
                isActive: Boolean(r.is_active),
                strictOfficialOnly: Boolean(r.strict_official_only),
                stickyPinning: r.sticky_pinning === undefined || r.sticky_pinning === null ? true : Boolean(r.sticky_pinning),
                createdAt: r.created_at
            };
        });
    }
    getCombo(idOrName) {
        const r = this.db.prepare('SELECT * FROM model_combos WHERE id = ? OR name = ?').get(idOrName, idOrName);
        if (!r)
            return null;
        const models = r.models_json ? JSON.parse(r.models_json) : [];
        return {
            id: r.id,
            name: r.name,
            strategy: r.strategy,
            models,
            activeModel: r.active_model || (models.length > 0 ? models[0] : undefined),
            isActive: Boolean(r.is_active),
            strictOfficialOnly: Boolean(r.strict_official_only),
            stickyPinning: r.sticky_pinning === undefined || r.sticky_pinning === null ? true : Boolean(r.sticky_pinning),
            createdAt: r.created_at
        };
    }
    saveCombo(combo) {
        const activeModel = combo.activeModel || (combo.models && combo.models.length > 0 ? combo.models[0] : null);
        const isActive = combo.isActive ? 1 : 0;
        const strictOfficialOnly = combo.strictOfficialOnly ? 1 : 0;
        const stickyPinning = combo.stickyPinning === false ? 0 : 1;
        this.db.prepare(`
      INSERT OR REPLACE INTO model_combos (id, name, strategy, models_json, active_model, is_active, strict_official_only, sticky_pinning, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(combo.id, combo.name, combo.strategy, JSON.stringify(combo.models || []), activeModel, isActive, strictOfficialOnly, stickyPinning, combo.createdAt);
    }
    createCombo(name, strategy, models, options) {
        const existing = this.getCombo(name.trim());
        const cleanModels = models.filter((m) => m && m.trim().length > 0);
        const combo = {
            id: existing ? existing.id : 'combo_' + Date.now().toString(36),
            name: name.trim(),
            strategy,
            models: cleanModels,
            activeModel: cleanModels.length > 0 ? cleanModels[0] : undefined,
            isActive: existing ? Boolean(existing.isActive) : false,
            strictOfficialOnly: options?.strictOfficialOnly !== undefined ? Boolean(options.strictOfficialOnly) : Boolean(existing?.strictOfficialOnly),
            stickyPinning: options?.stickyPinning !== undefined ? Boolean(options.stickyPinning) : (existing?.stickyPinning ?? true),
            createdAt: existing ? existing.createdAt : Date.now()
        };
        this.saveCombo(combo);
        return combo;
    }
    updateCombo(id, updates) {
        const combo = this.getCombo(id);
        if (!combo)
            return null;
        if (updates.name !== undefined)
            combo.name = updates.name.trim();
        if (updates.strategy !== undefined)
            combo.strategy = updates.strategy;
        if (updates.models !== undefined) {
            combo.models = updates.models.filter((m) => m && m.trim().length > 0);
        }
        if (updates.activeModel !== undefined)
            combo.activeModel = updates.activeModel;
        if (updates.isActive !== undefined)
            combo.isActive = updates.isActive;
        if (updates.strictOfficialOnly !== undefined)
            combo.strictOfficialOnly = Boolean(updates.strictOfficialOnly);
        if (updates.stickyPinning !== undefined)
            combo.stickyPinning = Boolean(updates.stickyPinning);
        if (combo.activeModel && !combo.models.includes(combo.activeModel)) {
            combo.activeModel = combo.models.length > 0 ? combo.models[0] : undefined;
        }
        this.saveCombo(combo);
        return combo;
    }
    setActiveModelInCombo(comboId, model) {
        const combo = this.getCombo(comboId);
        if (!combo)
            return null;
        const cleanModel = model.trim();
        if (!combo.models.includes(cleanModel)) {
            combo.models.push(cleanModel);
        }
        combo.activeModel = cleanModel;
        this.saveCombo(combo);
        return combo;
    }
    setSystemActiveCombo(comboId, active = true) {
        const combo = this.getCombo(comboId);
        if (!combo)
            return null;
        if (active) {
            try {
                this.db.prepare('UPDATE model_combos SET is_active = 0').run();
            }
            catch (_) { }
        }
        combo.isActive = active;
        this.saveCombo(combo);
        return combo;
    }
    getActiveSystemCombo() {
        const combos = this.getCombos();
        const active = combos.find((c) => c.isActive);
        return active || null;
    }
    addModelToCombo(comboId, model) {
        const combo = this.getCombo(comboId);
        if (!combo)
            return null;
        const cleanModel = model.trim();
        if (cleanModel && !combo.models.includes(cleanModel)) {
            combo.models.push(cleanModel);
            this.saveCombo(combo);
        }
        return combo;
    }
    removeModelFromCombo(comboId, model) {
        const combo = this.getCombo(comboId);
        if (!combo)
            return null;
        combo.models = combo.models.filter((m) => m !== model && m !== model.trim());
        if (combo.activeModel && !combo.models.includes(combo.activeModel)) {
            combo.activeModel = combo.models.length > 0 ? combo.models[0] : undefined;
        }
        this.saveCombo(combo);
        return combo;
    }
    deleteCombo(id) {
        const res = this.db.prepare('DELETE FROM model_combos WHERE id = ? OR name = ?').run(id, id);
        return res.changes > 0;
    }
    // Usage Logs
    recordUsage(r) {
        const entry = {
            id: 'log_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 7),
            timestamp: Date.now(),
            ...r
        };
        this.db.prepare(`
      INSERT OR IGNORE INTO usage_logs 
      (id, timestamp, profile, email, model, virtual_key, prompt_tokens, completion_tokens, total_tokens, latency_ms, status_code, stream)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(entry.id, entry.timestamp, entry.profile || '', entry.email || '', entry.model || '', entry.virtualKey || '', entry.promptTokens || 0, entry.completionTokens || 0, entry.totalTokens || 0, entry.latencyMs || 0, entry.statusCode || 200, entry.stream ? 1 : 0);
        // Keep table size manageable
        try {
            this.db.exec(`
        DELETE FROM usage_logs WHERE id NOT IN (
          SELECT id FROM usage_logs ORDER BY timestamp DESC LIMIT 10000
        );
      `);
        }
        catch (_) { }
        return entry;
    }
    getUsageLogs(limit = 100) {
        this.ensureValidDb();
        try {
            const rows = this.db.prepare(`
        SELECT * FROM usage_logs ORDER BY timestamp DESC LIMIT ?
      `).all(limit);
            return rows.map((r) => ({
                id: r.id,
                timestamp: r.timestamp,
                profile: r.profile,
                email: r.email,
                model: r.model,
                virtualKey: r.virtual_key,
                promptTokens: r.prompt_tokens,
                completionTokens: r.completion_tokens,
                totalTokens: r.total_tokens,
                latencyMs: r.latency_ms,
                statusCode: r.status_code,
                stream: Boolean(r.stream)
            }));
        }
        catch (_) {
            this.reinitializeDatabase();
            try {
                const rows = this.db.prepare(`
          SELECT * FROM usage_logs ORDER BY timestamp DESC LIMIT ?
        `).all(limit);
                return rows.map((r) => ({
                    id: r.id,
                    timestamp: r.timestamp,
                    profile: r.profile,
                    email: r.email,
                    model: r.model,
                    virtualKey: r.virtual_key,
                    promptTokens: r.prompt_tokens,
                    completionTokens: r.completion_tokens,
                    totalTokens: r.total_tokens,
                    latencyMs: r.latency_ms,
                    statusCode: r.status_code,
                    stream: Boolean(r.stream)
                }));
            }
            catch (_) {
                return [];
            }
        }
    }
    getUsageStats(timeframeMs) {
        const cutoff = timeframeMs ? Date.now() - timeframeMs : 0;
        const rows = this.db.prepare(`
      SELECT * FROM usage_logs WHERE timestamp >= ? ORDER BY timestamp ASC
    `).all(cutoff);
        let totalTokens = 0;
        let totalPromptTokens = 0;
        let totalCompletionTokens = 0;
        const tokensByModel = {};
        const tokensByAccount = {};
        const requestsByAccount = {};
        for (const r of rows) {
            totalTokens += r.total_tokens || 0;
            totalPromptTokens += r.prompt_tokens || 0;
            totalCompletionTokens += r.completion_tokens || 0;
            const m = r.model || 'unknown';
            tokensByModel[m] = (tokensByModel[m] || 0) + (r.total_tokens || 0);
            const acc = r.profile || r.email || 'unknown';
            tokensByAccount[acc] = (tokensByAccount[acc] || 0) + (r.total_tokens || 0);
            requestsByAccount[acc] = (requestsByAccount[acc] || 0) + 1;
        }
        return {
            totalRequests: rows.length,
            totalTokens,
            totalPromptTokens,
            totalCompletionTokens,
            tokensByModel,
            tokensByAccount,
            requestsByAccount
        };
    }
    // Backup & Restore SQLite Binary File
    exportDatabaseBuffer() {
        try {
            this.db.exec('PRAGMA wal_checkpoint(FULL);');
        }
        catch (_) { }
        if (this.db instanceof FallbackSqliteDb) {
            this.db.persist();
        }
        return fs_1.default.readFileSync(this.dbPath);
    }
    importDatabaseBuffer(buffer) {
        if (!Buffer.isBuffer(buffer) || buffer.length < 16) {
            throw new Error('File SQLite không hợp lệ (kích thước quá nhỏ).');
        }
        const header = buffer.subarray(0, 16).toString('utf8');
        const isSqliteHeader = header === 'SQLite format 3\0';
        let isFallbackJson = false;
        if (!isSqliteHeader && !DatabaseSyncClass) {
            try {
                const parsed = JSON.parse(buffer.toString('utf8'));
                isFallbackJson = Boolean(parsed && typeof parsed === 'object');
            }
            catch (_) { }
        }
        if (!isSqliteHeader && !isFallbackJson) {
            throw new Error('File không đúng định dạng cơ sở dữ liệu SQLite 3 hợp lệ.');
        }
        try {
            this.db.close();
        }
        catch (_) { }
        const backupOld = this.dbPath + '.bak.' + Date.now();
        if (fs_1.default.existsSync(this.dbPath)) {
            fs_1.default.copyFileSync(this.dbPath, backupOld);
            try {
                fs_1.default.chmodSync(backupOld, 0o600);
            }
            catch (_) { }
        }
        // Xóa sạch file -wal và -shm cũ để tránh lỗi "database disk image is malformed" (SPEC-007 Điều kiện 1)
        for (const suffix of ['-wal', '-shm']) {
            const walPath = this.dbPath + suffix;
            if (fs_1.default.existsSync(walPath)) {
                try {
                    fs_1.default.unlinkSync(walPath);
                }
                catch (_) { }
            }
        }
        fs_1.default.writeFileSync(this.dbPath, buffer, { mode: 0o600 });
        if (DatabaseSyncClass) {
            this.db = new DatabaseSyncClass(this.dbPath);
        }
        else {
            this.db = new FallbackSqliteDb(this.dbPath);
        }
        this.initTables();
    }
    // Multi-Service Subscriptions CRUD (ChatGPT, Claude, Cursor, VPS, Domain, etc.)
    listServiceSubscriptions() {
        try {
            const raw = this.getSetting('service_subscriptions_v1', '[]');
            const parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? parsed : [];
        }
        catch {
            return [];
        }
    }
    upsertServiceSubscription(sub) {
        const list = this.listServiceSubscriptions();
        const idx = list.findIndex((item) => item.id === sub.id);
        if (idx >= 0) {
            list[idx] = { ...list[idx], ...sub, updatedAt: Date.now() };
        }
        else {
            list.push(sub);
        }
        this.setSetting('service_subscriptions_v1', JSON.stringify(list));
        return idx >= 0 ? list[idx] : sub;
    }
    deleteServiceSubscription(id) {
        const list = this.listServiceSubscriptions();
        const filtered = list.filter((item) => item.id !== id);
        if (filtered.length === list.length)
            return false;
        this.setSetting('service_subscriptions_v1', JSON.stringify(filtered));
        return true;
    }
}
exports.SqliteStorage = SqliteStorage;
