"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.DeepSeekWebWafError = exports.DeepSeekWebAuthError = exports.DEEPSEEK_PROBE_TTL_MS = exports.DEEPSEEK_WEB_COMPLETION_PATH = exports.DEEPSEEK_WEB_CLIENT_VERSION = exports.DEEPSEEK_SESSION_COOKIE_NAME = exports.DEEPSEEK_WEB_MODELS = exports.DEEPSEEK_WEB_MODEL_PREFIX = exports.DEEPSEEK_WEB_BASE_URL = void 0;
exports.keccak256 = keccak256;
exports.unwrapDeepSeekUserToken = unwrapDeepSeekUserToken;
exports.normalizeDeepSeekCookie = normalizeDeepSeekCookie;
exports.hasDeepSeekSessionCookie = hasDeepSeekSessionCookie;
exports.resolveDeepSeekBaseUrl = resolveDeepSeekBaseUrl;
exports.buildDeepSeekHeaders = buildDeepSeekHeaders;
exports.solveDeepSeekPow = solveDeepSeekPow;
exports.buildDeepSeekPowHeader = buildDeepSeekPowHeader;
exports.createDeepSeekSseState = createDeepSeekSseState;
exports.parseDeepSeekSseChunk = parseDeepSeekSseChunk;
exports.parseDeepSeekWebModelSpec = parseDeepSeekWebModelSpec;
exports.isDeepSeekWebModel = isDeepSeekWebModel;
exports.createDeepSeekWebSession = createDeepSeekWebSession;
exports.requestDeepSeekPowChallenge = requestDeepSeekPowChallenge;
exports.deepSeekProbeCacheKey = deepSeekProbeCacheKey;
exports.getCachedDeepSeekProbe = getCachedDeepSeekProbe;
exports.setCachedDeepSeekProbe = setCachedDeepSeekProbe;
exports.clearDeepSeekProbeCache = clearDeepSeekProbeCache;
exports.isDeepSeekProbeAlive = isDeepSeekProbeAlive;
exports.probeDeepSeekWebSession = probeDeepSeekWebSession;
exports.estimateDeepSeekTokens = estimateDeepSeekTokens;
exports.generateContentDeepSeekWeb = generateContentDeepSeekWeb;
const crypto_1 = __importDefault(require("crypto"));
/**
 * Driver DeepSeek Web (chat.deepseek.com) — dùng quota tài khoản web, không dùng API key.
 *
 * Giao thức (đã kiểm chứng từ các mã nguồn mở tương thích):
 *   1. POST /api/v0/chat_session/create            -> chat_session.id
 *   2. POST /api/v0/chat/create_pow_challenge      -> { salt, expire_at, challenge, difficulty, signature, algorithm }
 *   3. Giải PoW: Keccak256(`${salt}_${expire_at}_${w}`) === challenge
 *   4. POST /api/v0/chat/completion (SSE) + header x-ds-pow-response = base64(JSON)
 *
 * LƯU Ý QUAN TRỌNG: DeepSeek dùng Keccak-256 gốc (padding 0x01), KHÔNG phải SHA3-256
 * của Node (`crypto.createHash('sha3-256')` dùng padding 0x06 nên cho kết quả khác).
 * Vì vậy Keccak-f1600 được cài đặt thuần trong file này.
 */
exports.DEEPSEEK_WEB_BASE_URL = 'https://chat.deepseek.com';
exports.DEEPSEEK_WEB_MODEL_PREFIX = 'deepseek_web::';
exports.DEEPSEEK_WEB_MODELS = ['deepseek_web::default', 'deepseek_web::expert'];
exports.DEEPSEEK_SESSION_COOKIE_NAME = 'ds_session_id';
exports.DEEPSEEK_WEB_CLIENT_VERSION = '2.0.0';
exports.DEEPSEEK_WEB_COMPLETION_PATH = '/api/v0/chat/completion';
exports.DEEPSEEK_PROBE_TTL_MS = 5 * 60 * 1000;
const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
/* -------------------------------------------------------------------------- */
/* 1. Keccak-256 (Keccak-f1600, 32-bit split lanes)                            */
/* -------------------------------------------------------------------------- */
const KECCAK_ROTC = [1, 3, 6, 10, 15, 21, 28, 36, 45, 55, 2, 14, 27, 41, 56, 8, 25, 43, 62, 18, 39, 61, 20, 44];
const KECCAK_PILN = [10, 7, 11, 17, 18, 3, 5, 16, 8, 21, 24, 4, 15, 23, 19, 13, 12, 2, 20, 14, 22, 9, 6, 1];
// Round constants 64-bit (tách thành hi/lo 32-bit để tránh BigInt).
const KECCAK_RC_LO = [
    0x00000001, 0x00008082, 0x0000808a, 0x80008000, 0x0000808b, 0x80000001, 0x80008081, 0x00008009,
    0x0000008a, 0x00000088, 0x80008009, 0x8000000a, 0x8000808b, 0x0000008b, 0x00008089, 0x00008003,
    0x00008002, 0x00000080, 0x0000800a, 0x8000000a, 0x80008081, 0x00008080, 0x80000001, 0x80008008,
];
const KECCAK_RC_HI = [
    0x00000000, 0x00000000, 0x80000000, 0x80000000, 0x00000000, 0x00000000, 0x80000000, 0x80000000,
    0x00000000, 0x00000000, 0x00000000, 0x00000000, 0x00000000, 0x80000000, 0x80000000, 0x80000000,
    0x80000000, 0x80000000, 0x00000000, 0x80000000, 0x80000000, 0x80000000, 0x00000000, 0x80000000,
];
const KECCAK_HEX = [];
for (let i = 0; i < 256; i++)
    KECCAK_HEX.push((i < 16 ? '0' : '') + i.toString(16));
const KECCAK_RATE = 136; // 1088 bit -> 256 bit output
function keccakF1600(lo, hi) {
    const bcLo = new Uint32Array(5);
    const bcHi = new Uint32Array(5);
    for (let round = 0; round < 24; round++) {
        // Theta
        for (let i = 0; i < 5; i++) {
            bcLo[i] = lo[i] ^ lo[i + 5] ^ lo[i + 10] ^ lo[i + 15] ^ lo[i + 20];
            bcHi[i] = hi[i] ^ hi[i + 5] ^ hi[i + 10] ^ hi[i + 15] ^ hi[i + 20];
        }
        for (let i = 0; i < 5; i++) {
            const i1 = (i + 1) % 5;
            const i4 = (i + 4) % 5;
            const rotLo = (bcLo[i1] << 1) | (bcHi[i1] >>> 31);
            const rotHi = (bcHi[i1] << 1) | (bcLo[i1] >>> 31);
            const tLo = bcLo[i4] ^ rotLo;
            const tHi = bcHi[i4] ^ rotHi;
            for (let j = 0; j < 25; j += 5) {
                lo[j + i] ^= tLo;
                hi[j + i] ^= tHi;
            }
        }
        // Rho + Pi
        let tLo = lo[1];
        let tHi = hi[1];
        for (let i = 0; i < 24; i++) {
            const j = KECCAK_PILN[i];
            const curLo = lo[j];
            const curHi = hi[j];
            const n = KECCAK_ROTC[i];
            let nextLo;
            let nextHi;
            if (n < 32) {
                nextLo = (tLo << n) | (tHi >>> (32 - n));
                nextHi = (tHi << n) | (tLo >>> (32 - n));
            }
            else if (n === 32) {
                nextLo = tHi;
                nextHi = tLo;
            }
            else {
                const m = n - 32;
                nextLo = (tHi << m) | (tLo >>> (32 - m));
                nextHi = (tLo << m) | (tHi >>> (32 - m));
            }
            lo[j] = nextLo;
            hi[j] = nextHi;
            tLo = curLo;
            tHi = curHi;
        }
        // Chi
        for (let j = 0; j < 25; j += 5) {
            for (let i = 0; i < 5; i++) {
                bcLo[i] = lo[j + i];
                bcHi[i] = hi[j + i];
            }
            for (let i = 0; i < 5; i++) {
                const a = (i + 1) % 5;
                const b = (i + 2) % 5;
                lo[j + i] ^= ~bcLo[a] & bcLo[b];
                hi[j + i] ^= ~bcHi[a] & bcHi[b];
            }
        }
        // Iota
        lo[0] ^= KECCAK_RC_LO[round];
        hi[0] ^= KECCAK_RC_HI[round];
    }
}
/** Keccak-256 gốc (Ethereum/DeepSeek variant, padding 0x01) -> hex lowercase. */
function keccak256(input) {
    const bytes = typeof input === 'string' ? Buffer.from(input, 'utf8') : Buffer.from(input);
    const total = Math.ceil((bytes.length + 1) / KECCAK_RATE) * KECCAK_RATE;
    const padded = Buffer.alloc(total);
    bytes.copy(padded);
    padded[bytes.length] ^= 0x01;
    padded[total - 1] ^= 0x80;
    const lo = new Uint32Array(25);
    const hi = new Uint32Array(25);
    for (let off = 0; off < total; off += KECCAK_RATE) {
        const lanes = KECCAK_RATE / 8;
        for (let i = 0; i < lanes; i++) {
            const b = off + i * 8;
            lo[i] ^= padded[b] | (padded[b + 1] << 8) | (padded[b + 2] << 16) | (padded[b + 3] << 24);
            hi[i] ^= padded[b + 4] | (padded[b + 5] << 8) | (padded[b + 6] << 16) | (padded[b + 7] << 24);
        }
        keccakF1600(lo, hi);
    }
    let out = '';
    for (let i = 0; i < 4; i++) {
        const l = lo[i];
        const h = hi[i];
        out += KECCAK_HEX[l & 0xff] + KECCAK_HEX[(l >>> 8) & 0xff] + KECCAK_HEX[(l >>> 16) & 0xff] + KECCAK_HEX[(l >>> 24) & 0xff];
        out += KECCAK_HEX[h & 0xff] + KECCAK_HEX[(h >>> 8) & 0xff] + KECCAK_HEX[(h >>> 16) & 0xff] + KECCAK_HEX[(h >>> 24) & 0xff];
    }
    return out;
}
/* -------------------------------------------------------------------------- */
/* 2. Lỗi & kiểu dữ liệu                                                      */
/* -------------------------------------------------------------------------- */
class DeepSeekWebAuthError extends Error {
    status;
    code;
    reloginRequired = true;
    constructor(message, opts = {}) {
        super(message);
        this.name = 'DeepSeekWebAuthError';
        this.status = opts.status ?? 401;
        this.code = opts.code;
    }
}
exports.DeepSeekWebAuthError = DeepSeekWebAuthError;
class DeepSeekWebWafError extends Error {
    status;
    constructor(message, status = 403) {
        super(message);
        this.name = 'DeepSeekWebWafError';
        this.status = status;
    }
}
exports.DeepSeekWebWafError = DeepSeekWebWafError;
/* -------------------------------------------------------------------------- */
/* 3. Token & header                                                          */
/* -------------------------------------------------------------------------- */
/**
 * `localStorage.userToken` của chat.deepseek.com thường bọc dạng
 * `{"value":"<token>","__version":"0"}` -> phải unwrap trước khi dùng làm Bearer.
 */
function unwrapDeepSeekUserToken(raw) {
    if (!raw)
        return '';
    const trimmed = String(raw).trim();
    if (!trimmed)
        return '';
    if (trimmed.startsWith('{') || trimmed.startsWith('"')) {
        try {
            const parsed = JSON.parse(trimmed);
            if (typeof parsed === 'string')
                return parsed.trim();
            if (parsed && typeof parsed === 'object') {
                const candidate = parsed?.value ?? parsed?.token ?? parsed?.access_token ?? parsed?.userToken;
                // Wrapper JSON nhưng "value": null => khách chưa đăng nhập, KHÔNG được coi là token
                return typeof candidate === 'string' ? candidate.trim() : '';
            }
        }
        catch {
            /* không phải JSON -> coi là token trần */
        }
    }
    // Token trần đôi khi bị bọc nháy đơn
    if (trimmed.length > 1 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
        return trimmed.slice(1, -1).trim();
    }
    return trimmed;
}
/** Chuẩn hoá cookie (string | record | mảng cookie CDP) thành header `a=1; b=2`. */
function normalizeDeepSeekCookie(input) {
    if (!input)
        return '';
    if (typeof input === 'string') {
        return input
            .split(';')
            .map((part) => part.trim())
            .filter(Boolean)
            .join('; ');
    }
    if (Array.isArray(input)) {
        return input
            .filter((c) => c && typeof c.name === 'string' && typeof c.value === 'string')
            .map((c) => `${c.name}=${c.value}`)
            .join('; ');
    }
    return Object.entries(input)
        .filter(([, v]) => v !== undefined && v !== null && v !== '')
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
}
function hasDeepSeekSessionCookie(cookies) {
    return /(?:^|;\s*)ds_session_id=/.test(normalizeDeepSeekCookie(cookies));
}
function resolveDeepSeekBaseUrl(baseUrl) {
    const raw = (baseUrl || exports.DEEPSEEK_WEB_BASE_URL).trim().replace(/\/+$/, '');
    return raw || exports.DEEPSEEK_WEB_BASE_URL;
}
function buildDeepSeekHeaders(credential, extra = {}) {
    const token = unwrapDeepSeekUserToken(credential.userToken);
    const cookie = normalizeDeepSeekCookie(credential.cookies);
    const headers = {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: '*/*',
        'Accept-Language': 'vi-VN,vi;q=0.9,en;q=0.8',
        Origin: exports.DEEPSEEK_WEB_BASE_URL,
        Referer: `${exports.DEEPSEEK_WEB_BASE_URL}/`,
        'User-Agent': USER_AGENT,
        'x-client-platform': 'web',
        'x-client-version': exports.DEEPSEEK_WEB_CLIENT_VERSION,
        'x-client-locale': 'vi-VN',
        'x-client-timezone-offset': String(-new Date().getTimezoneOffset() * 60),
    };
    if (cookie)
        headers.Cookie = cookie;
    let merged = headers;
    for (const [key, value] of Object.entries(extra)) {
        const existingKey = Object.keys(merged).find((k) => k.toLowerCase() === key.toLowerCase());
        if (existingKey)
            delete merged[existingKey];
        merged[key] = value;
    }
    return merged;
}
/* -------------------------------------------------------------------------- */
/* 4. PoW                                                                     */
/* -------------------------------------------------------------------------- */
/**
 * Tìm `answer` trong [0, difficulty] sao cho
 * Keccak256(`${salt}_${expireAt}_${answer}`) === challenge.
 */
function solveDeepSeekPow(salt, expireAt, challenge, difficulty, opts = {}) {
    const target = String(challenge || '').toLowerCase();
    if (!target)
        throw new Error('PoW challenge rỗng');
    const limit = Number.isFinite(difficulty) && difficulty > 0 ? Math.floor(difficulty) : 0;
    const hardLimit = opts.maxIterations ?? limit;
    const prefix = `${salt}_${expireAt}_`;
    for (let answer = 0; answer <= Math.min(limit, hardLimit); answer++) {
        if (keccak256(prefix + answer) === target)
            return answer;
    }
    throw new Error(`Không giải được PoW DeepSeek (difficulty=${difficulty}) trong giới hạn cho phép`);
}
/** Header `x-ds-pow-response` = base64(JSON) với đúng thứ tự khoá của mẫu nguồn mở. */
function buildDeepSeekPowHeader(challenge) {
    const answer = solveDeepSeekPow(challenge.salt, challenge.expireAt, challenge.challenge, challenge.difficulty);
    const payload = {
        algorithm: challenge.algorithm || 'DeepSeekHashV1',
        challenge: challenge.challenge,
        salt: challenge.salt,
        answer,
        signature: challenge.signature,
        target_path: challenge.targetPath,
    };
    return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
}
function createDeepSeekSseState() {
    return {
        buffer: '',
        data: {},
        content: '',
        thinking: '',
        finished: false,
        eventCount: 0,
        usage: { promptTokens: 0, completionTokens: 0 },
    };
}
function isNumericSegment(segment) {
    return /^-?\d+$/.test(segment);
}
function resolveSegment(container, segment) {
    if (!isNumericSegment(segment))
        return segment;
    const index = parseInt(segment, 10);
    if (index < 0) {
        const length = Array.isArray(container) ? container.length : 0;
        return Math.max(0, length + index);
    }
    return index;
}
function mergeObject(target, source) {
    if (!source || typeof source !== 'object')
        return;
    if (Array.isArray(source)) {
        if (Array.isArray(target))
            target.push(...source);
        return;
    }
    for (const [key, value] of Object.entries(source)) {
        const existing = target[key];
        if (value &&
            typeof value === 'object' &&
            !Array.isArray(value) &&
            existing &&
            typeof existing === 'object' &&
            !Array.isArray(existing)) {
            mergeObject(existing, value);
        }
        else {
            target[key] = value;
        }
    }
}
function applyOp(container, key, op, value) {
    const normalizedOp = String(op || 'SET').toUpperCase();
    const current = container[key];
    if (normalizedOp === 'APPEND') {
        if (typeof current === 'string') {
            container[key] = current + (typeof value === 'string' ? value : '');
            return;
        }
        if (Array.isArray(current)) {
            if (Array.isArray(value))
                current.push(...value);
            else if (value !== undefined && value !== null)
                current.push(value);
            return;
        }
        if (current === undefined || current === null) {
            if (typeof value === 'string')
                container[key] = value;
            else if (Array.isArray(value))
                container[key] = value.slice();
            else
                container[key] = value;
            return;
        }
        if (typeof current === 'object' && value && typeof value === 'object' && !Array.isArray(value)) {
            mergeObject(current, value);
            return;
        }
        container[key] = value;
        return;
    }
    // SET: object -> merge sâu (snapshot từng phần), còn lại gán trực tiếp
    if (value && typeof value === 'object' && !Array.isArray(value)) {
        if (current && typeof current === 'object' && !Array.isArray(current))
            mergeObject(current, value);
        else
            container[key] = JSON.parse(JSON.stringify(value));
        return;
    }
    container[key] = value;
}
function applyPath(root, path, op, value) {
    const segments = String(path || '')
        .split('/')
        .filter((segment) => segment.length > 0);
    if (segments.length === 0) {
        if (value && typeof value === 'object')
            mergeObject(root, value);
        return;
    }
    let node = root;
    for (let i = 0; i < segments.length - 1; i++) {
        const key = resolveSegment(node, segments[i]);
        if (node[key] === undefined || node[key] === null || typeof node[key] !== 'object') {
            node[key] = isNumericSegment(segments[i + 1]) ? [] : {};
        }
        node = node[key];
    }
    const lastKey = resolveSegment(node, segments[segments.length - 1]);
    applyOp(node, lastKey, op, value);
}
function activeContentPath(state) {
    const fragments = state.data?.response?.fragments;
    if (Array.isArray(fragments) && fragments.length > 0) {
        return `response/fragments/${fragments.length - 1}/content`;
    }
    return 'response/content';
}
function applyDeepSeekEvent(state, payload, basePath = '') {
    if (!payload || typeof payload !== 'object')
        return;
    const joinPath = (base, path) => {
        if (!base)
            return path;
        if (!path)
            return base;
        if (path === base || path.startsWith(`${base}/`))
            return path;
        return `${base}/${path}`;
    };
    const ownPath = typeof payload.p === 'string' ? payload.p : '';
    const fullPath = ownPath ? joinPath(basePath, ownPath) : basePath;
    const op = String(payload.o || 'SET').toUpperCase();
    // BATCH: mảng patch lồng nhau, path con là tương đối so với `p` của cha
    if (op === 'BATCH' && Array.isArray(payload.v)) {
        for (const patch of payload.v)
            applyDeepSeekEvent(state, patch, fullPath);
        return;
    }
    if (ownPath) {
        applyPath(state.data, fullPath, op, payload.v);
        return;
    }
    // Không có `p`: delta text gắn vào fragment đang hoạt động
    if (typeof payload.v === 'string') {
        applyPath(state.data, activeContentPath(state), op === 'SET' ? 'APPEND' : op, payload.v);
        return;
    }
    if (payload.v && typeof payload.v === 'object') {
        if (basePath) {
            applyPath(state.data, basePath, op, payload.v);
            return;
        }
        // Snapshot gốc: {"v":{"response":{...}}}
        mergeObject(state.data, payload.v);
        return;
    }
    if (basePath && payload.v !== undefined) {
        applyPath(state.data, basePath, op, payload.v);
    }
}
function computeDeepSeekText(state) {
    const response = state.data?.response;
    const fragments = Array.isArray(response?.fragments) ? response.fragments : [];
    let fragmentContent = '';
    let fragmentThinking = '';
    for (const fragment of fragments) {
        if (!fragment || typeof fragment !== 'object')
            continue;
        const type = String(fragment.type || '').toUpperCase();
        const text = typeof fragment.content === 'string' ? fragment.content : '';
        if (!text)
            continue;
        if (type === 'THINK' || type === 'THINKING' || type === 'REASONING')
            fragmentThinking += text;
        else
            fragmentContent += text;
    }
    const directContent = typeof response?.content === 'string' ? response.content : '';
    const directThinking = typeof response?.thinking_content === 'string'
        ? response.thinking_content
        : typeof response?.thinking === 'string'
            ? response.thinking
            : '';
    const content = fragmentContent || directContent;
    const thinking = fragmentThinking || directThinking;
    return { content, thinking };
}
function diffStreamText(previous, next) {
    if (!next)
        return '';
    if (!previous)
        return next;
    if (next.startsWith(previous))
        return next.slice(previous.length);
    // Server gửi lại snapshot đầy đủ hoặc rewrite -> chỉ phát phần mới nếu có
    if (previous.startsWith(next))
        return '';
    const overlap = Math.max(0, previous.length - 1);
    for (let cut = overlap; cut > 0; cut--) {
        if (next.startsWith(previous.slice(previous.length - cut)))
            return next.slice(cut);
    }
    return next;
}
/**
 * Parse một chunk text của response SSE DeepSeek.
 * State giữ `buffer` + cây dữ liệu tích luỹ nên gọi nhiều lần vẫn đúng
 * (dòng bị cắt giữa 2 chunk mạng sẽ được ghép lại).
 */
function parseDeepSeekSseChunk(state, chunk) {
    const combined = state.buffer + (chunk || '');
    const lines = combined.split('\n');
    state.buffer = lines.pop() ?? '';
    for (const rawLine of lines) {
        const line = rawLine.replace(/\r$/, '');
        if (!line)
            continue;
        if (line.startsWith(':'))
            continue; // comment / heartbeat
        const dataIndex = line.indexOf('data:');
        if (dataIndex !== 0)
            continue;
        const raw = line.slice(5).trim();
        if (!raw)
            continue;
        if (raw === '[DONE]') {
            state.finished = true;
            continue;
        }
        let payload;
        try {
            payload = JSON.parse(raw);
        }
        catch {
            continue; // event không phải JSON -> bỏ qua, không làm hỏng stream
        }
        state.eventCount += 1;
        applyDeepSeekEvent(state, payload);
        const status = state.data?.response?.status;
        if (typeof status === 'string' && status.toUpperCase() === 'FINISHED')
            state.finished = true;
        // DeepSeek có thể gửi usage với path đầy đủ (response/...) hoặc path tương đối
        // (p="accumulated_token_usage" => ghi vào gốc data) -> phải đọc cả hai, nếu không token usage bị mất.
        const responseNode = state.data?.response;
        const accumulated = responseNode?.accumulated_token_usage ?? state.data?.accumulated_token_usage;
        if (typeof accumulated === 'number' && accumulated >= 0)
            state.usage.completionTokens = accumulated;
        const promptTokens = responseNode?.prompt_token_usage ??
            responseNode?.accumulated_prompt_token_usage ??
            state.data?.prompt_token_usage ??
            state.data?.accumulated_prompt_token_usage;
        if (typeof promptTokens === 'number' && promptTokens >= 0)
            state.usage.promptTokens = promptTokens;
    }
    const { content, thinking } = computeDeepSeekText(state);
    const contentDelta = diffStreamText(state.content, content);
    const thinkingDelta = diffStreamText(state.thinking, thinking);
    state.content = content;
    state.thinking = thinking;
    return {
        content,
        thinking,
        contentDelta,
        thinkingDelta,
        finished: state.finished,
        eventCount: state.eventCount,
        usage: { ...state.usage },
    };
}
/* -------------------------------------------------------------------------- */
/* 6. Model spec                                                              */
/* -------------------------------------------------------------------------- */
const DEEPSEEK_DEFAULT_ALIASES = new Set([
    'default',
    'chat',
    'deepseek-chat',
    'deepseek-v3',
    'v3',
    'deepseek_web',
    'standard',
]);
const DEEPSEEK_EXPERT_ALIASES = new Set([
    'expert',
    'reasoner',
    'deepseek-reasoner',
    'deepseek-r1',
    'r1',
    'thinking',
    'reasoning',
]);
function parseDeepSeekWebModelSpec(model, override = {}) {
    const raw = String(model || '').trim();
    if (!raw)
        return null;
    const bare = (raw.startsWith(exports.DEEPSEEK_WEB_MODEL_PREFIX) ? raw.slice(exports.DEEPSEEK_WEB_MODEL_PREFIX.length) : raw)
        .trim()
        .toLowerCase();
    if (!bare)
        return null;
    let modelType = null;
    if (DEEPSEEK_EXPERT_ALIASES.has(bare))
        modelType = 'expert';
    else if (DEEPSEEK_DEFAULT_ALIASES.has(bare))
        modelType = 'default';
    if (!modelType)
        return null;
    const baseThinking = modelType === 'expert';
    const thinkingEnabled = typeof override.thinkingEnabled === 'boolean' ? override.thinkingEnabled : baseThinking;
    // Web không hỗ trợ expert + search
    let searchEnabled = typeof override.searchEnabled === 'boolean' ? override.searchEnabled : modelType === 'default';
    if (modelType === 'expert')
        searchEnabled = false;
    return {
        requested: raw,
        modelType,
        thinkingEnabled,
        searchEnabled,
    };
}
function isDeepSeekWebModel(model) {
    // BẮT BUỘC tiền tố `deepseek_web::` khi định tuyến: các alias trần như `deepseek-chat`
    // vẫn thuộc provider khác (OpenRouter/NIM...), không được để DeepSeek Web chiếm mất.
    const raw = String(model || '').trim().toLowerCase();
    if (!raw.startsWith(exports.DEEPSEEK_WEB_MODEL_PREFIX))
        return false;
    return parseDeepSeekWebModelSpec(raw) !== null;
}
async function postDeepSeekJson(url, headers, body, opts = {}) {
    const timeoutMs = opts.timeoutMs ?? 20000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onExternalAbort = () => controller.abort();
    if (opts.signal) {
        if (opts.signal.aborted)
            controller.abort();
        else
            opts.signal.addEventListener('abort', onExternalAbort, { once: true });
    }
    try {
        const response = await fetch(url, {
            method: 'POST',
            headers,
            body: JSON.stringify(body ?? {}),
            signal: controller.signal,
        });
        const text = await response.text();
        let json = null;
        try {
            json = text ? JSON.parse(text) : null;
        }
        catch {
            json = null;
        }
        return { status: response.status, ok: response.ok, text, json };
    }
    catch (error) {
        if (error?.name === 'AbortError') {
            throw new Error(`Hết thời gian chờ phản hồi DeepSeek Web (>${Math.round(timeoutMs / 1000)}s)`);
        }
        throw error;
    }
    finally {
        clearTimeout(timer);
        if (opts.signal)
            opts.signal.removeEventListener('abort', onExternalAbort);
    }
}
function looksLikeAuthPayload(json) {
    if (!json || typeof json !== 'object')
        return false;
    const code = typeof json.code === 'number' ? json.code : undefined;
    if (code === 40001 || code === 40003 || code === 401 || code === 403)
        return true;
    const message = String(json.msg ?? json.message ?? '');
    return /unauthor|invalid token|token (expired|invalid)|not login|login required|session expired|认证|登录/i.test(message);
}
function isHtmlBody(text) {
    const head = (text || '').trimStart().slice(0, 120).toLowerCase();
    return head.startsWith('<!doctype') || head.startsWith('<html');
}
function assertDeepSeekResponse(response, context) {
    const { status, json, text } = response;
    if (status === 401 || status === 403 || looksLikeAuthPayload(json)) {
        const message = (json && (json.msg || json.message)) ||
            (isHtmlBody(text) ? 'bị chặn bởi WAF CloudFront' : 'token/cookie không hợp lệ');
        const error = new DeepSeekWebAuthError(`DeepSeek Web từ chối xác thực khi ${context}: ${message}`, {
            status,
            code: typeof json?.code === 'number' ? json.code : undefined,
        });
        throw error;
    }
    if (isHtmlBody(text)) {
        throw new DeepSeekWebWafError(`DeepSeek Web trả HTML thay vì JSON khi ${context} (HTTP ${status}) — khả năng bị WAF CloudFront chặn.`, status);
    }
    if (status === 429)
        throw new Error(`DeepSeek Web báo quá tải/giới hạn tần suất (HTTP 429) khi ${context}`);
    if (!json)
        throw new Error(`Phản hồi DeepSeek Web không phải JSON khi ${context} (HTTP ${status}): ${text.slice(0, 200)}`);
    if (typeof json.code === 'number' && json.code !== 0) {
        throw new Error(`DeepSeek Web lỗi khi ${context} (code=${json.code}): ${json.msg || json.message || 'không rõ'}`);
    }
}
/* -------------------------------------------------------------------------- */
/* 8. Các bước gọi DeepSeek Web                                               */
/* -------------------------------------------------------------------------- */
async function createDeepSeekWebSession(credential, opts = {}) {
    const baseUrl = resolveDeepSeekBaseUrl(credential.baseUrl);
    const headers = buildDeepSeekHeaders(credential);
    const response = await postDeepSeekJson(`${baseUrl}/api/v0/chat_session/create`, headers, { character_id: null }, opts);
    assertDeepSeekResponse(response, 'tạo phiên chat');
    const sessionId = response.json?.data?.biz_data?.chat_session?.id ??
        response.json?.data?.biz_data?.chat_session_id ??
        response.json?.data?.biz_data?.id;
    if (!sessionId) {
        throw new Error('Phản hồi tạo phiên DeepSeek Web thiếu chat_session.id');
    }
    return String(sessionId);
}
async function requestDeepSeekPowChallenge(credential, targetPath = exports.DEEPSEEK_WEB_COMPLETION_PATH, opts = {}) {
    const baseUrl = resolveDeepSeekBaseUrl(credential.baseUrl);
    const headers = buildDeepSeekHeaders(credential);
    const response = await postDeepSeekJson(`${baseUrl}/api/v0/chat/create_pow_challenge`, headers, { target_path: targetPath }, opts);
    assertDeepSeekResponse(response, 'xin PoW challenge');
    const raw = response.json?.data?.biz_data?.challenge;
    if (!raw || typeof raw !== 'object') {
        throw new Error('Phản hồi DeepSeek Web thiếu PoW challenge');
    }
    const expireAt = Number(raw.expire_at ?? raw.expireAt ?? 0);
    const difficulty = Number(raw.difficulty ?? 0);
    return {
        algorithm: String(raw.algorithm || 'DeepSeekHashV1'),
        challenge: String(raw.challenge || ''),
        salt: String(raw.salt || ''),
        expireAt: Number.isFinite(expireAt) ? expireAt : 0,
        difficulty: Number.isFinite(difficulty) ? difficulty : 0,
        signature: String(raw.signature || ''),
        targetPath: String(raw.target_path || targetPath),
    };
}
const probeCache = new Map();
function deepSeekProbeCacheKey(accountName, userToken) {
    const token = unwrapDeepSeekUserToken(userToken);
    return crypto_1.default.createHash('sha256').update(`${accountName}|${token}`).digest('hex').slice(0, 24);
}
function getCachedDeepSeekProbe(key) {
    const entry = probeCache.get(key);
    if (!entry)
        return null;
    if (Date.now() - entry.checkedAt > exports.DEEPSEEK_PROBE_TTL_MS) {
        probeCache.delete(key);
        return null;
    }
    return entry;
}
function setCachedDeepSeekProbe(key, result) {
    // Auth lỗi thì xoá ngay, không giữ trạng thái "sống" cũ
    if (!result.alive) {
        probeCache.set(key, result);
        return;
    }
    probeCache.set(key, result);
}
function clearDeepSeekProbeCache(key) {
    if (key)
        probeCache.delete(key);
    else
        probeCache.clear();
}
function isDeepSeekProbeAlive(key) {
    return getCachedDeepSeekProbe(key)?.alive === true;
}
/**
 * Probe "thật": tạo phiên chat + xin PoW challenge.
 * Không giải PoW để giữ probe nhẹ (~1-2 request).
 */
async function probeDeepSeekWebSession(credential, opts = {}) {
    const startedAt = Date.now();
    try {
        await createDeepSeekWebSession(credential, { timeoutMs: opts.timeoutMs ?? 15000, signal: opts.signal });
        const challenge = await requestDeepSeekPowChallenge(credential, exports.DEEPSEEK_WEB_COMPLETION_PATH, {
            timeoutMs: opts.timeoutMs ?? 15000,
            signal: opts.signal,
        });
        const result = {
            alive: true,
            latencyMs: Date.now() - startedAt,
            difficulty: challenge.difficulty,
            algorithm: challenge.algorithm,
            checkedAt: Date.now(),
        };
        if (opts.cacheKey)
            setCachedDeepSeekProbe(opts.cacheKey, result);
        return result;
    }
    catch (error) {
        const isAuth = error instanceof DeepSeekWebAuthError;
        const isWaf = error instanceof DeepSeekWebWafError;
        const result = {
            alive: false,
            latencyMs: Date.now() - startedAt,
            reason: isAuth ? 'auth' : isWaf ? 'waf' : 'error',
            error: error?.message || 'Lỗi không xác định',
            checkedAt: Date.now(),
        };
        if (opts.cacheKey) {
            setCachedDeepSeekProbe(opts.cacheKey, result);
            if (isAuth)
                clearDeepSeekProbeCache(opts.cacheKey);
        }
        return result;
    }
}
function estimateDeepSeekTokens(text) {
    return Math.ceil((text || '').length / 4);
}
async function consumeDeepSeekStream(body, state, params) {
    const emit = (parsed) => {
        if (parsed.thinkingDelta && params.onReasoningDelta)
            params.onReasoningDelta(parsed.thinkingDelta);
        if (parsed.contentDelta && params.onContentDelta)
            params.onContentDelta(parsed.contentDelta);
    };
    const handleText = (text) => {
        const parsed = parseDeepSeekSseChunk(state, text);
        emit(parsed);
        return parsed.finished;
    };
    if (body && typeof body.getReader === 'function') {
        const reader = body.getReader();
        const decoder = new TextDecoder('utf-8');
        // DeepSeek gửi `status: FINISHED` TRƯỚC các event usage cuối cùng.
        // Nếu thoát ngay khi finished=true thì mất accumulated_token_usage / prompt_token_usage
        // => phải đọc nốt phần đuôi (tối đa FINISH_GRACE_MS) rồi mới kết thúc, tránh treo stream.
        const FINISH_GRACE_MS = 2500;
        try {
            while (true) {
                const readPromise = reader.read();
                const next = state.finished
                    ? await Promise.race([
                        readPromise,
                        new Promise((resolve) => setTimeout(() => resolve({ done: true, value: undefined }), FINISH_GRACE_MS)),
                    ])
                    : await readPromise;
                if (next.done)
                    break;
                if (!next.value)
                    continue;
                handleText(decoder.decode(next.value, { stream: true }));
            }
            handleText(decoder.decode());
        }
        finally {
            try {
                await reader.cancel();
            }
            catch {
                /* ignore */
            }
            try {
                reader.releaseLock();
            }
            catch {
                /* ignore */
            }
        }
        return;
    }
    if (body && typeof body[Symbol.asyncIterator] === 'function') {
        const iterator = body[Symbol.asyncIterator]();
        // Như nhánh getReader: không thoát ngay khi finished để còn nhận event usage cuối,
        // nhưng chốt bằng grace timer để không treo stream.
        let graceTimer = null;
        try {
            while (true) {
                const { done, value } = await iterator.next();
                if (done)
                    break;
                const text = typeof value === 'string' ? value : Buffer.from(value).toString('utf8');
                handleText(text);
                if (state.finished && !graceTimer) {
                    graceTimer = setTimeout(() => {
                        try {
                            iterator.return?.();
                        }
                        catch {
                            /* ignore */
                        }
                    }, 2500);
                }
            }
        }
        finally {
            if (graceTimer)
                clearTimeout(graceTimer);
            try {
                iterator.return?.();
            }
            catch {
                /* ignore */
            }
        }
        return;
    }
    throw new Error('DeepSeek Web trả về body rỗng hoặc không đọc được stream');
}
async function generateContentDeepSeekWeb(params) {
    const spec = parseDeepSeekWebModelSpec(params.model, {
        thinkingEnabled: params.thinkingEnabled,
        searchEnabled: params.searchEnabled,
    });
    if (!spec)
        throw new Error(`Model DeepSeek Web không hợp lệ: ${params.model}`);
    const credential = params.credential;
    const baseUrl = resolveDeepSeekBaseUrl(credential.baseUrl);
    const timeoutMs = params.timeoutMs ?? 180000;
    const cacheKey = params.cacheKey;
    let sessionId;
    let powHeader;
    try {
        sessionId = await createDeepSeekWebSession(credential, { timeoutMs: Math.min(timeoutMs, 30000), signal: params.signal });
        const challenge = await requestDeepSeekPowChallenge(credential, exports.DEEPSEEK_WEB_COMPLETION_PATH, {
            timeoutMs: Math.min(timeoutMs, 30000),
            signal: params.signal,
        });
        powHeader = buildDeepSeekPowHeader(challenge);
    }
    catch (error) {
        if (cacheKey && error instanceof DeepSeekWebAuthError)
            clearDeepSeekProbeCache(cacheKey);
        throw error;
    }
    const headers = buildDeepSeekHeaders(credential, { 'x-ds-pow-response': powHeader });
    const payload = {
        chat_session_id: sessionId,
        parent_message_id: null,
        model_type: spec.modelType,
        prompt: params.prompt,
        ref_file_ids: [],
        thinking_enabled: spec.thinkingEnabled,
        search_enabled: spec.searchEnabled,
        action: null,
        preempt: false,
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onExternalAbort = () => controller.abort();
    if (params.signal) {
        if (params.signal.aborted)
            controller.abort();
        else
            params.signal.addEventListener('abort', onExternalAbort, { once: true });
    }
    try {
        let response;
        try {
            response = await fetch(`${baseUrl}${exports.DEEPSEEK_WEB_COMPLETION_PATH}`, {
                method: 'POST',
                headers: { ...headers, Accept: 'text/event-stream' },
                body: JSON.stringify(payload),
                signal: controller.signal,
            });
        }
        catch (error) {
            if (error?.name === 'AbortError') {
                throw new Error(`Hết thời gian chờ phản hồi DeepSeek Web (>${Math.round(timeoutMs / 1000)}s)`);
            }
            throw error;
        }
        if (!response.ok) {
            const text = await response.text().catch(() => '');
            let json = null;
            try {
                json = text ? JSON.parse(text) : null;
            }
            catch {
                json = null;
            }
            assertDeepSeekResponse({ status: response.status, ok: false, text, json }, 'gửi completion');
            throw new Error(`DeepSeek Web trả HTTP ${response.status} khi gửi completion`);
        }
        const state = createDeepSeekSseState();
        await consumeDeepSeekStream(response.body, state, params);
        const promptTokens = state.usage.promptTokens > 0 ? state.usage.promptTokens : estimateDeepSeekTokens(params.prompt);
        const completionTokens = state.usage.completionTokens > 0 ? state.usage.completionTokens : estimateDeepSeekTokens(state.content);
        return {
            content: state.content,
            thinking: state.thinking,
            sessionId,
            finished: state.finished,
            usage: {
                promptTokens,
                completionTokens,
                totalTokens: promptTokens + completionTokens,
                estimated: state.usage.promptTokens <= 0 || state.usage.completionTokens <= 0,
            },
        };
    }
    catch (error) {
        if (cacheKey && error instanceof DeepSeekWebAuthError)
            clearDeepSeekProbeCache(cacheKey);
        throw error;
    }
    finally {
        clearTimeout(timer);
        if (params.signal)
            params.signal.removeEventListener('abort', onExternalAbort);
    }
}
