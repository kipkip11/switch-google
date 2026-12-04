"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.generateRandomDeviceFingerprint = generateRandomDeviceFingerprint;
exports.normalizeProxyCandidate = normalizeProxyCandidate;
exports.fetchPublicProxyCandidates = fetchPublicProxyCandidates;
exports.probeHttpProxy = probeHttpProxy;
exports.findWorkingFreeProxy = findWorkingFreeProxy;
exports.resetFreeProxyCacheForTesting = resetFreeProxyCacheForTesting;
const undici_1 = require("undici");
const FREE_PROXY_SOURCES = [
    'https://raw.githubusercontent.com/proxmint/free-proxy-list/main/proxies/http.txt',
    'https://raw.githubusercontent.com/ProxyScrape/free-proxy-list/main/proxies/protocols/http/data.txt',
    'https://raw.githubusercontent.com/FusionProxies/free-proxy-list/main/proxies/http.txt'
];
const OS_PRESETS = [
    { osType: 'darwin', arch: 'arm64' },
    { osType: 'darwin', arch: 'x64' },
    { osType: 'win32', arch: 'x64' },
    { osType: 'linux', arch: 'x64' },
    { osType: 'linux', arch: 'arm64' }
];
// Cache ngắn hạn danh sách proxy thô đã tải để tránh spam GitHub khi thêm nhiều port liên tiếp
let cachedRawProxies = null;
const CACHE_TTL_MS = 5 * 60 * 1000;
/**
 * Sinh thông số vân tay thiết bị (OS, CPU, Changelist, User-Agent) ngẫu nhiên khác biệt cho mỗi port.
 */
function generateRandomDeviceFingerprint() {
    const pick = OS_PRESETS[Math.floor(Math.random() * OS_PRESETS.length)];
    const changelist = String(996000000 + Math.floor(Math.random() * 2500000));
    const versions = ['1.3.2', '1.3.3', '1.3.4', '1.3.5'];
    const ver = versions[Math.floor(Math.random() * versions.length)];
    const userAgent = `antigravity/cli/${ver} (aidev_client; os_type=${pick.osType}; arch=${pick.arch}; cl=${changelist}; auth_method=consumer)`;
    return {
        osType: pick.osType,
        arch: pick.arch,
        changelist,
        userAgent
    };
}
/**
 * Chuẩn hóa 1 dòng proxy thành http://ip:port (bỏ qua dòng rỗng/không hợp lệ).
 */
function normalizeProxyCandidate(line) {
    const cleaned = (line || '').trim();
    if (!cleaned || !cleaned.includes(':'))
        return null;
    if (cleaned.startsWith('socks4://') || cleaned.startsWith('socks5://'))
        return null;
    const withScheme = cleaned.startsWith('http://') || cleaned.startsWith('https://') ? cleaned : `http://${cleaned}`;
    try {
        const u = new URL(withScheme);
        if (!u.hostname || !u.port)
            return null;
        if (!['http:', 'https:'].includes(u.protocol))
            return null;
        return `${u.protocol}//${u.host}`;
    }
    catch (_) {
        return null;
    }
}
/**
 * Tải danh sách proxy HTTP miễn phí từ các nguồn công khai (có cache 5 phút).
 */
async function fetchPublicProxyCandidates(fetcher = fetch) {
    if (cachedRawProxies && Date.now() - cachedRawProxies.fetchedAt < CACHE_TTL_MS && cachedRawProxies.list.length > 0) {
        return cachedRawProxies.list;
    }
    const unique = new Set();
    for (const src of FREE_PROXY_SOURCES) {
        try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 5000);
            const res = await fetcher(src, { signal: controller.signal, headers: { 'User-Agent': 'switch-google/1.3' } });
            clearTimeout(timer);
            if (!res.ok)
                continue;
            const text = await res.text();
            for (const line of text.split(/\r?\n/)) {
                const norm = normalizeProxyCandidate(line);
                if (norm)
                    unique.add(norm);
                if (unique.size >= 300)
                    break;
            }
            if (unique.size >= 80)
                break;
        }
        catch (_) {
            // Bỏ qua nguồn lỗi, thử nguồn kế tiếp
        }
    }
    const list = Array.from(unique);
    if (list.length > 0) {
        cachedRawProxies = { list, fetchedAt: Date.now() };
    }
    return list;
}
/**
 * Kiểm tra nhanh một Proxy HTTP có kết nối được ra Internet (api.ipify.org) trong timeoutMs hay không.
 */
async function probeHttpProxy(proxyUrl, timeoutMs = 3500) {
    const agent = new undici_1.ProxyAgent(proxyUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const start = Date.now();
    try {
        const resp = await (0, undici_1.fetch)('https://api.ipify.org?format=json', {
            method: 'GET',
            dispatcher: agent,
            signal: controller.signal
        });
        clearTimeout(timer);
        if (!resp.ok)
            return null;
        const data = await resp.json();
        return {
            proxyUrl,
            publicIp: data?.ip,
            latencyMs: Date.now() - start
        };
    }
    catch (_) {
        clearTimeout(timer);
        return null;
    }
    finally {
        try {
            await agent.close();
        }
        catch (_) { }
    }
}
/**
 * Tìm 1 proxy HTTP miễn phí đang sống (tránh trùng các proxy đang được port khác sử dụng).
 * Dùng song song theo từng batch nhỏ (6 proxy/lượt) để hoàn tất trong ~1-4 giây.
 */
async function findWorkingFreeProxy(options) {
    const exclude = new Set((options?.excludeProxies || []).map((p) => p.trim()).filter(Boolean));
    const maxProbes = options?.maxProbes ?? 36;
    const batchSize = options?.batchSize ?? 6;
    const timeoutMs = options?.timeoutMs ?? 3500;
    const probe = options?.probeFn || probeHttpProxy;
    const rawCandidates = options?.candidatesOverride || (await fetchPublicProxyCandidates());
    const candidates = rawCandidates.filter((p) => !exclude.has(p)).slice(0, maxProbes);
    if (candidates.length === 0)
        return null;
    for (let i = 0; i < candidates.length; i += batchSize) {
        const batch = candidates.slice(i, i + batchSize);
        const results = await Promise.all(batch.map((c) => probe(c, timeoutMs)));
        const working = results.filter((r) => Boolean(r));
        if (working.length > 0) {
            working.sort((a, b) => (a.latencyMs ?? 99999) - (b.latencyMs ?? 99999));
            return working[0];
        }
    }
    return null;
}
function resetFreeProxyCacheForTesting() {
    cachedRawProxies = null;
}
