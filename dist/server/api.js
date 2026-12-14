"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.countAliveDeepSeekWebAccounts = countAliveDeepSeekWebAccounts;
exports.diagnoseComboModel = diagnoseComboModel;
exports.startApiServer = startApiServer;
const express_1 = __importDefault(require("express"));
const path_1 = __importDefault(require("path"));
const fs_1 = __importDefault(require("fs"));
const manager_1 = require("../profiles/manager");
const rotator_1 = require("../profiles/rotator");
const openaiAdapter_1 = require("./openaiAdapter");
const tracker_1 = require("../usage/tracker");
const daemon_1 = require("../services/daemon");
const webAuthAutomator_1 = require("../services/webAuthAutomator");
const deepseekWebClient_1 = require("../services/deepseekWebClient");
const mitmServer_1 = require("../mitm/mitmServer");
const deepseekLoginErrors_1 = require("./deepseekLoginErrors");
const certManager_1 = require("../mitm/certManager");
const dnsManager_1 = require("../mitm/dnsManager");
const portForwardManager_1 = require("../mitm/portForwardManager");
const modelFallback_1 = require("../services/modelFallback");
const externalProviders_1 = require("../services/externalProviders");
const smartRouter_1 = require("../services/smartRouter");
const tunnelManager_1 = require("../services/tunnelManager");
const agyCliProvider_1 = require("../services/agyCliProvider");
const agyAcpPool_1 = require("../services/agyAcpPool");
const antigravityErrorClassifier_1 = require("../services/antigravityErrorClassifier");
const hubSecurity_1 = require("../services/hubSecurity");
const costCalculator_1 = require("../services/costCalculator");
const hubRoutes_1 = require("./hubRoutes");
const undici_1 = require("undici");
const dns_1 = __importDefault(require("dns"));
// Bỏ qua /etc/hosts cho các request nội bộ từ switch-google tới Google APIs để triệt tiêu loopback khi Direct Link kích hoạt
function setupUpstreamDirectDns() {
    try {
        const resolver = new dns_1.default.Resolver();
        resolver.setServers(['8.8.8.8', '1.1.1.1', '8.8.4.4']);
        const upstreamAgent = new undici_1.Agent({
            connect: {
                lookup: (hostname, opts, cb) => {
                    const callback = typeof opts === 'function' ? opts : cb;
                    const isAll = typeof opts === 'object' && opts && opts.all;
                    if (hostname.includes('googleapis.com')) {
                        resolver.resolve4(hostname, (err, addrs) => {
                            if (err || !addrs || addrs.length === 0) {
                                return dns_1.default.lookup(hostname, opts, callback);
                            }
                            const ip = addrs[Math.floor(Math.random() * addrs.length)];
                            if (isAll) {
                                callback(null, [{ address: ip, family: 4 }]);
                            }
                            else {
                                callback(null, ip, 4);
                            }
                        });
                    }
                    else {
                        dns_1.default.lookup(hostname, opts, callback);
                    }
                }
            }
        });
        (0, undici_1.setGlobalDispatcher)(upstreamAgent);
    }
    catch (e) {
        console.warn('[DirectDNS] Warning: Could not set global undici dispatcher:', e.message);
    }
}
/**
 * Đếm số tài khoản DeepSeek Web còn dùng được, CHỈ dựa vào probe cache (không gọi mạng).
 * - Có cache & alive -> sống.
 * - Chưa từng probe -> coi là khả dụng (optimistic) để model hiện ngay sau khi đăng nhập.
 * - Cache báo lỗi auth/waf -> chết.
 */
function countAliveDeepSeekWebAccounts(accounts) {
    let alive = 0;
    for (const acc of accounts) {
        if (!acc?.userToken)
            continue;
        const cached = (0, deepseekWebClient_1.getCachedDeepSeekProbe)((0, deepseekWebClient_1.deepSeekProbeCacheKey)(acc.name, acc.userToken));
        if (!cached)
            alive += 1;
        else if (cached.alive)
            alive += 1;
        else if (cached.reason === 'error')
            alive += 1;
    }
    return alive;
}
function diagnoseComboModel(modelSpec, ctx) {
    // 0. DeepSeek Web (deepseek_web::*) — chỉ nhận diện đúng prefix, không chiếm alias của provider khác
    const deepseekWebSpec = modelSpec.startsWith('deepseek_web::') ? (0, deepseekWebClient_1.parseDeepSeekWebModelSpec)(modelSpec) : null;
    if (deepseekWebSpec) {
        const alive = ctx.deepseekWebAccountsAlive ?? 0;
        return {
            model: modelSpec,
            route: 'deepseek_web',
            providerId: 'deepseek_web',
            providerName: alive > 0
                ? `DeepSeek Web (${alive} tài khoản web còn sống)`
                : 'Chưa đăng nhập tài khoản DeepSeek Web',
            resolvedModel: deepseekWebSpec.modelType,
            safeOfficial: true,
            ready: alive > 0
        };
    }
    // 1. Nhận diện Antigravity ACP chính chủ (agy::*, agy_acp::*, agy_cli::*, antigravity_cli::*)
    const agySpec = (0, agyCliProvider_1.parseAgyModelSpec)(modelSpec);
    if (agySpec.isAgy) {
        const acpModelId = (0, agyCliProvider_1.toAcpModelId)(agySpec);
        if (ctx.hasAgyCli) {
            return {
                model: modelSpec,
                route: 'agy_acp',
                providerId: 'agy_acp',
                providerName: ctx.agyAcpAccountsCount > 0
                    ? `Antigravity ACP Chính Chủ (${ctx.agyAcpAccountsCount} cổng T3 Code)`
                    : 'Antigravity ACP Chính Chủ (phiên agy mặc định trên máy)',
                resolvedModel: acpModelId,
                safeOfficial: true,
                ready: true
            };
        }
        return {
            model: modelSpec,
            route: 'provider_disabled',
            providerId: 'agy',
            providerName: 'Chưa tìm thấy binary Antigravity CLI (agy) trên máy',
            resolvedModel: acpModelId,
            safeOfficial: false,
            ready: false
        };
    }
    const extResolved = externalProviders_1.ExternalProviderManager.resolveProviderForModel(ctx.sqlite, modelSpec);
    if (extResolved) {
        return {
            model: modelSpec,
            route: 'external',
            providerId: extResolved.provider.id,
            providerName: extResolved.provider.name,
            resolvedModel: extResolved.modelName,
            safeOfficial: true,
            ready: true
        };
    }
    const parsed = externalProviders_1.ExternalProviderManager.parseProviderModelSpec(modelSpec);
    const isGoogle = (parsed.providerId && ['google', 'google_official'].includes(parsed.providerId.toLowerCase())) ||
        (!parsed.providerId &&
            (parsed.modelName.toLowerCase().startsWith('gemini-') ||
                parsed.modelName.toLowerCase() === 'gemini-pro' ||
                parsed.modelName.toLowerCase() === 'gemini-flash'));
    if (isGoogle && ctx.hasOfficialApiKey) {
        return {
            model: modelSpec,
            route: 'google_official',
            providerId: 'google_official',
            providerName: 'Google Official API Key',
            resolvedModel: parsed.modelName,
            safeOfficial: true,
            ready: true
        };
    }
    if (parsed.providerId && ['google', 'google_official'].includes(parsed.providerId.toLowerCase())) {
        return {
            model: modelSpec,
            route: 'provider_disabled',
            providerId: 'google_official',
            providerName: 'Chưa thêm cổng Google Official API Key (Thêm Cổng → tab API Key)',
            resolvedModel: parsed.modelName,
            safeOfficial: false,
            ready: false
        };
    }
    if (parsed.providerId) {
        const allExternal = ctx.allExternalProviders || externalProviders_1.ExternalProviderManager.getProviders(ctx.sqlite);
        const matchedExt = allExternal.find((p) => p.id.toLowerCase() === parsed.providerId.toLowerCase());
        let reason = `Provider "${parsed.providerId}" đang tắt hoặc chưa tồn tại`;
        if (matchedExt) {
            if (!matchedExt.enabled) {
                reason = `Dịch vụ "${matchedExt.name}" đang tắt (vào tab Dịch Vụ AI Mở Rộng để bật)`;
            }
            else if (!matchedExt.isFree && !(matchedExt.apiKey && matchedExt.apiKey.trim())) {
                reason = `Dịch vụ "${matchedExt.name}" chưa nhập API Key`;
            }
        }
        return {
            model: modelSpec,
            route: 'provider_disabled',
            providerId: parsed.providerId,
            providerName: reason,
            resolvedModel: parsed.modelName,
            safeOfficial: false,
            ready: false
        };
    }
    return {
        model: modelSpec,
        route: 'cloudcode_fallback',
        providerId: null,
        providerName: 'Google CloudCode (OAuth/Token)',
        resolvedModel: parsed.modelName,
        safeOfficial: false,
        ready: true
    };
}
function startApiServer(port = Number(process.env.PORT) || 1909) {
    setupUpstreamDirectDns();
    const app = (0, express_1.default)();
    const manager = new manager_1.ProfileManager();
    const rotator = new rotator_1.AccountRotator(manager);
    const daemon = new daemon_1.DaemonManager();
    const fallbackMgr = new modelFallback_1.ModelFallbackManager(manager);
    app.use(express_1.default.json({ limit: '100mb' }));
    app.use(express_1.default.urlencoded({ extended: true, limit: '100mb' }));
    app.use('/api/backup/sqlite', express_1.default.raw({ type: ['application/vnd.sqlite3', 'application/octet-stream'], limit: '100mb' }));
    // Serve static files for Web UI (tắt cache cho HTML/JS để cập nhật phiên bản mới hiển thị tức thì)
    const publicPaths = [
        path_1.default.join(__dirname, '../../public'),
        path_1.default.join(__dirname, '../public'),
        path_1.default.join(process.cwd(), 'public')
    ];
    for (const p of publicPaths) {
        if (fs_1.default.existsSync(p)) {
            app.use(express_1.default.static(p, {
                setHeaders: (res, filePath) => {
                    if (filePath.endsWith('.html') || filePath.endsWith('.js') || filePath.endsWith('.css')) {
                        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
                        res.setHeader('Pragma', 'no-cache');
                    }
                }
            }));
            break;
        }
    }
    // CORS middleware for 3rd party web or local applications
    app.use((req, res, next) => {
        res.header('Access-Control-Allow-Origin', '*');
        res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
        res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization, X-Admin-Token, X-Session-Token, X-Client-Machine, X-Client-Platform');
        if (req.method === 'OPTIONS') {
            res.sendStatus(204);
            return;
        }
        next();
    });
    // Bảo vệ toàn bộ `/api/*` bằng Admin Auth khi người dùng bật mật khẩu Admin (cho truy cập public như https://toke.hoangquoc.click/)
    app.use((0, hubRoutes_1.createAdminAuthMiddleware)(manager, hubSecurity_1.hubSecurity));
    (0, hubRoutes_1.registerHubRoutes)(app, manager, rotator, hubSecurity_1.hubSecurity);
    // Health and active profile info
    app.get('/api/status', (req, res) => {
        const active = manager.getActiveProfileName();
        const profiles = manager.listProfiles();
        const timeframeParam = req.query.timeframe;
        let timeframeMs = 24 * 60 * 60 * 1000;
        if (timeframeParam === '60s')
            timeframeMs = 60 * 1000;
        else if (timeframeParam === '1h')
            timeframeMs = 60 * 60 * 1000;
        else if (timeframeParam === '6h')
            timeframeMs = 6 * 60 * 60 * 1000;
        else if (timeframeParam === 'week' || timeframeParam === '7d')
            timeframeMs = 7 * 24 * 60 * 60 * 1000;
        else if (timeframeParam === 'month' || timeframeParam === '30d')
            timeframeMs = 30 * 24 * 60 * 60 * 1000;
        else if (timeframeParam === 'year' || timeframeParam === '365d')
            timeframeMs = 365 * 24 * 60 * 60 * 1000;
        const usageStats = tracker_1.usageTracker.getStats(timeframeMs);
        const recentLogs = tracker_1.usageTracker.getRecentLogs(1);
        const activeSystemCombo = manager.getActiveSystemCombo();
        const latestModel = (activeSystemCombo && (activeSystemCombo.activeModel || activeSystemCombo.models?.[0])) ||
            recentLogs[0]?.model ||
            'gemini-3-flash';
        const liveTraffic = tracker_1.usageTracker.getLiveTraffic();
        const rotationConfig = rotator.getRotationConfig();
        const ports = rotator.getPortStatuses().map(p => ({
            ...p,
            totalTokens: usageStats.tokensByAccount[p.profile] || (p.email ? usageStats.tokensByAccount[p.email] : 0) || 0
        }));
        res.json({
            status: 'online',
            activeProfile: active,
            totalProfiles: profiles.length,
            strategy: rotationConfig.strategy,
            rotationConfig,
            accountStats: rotator.getStats(),
            ports,
            serving: rotator.getCurrentlyServing(),
            autoModelFallback: fallbackMgr.isAutoFallbackEnabled(),
            liveTraffic,
            latestModel,
            usageStats,
            uplink: {
                totalTokens: usageStats.totalTokens || 0,
                totalPromptTokens: usageStats.totalPromptTokens || 0,
                totalCompletionTokens: usageStats.totalCompletionTokens || 0,
                totalRequests: usageStats.totalRequests || 0,
                tokensPerSecond: usageStats.tokensPerSecond || 0,
                avgLatencyMs: usageStats.avgLatencyMs || 0,
                clients: 'Hermes / Cursor / Cline'
            },
            timestamp: new Date().toISOString()
        });
    });
    // Realtime usage statistics with custom timeframe
    app.get('/api/usage/realtime', (req, res) => {
        const tf = req.query.timeframe || '24h';
        let ms = 24 * 60 * 60 * 1000;
        if (tf === '60s')
            ms = 60 * 1000;
        else if (tf === '1h')
            ms = 60 * 60 * 1000;
        else if (tf === '6h')
            ms = 6 * 60 * 60 * 1000;
        else if (tf === 'week' || tf === '7d')
            ms = 7 * 24 * 60 * 60 * 1000;
        else if (tf === 'month' || tf === '30d')
            ms = 30 * 24 * 60 * 60 * 1000;
        else if (tf === 'year' || tf === '365d')
            ms = 365 * 24 * 60 * 60 * 1000;
        res.json(tracker_1.usageTracker.getStats(ms));
    });
    // Analytics summary grouped by day, month, year, or model
    app.get('/api/analytics/summary', (req, res) => {
        try {
            const period = req.query.period || 'day'; // 'day' | 'month' | 'year' | 'hour' | 'week'
            const sqlite = manager.getStorage().getSqlite();
            let allLogs = sqlite.getUsageLogs(100000);
            const now = new Date();
            // Lọc log theo đúng khung thời gian người dùng chọn
            let filterStart = 0;
            if (period === 'hour') {
                // 24 giờ qua để hiển thị từng giờ
                filterStart = Date.now() - 24 * 3600 * 1000;
            }
            else if (period === 'day') {
                // 30 ngày qua để hiển thị từng ngày
                filterStart = Date.now() - 30 * 24 * 3600 * 1000;
            }
            else if (period === 'week') {
                // 12 tuần qua (khoảng 84 ngày)
                filterStart = Date.now() - 84 * 24 * 3600 * 1000;
            }
            else if (period === 'month') {
                // 12 tháng qua (khoảng 365 ngày)
                filterStart = Date.now() - 365 * 24 * 3600 * 1000;
            }
            else if (period === 'year') {
                // 5 năm qua
                filterStart = Date.now() - 5 * 365 * 24 * 3600 * 1000;
            }
            if (filterStart > 0) {
                allLogs = allLogs.filter((l) => l.timestamp >= filterStart);
            }
            // Phân nhóm theo period
            const timelineMap = {};
            const modelMap = {};
            const accountMap = {};
            const modelAccountMap = {};
            allLogs.forEach((log) => {
                const d = new Date(log.timestamp);
                let key = '';
                if (period === 'year') {
                    key = `${d.getFullYear()}`;
                }
                else if (period === 'month') {
                    const m = String(d.getMonth() + 1).padStart(2, '0');
                    key = `${d.getFullYear()}-${m}`;
                }
                else if (period === 'week') {
                    // Tính tuần trong năm (ISO Week hoặc tuần theo ngày đầu tuần)
                    const firstDayOfYear = new Date(d.getFullYear(), 0, 1);
                    const pastDaysOfYear = (d.getTime() - firstDayOfYear.getTime()) / 86400000;
                    const weekNum = Math.ceil((pastDaysOfYear + firstDayOfYear.getDay() + 1) / 7);
                    key = `Tuần ${weekNum} (${d.getFullYear()})`;
                }
                else if (period === 'hour') {
                    const h = String(d.getHours()).padStart(2, '0');
                    key = `${h}:00`;
                }
                else {
                    // 'day'
                    const m = String(d.getMonth() + 1).padStart(2, '0');
                    const day = String(d.getDate()).padStart(2, '0');
                    key = `${d.getFullYear()}-${m}-${day}`;
                }
                if (!timelineMap[key]) {
                    timelineMap[key] = { prompt: 0, completion: 0, total: 0, requests: 0 };
                }
                timelineMap[key].prompt += log.promptTokens || 0;
                timelineMap[key].completion += log.completionTokens || 0;
                timelineMap[key].total += log.totalTokens || 0;
                timelineMap[key].requests += 1;
                // Model Map
                const modelName = log.model || 'unknown';
                modelMap[modelName] = (modelMap[modelName] || 0) + (log.totalTokens || 0);
                // Account Map
                const accName = log.profile || 'unknown';
                accountMap[accName] = (accountMap[accName] || 0) + (log.totalTokens || 0);
                // Model x Account Map
                if (!modelAccountMap[modelName]) {
                    modelAccountMap[modelName] = {};
                }
                if (!modelAccountMap[modelName][accName]) {
                    modelAccountMap[modelName][accName] = { totalTokens: 0, requests: 0 };
                }
                modelAccountMap[modelName][accName].totalTokens += log.totalTokens || 0;
                modelAccountMap[modelName][accName].requests += 1;
            });
            // Sắp xếp timeline theo thứ tự thời gian
            const timelineKeys = Object.keys(timelineMap).sort();
            const timeline = timelineKeys.map((k) => ({
                label: k,
                prompt: timelineMap[k].prompt,
                completion: timelineMap[k].completion,
                total: timelineMap[k].total,
                requests: timelineMap[k].requests
            }));
            // Quota status ước tính cho từng model theo thời gian thực 24h qua
            const now24h = Date.now() - 24 * 3600 * 1000;
            const recent24hLogs = sqlite.getUsageLogs(100000).filter(l => l.timestamp >= now24h);
            const recent24hModelMap = {};
            const recent24hModelAccountMap = {};
            recent24hLogs.forEach((log) => {
                const m = log.model || 'unknown';
                const a = log.profile || 'unknown';
                recent24hModelMap[m] = (recent24hModelMap[m] || 0) + (log.totalTokens || 0);
                if (!recent24hModelAccountMap[m])
                    recent24hModelAccountMap[m] = {};
                if (!recent24hModelAccountMap[m][a])
                    recent24hModelAccountMap[m][a] = { totalTokens: 0, requests: 0 };
                recent24hModelAccountMap[m][a].totalTokens += log.totalTokens || 0;
                recent24hModelAccountMap[m][a].requests += 1;
            });
            const totalAllTokens = allLogs.reduce((acc, l) => acc + (l.totalTokens || 0), 0);
            const totalCostVnd = Math.round(allLogs.reduce((acc, l) => acc + costCalculator_1.CostCalculator.calculateCost(sqlite, l).costVnd, 0));
            const activeProfiles = manager.listProfiles().filter(p => !p.isBlockedAntigravity);
            const poolCapacity = Math.max(1, activeProfiles.length);
            const portStatuses = rotator.getPortStatuses();
            const getAccountsForModel = (modelKeys, singleLimit) => {
                return portStatuses.map((p) => {
                    let usedTokens = 0;
                    let requests = 0;
                    for (const mk of modelKeys) {
                        if (recent24hModelAccountMap[mk]) {
                            const stat1 = recent24hModelAccountMap[mk][p.profile];
                            const stat2 = p.email ? recent24hModelAccountMap[mk][p.email] : null;
                            if (stat1) {
                                usedTokens += stat1.totalTokens;
                                requests += stat1.requests;
                            }
                            else if (stat2) {
                                usedTokens += stat2.totalTokens;
                                requests += stat2.requests;
                            }
                        }
                    }
                    const remainingTokens = Math.max(0, singleLimit - usedTokens);
                    const pctRemaining = Math.max(0, Math.min(100, 100 - Math.round((usedTokens / singleLimit) * 100)));
                    return {
                        portNumber: p.portNumber,
                        profile: p.profile,
                        email: p.email,
                        type: p.type,
                        linkStatus: p.linkStatus,
                        cooldownRemainingSeconds: p.cooldownRemainingSeconds,
                        isServingNow: p.isServingNow,
                        usedTokens,
                        requests,
                        limitTokens: singleLimit,
                        remainingTokens,
                        pctRemaining
                    };
                });
            };
            const quotaData = [
                {
                    id: 'gemini-4-neon-high',
                    name: 'Gemini 4 Neon High (Tư Duy Sâu & Phân Tích)',
                    badge: 'GEMINI 4 TOP-TIER',
                    color: '#EA580C',
                    contextWindow: '2,097,152 tokens (2M)',
                    dailyLimit: poolCapacity * 15000000,
                    usedToday: recent24hModelMap['gemini-4-neon-high'] || 0,
                    rpmLimit: poolCapacity * 60,
                    tpmLimit: poolCapacity * 600000,
                    availableAccounts: poolCapacity,
                    status: 'healthy',
                    accounts: getAccountsForModel(['gemini-4-neon-high'], 15000000)
                },
                {
                    id: 'gemini-4-hydrogen-high',
                    name: 'Gemini 4 Hydrogen High',
                    badge: 'TƯ DUY CAO CẤP',
                    color: '#D97706',
                    contextWindow: '2,097,152 tokens (2M)',
                    dailyLimit: poolCapacity * 20000000,
                    usedToday: recent24hModelMap['gemini-4-hydrogen-high'] || 0,
                    rpmLimit: poolCapacity * 60,
                    tpmLimit: poolCapacity * 600000,
                    availableAccounts: poolCapacity,
                    status: 'healthy',
                    accounts: getAccountsForModel(['gemini-4-hydrogen-high'], 20000000)
                },
                {
                    id: 'claude-sonnet-5-5-high',
                    name: 'Claude Sonnet 5.5 High',
                    badge: 'CHUYÊN GIA KIẾN TRÚC',
                    color: '#9333EA',
                    contextWindow: '1,000,000 tokens (1M)',
                    dailyLimit: poolCapacity * 10000000,
                    usedToday: recent24hModelMap['claude-sonnet-5-5-high'] || 0,
                    rpmLimit: poolCapacity * 60,
                    tpmLimit: poolCapacity * 400000,
                    availableAccounts: poolCapacity,
                    status: 'healthy',
                    accounts: getAccountsForModel(['claude-sonnet-5-5-high'], 10000000)
                },
                {
                    id: 'claude-3-7-sonnet',
                    name: 'Claude 3.7 Sonnet (Thinking & Code)',
                    badge: 'ĐỈNH CAO CODE',
                    color: '#7C3AED',
                    contextWindow: '200,000 tokens',
                    dailyLimit: poolCapacity * 10000000,
                    usedToday: recent24hModelMap['claude-3-7-sonnet'] || recent24hModelMap['claude-3-7-sonnet-thinking'] || 0,
                    rpmLimit: poolCapacity * 60,
                    tpmLimit: poolCapacity * 400000,
                    availableAccounts: poolCapacity,
                    status: 'healthy',
                    accounts: getAccountsForModel(['claude-3-7-sonnet', 'claude-3-7-sonnet-thinking'], 10000000)
                },
                {
                    id: 'gemini-3-flash',
                    name: 'Gemini 3 Flash',
                    badge: 'FLASH TỐC ĐỘ CAO',
                    color: '#0284C7',
                    contextWindow: '1,048,576 tokens (1M)',
                    dailyLimit: poolCapacity * 40000000,
                    usedToday: recent24hModelMap['gemini-3-flash'] || 0,
                    rpmLimit: poolCapacity * 120,
                    tpmLimit: poolCapacity * 1000000,
                    availableAccounts: poolCapacity,
                    status: 'healthy',
                    accounts: getAccountsForModel(['gemini-3-flash'], 40000000)
                },
                {
                    id: 'gemini-3.5-flash-lite',
                    name: 'Gemini 3.5 Flash Lite',
                    badge: 'SIÊU TỐC ĐỘ 120 RPM',
                    color: '#0EA5E9',
                    contextWindow: '1,048,576 tokens (1M)',
                    dailyLimit: poolCapacity * 50000000,
                    usedToday: recent24hModelMap['gemini-3.5-flash-lite'] || 0,
                    rpmLimit: poolCapacity * 120,
                    tpmLimit: poolCapacity * 1000000,
                    availableAccounts: poolCapacity,
                    status: 'healthy',
                    accounts: getAccountsForModel(['gemini-3.5-flash-lite'], 50000000)
                },
                {
                    id: 'claude-3-5-sonnet',
                    name: 'Claude 3.5 Sonnet Legacy',
                    badge: 'CHUẨN ỔN ĐỊNH',
                    color: '#6366F1',
                    contextWindow: '200,000 tokens',
                    dailyLimit: poolCapacity * 15000000,
                    usedToday: recent24hModelMap['claude-3-5-sonnet'] || 0,
                    rpmLimit: poolCapacity * 60,
                    tpmLimit: poolCapacity * 400000,
                    availableAccounts: poolCapacity,
                    status: 'healthy',
                    accounts: getAccountsForModel(['claude-3-5-sonnet'], 15000000)
                },
                {
                    id: 'gemini-2.5-pro',
                    name: 'Gemini 2.5 Pro Official',
                    badge: '2M CONTEXT MẠNH MẼ',
                    color: '#10B981',
                    contextWindow: '2,097,152 tokens (2M)',
                    dailyLimit: poolCapacity * 25000000,
                    usedToday: recent24hModelMap['gemini-2.5-pro'] || 0,
                    rpmLimit: poolCapacity * 60,
                    tpmLimit: poolCapacity * 500000,
                    availableAccounts: poolCapacity,
                    status: 'healthy',
                    accounts: getAccountsForModel(['gemini-2.5-pro'], 25000000)
                }
            ];
            // Đưa tự động các Model của Dịch Vụ AI Mở Rộng đã kích hoạt vào Quota Model để theo dõi hạn mức & lưu lượng
            const extModels = externalProviders_1.ExternalProviderManager.getAllExternalModels(sqlite);
            const extColors = ['#0EA5E9', '#8B5CF6', '#EC4899', '#14B8A6', '#F59E0B', '#6366F1'];
            extModels.forEach((em, idx) => {
                const providerKey = `ext:${em.providerId}`;
                const extPorts = portStatuses.filter((p) => p.profile === providerKey || (p.models && p.models.includes(em.id)));
                const targetPortList = extPorts.length > 0 ? extPorts : portStatuses.filter((p) => p.type === 'external_provider');
                const singleLimit = em.isFree ? 10000000 : 25000000;
                const extCap = Math.max(1, targetPortList.length);
                const extAccounts = targetPortList.map((p) => {
                    let usedTokens = 0;
                    let requests = 0;
                    if (recent24hModelAccountMap[em.id]) {
                        const stat1 = recent24hModelAccountMap[em.id][p.profile];
                        const stat2 = p.email ? recent24hModelAccountMap[em.id][p.email] : null;
                        if (stat1) {
                            usedTokens += stat1.totalTokens;
                            requests += stat1.requests;
                        }
                        else if (stat2) {
                            usedTokens += stat2.totalTokens;
                            requests += stat2.requests;
                        }
                    }
                    const remainingTokens = Math.max(0, singleLimit - usedTokens);
                    const pctRemaining = Math.max(0, Math.min(100, 100 - Math.round((usedTokens / singleLimit) * 100)));
                    return {
                        portNumber: p.portNumber,
                        profile: p.profile,
                        email: p.email || em.providerName,
                        type: p.type,
                        linkStatus: p.linkStatus,
                        cooldownRemainingSeconds: p.cooldownRemainingSeconds,
                        isServingNow: p.isServingNow,
                        usedTokens,
                        requests,
                        limitTokens: singleLimit,
                        remainingTokens,
                        pctRemaining
                    };
                });
                quotaData.push({
                    id: em.id,
                    name: `${em.id} (${em.providerName})`,
                    badge: em.isFree ? 'EXTERNAL FREE' : 'DỊCH VỤ MỞ RỘNG',
                    color: extColors[idx % extColors.length],
                    contextWindow: '128,000+ tokens (OpenAI API)',
                    dailyLimit: extCap * singleLimit,
                    usedToday: recent24hModelMap[em.id] || 0,
                    rpmLimit: extCap * 60,
                    tpmLimit: extCap * 300000,
                    availableAccounts: extCap,
                    status: 'healthy',
                    accounts: extAccounts
                });
            });
            res.json({
                period,
                totalAllTokens,
                totalCostVnd,
                timeline,
                modelDistribution: modelMap,
                accountDistribution: accountMap,
                quotas: quotaData
            });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Ping Google API or External Provider for one or all profiles
    app.post('/api/ports/ping', async (req, res) => {
        try {
            const { profile } = req.body || {};
            const profiles = manager.listProfiles();
            const sqlite = manager.getStorage().getSqlite();
            const extProviders = externalProviders_1.ExternalProviderManager.getActiveFallbackProviders(sqlite);
            const isExtTarget = profile && profile.startsWith('ext:');
            const targetProfiles = profile
                ? profiles.filter(p => p.name === profile)
                : profiles;
            const results = {};
            // 1. Ping Google Profiles (nếu không chỉ định đích danh ext provider)
            if (!isExtTarget) {
                for (const p of targetProfiles) {
                    const t0 = Date.now();
                    try {
                        const creds = await manager.getTokenForProfile(p.name);
                        const portProxyUrl = creds.deviceProfile?.proxyUrl;
                        let fetchRes = null;
                        if (creds.type === 'api_key' && creds.apiKey) {
                            const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${creds.apiKey}`;
                            fetchRes = await (0, openaiAdapter_1.fetchWithOptionalProxy)(apiUrl, {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'ping' }] }] })
                            }, portProxyUrl);
                        }
                        else if (creds.type === 'web_session') {
                            // Ping Gemini Web Session
                            try {
                                const { getSNlM0eToken } = await Promise.resolve().then(() => __importStar(require('../services/geminiWebClient')));
                                await getSNlM0eToken(creds.cookies || '');
                                fetchRes = { ok: true, status: 200 };
                            }
                            catch (wErr) {
                                fetchRes = { ok: false, status: 401, errorText: wErr.message };
                            }
                        }
                        else if (creds.type === 'token') {
                            const apiUrl = 'https://daily-cloudcode-pa.googleapis.com/v1internal:generateContent';
                            fetchRes = await (0, openaiAdapter_1.fetchWithOptionalProxy)(apiUrl, {
                                method: 'POST',
                                headers: {
                                    'Content-Type': 'application/json',
                                    'User-Agent': 'antigravity/cli/1.3.3 (aidev_client; os_type=darwin; arch=arm64; cl=996823801; auth_method=consumer)',
                                    'X-Goog-Api-Client': 'gl-go/1.22.0 gdcl/0.180.0',
                                    'Authorization': `Bearer ${creds.access_token}`
                                },
                                body: JSON.stringify({
                                    project: 'aicode-consumers',
                                    model: 'gemini-3-flash',
                                    userAgent: 'antigravity',
                                    request: { contents: [{ role: 'user', parts: [{ text: 'ping' }] }] }
                                })
                            }, portProxyUrl);
                        }
                        else {
                            // OAuth account: thử daily-cloudcode-pa, nếu 403 thử generativelanguage
                            try {
                                fetchRes = await (0, openaiAdapter_1.fetchWithOptionalProxy)('https://daily-cloudcode-pa.googleapis.com/v1internal:generateContent', {
                                    method: 'POST',
                                    headers: {
                                        'Content-Type': 'application/json',
                                        'User-Agent': 'antigravity/cli/1.3.3 (aidev_client; os_type=darwin; arch=arm64; cl=996823801; auth_method=consumer)',
                                        'X-Goog-Api-Client': 'gl-go/1.22.0 gdcl/0.180.0',
                                        'Authorization': `Bearer ${creds.access_token}`
                                    },
                                    body: JSON.stringify({
                                        project: 'aicode-consumers',
                                        model: 'gemini-3-flash',
                                        userAgent: 'antigravity',
                                        request: { contents: [{ role: 'user', parts: [{ text: 'ping' }] }] }
                                    })
                                }, portProxyUrl);
                            }
                            catch (pingErr) {
                                if (pingErr?.isProxyError)
                                    throw pingErr;
                            }
                            if (!fetchRes || fetchRes.status === 403 || fetchRes.status === 401) {
                                fetchRes = await (0, openaiAdapter_1.fetchWithOptionalProxy)('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent', {
                                    method: 'POST',
                                    headers: {
                                        'Content-Type': 'application/json',
                                        'Authorization': `Bearer ${creds.access_token}`
                                    },
                                    body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'ping' }] }] })
                                }, portProxyUrl);
                            }
                        }
                        const latencyMs = Date.now() - t0;
                        const status = fetchRes ? fetchRes.status : 500;
                        const ok = fetchRes ? fetchRes.ok : false;
                        let message = ok ? 'Kết nối thành công (200 OK)' : `HTTP ${status}`;
                        if (status === 403) {
                            message = '403: Bị Google giới hạn quyền';
                        }
                        else if (status === 429) {
                            message = '429: Hết Quota / Cooldown';
                        }
                        results[p.name] = { status, ok, message, latencyMs };
                    }
                    catch (err) {
                        results[p.name] = {
                            status: 500,
                            ok: false,
                            message: `Lỗi: ${err.message}`,
                            latencyMs: Date.now() - t0
                        };
                    }
                }
            }
            // 2. Ping External Providers nếu ping all hoặc ping đích danh ext:<id>
            const targetExtProviders = profile
                ? extProviders.filter(ep => `ext:${ep.id}` === profile)
                : extProviders;
            for (const ep of targetExtProviders) {
                const pKey = `ext:${ep.id}`;
                const t0 = Date.now();
                try {
                    const upstreamHeaders = { 'Content-Type': 'application/json' };
                    if (ep.apiKey)
                        upstreamHeaders['Authorization'] = `Bearer ${ep.apiKey}`;
                    const pingRes = await fetch(`${ep.baseUrl}/models`, {
                        method: 'GET',
                        headers: upstreamHeaders
                    });
                    const latencyMs = Date.now() - t0;
                    results[pKey] = {
                        status: pingRes.status,
                        ok: pingRes.ok,
                        message: pingRes.ok ? `200 OK (${ep.models?.[0] || 'Ready'})` : `HTTP ${pingRes.status}`,
                        latencyMs
                    };
                }
                catch (err) {
                    results[pKey] = {
                        status: 500,
                        ok: false,
                        message: `Lỗi kết nối: ${err.message}`,
                        latencyMs: Date.now() - t0
                    };
                }
            }
            res.json({ success: true, results });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Export full backup
    app.get('/api/backup/export', (req, res) => {
        try {
            const storageData = manager.getStorage().load();
            const settings = manager.getStorage().getSqlite().getAllSettings();
            const usageStats = tracker_1.usageTracker.getStats();
            const recentLogs = tracker_1.usageTracker.getRecentLogs(5000);
            const backup = {
                app: 'switch-google',
                version: '1.3.3',
                exportedAt: new Date().toISOString(),
                storage: storageData,
                settings,
                usageStats,
                logs: recentLogs
            };
            res.setHeader('Content-Disposition', `attachment; filename=switch-google-backup-${new Date().toISOString().slice(0, 10)}.json`);
            res.setHeader('Content-Type', 'application/json');
            res.send(JSON.stringify(backup, null, 2));
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Import full backup
    app.post('/api/backup/import', (req, res) => {
        try {
            const backup = req.body;
            const storagePayload = backup?.storage || backup?.data || backup;
            if (!storagePayload || !storagePayload.profiles) {
                res.status(400).json({ error: 'File sao lưu không hợp lệ hoặc thiếu dữ liệu profiles.' });
                return;
            }
            const storage = manager.getStorage();
            // Tự động tạo snapshot dự phòng trước khi import để bảo toàn dữ liệu cũ
            try {
                storage.createLocalSnapshot('pre-import');
            }
            catch (_) { }
            const mode = (backup.mode === 'clean' || req.query.mode === 'clean') ? 'clean' : 'merge';
            storage.importBackup(JSON.stringify({ data: storagePayload }), mode);
            const current = storage.load();
            // Khôi phục settings (bao gồm external_providers_config, rotation config)
            if (backup.settings && typeof backup.settings === 'object') {
                const sqlite = storage.getSqlite();
                for (const [k, v] of Object.entries(backup.settings)) {
                    if (typeof v === 'string') {
                        sqlite.setSetting(k, v);
                    }
                }
            }
            // Restore logs if any (bỏ qua các bản ghi log đã tồn tại id trong DB)
            if (Array.isArray(backup.logs) && backup.logs.length > 0) {
                for (const log of backup.logs) {
                    try {
                        tracker_1.usageTracker.record(log);
                    }
                    catch (_) { }
                }
            }
            res.json({
                success: true,
                message: `Đã phục hồi thành công ${Object.keys(storagePayload.profiles).length} tài khoản (Tổng: ${Object.keys(current.profiles).length} tài khoản)!`,
                totalProfiles: Object.keys(current.profiles).length
            });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Export Encrypted AES-256-GCM Backup (.enc.json)
    app.post('/api/backup/export-encrypted', (req, res) => {
        try {
            const passphrase = typeof req.body?.passphrase === 'string' ? req.body.passphrase : '';
            const encContent = manager.getStorage().exportEncryptedBackup(passphrase);
            res.setHeader('Content-Disposition', `attachment; filename=switch-google-accounts-${new Date().toISOString().slice(0, 10)}.enc.json`);
            res.setHeader('Content-Type', 'application/json');
            res.send(encContent);
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Import Encrypted AES-256-GCM Backup (.enc.json)
    app.post('/api/backup/import-encrypted', (req, res) => {
        try {
            const { encryptedContent, passphrase } = req.body || {};
            if (!encryptedContent) {
                res.status(400).json({ error: 'Thiếu nội dung file sao lưu mã hóa.' });
                return;
            }
            try {
                manager.getStorage().createLocalSnapshot('pre-encrypted-import');
            }
            catch (_) { }
            const rawStr = typeof encryptedContent === 'string' ? encryptedContent : JSON.stringify(encryptedContent);
            const result = manager.getStorage().importEncryptedBackup(rawStr, passphrase);
            res.json({
                success: true,
                message: `Đã giải mã và khôi phục thành công ${result.restoredProfiles} tài khoản (Tổng: ${result.totalProfiles} tài khoản)!`,
                ...result
            });
        }
        catch (err) {
            res.status(400).json({ error: err.message || 'Giải mã thất bại hoặc sai mật khẩu.' });
        }
    });
    // Local Snapshot Management (Auto & Manual Snapshots in ~/.switch-google/backups/)
    app.get('/api/backup/snapshots', (req, res) => {
        try {
            const snapshots = manager.getStorage().listLocalSnapshots();
            res.json({
                backupDir: manager.getStorage().getBackupDir(),
                snapshots
            });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    app.post('/api/backup/snapshots', (req, res) => {
        try {
            const reason = typeof req.body?.reason === 'string' ? req.body.reason : 'manual';
            const snap = manager.getStorage().createLocalSnapshot(reason);
            res.json({
                success: true,
                message: `Đã tạo bản sao lưu nhanh (${snap.profileCount} tài khoản) tại máy chủ!`,
                snapshot: snap
            });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    app.post('/api/backup/snapshots/restore', (req, res) => {
        try {
            const { filename } = req.body || {};
            if (!filename) {
                res.status(400).json({ error: 'Thiếu tên file snapshot cần khôi phục.' });
                return;
            }
            const resData = manager.getStorage().restoreLocalSnapshot(filename);
            res.json({
                success: true,
                message: `Đã khôi phục ${resData.restoredProfiles} tài khoản từ bản sao lưu ${filename}!`,
                ...resData
            });
        }
        catch (err) {
            res.status(400).json({ error: err.message });
        }
    });
    app.delete('/api/backup/snapshots/:filename', (req, res) => {
        try {
            const ok = manager.getStorage().deleteLocalSnapshot(req.params.filename);
            res.json({ success: ok });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Export SQLite binary database
    app.get('/api/backup/sqlite', (req, res) => {
        try {
            const buffer = manager.getStorage().exportSqliteBuffer();
            res.setHeader('Content-Disposition', `attachment; filename=switch_google_${new Date().toISOString().slice(0, 10)}.sqlite`);
            res.setHeader('Content-Type', 'application/vnd.sqlite3');
            res.send(buffer);
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Import SQLite binary database
    app.post('/api/backup/sqlite', (req, res) => {
        try {
            let buffer = null;
            if (Buffer.isBuffer(req.body) && req.body.length > 0) {
                buffer = req.body;
            }
            else if (req.body && typeof req.body.data === 'string') {
                buffer = Buffer.from(req.body.data, 'base64');
            }
            if (!buffer) {
                res.status(400).json({ error: 'Dữ liệu SQLite không hợp lệ' });
                return;
            }
            manager.getStorage().importSqliteBuffer(buffer);
            res.json({ success: true, message: 'Phục hồi cơ sở dữ liệu SQLite thành công!' });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Switch Ports Status & Management
    app.get('/api/ports', (req, res) => {
        const usageStats = tracker_1.usageTracker.getStats();
        const ports = rotator.getPortStatuses().map(p => ({
            ...p,
            totalTokens: usageStats.tokensByAccount[p.profile] || (p.email ? usageStats.tokensByAccount[p.email] : 0) || 0
        }));
        res.json({
            ports,
            serving: rotator.getCurrentlyServing(),
            strategy: rotator.getStrategy(),
            uplink: {
                totalTokens: usageStats.totalTokens || 0,
                totalPromptTokens: usageStats.totalPromptTokens || 0,
                totalCompletionTokens: usageStats.totalCompletionTokens || 0,
                totalRequests: usageStats.totalRequests || 0,
                clients: 'Hermes / Cursor / Cline'
            }
        });
    });
    app.post('/api/ports/toggle', (req, res) => {
        const { profile, disabled } = req.body;
        if (!profile) {
            res.status(400).json({ error: 'Missing profile' });
            return;
        }
        const isNowDisabled = rotator.toggleProfileDisabled(profile, disabled);
        res.json({ success: true, profile, disabled: isNowDisabled, ports: rotator.getPortStatuses() });
    });
    // Token Usage Stats & Audit Logs
    app.get('/api/usage/stats', (req, res) => {
        res.json(tracker_1.usageTracker.getStats());
    });
    app.get('/api/usage/logs', (req, res) => {
        const limit = Number(req.query.limit) || 100;
        const model = req.query.model ? String(req.query.model) : undefined;
        const account = req.query.account ? String(req.query.account) : undefined;
        res.json({ logs: tracker_1.usageTracker.getRecentLogs(limit, model, account) });
    });
    app.delete('/api/usage/logs', (req, res) => {
        tracker_1.usageTracker.clearLogs();
        res.json({ success: true, message: 'Logs cleared' });
    });
    // Strategy management (round-robin / least-traffic / fallback / fixed)
    app.get('/api/strategy', (req, res) => {
        res.json({
            strategy: rotator.getStrategy(),
            stats: rotator.getStats()
        });
    });
    app.post('/api/strategy', (req, res) => {
        const { strategy } = req.body;
        if (!strategy || !['round-robin', 'least-traffic', 'fallback', 'fixed'].includes(strategy)) {
            res.status(400).json({ error: 'Invalid strategy. Allowed: round-robin, least-traffic, fallback, fixed' });
            return;
        }
        rotator.setStrategy(strategy);
        res.json({ success: true, strategy: rotator.getStrategy() });
    });
    // Rotation configuration (requests per turn, tokens per turn, strategy)
    app.get('/api/rotation/config', (req, res) => {
        res.json(rotator.getRotationConfig());
    });
    app.post('/api/rotation/config', (req, res) => {
        const { requestsPerTurn, tokensPerTurn, strategy, safeGuardEnabled, maxRpmPerAccount, minPacingSeconds, maxConcurrentPerAccount, fixedFallbackPolicy } = req.body;
        rotator.setRotationConfig({
            requestsPerTurn,
            tokensPerTurn,
            strategy,
            safeGuardEnabled,
            maxRpmPerAccount,
            minPacingSeconds,
            maxConcurrentPerAccount,
            fixedFallbackPolicy
        });
        res.json({ success: true, config: rotator.getRotationConfig() });
    });
    // Reset all banned/cooldown accounts in rotator
    app.post('/api/rotator/reset-bans', (req, res) => {
        try {
            const result = rotator.unbanAllAccounts();
            res.json({ success: true, ...result });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Auto-Model Fallback on 429 quota exhaustion settings
    app.get('/api/settings/fallback', (req, res) => {
        res.json({
            enabled: fallbackMgr.isAutoFallbackEnabled(),
            defaults: modelFallback_1.DEFAULT_MODEL_FALLBACKS
        });
    });
    app.post('/api/settings/fallback', (req, res) => {
        const { enabled } = req.body;
        fallbackMgr.setAutoFallbackEnabled(Boolean(enabled));
        res.json({
            success: true,
            enabled: fallbackMgr.isAutoFallbackEnabled()
        });
    });
    // List all available profiles
    app.get('/api/profiles', (req, res) => {
        try {
            const list = manager.listProfiles();
            const stats = rotator.getStats();
            const enriched = list.map((p) => ({
                ...p,
                stats: stats[p.name] || { totalRequests: 0, failedRequests: 0, isCooldown: false, cooldownRemainingSeconds: 0 }
            }));
            res.json({ profiles: enriched, strategy: rotator.getStrategy() });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Subscriptions & Plans Management
    app.post('/api/profiles/:name/subscription', (req, res) => {
        try {
            const { name } = req.params;
            const { planTier, planExpiresAt } = req.body;
            const sqlite = manager.getStorage().getSqlite();
            const prof = sqlite.getProfile(name);
            if (!prof) {
                res.status(404).json({ error: 'Tài khoản không tồn tại' });
                return;
            }
            prof.planTier = planTier;
            prof.planExpiresAt = planExpiresAt;
            sqlite.saveProfile(prof);
            res.json({ success: true, profile: prof });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Cấu hình Device Fingerprint & Proxy IP riêng cho từng tài khoản/port
    app.put('/api/profiles/:name/device', (req, res) => {
        try {
            const { name } = req.params;
            const { osType, arch, changelist, userAgent, screenResolution, proxyUrl, reset } = req.body || {};
            const existing = manager.getRawProfile(name);
            if (reset === true) {
                if (existing?.deviceProfile?.proxyUrl) {
                    (0, openaiAdapter_1.evictProxyAgent)(existing.deviceProfile.proxyUrl);
                }
                const updated = manager.updateDeviceProfile(name, undefined);
                if (!updated) {
                    res.status(404).json({ error: 'Tài khoản không tồn tại' });
                    return;
                }
                res.json({ success: true, profile: updated.name, deviceProfile: updated.deviceProfile || null });
                return;
            }
            const allowedOs = new Set(['darwin', 'linux', 'win32']);
            const allowedArch = new Set(['arm64', 'x64']);
            if (osType !== undefined && osType !== '' && !allowedOs.has(String(osType))) {
                res.status(400).json({ error: 'osType không hợp lệ (chỉ chấp nhận darwin, linux, win32)' });
                return;
            }
            if (arch !== undefined && arch !== '' && !allowedArch.has(String(arch))) {
                res.status(400).json({ error: 'arch không hợp lệ (chỉ chấp nhận arm64, x64)' });
                return;
            }
            let normalizedProxy;
            if (proxyUrl !== undefined && String(proxyUrl).trim() !== '') {
                const parsedProxy = (0, openaiAdapter_1.normalizeProxyUrl)(String(proxyUrl));
                if (parsedProxy.error || !parsedProxy.normalized) {
                    res.status(400).json({ error: parsedProxy.error || 'Định dạng Proxy URL không hợp lệ' });
                    return;
                }
                normalizedProxy = parsedProxy.normalized;
            }
            const payload = {};
            if (osType !== undefined && osType !== '')
                payload.osType = String(osType);
            if (arch !== undefined && arch !== '')
                payload.arch = String(arch);
            if (changelist !== undefined)
                payload.changelist = String(changelist);
            if (userAgent !== undefined)
                payload.userAgent = String(userAgent);
            if (screenResolution !== undefined)
                payload.screenResolution = String(screenResolution);
            if (proxyUrl !== undefined)
                payload.proxyUrl = normalizedProxy || '';
            if (existing?.deviceProfile?.proxyUrl && existing.deviceProfile.proxyUrl !== normalizedProxy) {
                (0, openaiAdapter_1.evictProxyAgent)(existing.deviceProfile.proxyUrl);
            }
            const updated = manager.updateDeviceProfile(name, payload);
            if (!updated) {
                res.status(404).json({ error: 'Tài khoản không tồn tại' });
                return;
            }
            res.json({
                success: true,
                profile: updated.name,
                deviceProfile: updated.deviceProfile || {}
            });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Đã khóa chức năng tự động gán Free Proxy công khai vì gây ban tài khoản Google (blacklist IP + Split-IP)
    app.post('/api/profiles/:name/device/auto-proxy', async (req, res) => {
        try {
            const { name } = req.params;
            const prof = manager.getRawProfile(name);
            if (!prof) {
                res.status(404).json({ error: 'Tài khoản không tồn tại' });
                return;
            }
            res.status(400).json({
                success: false,
                error: 'Tính năng tự động gán Proxy miễn phí công khai đã bị tắt để bảo vệ tài khoản Google khỏi lỗi 403/ban (IP công khai bị blacklist và gây lệch IP). Vui lòng để trống Proxy (dùng IP sạch trực tiếp) hoặc nhập Proxy dân cư riêng uy tín.'
            });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Kiểm tra nhanh kết nối Proxy và IP ra ngoài thực tế của một cổng/Proxy URL
    app.post('/api/profiles/:name/device/test-proxy', async (req, res) => {
        try {
            const { name } = req.params;
            const prof = manager.getRawProfile(name);
            if (!prof) {
                res.status(404).json({ error: 'Tài khoản không tồn tại' });
                return;
            }
            const rawProxyUrl = req.body?.proxyUrl !== undefined ? String(req.body.proxyUrl).trim() : (prof.deviceProfile?.proxyUrl || '').trim();
            let proxyUrl = '';
            if (rawProxyUrl) {
                const parsedProxy = (0, openaiAdapter_1.normalizeProxyUrl)(rawProxyUrl);
                if (parsedProxy.error || !parsedProxy.normalized) {
                    res.status(400).json({ error: parsedProxy.error || 'Proxy URL không hợp lệ' });
                    return;
                }
                proxyUrl = parsedProxy.normalized;
                (0, openaiAdapter_1.evictProxyAgent)(proxyUrl);
            }
            const start = Date.now();
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 12000);
            try {
                const resp = await (0, openaiAdapter_1.fetchWithOptionalProxy)('https://api.ipify.org?format=json', {
                    method: 'GET',
                    signal: controller.signal
                }, proxyUrl || undefined);
                clearTimeout(timer);
                const latencyMs = Date.now() - start;
                if (!resp.ok) {
                    res.status(502).json({ ok: false, latencyMs, error: `Upstream trả mã HTTP ${resp.status}` });
                    return;
                }
                const json = await resp.json();
                res.json({
                    ok: true,
                    viaProxy: Boolean(proxyUrl),
                    normalizedProxyUrl: proxyUrl || null,
                    publicIp: json?.ip || 'unknown',
                    latencyMs
                });
            }
            catch (err) {
                clearTimeout(timer);
                const latencyMs = Date.now() - start;
                const isAbort = err?.name === 'AbortError' || String(err?.message || '').toLowerCase().includes('aborted');
                res.status(502).json({
                    ok: false,
                    viaProxy: Boolean(proxyUrl),
                    latencyMs,
                    error: isAbort
                        ? 'Quá thời gian chờ (12s) — Proxy phản hồi quá chậm hoặc không kết nối được'
                        : (err?.message || err?.cause?.message || 'Không thể kết nối qua Proxy')
                });
            }
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Auto-sync real Google subscription tiers (Google AI Pro / Ultra / Free) via loadCodeAssist
    app.post('/api/subscriptions/sync', async (req, res) => {
        try {
            const profiles = manager.listProfiles();
            const targetProfiles = profiles.filter((p) => p.type === 'oauth' || p.type === 'token');
            const settled = await Promise.allSettled(targetProfiles.map((p) => manager.detectSubscriptionTier(p.name)));
            const results = [];
            for (const item of settled) {
                if (item.status === 'fulfilled' && item.value) {
                    results.push(item.value);
                }
            }
            res.json({
                success: true,
                syncedCount: results.length,
                totalChecked: targetProfiles.length,
                results
            });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Multi-Service Subscriptions CRUD (ChatGPT, Claude, Cursor, Copilot, VPS, Domain, ...)
    app.get('/api/subscriptions', (req, res) => {
        try {
            const sqlite = manager.getStorage().getSqlite();
            res.json({ subscriptions: sqlite.listServiceSubscriptions() });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    app.post('/api/subscriptions', (req, res) => {
        try {
            const { serviceName, accountLabel, planTier, planExpiresAt, priceVnd, manageUrl, notes } = req.body || {};
            if (!serviceName || !accountLabel) {
                res.status(400).json({ error: 'Vui lòng nhập Tên dịch vụ và Tài khoản / Email' });
                return;
            }
            const sqlite = manager.getStorage().getSqlite();
            const now = Date.now();
            const created = sqlite.upsertServiceSubscription({
                id: `sub_${now}_${Math.random().toString(36).slice(2, 7)}`,
                serviceName: String(serviceName).trim(),
                accountLabel: String(accountLabel).trim(),
                planTier: String(planTier || 'Pro').trim(),
                planExpiresAt: planExpiresAt ? String(planExpiresAt).trim() : '',
                priceVnd: priceVnd !== undefined && priceVnd !== '' ? Number(priceVnd) || 0 : undefined,
                manageUrl: manageUrl ? String(manageUrl).trim() : '',
                notes: notes ? String(notes).trim() : '',
                createdAt: now,
                updatedAt: now
            });
            res.json({ success: true, subscription: created });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    app.put('/api/subscriptions/:id', (req, res) => {
        try {
            const { id } = req.params;
            const { serviceName, accountLabel, planTier, planExpiresAt, priceVnd, manageUrl, notes } = req.body || {};
            const sqlite = manager.getStorage().getSqlite();
            const existing = sqlite.listServiceSubscriptions().find((s) => s.id === id);
            if (!existing) {
                res.status(404).json({ error: 'Không tìm thấy gói dịch vụ' });
                return;
            }
            const updated = sqlite.upsertServiceSubscription({
                ...existing,
                serviceName: serviceName !== undefined ? String(serviceName).trim() : existing.serviceName,
                accountLabel: accountLabel !== undefined ? String(accountLabel).trim() : existing.accountLabel,
                planTier: planTier !== undefined ? String(planTier).trim() : existing.planTier,
                planExpiresAt: planExpiresAt !== undefined ? String(planExpiresAt).trim() : existing.planExpiresAt,
                priceVnd: priceVnd !== undefined ? (priceVnd === '' ? undefined : Number(priceVnd) || 0) : existing.priceVnd,
                manageUrl: manageUrl !== undefined ? String(manageUrl).trim() : existing.manageUrl,
                notes: notes !== undefined ? String(notes).trim() : existing.notes,
                updatedAt: Date.now()
            });
            res.json({ success: true, subscription: updated });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    app.delete('/api/subscriptions/:id', (req, res) => {
        try {
            const { id } = req.params;
            const sqlite = manager.getStorage().getSqlite();
            const deleted = sqlite.deleteServiceSubscription(id);
            if (!deleted) {
                res.status(404).json({ error: 'Không tìm thấy gói dịch vụ để xóa' });
                return;
            }
            res.json({ success: true });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Virtual API Keys Management (kèm phân quyền Token Broker cho từng Client Key)
    app.get('/api/keys', (req, res) => {
        const sqlite = manager.getStorage().getSqlite();
        const keys = manager.getApiKeys().map((k) => ({
            ...k,
            allowTokenBroker: hubSecurity_1.hubSecurity.getKeyScope(sqlite, k.id).allowTokenBroker
        }));
        res.json({ keys });
    });
    app.post('/api/keys', (req, res) => {
        const { name, allowTokenBroker } = req.body;
        if (!name || typeof name !== 'string') {
            res.status(400).json({ error: 'Missing or invalid "name" for API Key' });
            return;
        }
        const newKey = manager.createApiKey(name);
        const sqlite = manager.getStorage().getSqlite();
        const scope = hubSecurity_1.hubSecurity.setKeyScope(sqlite, newKey.id, {
            allowTokenBroker: Boolean(allowTokenBroker)
        });
        res.json({ ...newKey, allowTokenBroker: scope.allowTokenBroker });
    });
    app.put('/api/keys/:id/scope', (req, res) => {
        const { id } = req.params;
        const exists = manager.getApiKeys().some((k) => k.id === id);
        if (!exists) {
            res.status(404).json({ error: 'API Key not found' });
            return;
        }
        const sqlite = manager.getStorage().getSqlite();
        const scope = hubSecurity_1.hubSecurity.setKeyScope(sqlite, id, {
            allowTokenBroker: Boolean(req.body?.allowTokenBroker)
        });
        res.json({ success: true, id, allowTokenBroker: scope.allowTokenBroker });
    });
    app.delete('/api/keys/:id', (req, res) => {
        const success = manager.deleteApiKey(req.params.id);
        if (!success) {
            res.status(404).json({ error: 'API Key not found' });
            return;
        }
        const sqlite = manager.getStorage().getSqlite();
        hubSecurity_1.hubSecurity.deleteKeyScope(sqlite, req.params.id);
        res.json({ success: true, message: 'API Key deleted' });
    });
    // Model Combos Management (kèm chuẩn đoán trạng thái an toàn cho từng model)
    app.get('/api/combos', (req, res) => {
        const sqlite = manager.getStorage().getSqlite();
        const profiles = manager.listProfiles();
        const hasOfficialApiKey = profiles.some((p) => p.type === 'api_key');
        const hasAgyCli = Boolean((0, agyCliProvider_1.resolveAgyBinaryPath)());
        const agyAcpAccountsCount = profiles.filter((p) => p.type === 'agy_acp').length;
        const allExternalProviders = externalProviders_1.ExternalProviderManager.getProviders(sqlite);
        const combos = manager.getCombos().map((c) => {
            const modelDiagnostics = (c.models || []).map((m) => diagnoseComboModel(m, {
                sqlite,
                hasOfficialApiKey,
                hasAgyCli,
                agyAcpAccountsCount,
                allExternalProviders
            }));
            return {
                ...c,
                modelDiagnostics
            };
        });
        res.json({ combos, hasOfficialApiKey, hasAgyCli, agyAcpAccountsCount });
    });
    // Seed / Reset Standard Presets (bao gồm cả preset Safe Official Combo không rò rỉ CloudCode)
    app.post('/api/combos/presets/seed', (req, res) => {
        const sqlite = manager.getStorage().getSqlite();
        const extModels = externalProviders_1.ExternalProviderManager.getAllExternalModels(sqlite);
        const safeModels = extModels.length > 0
            ? extModels.slice(0, 6).map((m) => m.qualifiedId)
            : ['google_ai_studio::gemini-2.5-pro', 'google_ai_studio::gemini-2.5-flash'];
        const defaultPresets = [
            {
                name: 'Safe Official Agent',
                strategy: 'smart-routing',
                models: safeModels,
                strictOfficialOnly: false,
                stickyPinning: true
            },
            {
                name: 'Smart Coder',
                strategy: 'smart-routing',
                models: ['gemini-4-neon-high', 'gemini-4-hydrogen-high', 'gemini-3-flash', 'claude-sonnet-5-5-high'],
                strictOfficialOnly: false,
                stickyPinning: true
            },
            {
                name: 'Pro Fast',
                strategy: 'fallback',
                models: ['gemini-3-flash', 'gemini-3.5-flash-lite', 'gemini-2.5-flash'],
                strictOfficialOnly: false,
                stickyPinning: true
            }
        ];
        const results = defaultPresets.map((p) => {
            return manager.createCombo(p.name, p.strategy, p.models, {
                strictOfficialOnly: p.strictOfficialOnly,
                stickyPinning: p.stickyPinning
            });
        });
        res.json({ success: true, message: 'Đã tạo/cập nhật bộ Presets chuẩn (có Safe Official Agent)', presets: results });
    });
    // Reload Daemon Process
    app.post('/api/system/reload', (req, res) => {
        res.json({ success: true, message: 'Daemon is restarting...' });
        setTimeout(() => {
            try {
                agyAcpPool_1.agyAcpPool.shutdownAll();
            }
            catch (_) { }
            let restarted = false;
            const triggerRestart = () => {
                if (restarted)
                    return;
                restarted = true;
                daemon.performSelfRestart(port);
            };
            if (serverInstance) {
                serverInstance.close(triggerRestart);
                if (typeof serverInstance.closeAllConnections === 'function') {
                    serverInstance.closeAllConnections();
                }
                setTimeout(triggerRestart, 1200).unref();
            }
            else {
                triggerRestart();
            }
        }, 300);
    });
    // External Multi-Providers Endpoints (Dịch Vụ AI Mở Rộng)
    // Trạng thái Antigravity ACP/CLI chính chủ (`agy acp --stdio`) theo kiến trúc Provider Harness giống T3 Code
    app.get('/api/providers/agy/status', async (req, res) => {
        try {
            const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
            const status = await (0, agyCliProvider_1.checkAgyCliStatus)({ forceRefresh });
            const descriptors = manager.listAgyAcpDescriptors();
            const runtimeMap = new Map(agyAcpPool_1.agyAcpPool.getRuntimeSummary().map((r) => [r.accountKey, r]));
            let defaultUsage = null;
            if (status.installed && status.authenticated) {
                defaultUsage = await agyAcpPool_1.agyAcpPool.fetchAccountUsage({ key: 'agy:default', email: 'Antigravity ACP (System Default)', isDefaultSystem: true }, { forceRefresh });
            }
            const accounts = await Promise.all(descriptors.map(async (desc) => {
                const prof = manager.getRawProfile(desc.key);
                const rt = runtimeMap.get(desc.key);
                const usage = status.installed
                    ? await agyAcpPool_1.agyAcpPool.fetchAccountUsage(desc, { forceRefresh })
                    : null;
                return {
                    name: desc.key,
                    email: desc.email,
                    isDefaultSystem: Boolean(desc.isDefaultSystem),
                    planTier: prof?.planTier || rt?.tier?.name || 'Antigravity ACP',
                    running: rt?.running || false,
                    busy: rt?.busy || false,
                    cooldownRemainingSeconds: rt?.cooldownRemainingSeconds || agyAcpPool_1.agyAcpPool.getCooldownRemainingSeconds(desc.key),
                    loginStatus: agyAcpPool_1.agyAcpPool.getLoginSessionStatus(desc.key),
                    usage
                };
            }));
            res.json({
                ...status,
                transport: 'acp',
                defaultUsage,
                accounts
            });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Tạo tài khoản Antigravity ACP mới (cô lập thư mục riêng theo kiểu T3 Code hoặc gắn bản mặc định trên máy)
    app.post('/api/providers/agy/accounts', async (req, res) => {
        try {
            const name = String(req.body?.name || '').trim();
            const email = String(req.body?.email || '').trim();
            const isDefaultSystem = Boolean(req.body?.isDefaultSystem);
            const startLogin = req.body?.startLogin !== false;
            if (!name) {
                res.status(400).json({ error: 'Vui lòng nhập tên gợi nhớ cho tài khoản Antigravity ACP.' });
                return;
            }
            const profile = manager.addAgyAcpProfile(name, email, { isDefaultSystem });
            const descriptor = manager.listAgyAcpDescriptors().find((d) => d.key === profile.name);
            let loginSession = null;
            let probe = null;
            if (descriptor) {
                if (isDefaultSystem) {
                    probe = await agyAcpPool_1.agyAcpPool.probeAccount(descriptor);
                    if (probe.tier?.name) {
                        manager.updatePlanInfo(profile.name, probe.tier.name);
                    }
                }
                else if (startLogin) {
                    loginSession = agyAcpPool_1.agyAcpPool.startInteractiveLogin(descriptor);
                }
            }
            res.json({
                success: true,
                profile,
                loginSession,
                probe
            });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Kích hoạt đăng nhập lại qua `agy acp --login` cho một tài khoản ACP
    app.post('/api/providers/agy/accounts/:name/login', (req, res) => {
        try {
            const { name } = req.params;
            const descriptor = manager.listAgyAcpDescriptors().find((d) => d.key === name);
            if (!descriptor) {
                res.status(404).json({ error: `Tài khoản ACP '${name}' không tồn tại.` });
                return;
            }
            const loginSession = agyAcpPool_1.agyAcpPool.startInteractiveLogin(descriptor);
            res.json({ success: true, loginSession });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Kiểm tra trạng thái phiên đăng nhập tương tác `agy acp --login`
    app.get('/api/providers/agy/accounts/:name/login-status', (req, res) => {
        try {
            const { name } = req.params;
            const loginSession = agyAcpPool_1.agyAcpPool.getLoginSessionStatus(name);
            res.json({ success: true, loginSession });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Lấy hạn mức thực tế (`agy usage --json`) và thăm dò ACP cho 1 tài khoản cụ thể
    app.get('/api/providers/agy/accounts/:name/usage', async (req, res) => {
        try {
            const { name } = req.params;
            const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
            const doProbe = req.query.probe === '1' || req.query.probe === 'true';
            const descriptor = name === 'default' || name === 'agy:default'
                ? { key: 'agy:default', email: 'Antigravity ACP (System Default)', isDefaultSystem: true }
                : manager.listAgyAcpDescriptors().find((d) => d.key === name);
            if (!descriptor) {
                res.status(404).json({ error: `Tài khoản ACP '${name}' không tồn tại.` });
                return;
            }
            const usage = await agyAcpPool_1.agyAcpPool.fetchAccountUsage(descriptor, { forceRefresh });
            let probe = null;
            if (doProbe) {
                probe = await agyAcpPool_1.agyAcpPool.probeAccount(descriptor);
                if (probe.tier?.name && !descriptor.isDefaultSystem) {
                    manager.updatePlanInfo(descriptor.key, probe.tier.name);
                }
            }
            res.json({ success: true, usage, probe });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Xóa tài khoản Antigravity ACP và đóng tiến trình con sạch sẽ
    app.delete('/api/providers/agy/accounts/:name', (req, res) => {
        try {
            const { name } = req.params;
            rotator.removeAccount(name);
            const deleted = manager.deleteProfile(name);
            if (!deleted) {
                res.status(404).json({ error: `Tài khoản ACP '${name}' không tồn tại.` });
                return;
            }
            res.json({ success: true, message: `Đã đóng tiến trình và xóa tài khoản ACP '${name}'.` });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    app.get('/api/providers', (req, res) => {
        const sqlite = manager.getStorage().getSqlite();
        res.json({ providers: externalProviders_1.ExternalProviderManager.getMaskedProviders(sqlite) });
    });
    // Dynamic Available Models (Antigravity ACP + Google Official API Key + External Providers + Google CloudCode Legacy)
    app.get('/api/models/available', (req, res) => {
        const sqlite = manager.getStorage().getSqlite();
        const externalModels = externalProviders_1.ExternalProviderManager.getAllExternalModels(sqlite);
        const profiles = manager.listProfiles();
        const hasOfficialApiKey = profiles.some((p) => p.type === 'api_key');
        const hasAgyCli = Boolean((0, agyCliProvider_1.resolveAgyBinaryPath)());
        const hasAgyAcpAccounts = profiles.some((p) => p.type === 'agy_acp');
        const deepseekWebAccounts = countAliveDeepSeekWebAccounts(manager.listDeepSeekWebProfilesForProbe());
        res.json({
            hasOfficialApiKey,
            hasAgyCli,
            hasAgyAcpAccounts,
            deepseekWebAccounts,
            // Chỉ expose model DeepSeek Web khi có ít nhất 1 tài khoản còn sống (dựa trên probe cache, không gọi mạng)
            deepseekWeb: deepseekWebAccounts > 0 ? [...deepseekWebClient_1.DEEPSEEK_WEB_MODELS] : [],
            agy: hasAgyCli ? agyCliProvider_1.DEFAULT_AGY_MODELS.map((m) => `agy::${m}`) : [],
            officialGoogle: [
                'google_official::gemini-2.5-pro',
                'google_official::gemini-2.5-flash',
                'google_official::gemini-2.5-flash-lite'
            ],
            google: [
                'gemini-2.5-pro',
                'gemini-2.5-flash',
                'gemini-2.5-flash-lite',
                'gemini-4-neon-high',
                'gemini-4-neon-medium',
                'gemini-4-hydrogen-high',
                'gemini-4-carbon-high',
                'gemini-3-flash',
                'gemini-3.5-flash-lite',
                'claude-sonnet-5-5-high',
                'claude-3-7-sonnet',
                'claude-3-7-sonnet-thinking',
                'claude-3-5-sonnet'
            ],
            external: externalModels
        });
    });
    // Remote & Multi-Device Tunnel Endpoints (Tailscale & Cloudflare)
    tunnelManager_1.TunnelManager.registerExitHandler();
    app.get('/api/network/status', (req, res) => {
        try {
            const status = tunnelManager_1.TunnelManager.getNetworkStatus(port);
            res.json(status);
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Local Proxy Detector API
    app.get('/api/network/proxies', async (req, res) => {
        try {
            const { ProxyDetector } = await Promise.resolve().then(() => __importStar(require('../services/proxyDetector')));
            const proxies = await ProxyDetector.scanLocalProxies();
            const tested = await Promise.all(proxies.map(async (p) => {
                const test = await ProxyDetector.testProxyLatency(p);
                return { ...p, ...test };
            }));
            res.json({ success: true, proxies: tested });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Quota Status API
    app.get('/api/quota/status', async (req, res) => {
        try {
            const { quotaTracker } = await Promise.resolve().then(() => __importStar(require('../services/quotaTracker')));
            const profiles = manager.listProfiles();
            const quotaList = profiles.map((p) => {
                const q = quotaTracker.getQuota(p.name);
                return {
                    profile: p.name,
                    email: p.email,
                    healthScore: quotaTracker.getHealthScore(p.name),
                    remainingFraction: q ? q.remainingFraction : 1.0,
                    isThrottled: q ? q.isThrottled : false,
                    resetTimeMs: q ? q.resetTimeMs : 0
                };
            });
            res.json({ success: true, quotas: quotaList });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    app.post('/api/network/cloudflare/toggle', async (req, res) => {
        try {
            const { enabled } = req.body;
            if (enabled) {
                const url = await tunnelManager_1.TunnelManager.startCloudflareTunnel(port);
                res.json({ success: true, running: true, url });
            }
            else {
                tunnelManager_1.TunnelManager.stopCloudflareTunnel();
                res.json({ success: true, running: false, url: null });
            }
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Test live connection to an External Provider
    app.post('/api/providers/test', async (req, res) => {
        try {
            const sqlite = manager.getStorage().getSqlite();
            let { id, baseUrl, apiKey, model } = req.body;
            if (id && (!apiKey || apiKey.includes('••••'))) {
                const stored = externalProviders_1.ExternalProviderManager.getProviders(sqlite).find((p) => p.id === id);
                if (stored) {
                    apiKey = stored.apiKey || apiKey;
                    baseUrl = baseUrl || stored.baseUrl;
                    if (!model && stored.models && stored.models.length > 0) {
                        model = stored.models[0];
                    }
                }
            }
            if (!baseUrl) {
                res.status(400).json({ success: false, error: 'Thiếu baseUrl của nhà cung cấp' });
                return;
            }
            const cleanBase = baseUrl.replace(/\/+$/, '');
            const testModel = model || 'default';
            const startTime = Date.now();
            // 1. Fetch available models count if endpoint supports /models
            let modelsCount = 0;
            let modelListSample = [];
            try {
                const headers = { 'Accept': 'application/json' };
                if (apiKey && apiKey.trim())
                    headers['Authorization'] = `Bearer ${apiKey.trim()}`;
                const modelsRes = await fetch(`${cleanBase}/models`, {
                    method: 'GET',
                    headers,
                    signal: AbortSignal.timeout(6000)
                });
                if (modelsRes.ok) {
                    const mData = await modelsRes.json();
                    const items = Array.isArray(mData?.data) ? mData.data : (Array.isArray(mData) ? mData : []);
                    modelsCount = items.length;
                    modelListSample = items.slice(0, 15).map((it) => typeof it === 'string' ? it : it.id).filter(Boolean);
                }
            }
            catch (_) { }
            // 2. Test generation (ping)
            const chatHeaders = {
                'Content-Type': 'application/json',
                'Accept': 'application/json'
            };
            if (apiKey && apiKey.trim())
                chatHeaders['Authorization'] = `Bearer ${apiKey.trim()}`;
            const chatRes = await fetch(`${cleanBase}/chat/completions`, {
                method: 'POST',
                headers: chatHeaders,
                body: JSON.stringify({
                    model: testModel,
                    messages: [{ role: 'user', content: 'ping' }],
                    max_tokens: 1
                }),
                signal: AbortSignal.timeout(10000)
            });
            const latencyMs = Date.now() - startTime;
            if (!chatRes.ok) {
                const errText = await chatRes.text();
                let errMsg = `HTTP ${chatRes.status}`;
                try {
                    const parsed = JSON.parse(errText);
                    errMsg = parsed.error?.message || parsed.message || errMsg;
                }
                catch (_) {
                    if (errText)
                        errMsg = `${errMsg}: ${errText.slice(0, 200)}`;
                }
                res.status(chatRes.status).json({
                    success: false,
                    statusCode: chatRes.status,
                    latencyMs,
                    modelsCount,
                    modelListSample,
                    error: errMsg
                });
                return;
            }
            res.json({
                success: true,
                statusCode: 200,
                latencyMs,
                modelsCount,
                modelListSample,
                message: `Kết nối ổn định! Độ trễ ${latencyMs}ms (${modelsCount > 0 ? `${modelsCount} models` : 'Model sẵn sàng'})`
            });
        }
        catch (err) {
            res.status(500).json({
                success: false,
                error: err.name === 'TimeoutError' ? 'Hết thời gian chờ phản hồi (Timeout > 10s)' : (err.message || 'Lỗi kết nối')
            });
        }
    });
    app.post('/api/providers/:id', (req, res) => {
        const sqlite = manager.getStorage().getSqlite();
        const updated = externalProviders_1.ExternalProviderManager.updateProvider(sqlite, req.params.id, req.body);
        res.json({ success: true, providers: updated });
    });
    app.delete('/api/providers/:id', (req, res) => {
        const sqlite = manager.getStorage().getSqlite();
        const updated = externalProviders_1.ExternalProviderManager.deleteProvider(sqlite, req.params.id);
        res.json({ success: true, providers: updated });
    });
    app.post('/api/combos', (req, res) => {
        const { name, strategy = 'fallback', models = [], strictOfficialOnly = true, stickyPinning = true } = req.body;
        if (!name || typeof name !== 'string') {
            res.status(400).json({ error: 'Missing or invalid "name" for Model Combo' });
            return;
        }
        if (!Array.isArray(models) || models.length === 0) {
            res.status(400).json({ error: 'At least one model must be specified in "models"' });
            return;
        }
        const combo = manager.createCombo(name, strategy, models, {
            strictOfficialOnly: Boolean(strictOfficialOnly),
            stickyPinning: stickyPinning !== false
        });
        (0, openaiAdapter_1.clearRoutingCachesForTesting)();
        res.json(combo);
    });
    // Update combo details
    app.put('/api/combos/:id', (req, res) => {
        const { name, strategy, models, strictOfficialOnly, stickyPinning } = req.body;
        const updated = manager.updateCombo(req.params.id, {
            name,
            strategy,
            models,
            strictOfficialOnly: strictOfficialOnly !== undefined ? Boolean(strictOfficialOnly) : undefined,
            stickyPinning: stickyPinning !== undefined ? Boolean(stickyPinning) : undefined
        });
        if (!updated) {
            res.status(404).json({ error: 'Model Combo not found' });
            return;
        }
        // Xóa StickyPinning cache khi combo models thay đổi để không còn ghim model cũ
        if (models) {
            (0, openaiAdapter_1.clearRoutingCachesForTesting)();
        }
        res.json(updated);
    });
    // Add a model to combo
    app.post('/api/combos/:id/models', (req, res) => {
        const { model } = req.body;
        if (!model || typeof model !== 'string') {
            res.status(400).json({ error: 'Missing or invalid "model"' });
            return;
        }
        const updated = manager.addModelToCombo(req.params.id, model.trim());
        if (!updated) {
            res.status(404).json({ error: 'Model Combo not found' });
            return;
        }
        (0, openaiAdapter_1.clearRoutingCachesForTesting)();
        res.json(updated);
    });
    // Get current active system combo
    app.get('/api/combos/active', (req, res) => {
        res.json({ activeCombo: manager.getActiveSystemCombo() });
    });
    // Select active model inside a combo
    app.post('/api/combos/:id/select-model', (req, res) => {
        const { model } = req.body;
        if (!model || typeof model !== 'string') {
            res.status(400).json({ error: 'Missing or invalid "model"' });
            return;
        }
        const updated = manager.setActiveModelInCombo(req.params.id, model.trim());
        if (!updated) {
            res.status(404).json({ error: 'Model Combo not found' });
            return;
        }
        res.json(updated);
    });
    // Activate / Deactivate a combo for the whole system
    app.post('/api/combos/:id/activate', (req, res) => {
        const active = req.body?.active !== undefined ? Boolean(req.body.active) : true;
        const updated = manager.setSystemActiveCombo(req.params.id, active);
        if (!updated) {
            res.status(404).json({ error: 'Model Combo not found' });
            return;
        }
        res.json(updated);
    });
    // Delete a model from combo
    app.delete('/api/combos/:id/models/:model', (req, res) => {
        const { id, model } = req.params;
        const updated = manager.removeModelFromCombo(id, decodeURIComponent(model));
        if (!updated) {
            res.status(404).json({ error: 'Model Combo not found' });
            return;
        }
        (0, openaiAdapter_1.clearRoutingCachesForTesting)();
        res.json(updated);
    });
    app.delete('/api/combos/:id', (req, res) => {
        const success = manager.deleteCombo(req.params.id);
        if (!success) {
            res.status(404).json({ error: 'Model Combo not found' });
            return;
        }
        (0, openaiAdapter_1.clearRoutingCachesForTesting)();
        res.json({ success: true, message: 'Model Combo deleted' });
    });
    // Smart Routing Traces & Simulator API
    app.get('/api/smart-routing/traces', (req, res) => {
        const limit = Number(req.query.limit) || 50;
        res.json({ traces: smartRouter_1.SmartRouter.getTraces(limit) });
    });
    app.delete('/api/smart-routing/traces', (req, res) => {
        smartRouter_1.SmartRouter.clearTraces();
        res.json({ success: true, message: 'Đã xóa toàn bộ lịch sử Smart-Routing' });
    });
    app.post('/api/smart-routing/simulate', (req, res) => {
        try {
            const { text, tools, comboId } = req.body;
            const fakeMessages = [{ role: 'user', content: text || '' }];
            const analysis = smartRouter_1.SmartRouter.calculateComplexity(fakeMessages, tools);
            const sqlite = manager.getStorage().getSqlite();
            const externalModels = externalProviders_1.ExternalProviderManager.getAllExternalModels(sqlite).map((m) => m.id);
            let prioritizedModels = [];
            let comboName = 'Mặc định (Tất cả models + Dịch vụ mở rộng)';
            let availableModels = Array.from(new Set([
                'gemini-4-neon-high',
                'gemini-4-hydrogen-high',
                'gemini-3-flash',
                'gemini-3.5-flash-lite',
                'gemini-2.5-flash',
                'claude-sonnet-5-5-high',
                ...externalModels
            ]));
            if (comboId) {
                const combo = manager.getCombos().find((c) => c.id === comboId);
                if (combo && combo.models.length > 0) {
                    comboName = combo.name;
                    availableModels = combo.models;
                }
            }
            prioritizedModels = smartRouter_1.SmartRouter.prioritizeModels(availableModels, analysis.isComplex);
            res.json({
                success: true,
                comboName,
                isComplex: analysis.isComplex,
                score: analysis.score,
                reason: analysis.reason,
                prioritizedModels,
                recommendedModel: prioritizedModels[0] || null
            });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Mount OpenAI-compatible Gateway (/v1/chat/completions, /v1/models) with account rotation & auto-failover
    app.use('/v1', (0, openaiAdapter_1.createOpenAiRouter)(manager, rotator, port));
    // Add profile via API Key (Google AI Studio Gemini Key) — tự động gán Device Fingerprint & Free Proxy riêng
    app.post('/api/profiles/apikey', async (req, res) => {
        try {
            const { profile, apiKey, email } = req.body;
            if (!profile || !apiKey) {
                res.status(400).json({ error: 'Missing "profile" or "apiKey" in request body' });
                return;
            }
            const saved = manager.addApiKeyProfile(profile.trim(), apiKey.trim(), email?.trim());
            const enriched = await manager.ensureAutoDeviceAndFreeProxy(saved.name);
            res.json(enriched || saved);
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Add profile via direct Access/Refresh Token — tự động gán Device Fingerprint & Free Proxy riêng
    app.post('/api/profiles/token', async (req, res) => {
        try {
            const { profile, email, accessToken, refreshToken, expiryDate } = req.body;
            if (!profile || !accessToken) {
                res.status(400).json({ error: 'Missing "profile" or "accessToken" in request body' });
                return;
            }
            const saved = manager.addDirectTokenProfile(profile.trim(), email || 'manual-token@google.com', accessToken.trim(), refreshToken, expiryDate);
            const enriched = await manager.ensureAutoDeviceAndFreeProxy(saved.name);
            res.json(enriched || saved);
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Add profile via Gemini Web Session Cookies — tự động gán Device Fingerprint & Free Proxy riêng
    app.post('/api/profiles/cookie', async (req, res) => {
        try {
            const { profile, email, cookies } = req.body;
            if (!profile || !cookies) {
                res.status(400).json({ error: 'Missing "profile" or "cookies" in request body' });
                return;
            }
            const saved = manager.addWebSessionProfile(profile.trim(), cookies.trim(), email?.trim());
            const enriched = await manager.ensureAutoDeviceAndFreeProxy(saved.name);
            res.json(enriched || saved);
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Trạng thái phiên bắt Cookie Web Mode đang chạy (cho UI kiểm tra realtime)
    app.get('/api/login/web/status', (_req, res) => {
        res.json((0, webAuthAutomator_1.getActiveWebCaptureStatus)());
    });
    // Hủy / dọn dẹp phiên bắt Cookie Web Mode bị kẹt
    app.post('/api/login/web/cancel', (_req, res) => {
        const cancelled = (0, webAuthAutomator_1.cancelActiveWebCapture)('Người dùng chủ động hủy phiên đăng nhập cũ.');
        res.json({
            success: true,
            cancelled,
            message: cancelled ? 'Đã hủy và dọn dẹp phiên đăng nhập cũ thành công.' : 'Không có phiên đăng nhập nào đang chạy.'
        });
    });
    /* ================= DeepSeek Web — đăng nhập tài khoản web (không API key) ================= */
    /** Danh sách tài khoản DeepSeek Web + trạng thái sống (theo probe cache, không gọi mạng). */
    function collectDeepSeekWebAccounts() {
        const probeList = manager.listDeepSeekWebProfilesForProbe();
        const aliveMap = new Map();
        for (const acc of probeList) {
            const cached = (0, deepseekWebClient_1.getCachedDeepSeekProbe)((0, deepseekWebClient_1.deepSeekProbeCacheKey)(acc.name, acc.userToken));
            // Chưa probe -> optimistic; lỗi mạng tạm thời -> vẫn coi là sống; chỉ auth/waf mới là chết
            const alive = !cached ? true : cached.alive || cached.reason === 'error';
            aliveMap.set(acc.name, alive);
        }
        return manager.listDeepSeekWebDescriptors().map((acc) => ({
            ...acc,
            alive: aliveMap.get(acc.name) ?? false
        }));
    }
    app.get('/api/providers/deepseek-web/accounts', (_req, res) => {
        res.json({ accounts: collectDeepSeekWebAccounts(), models: [...deepseekWebClient_1.DEEPSEEK_WEB_MODELS] });
    });
    app.get('/api/providers/deepseek-web/status', (_req, res) => {
        const accounts = collectDeepSeekWebAccounts();
        const aliveCount = accounts.filter((a) => a.alive).length;
        res.json({
            provider: 'deepseek_web',
            models: [...deepseekWebClient_1.DEEPSEEK_WEB_MODELS],
            activeCapture: (0, webAuthAutomator_1.getActiveWebCaptureStatus)(),
            accounts,
            aliveCount,
            ready: aliveCount > 0
        });
    });
    // Mở Chrome cô lập để user tự đăng nhập chat.deepseek.com, rồi bắt cookie + userToken.
    // BẢO MẬT: tuyệt đối không nhận/không trả mật khẩu.
    app.post('/api/providers/deepseek-web/login', async (req, res) => {
        const forceRestart = !!req.body?.forceRestart;
        const active = (0, webAuthAutomator_1.getActiveWebCaptureStatus)();
        if (active.active && !forceRestart) {
            return res.status(409).json({
                error: 'Đang có một tiến trình đăng nhập Web Mode khác đang mở. Vui lòng hoàn tất hoặc bấm "Hủy & Mở Lại".',
                activeSession: active
            });
        }
        if (req.body && (typeof req.body.password !== 'undefined' || typeof req.body.token !== 'undefined')) {
            return res.status(400).json({
                error: 'Endpoint này không nhận mật khẩu/token: hãy đăng nhập trực tiếp trong cửa sổ Chrome vừa mở.'
            });
        }
        const requestedName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
        try {
            const captured = await (0, webAuthAutomator_1.autoCaptureDeepSeekWebSession)(180000, requestedName || undefined, { forceRestart });
            const userToken = String(captured.userToken || '').trim();
            if (!userToken) {
                return res.status(400).json({ error: 'Không đọc được userToken DeepSeek Web. Hãy chắc chắn bạn đã đăng nhập xong.' });
            }
            // Xác thực phiên thật trước khi lưu — tránh lưu token chết vào profile
            const accountName = requestedName || `deepseek-web-${Date.now().toString(36)}`;
            const cacheKey = (0, deepseekWebClient_1.deepSeekProbeCacheKey)(accountName, userToken);
            const probe = await (0, deepseekWebClient_1.probeDeepSeekWebSession)({ userToken, cookies: captured.cookies }, { cacheKey, timeoutMs: 25000 });
            if (!probe.alive) {
                return res.status(400).json({
                    error: `Không xác thực được phiên DeepSeek Web (${probe.reason}). Hãy đăng nhập lại rồi thử lại.`,
                    probe
                });
            }
            const saved = manager.addDeepSeekWebSessionProfile(accountName, {
                userToken,
                cookies: captured.cookies,
                email: captured.email
            });
            res.json({
                success: true,
                account: { name: saved.name, email: saved.email, planTier: saved.planTier, hasUserToken: true },
                probe,
                models: [...deepseekWebClient_1.DEEPSEEK_WEB_MODELS]
            });
        }
        catch (err) {
            // Hết thời gian chờ / người dùng hủy là tình huống phía người dùng, KHÔNG phải lỗi máy chủ.
            // Trả 408/409 để UI báo đúng và client không coi là lỗi 5xx rồi tự retry.
            const mapped = (0, deepseekLoginErrors_1.mapDeepSeekWebLoginError)(err?.message);
            res.status(mapped.status).json(mapped.body);
        }
    });
    app.post('/api/providers/deepseek-web/cancel', (_req, res) => {
        const cancelled = (0, webAuthAutomator_1.cancelActiveWebCapture)('Người dùng chủ động hủy phiên đăng nhập DeepSeek Web.');
        res.json({
            success: true,
            cancelled,
            message: cancelled ? 'Đã hủy phiên đăng nhập DeepSeek Web.' : 'Không có phiên đăng nhập nào đang chạy.'
        });
    });
    // Probe (gọi mạng) để kiểm tra tài khoản còn sống hay cần đăng nhập lại
    app.post('/api/providers/deepseek-web/test', async (req, res) => {
        const targetName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
        try {
            const all = manager.listDeepSeekWebProfilesForProbe();
            const targets = targetName ? all.filter((a) => a.name === targetName) : all;
            if (targets.length === 0) {
                return res.status(404).json({ error: targetName ? `Không có tài khoản DeepSeek Web [${targetName}].` : 'Chưa có tài khoản DeepSeek Web nào.' });
            }
            const results = [];
            for (const acc of targets) {
                const cacheKey = (0, deepseekWebClient_1.deepSeekProbeCacheKey)(acc.name, acc.userToken);
                const outcome = await (0, deepseekWebClient_1.probeDeepSeekWebSession)({ userToken: acc.userToken, cookies: acc.cookies }, { cacheKey, timeoutMs: 25000 });
                results.push({ name: acc.name, alive: outcome.alive, reason: outcome.reason, error: outcome.error || '' });
            }
            res.json({ success: true, results, aliveCount: results.filter((r) => r.alive).length });
        }
        catch (err) {
            res.status(500).json({ error: err?.message || 'Lỗi kiểm tra tài khoản DeepSeek Web.' });
        }
    });
    app.delete('/api/providers/deepseek-web/accounts/:name', (req, res) => {
        const name = decodeURIComponent(req.params.name || '');
        const raw = manager.listDeepSeekWebProfilesForProbe().find((a) => a.name === name);
        if (raw) {
            (0, deepseekWebClient_1.clearDeepSeekProbeCache)((0, deepseekWebClient_1.deepSeekProbeCacheKey)(raw.name, raw.userToken));
        }
        const removed = manager.deleteProfile(name);
        if (!removed) {
            return res.status(404).json({ error: `Không tìm thấy tài khoản [${name}].` });
        }
        res.json({ success: true, message: `Đã xoá tài khoản DeepSeek Web [${name}].` });
    });
    // Tự động mở Google Login và bắt Cookie Gemini Web Mode (1-Click OAuth Web Mode)
    app.post('/api/login/web', async (req, res) => {
        const active = (0, webAuthAutomator_1.getActiveWebCaptureStatus)();
        const forceRestart = !!req.body?.forceRestart;
        if (active.active && !forceRestart) {
            return res.status(409).json({
                error: 'Đang có một tiến trình đăng nhập Web Mode khác đang mở. Vui lòng hoàn tất hoặc bấm "Hủy & Mở Lại".',
                activeSession: active
            });
        }
        try {
            const { profile } = req.body || {};
            const captured = await (0, webAuthAutomator_1.autoCaptureGeminiWebSession)(180000, undefined, { forceRestart });
            const targetProfile = profile?.trim() || captured.email;
            const saved = manager.addWebSessionProfile(targetProfile, captured.cookies, captured.email);
            const enriched = await manager.ensureAutoDeviceAndFreeProxy(saved.name);
            res.json({
                success: true,
                profile: enriched || saved,
                email: captured.email,
                message: 'Đã tự động xác thực và kích hoạt Gemini Web Mode thành công!'
            });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Login and create a new profile via OAuth (Tự động lấy Email nếu không truyền profile)
    app.post('/api/login', async (req, res) => {
        try {
            const { profile } = req.body || {};
            const profileName = typeof profile === 'string' && profile.trim().length > 0 ? profile.trim() : undefined;
            const saved = await manager.loginAndSave(profileName);
            res.json(saved);
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Kiểm tra trạng thái Antigravity của một tài khoản cụ thể
    app.post('/api/profiles/:profile/check-antigravity', async (req, res) => {
        try {
            const profile = req.params.profile;
            const raw = manager.getRawProfile(profile);
            if (!raw) {
                return res.status(404).json({ error: `Profile '${profile}' không tồn tại` });
            }
            if (raw.type === 'web_session') {
                return res.json({
                    profile,
                    type: raw.type,
                    isBlockedAntigravity: false,
                    status: 200,
                    message: 'Tài khoản Web Session hoạt động bình thường'
                });
            }
            const tokenData = await manager.getTokenForProfile(profile);
            const health = await manager.checkAntigravityHealth(tokenData.access_token);
            const classification = (0, antigravityErrorClassifier_1.classifyAntigravityError)(health.status, health.message);
            const isBlocked = !health.ok && classification.isPolicyBlock;
            if (isBlocked) {
                // Policy block: khóa vĩnh viễn cho tới khi kháng nghị / probe OK / chuyển transport
                rotator.markPolicyBlocked(profile, classification.reason);
            }
            else if (health.ok) {
                rotator.unbanAccount(profile);
            }
            else {
                // Lỗi không phải policy (quota / auth / eligibility / mạng): chỉ cooldown, không gắn cờ khóa vĩnh viễn
                manager.setBlockedAntigravity(profile, false);
                if (classification.type === 'auth') {
                    rotator.markCooldown(profile, 30);
                }
                else if (classification.type === 'quota') {
                    rotator.markCooldown(profile, 60);
                }
                else if (!classification.retryable) {
                    rotator.markCooldown(profile, 60);
                }
            }
            res.json({
                profile,
                type: raw.type,
                isBlockedAntigravity: isBlocked,
                blockType: isBlocked ? 'policy' : undefined,
                classification: classification.type,
                status: health.status,
                message: isBlocked
                    ? 'Tài khoản bị Google chặn Antigravity / CloudCode theo chính sách (TOS hoặc Bản quyền) — cần kháng nghị hoặc chuyển Web Mode'
                    : (health.ok ? 'Tài khoản hoạt động tốt với Antigravity' : (health.message || 'Lỗi không xác định'))
            });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Nâng cấp / chuyển đổi tài khoản OAuth bị chặn sang Web Mode (1-Click)
    app.post('/api/profiles/:profile/upgrade-web', async (req, res) => {
        const active = (0, webAuthAutomator_1.getActiveWebCaptureStatus)();
        const forceRestart = !!req.body?.forceRestart;
        if (active.active && !forceRestart) {
            return res.status(409).json({
                error: 'Đang có một tiến trình đăng nhập Web Mode khác đang mở. Vui lòng hoàn tất hoặc bấm "Hủy & Mở Lại".',
                activeSession: active
            });
        }
        const profile = req.params.profile;
        const raw = manager.getRawProfile(profile);
        if (!raw) {
            return res.status(404).json({ error: `Profile '${profile}' không tồn tại` });
        }
        try {
            const captured = await (0, webAuthAutomator_1.autoCaptureGeminiWebSession)(180000, raw.email, { forceRestart });
            const upgraded = manager.upgradeOauthToWebSession(profile, captured.cookies, captured.email);
            rotator.unbanAccount(profile);
            res.json({
                success: true,
                profile: upgraded,
                email: captured.email,
                message: `Đã chuyển đổi tài khoản [${profile}] sang Gemini Web Mode thành công!`
            });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Khôi phục lại transport OAuth/Token gốc cho tài khoản đang ở Web Mode (sau khi kháng nghị / được mở khóa)
    app.post('/api/profiles/:profile/restore-oauth', (req, res) => {
        try {
            const profile = req.params.profile;
            const restored = manager.restoreOauthFromWebSession(profile);
            rotator.unbanAccount(profile);
            res.json({
                success: true,
                profile: restored,
                message: `Đã khôi phục transport ${String(restored.type || '').toUpperCase()} gốc cho [${profile}] thành công!`
            });
        }
        catch (err) {
            const status = /không tồn tại/i.test(String(err?.message || '')) ? 404 : 400;
            res.status(status).json({ error: err.message });
        }
    });
    // Gắn / gỡ transport dự phòng cho một port (tự động fallback khi port chính bị policy block)
    app.post('/api/profiles/:profile/fallback', (req, res) => {
        try {
            const profile = req.params.profile;
            const fallbackProfile = req.body?.fallbackProfile;
            const updated = manager.setFallbackProfile(profile, fallbackProfile ?? null);
            const health = rotator.getPortHealth(profile);
            res.json({
                success: true,
                profile: updated,
                health,
                message: updated?.fallbackProfile
                    ? `Đã gắn transport dự phòng [${updated.fallbackProfile}] cho cổng [${profile}].`
                    : `Đã gỡ transport dự phòng của cổng [${profile}].`
            });
        }
        catch (err) {
            const status = /không tồn tại/i.test(String(err?.message || '')) ? 404 : 400;
            res.status(status).json({ error: err.message });
        }
    });
    // Đánh dấu đã gửi kháng nghị (appeal) cho port đang policy block
    app.post('/api/profiles/:profile/appeal', (req, res) => {
        try {
            const profile = req.params.profile;
            const updated = manager.markAppealed(profile);
            res.json({
                success: true,
                profile: updated,
                message: `Đã ghi nhận kháng nghị cho [${profile}]. Hệ thống sẽ probe lại sau 24h (hoặc bạn có thể bấm "Kiểm tra lại" bất cứ lúc nào).`
            });
        }
        catch (err) {
            const status = /không tồn tại/i.test(String(err?.message || '')) ? 404 : 400;
            res.status(status).json({ error: err.message });
        }
    });
    // Kích hoạt phục hồi nền (single-flight) sang Web Mode cho một port
    app.post('/api/profiles/:profile/recover', async (req, res) => {
        try {
            const result = await rotator.recoverProfile(req.params.profile);
            res.json({ success: true, ...result });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Xem trạng thái sức khỏe + transport thực tế của một port
    app.get('/api/profiles/:profile/health', (req, res) => {
        const health = rotator.getPortHealth(req.params.profile);
        if (!health) {
            return res.status(404).json({ error: `Profile '${req.params.profile}' không tồn tại` });
        }
        res.json(health);
    });
    // Nạp trực tiếp Cookie cho profile đã có sẵn (Instant Web Mode Activation)
    app.post('/api/profiles/:profile/set-cookies', async (req, res) => {
        const profile = req.params.profile;
        const { cookies } = req.body || {};
        if (!cookies || typeof cookies !== 'string' || !cookies.trim()) {
            return res.status(400).json({ error: 'Chuỗi Cookie không được để trống' });
        }
        const raw = manager.getRawProfile(profile);
        if (!raw) {
            return res.status(404).json({ error: `Profile '${profile}' không tồn tại` });
        }
        try {
            const { getSNlM0eToken, normalizeCookieString } = await Promise.resolve().then(() => __importStar(require('../services/geminiWebClient')));
            const normalizedCookies = normalizeCookieString(cookies);
            let snlm0e = '';
            try {
                snlm0e = await getSNlM0eToken(normalizedCookies);
            }
            catch (_) { }
            // Nếu không lấy được snlm0e và chuỗi không chứa SID tối thiểu thì báo lỗi
            const hasCoreCookie = normalizedCookies.includes('__Secure-1PSID') || normalizedCookies.includes('SID');
            if (!snlm0e && !hasCoreCookie) {
                return res.status(400).json({
                    error: 'Cookie không hợp lệ hoặc thiếu cookie cốt lõi __Secure-1PSID.'
                });
            }
            const upgraded = manager.upgradeOauthToWebSession(profile, normalizedCookies, raw.email);
            rotator.unbanAccount(profile);
            res.json({
                success: true,
                profile: upgraded,
                message: `Đã kích hoạt Web Mode thành công cho [${profile}]!`
            });
        }
        catch (err) {
            res.status(500).json({ error: `Lỗi kích hoạt Cookie: ${err.message}` });
        }
    });
    // Tự động quét và kích hoạt chuyển sang Web Mode cho tất cả tài khoản bị chặn (Zero-Touch Auto-Heal)
    app.post('/api/auto-recover', async (req, res) => {
        try {
            const result = await rotator.autoRecoverBlockedAccounts();
            res.json({
                success: true,
                triggered: result.triggered,
                message: result.triggered.length > 0
                    ? `Đã tự động kích hoạt chuyển Web Mode cho [${result.triggered.join(', ')}]`
                    : 'Không có tài khoản nào bị chặn cần chuyển đổi'
            });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Delete a profile
    app.delete('/api/profiles/:profile', (req, res) => {
        try {
            const profile = req.params.profile;
            const success = manager.deleteProfile(profile);
            if (!success) {
                res.status(404).json({ error: `Profile '${profile}' không tồn tại` });
                return;
            }
            rotator.removeAccount(profile);
            res.json({ success: true, message: `Profile '${profile}' đã được xóa` });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Switch active profile
    app.post('/api/switch', (req, res) => {
        try {
            const { profile } = req.body;
            if (!profile) {
                res.status(400).json({ error: 'Missing "profile" in request body' });
                return;
            }
            manager.setActiveProfile(profile);
            rotator.resetTurnState();
            // MAC-21: Chỉ đồng bộ Keychain Antigravity khi Direct Link đang thực sự bật
            try {
                if (mitmServer_1.MitmServer.getInstance(manager, rotator).getStatus().running) {
                    manager.exportActiveSessionToAntigravityKeychain();
                }
            }
            catch (_) { }
            res.json({ success: true, message: `Switched active profile to '${profile}'` });
        }
        catch (err) {
            res.status(400).json({ error: err.message });
        }
    });
    // Get active token (auto-refreshed)
    app.get('/api/token', async (req, res) => {
        try {
            const tokenInfo = await manager.getActiveToken();
            res.json(tokenInfo);
        }
        catch (err) {
            res.status(400).json({ error: err.message });
        }
    });
    // Get token for a specific profile
    app.get('/api/token/:profile', async (req, res) => {
        try {
            const profile = req.params.profile;
            const tokenInfo = await manager.getTokenForProfile(profile);
            res.json(tokenInfo);
        }
        catch (err) {
            res.status(400).json({ error: err.message });
        }
    });
    // Optional Proxy Endpoint for 3rd party requests
    app.post('/api/proxy', async (req, res) => {
        try {
            const { url, method = 'GET', headers = {}, body, profile } = req.body;
            if (!url) {
                res.status(400).json({ error: 'Missing "url" in request body' });
                return;
            }
            const tokenData = profile
                ? await manager.getTokenForProfile(profile)
                : await manager.getActiveToken();
            const fetchHeaders = {
                ...headers,
                Authorization: `Bearer ${tokenData.access_token}`
            };
            const fetchOptions = {
                method,
                headers: fetchHeaders
            };
            if (body && ['POST', 'PUT', 'PATCH'].includes(method.toUpperCase())) {
                fetchHeaders['Content-Type'] = fetchHeaders['Content-Type'] || 'application/json';
                fetchOptions.body = typeof body === 'string' ? body : JSON.stringify(body);
            }
            const response = await fetch(url, fetchOptions);
            const data = await response.text();
            res.status(response.status);
            const contentType = response.headers.get('content-type');
            if (contentType) {
                res.setHeader('content-type', contentType);
            }
            res.send(data);
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Check version and GitHub updates
    app.get('/api/system/version', async (req, res) => {
        try {
            const updateInfo = await daemon.checkGithubUpdates();
            const daemonStatus = daemon.getStatus(port);
            const autoUpdate = daemon.getAutoUpdateConfig();
            res.json({
                ...updateInfo,
                daemon: daemonStatus,
                autoUpdate
            });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Get and set auto-update configuration
    app.get('/api/system/update/config', (req, res) => {
        try {
            res.json(daemon.getAutoUpdateConfig());
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    app.post('/api/system/update/config', (req, res) => {
        try {
            const { enabled, intervalMinutes } = req.body;
            const updated = daemon.saveAutoUpdateConfig({
                enabled: typeof enabled === 'boolean' ? enabled : undefined,
                intervalMinutes: typeof intervalMinutes === 'number' ? intervalMinutes : undefined
            });
            res.json({ success: true, config: updated });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Check update now
    app.post('/api/system/update/check-now', async (req, res) => {
        try {
            const updateInfo = await daemon.checkGithubUpdates();
            res.json(updateInfo);
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Perform self-update from GitHub
    app.post('/api/system/update', (req, res) => {
        try {
            const result = daemon.performSelfUpdate();
            res.json(result);
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Restart server daemon
    app.post('/api/system/restart', (req, res) => {
        try {
            res.json({ success: true, message: 'Server đang khởi động lại...' });
            setTimeout(() => {
                try {
                    agyAcpPool_1.agyAcpPool.shutdownAll();
                }
                catch (_) { }
                let restarted = false;
                const triggerRestart = () => {
                    if (restarted)
                        return;
                    restarted = true;
                    daemon.performSelfRestart(port);
                };
                if (serverInstance) {
                    serverInstance.close(triggerRestart);
                    if (typeof serverInstance.closeAllConnections === 'function') {
                        serverInstance.closeAllConnections();
                    }
                    setTimeout(triggerRestart, 1200).unref();
                }
                else {
                    triggerRestart();
                }
            }, 300);
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // Get daemon status
    app.get('/api/system/daemon', (req, res) => {
        res.json(daemon.getStatus(port));
    });
    // Toggle auto-start on boot
    app.post('/api/system/daemon/autostart', (req, res) => {
        try {
            const { enabled } = req.body;
            const result = enabled
                ? daemon.enableAutoStart(port, { skipImmediateLoad: true })
                : daemon.disableAutoStart({ keepCurrentProcessAlive: true });
            res.json({ ...result, ...daemon.getStatus(port) });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    // ----------------------------------------------------
    // Antigravity Direct Link (Transparent Fast-Pipe MITM)
    // ----------------------------------------------------
    const mitm = mitmServer_1.MitmServer.getInstance(manager, rotator);
    dnsManager_1.DnsManager.registerExitRollback();
    app.get('/api/mitm/status', async (req, res) => {
        try {
            // MAC-21: Read-Only 100% — TUYỆT ĐỐI KHÔNG tiêm CA/settings/Keychain tại đây
            const status = mitm.getStatus();
            const dnsEnabled = dnsManager_1.DnsManager.isEnabled();
            const ipv6DnsEnabled = dnsManager_1.DnsManager.isIpv6Enabled();
            const hostsRedirectActive = dnsManager_1.DnsManager.hasAnyRedirect();
            const antigravityInjected = certManager_1.CertManager.isAntigravitySettingsInjected();
            const systemCertPemInjected = certManager_1.CertManager.isSystemSslCertPemInjected();
            const keychainInjected = manager.isAntigravityKeychainInjected();
            const portForwardActive = await mitm.checkPortForwardReachable();
            const ipv6PortForwardActive = await mitm.checkIpv6PortForwardReachable();
            const staleRedirectDetected = !status.running &&
                (hostsRedirectActive || antigravityInjected || systemCertPemInjected || keychainInjected);
            const certSyncInfo = certManager_1.CertManager.checkKeychainSyncStatus();
            const targetMitmPort = (status.port && status.port !== 443) ? status.port : 8443;
            const isWin = process.platform === 'win32';
            const trustCommand = certManager_1.CertManager.getTrustCommand();
            const enableDnsCommand = dnsManager_1.DnsManager.getEnableCommand();
            const disableDnsCommand = dnsManager_1.DnsManager.getDisableCommand();
            const portForwardCommand = portForwardManager_1.PortForwardManager.getEnableCommand(443, targetMitmPort);
            const disablePortForwardCommand = portForwardManager_1.PortForwardManager.getDisableCommand(443, targetMitmPort);
            const winOneClickAdminCmd = isWin
                ? mitmServer_1.MitmServer.buildOneClickEnableCommand('win32', targetMitmPort, { certSynced: certSyncInfo.synced })
                : '';
            const unixOneClickAdminCmd = !isWin
                ? mitmServer_1.MitmServer.buildOneClickEnableCommand(process.platform, targetMitmPort, { certSynced: certSyncInfo.synced })
                : '';
            const winRestoreAdminCmd = isWin
                ? mitmServer_1.MitmServer.buildOneClickRestoreCommand('win32', targetMitmPort, { removeRootCA: false })
                : '';
            const winFactoryRestoreAdminCmd = isWin
                ? mitmServer_1.MitmServer.buildOneClickRestoreCommand('win32', targetMitmPort, { removeRootCA: true })
                : '';
            const unixRestoreAdminCmd = !isWin
                ? mitmServer_1.MitmServer.buildOneClickRestoreCommand(process.platform, targetMitmPort, { removeRootCA: false })
                : '';
            const unixFactoryRestoreAdminCmd = !isWin
                ? mitmServer_1.MitmServer.buildOneClickRestoreCommand(process.platform, targetMitmPort, { removeRootCA: true })
                : '';
            const restoreCommand = isWin ? winRestoreAdminCmd : unixRestoreAdminCmd;
            const factoryRestoreCommand = isWin ? winFactoryRestoreAdminCmd : unixFactoryRestoreAdminCmd;
            const directLinkReady = Boolean(status.running &&
                certSyncInfo.synced &&
                dnsEnabled &&
                portForwardActive);
            res.json({
                running: status.running,
                port: status.port,
                ipv6Listening: status.ipv6Listening,
                isFallback: status.isFallback,
                needsPortForward: status.port !== 443,
                portForwardActive,
                ipv6PortForwardActive,
                directLinkReady,
                certTrusted: status.certTrusted,
                certSynced: certSyncInfo.synced,
                certMismatch: !certSyncInfo.synced,
                diskFingerprint: certSyncInfo.diskFingerprint,
                keychainFingerprint: certSyncInfo.keychainFingerprint,
                dnsEnabled,
                ipv6DnsEnabled,
                hostsRedirectActive,
                antigravityInjected,
                systemCertPemInjected,
                keychainInjected,
                staleRedirectDetected,
                restoreCommand,
                factoryRestoreCommand,
                directLinkModel: status.directLinkModel,
                effectiveModel: status.effectiveModel,
                allowedModels: mitmServer_1.ALLOWED_DIRECT_LINK_MODELS,
                platform: process.platform,
                winOneClickAdminCmd,
                unixOneClickAdminCmd,
                winRestoreAdminCmd,
                winFactoryRestoreAdminCmd,
                unixRestoreAdminCmd,
                unixFactoryRestoreAdminCmd,
                trustCommand,
                enableDnsCommand,
                disableDnsCommand,
                portForwardCommand,
                disablePortForwardCommand
            });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    app.get('/api/mitm/model', (req, res) => {
        try {
            res.json({
                directLinkModel: mitm.getDirectLinkModel(),
                effectiveModel: mitm.getEffectiveDirectLinkModel(),
                allowedModels: mitmServer_1.ALLOWED_DIRECT_LINK_MODELS
            });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    app.post('/api/mitm/model', (req, res) => {
        try {
            const rawModel = typeof req.body?.model === 'string' ? req.body.model.trim() : '';
            if (!rawModel) {
                return res.status(400).json({ error: 'Thiếu tham số model' });
            }
            const savedModel = mitm.setDirectLinkModel(rawModel);
            res.json({
                success: true,
                directLinkModel: savedModel,
                effectiveModel: mitm.getEffectiveDirectLinkModel()
            });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    app.post('/api/mitm/cert/sync', (req, res) => {
        try {
            const isMitmRunning = mitm.getStatus().running;
            const result = certManager_1.CertManager.syncRootCAToKeychain(undefined, { injectIde: isMitmRunning });
            if (isMitmRunning) {
                try {
                    manager.exportActiveSessionToAntigravityKeychain();
                }
                catch (_) { }
            }
            res.json(result);
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    app.post('/api/mitm/restore', async (req, res) => {
        try {
            const resetModel = req.body?.resetModel !== false;
            const removeRootCA = req.body?.removeRootCA === true;
            if (mitm.getStatus().running) {
                await mitm.stop();
            }
            const restoreReport = mitm.restoreNativeAntigravityState({
                resetModel,
                removeRootCA
            });
            const hostsRedirectActive = dnsManager_1.DnsManager.hasAnyRedirect();
            const antigravityInjected = certManager_1.CertManager.isAntigravitySettingsInjected();
            const systemCertPemInjected = certManager_1.CertManager.isSystemSslCertPemInjected();
            const keychainInjected = manager.isAntigravityKeychainInjected();
            const certStillSynced = certManager_1.CertManager.checkKeychainSyncStatus().synced;
            const staleRedirectDetected = hostsRedirectActive || antigravityInjected || systemCertPemInjected || keychainInjected;
            const targetMitmPort = mitm.getActivePort() && mitm.getActivePort() !== 443 ? mitm.getActivePort() : 8443;
            const isWin = process.platform === 'win32';
            const oneClickRestoreCommand = mitmServer_1.MitmServer.buildOneClickRestoreCommand(process.platform, targetMitmPort, {
                removeRootCA
            });
            const needsAdminCommand = Boolean(restoreReport.needsSudo ||
                hostsRedirectActive ||
                systemCertPemInjected ||
                (removeRootCA && certStillSynced));
            res.json({
                success: restoreReport.fullyRestored && !staleRedirectDetected && !(removeRootCA && certStillSynced),
                fullyRestored: restoreReport.fullyRestored && !staleRedirectDetected && !(removeRootCA && certStillSynced),
                needsSudo: needsAdminCommand,
                platform: process.platform,
                directLinkModel: mitm.getDirectLinkModel(),
                effectiveModel: mitm.getEffectiveDirectLinkModel(),
                restoreCommand: oneClickRestoreCommand,
                fullRestoreCommand: restoreReport.fullRestoreCommand,
                winRestoreAdminCmd: isWin ? oneClickRestoreCommand : '',
                unixRestoreAdminCmd: !isWin ? oneClickRestoreCommand : '',
                details: {
                    dns: restoreReport.dns,
                    settings: restoreReport.settings,
                    systemCertPem: restoreReport.systemCertPem,
                    keychain: restoreReport.keychain,
                    modelReset: restoreReport.modelReset,
                    rootCaAttempted: restoreReport.rootCaAttempted,
                    certStillSynced
                },
                hostsRedirectActive,
                antigravityInjected,
                systemCertPemInjected,
                keychainInjected,
                staleRedirectDetected,
                message: restoreReport.fullyRestored && !staleRedirectDetected && !(removeRootCA && certStillSynced)
                    ? 'Đã khôi phục Antigravity IDE & cấu hình Direct Link về ban đầu 100%!'
                    : needsAdminCommand
                        ? isWin
                            ? 'Đã khôi phục phần user (Model, settings.json, Credential). Hãy chạy lệnh Windows 1-Click Khôi phục (Run as Admin) để gỡ sạch Hosts, Portproxy & Root CA.'
                            : 'Đã khôi phục phần user (Model, settings.json, Keychain). Hãy chạy lệnh sudo 1-Click Khôi phục để gỡ sạch /etc/hosts, pfctl & chứng chỉ hệ thống.'
                        : 'Khôi phục một phần — vui lòng kiểm tra chi tiết hoặc chạy lệnh khôi phục 1-Click.'
            });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    app.post('/api/mitm/toggle', async (req, res) => {
        try {
            const { enabled, port: mitmPort = 443 } = req.body;
            let restoreReport = null;
            if (enabled) {
                await mitm.start(mitmPort);
            }
            else {
                await mitm.stop();
                restoreReport = mitm.restoreNativeAntigravityState();
            }
            res.json({
                success: true,
                status: mitm.getStatus(),
                dnsEnabled: dnsManager_1.DnsManager.isEnabled(),
                hostsRedirectActive: dnsManager_1.DnsManager.hasAnyRedirect(),
                restore: restoreReport
            });
        }
        catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
    let serverInstance = null;
    serverInstance = app.listen(port, '0.0.0.0', () => {
        // Ghi PID tiến trình đang lắng nghe để `daemon status` và Web UI luôn hiển thị đúng trạng thái kể cả khi chạy qua LaunchAgent/Startup
        daemon.registerCurrentProcessPid();
        console.log(`\n======================================================`);
        console.log(`  🚀 switch-google Web Dashboard & API Server:`);
        console.log(`  🌐 Dashboard: http://localhost:${port} hoặc http://0.0.0.0:${port}`);
        console.log(`  🤖 OpenAI Gateway: http://localhost:${port}/v1 (hoặc http://<IP-may>:${port}/v1)`);
        console.log(`======================================================`);
        console.log(`- Web UI: Mở http://localhost:${port} trên trình duyệt`);
        console.log(`- OpenAI Proxy: Cấu hình Base URL http://localhost:${port}/v1 cho Hermes Agent/Cursor/Cline`);
        console.log(`- Hỗ trợ kết nối từ máy khác trong mạng LAN qua port ${port}`);
        console.log(`- Tự động cập nhật ngầm qua CI/CD: Đang hoạt động`);
        console.log(`======================================================\n`);
    });
    // Dọn sạch toàn bộ tiến trình con `agy acp --stdio` và PID file khi thoát server
    const cleanupAcpOnExit = () => {
        try {
            agyAcpPool_1.agyAcpPool.shutdownAll();
        }
        catch (_) { }
        daemon.unregisterCurrentProcessPid();
    };
    process.once('SIGINT', cleanupAcpOnExit);
    process.once('SIGTERM', cleanupAcpOnExit);
    process.once('exit', cleanupAcpOnExit);
    // Khởi động tiến trình tự động kiểm tra và nâng cấp ngầm thông qua bộ lọc CI/CD
    daemon.startAutoUpdateWorker(port, () => {
        console.log('[AutoUpdate] Đang bàn giao cổng mạng và khởi động lại Web Server...');
        cleanupAcpOnExit();
        if (serverInstance) {
            serverInstance.close(() => {
                daemon.performSelfRestart(port);
            });
        }
        else {
            daemon.performSelfRestart(port);
        }
    });
    return serverInstance;
}
