const fs = require('fs');
const path = require('path');
const { USE_POSTGRES, ensureJsonStoreTable, query, withTransaction } = require('./db/pg');
const { cache, CacheKeys } = require('./cache');
const { logger } = require('./logger');

const { resolvePaths, isMaintenance } = require('./runtimePaths');
const { atomicJson } = require('./atomicJson');
const runtime = resolvePaths();
const DATA_DIR = runtime.DATA_DIR;
const DB_FILE = path.join(DATA_DIR, 'data.json');
const CASES_FILE = path.join(DATA_DIR, 'cases.json');
const CASE_CATEGORIES_FILE = path.join(DATA_DIR, 'case_categories.json');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const SERVICES_CONFIG_FILE = path.join(DATA_DIR, 'services_config.json');
const REVIEWS_FILE = path.join(DATA_DIR, 'reviews.json');
const MEDICAL_ORDERS_FILE = path.join(DATA_DIR, 'medical_orders.json');
const MEDICAL_CERTIFICATIONS_FILE = path.join(DATA_DIR, 'medical_certifications.json');
const MEDICAL_PADS_FILE = path.join(DATA_DIR, 'medical_pads.json');
const MEDICAL_CONTACTS_FILE = path.join(DATA_DIR, 'medical_contacts.json');
const MEDICAL_RATINGS_FILE = path.join(DATA_DIR, 'medical_ratings.json');
const MEDICAL_SMS_LOGS_FILE = path.join(DATA_DIR, 'medical_sms_logs.json');
const ACCOUNT_REQUESTS_FILE = path.join(DATA_DIR, 'account_requests.json');
const AUDIT_LOGS_FILE = path.join(DATA_DIR, 'audit_logs.json');

const JSON_KEYS = {
    applications: 'applications',
    cases: 'cases',
    case_categories: 'case_categories',
    users: 'users',
    services_config: 'services_config',
    reviews: 'reviews',
    medical_orders: 'medical_orders',
    medical_certifications: 'medical_certifications',
    medical_pads: 'medical_pads',
    medical_contacts: 'medical_contacts',
    medical_ratings: 'medical_ratings',
    medical_sms_logs: 'medical_sms_logs',
    account_requests: 'account_requests',
    audit_logs: 'audit_logs'
};

function readJsonFile(filePath, fallback) {
    try {
        if (!fs.existsSync(filePath)) {
            if (runtime.release) throw new Error('发布数据文件缺失：' + path.basename(filePath));
            return fallback;
        }
        const data = JSON.parse(fs.readFileSync(filePath));
        if (runtime.release && (path.basename(filePath) === 'services_config.json' ? !data || Array.isArray(data) || typeof data !== 'object' : !Array.isArray(data))) {
            throw new Error('发布数据格式错误：' + path.basename(filePath));
        }
        return data;
    } catch (err) {
        logger.error(`Error reading ${filePath}`, { error: err.message });
        if (runtime.release) throw err;
        return fallback;
    }
}

function writeJsonFile(filePath, data) {
    try {
        if (isMaintenance(runtime)) throw new Error('维护期间禁止业务写入');
        if (runtime.release) readJsonFile(filePath, null);
        atomicJson(filePath, data);
        return true;
    } catch (err) {
        logger.error(`Error writing ${filePath}`, { error: err.message });
        return false;
    }
}

async function initStorage() {
    if (USE_POSTGRES) {
        await ensureJsonStoreTable();
        return;
    }

    if (runtime.release) {
        for (const [key, value] of Object.entries(JSON_KEYS)) {
            const filename = key === 'applications' ? 'data.json' : value + '.json';
            const data = readJsonFile(path.join(DATA_DIR, filename), null);
            if (key === 'services_config' ? !data || Array.isArray(data) || typeof data !== 'object' : !Array.isArray(data)) {
                throw new Error('发布数据格式错误：' + filename);
            }
        }
        return; // 发布启动只验证，不创建或修复业务文件。
    }
    if (isMaintenance(runtime)) return;
    if (!fs.existsSync(DB_FILE)) {
        fs.writeFileSync(DB_FILE, JSON.stringify([]));
    }
    if (!fs.existsSync(CASES_FILE)) {
        fs.writeFileSync(CASES_FILE, JSON.stringify([]));
    }
    if (!fs.existsSync(CASE_CATEGORIES_FILE)) {
        // 默认分类（兼容历史数据的 categoryId）
        const defaultCats = [
            { id: 1, name: '无人机物流', service: '无人机物流服务' },
            { id: 4, name: '无人机吊运', service: '无人机吊运服务' },
            { id: 5, name: '无人机表演', service: '航空表演' }
        ];
        fs.writeFileSync(CASE_CATEGORIES_FILE, JSON.stringify(defaultCats, null, 2));
    }
    if (!fs.existsSync(USERS_FILE)) {
        fs.writeFileSync(USERS_FILE, JSON.stringify([]));
    }
    if (!fs.existsSync(SERVICES_CONFIG_FILE)) {
        fs.writeFileSync(SERVICES_CONFIG_FILE, JSON.stringify({}, null, 2));
    }
    if (!fs.existsSync(REVIEWS_FILE)) {
        fs.writeFileSync(REVIEWS_FILE, JSON.stringify([]));
    }
    if (!fs.existsSync(MEDICAL_ORDERS_FILE)) {
        fs.writeFileSync(MEDICAL_ORDERS_FILE, JSON.stringify([]));
    }
    if (!fs.existsSync(MEDICAL_CERTIFICATIONS_FILE)) {
        fs.writeFileSync(MEDICAL_CERTIFICATIONS_FILE, JSON.stringify([]));
    }
    if (!fs.existsSync(MEDICAL_PADS_FILE)) {
        fs.writeFileSync(MEDICAL_PADS_FILE, JSON.stringify([]));
    }
    if (!fs.existsSync(MEDICAL_CONTACTS_FILE)) {
        fs.writeFileSync(MEDICAL_CONTACTS_FILE, JSON.stringify([]));
    }
    if (!fs.existsSync(MEDICAL_RATINGS_FILE)) {
        fs.writeFileSync(MEDICAL_RATINGS_FILE, JSON.stringify([]));
    }
    if (!fs.existsSync(MEDICAL_SMS_LOGS_FILE)) {
        fs.writeFileSync(MEDICAL_SMS_LOGS_FILE, JSON.stringify([]));
    }
    if (!fs.existsSync(ACCOUNT_REQUESTS_FILE)) {
        fs.writeFileSync(ACCOUNT_REQUESTS_FILE, JSON.stringify([]));
    }
    if (!fs.existsSync(AUDIT_LOGS_FILE)) {
        fs.writeFileSync(AUDIT_LOGS_FILE, JSON.stringify([]));
    }
}

async function readJsonStore(key, fallback) {
    if (!USE_POSTGRES) {
        switch (key) {
            case JSON_KEYS.users:
                return readJsonFile(USERS_FILE, fallback);
            case JSON_KEYS.cases:
                return readJsonFile(CASES_FILE, fallback);
            case JSON_KEYS.case_categories:
                return readJsonFile(CASE_CATEGORIES_FILE, fallback);
            case JSON_KEYS.services_config:
                return readJsonFile(SERVICES_CONFIG_FILE, fallback);
            case JSON_KEYS.applications:
                return readJsonFile(DB_FILE, fallback);
            case JSON_KEYS.reviews:
                return readJsonFile(REVIEWS_FILE, fallback);
            case JSON_KEYS.medical_orders:
                return readJsonFile(MEDICAL_ORDERS_FILE, fallback);
            case JSON_KEYS.medical_certifications:
                return readJsonFile(MEDICAL_CERTIFICATIONS_FILE, fallback);
            case JSON_KEYS.medical_pads:
                return readJsonFile(MEDICAL_PADS_FILE, fallback);
            case JSON_KEYS.medical_contacts:
                return readJsonFile(MEDICAL_CONTACTS_FILE, fallback);
            case JSON_KEYS.medical_ratings:
                return readJsonFile(MEDICAL_RATINGS_FILE, fallback);
            case JSON_KEYS.medical_sms_logs:
                return readJsonFile(MEDICAL_SMS_LOGS_FILE, fallback);
            case JSON_KEYS.account_requests:
                return readJsonFile(ACCOUNT_REQUESTS_FILE, fallback);
            case JSON_KEYS.audit_logs:
                return readJsonFile(AUDIT_LOGS_FILE, fallback);
            default:
                return fallback;
        }
    }

    const result = await query('SELECT data FROM json_store WHERE key = $1', [key]);
    if (!result.rows.length) return fallback;
    
    let data = result.rows[0].data;
    
    // Handle potentially double-serialized data (stored as JSON string instead of JSONB)
    // This can happen if data was previously stored with JSON.stringify()
    if (typeof data === 'string') {
        try {
            data = JSON.parse(data);
        } catch (e) {
            console.error(`[storage] Failed to parse data for key ${key}:`, e);
            return fallback;
        }
    }
    
    return data;
}

async function writeJsonStore(key, data) {
    if (isMaintenance(runtime)) throw new Error('维护期间禁止业务写入');
    if (!USE_POSTGRES) {
        switch (key) {
            case JSON_KEYS.users:
                return writeJsonFile(USERS_FILE, data);
            case JSON_KEYS.cases:
                return writeJsonFile(CASES_FILE, data);
            case JSON_KEYS.case_categories:
                return writeJsonFile(CASE_CATEGORIES_FILE, data);
            case JSON_KEYS.services_config:
                return writeJsonFile(SERVICES_CONFIG_FILE, data);
            case JSON_KEYS.applications:
                return writeJsonFile(DB_FILE, data);
            case JSON_KEYS.reviews:
                return writeJsonFile(REVIEWS_FILE, data);
            case JSON_KEYS.medical_orders:
                return writeJsonFile(MEDICAL_ORDERS_FILE, data);
            case JSON_KEYS.medical_certifications:
                return writeJsonFile(MEDICAL_CERTIFICATIONS_FILE, data);
            case JSON_KEYS.medical_pads:
                return writeJsonFile(MEDICAL_PADS_FILE, data);
            case JSON_KEYS.medical_contacts:
                return writeJsonFile(MEDICAL_CONTACTS_FILE, data);
            case JSON_KEYS.medical_ratings:
                return writeJsonFile(MEDICAL_RATINGS_FILE, data);
            case JSON_KEYS.medical_sms_logs:
                return writeJsonFile(MEDICAL_SMS_LOGS_FILE, data);
            case JSON_KEYS.account_requests:
                return writeJsonFile(ACCOUNT_REQUESTS_FILE, data);
            case JSON_KEYS.audit_logs:
                return writeJsonFile(AUDIT_LOGS_FILE, data);
            default:
                return false;
        }
    }

    // pg 库会把 JS 数组序列化成 Postgres 数组字面量，导致 JSONB 解析失败，
    // 因此统一 JSON.stringify 后显式转换为 jsonb（单次序列化，不会存成字符串）
    await query(
        `
        INSERT INTO json_store (key, data, updated_at)
        VALUES ($1, $2::jsonb, NOW())
        ON CONFLICT (key)
        DO UPDATE SET data = EXCLUDED.data, updated_at = NOW();
        `,
        [key, JSON.stringify(data)]
    );
    return true;
}

async function readUsersDB() {
    // 使用缓存,60秒过期
    return cache.getOrSet(CacheKeys.USERS, () => readJsonStore(JSON_KEYS.users, []), 60 * 1000);
}

async function writeUsersDB(data) {
    cache.delete(CacheKeys.USERS); // 清除缓存
    return writeJsonStore(JSON_KEYS.users, data);
}

async function readCasesDB() {
    // 案例数据变化不频繁,缓存5分钟
    return cache.getOrSet(CacheKeys.CASES, () => readJsonStore(JSON_KEYS.cases, []), 5 * 60 * 1000);
}

async function writeCasesDB(data) {
    cache.delete(CacheKeys.CASES);
    return writeJsonStore(JSON_KEYS.cases, data);
}

async function readCaseCategoriesDB() {
    // 分类数据基本不变,缓存10分钟
    const defaults = [
        { id: 1, name: '无人机物流', service: '无人机物流服务' },
        { id: 4, name: '无人机吊运', service: '无人机吊运服务' },
        { id: 5, name: '无人机表演', service: '航空表演' }
    ];
    return cache.getOrSet(
        CacheKeys.CASE_CATEGORIES,
        async () => {
            const data = await readJsonStore(JSON_KEYS.case_categories, null);
            if (Array.isArray(data) && data.length) return data;
            // 若为空则写入默认分类并返回
            if (!runtime.release && !isMaintenance(runtime)) await writeJsonStore(JSON_KEYS.case_categories, defaults);
            return defaults;
        },
        10 * 60 * 1000
    );
}

async function writeCaseCategoriesDB(data) {
    cache.delete(CacheKeys.CASE_CATEGORIES);
    return writeJsonStore(JSON_KEYS.case_categories, data);
}

async function readApplicationsDB() {
    // 申请数据缓存1分钟
    return cache.getOrSet(CacheKeys.APPLICATIONS, () => readJsonStore(JSON_KEYS.applications, []), 60 * 1000);
}

async function writeApplicationsDB(data) {
    cache.delete(CacheKeys.APPLICATIONS);
    return writeJsonStore(JSON_KEYS.applications, data);
}

async function readServicesConfig() {
    // 服务配置缓存5分钟
    return cache.getOrSet(CacheKeys.SERVICES_CONFIG, () => readJsonStore(JSON_KEYS.services_config, {}), 5 * 60 * 1000);
}

async function writeServicesConfig(data) {
    cache.delete(CacheKeys.SERVICES_CONFIG);
    return writeJsonStore(JSON_KEYS.services_config, data);
}

async function readReviewsDB() {
    return cache.getOrSet(CacheKeys.REVIEWS, () => readJsonStore(JSON_KEYS.reviews, []), 60 * 1000);
}

async function writeReviewsDB(data) {
    cache.delete(CacheKeys.REVIEWS);
    return writeJsonStore(JSON_KEYS.reviews, data);
}

// ==================== 医疗配送模块存储 ====================

// 订单每次读取最新快照，避免轮询、多进程及签收读到旧缓存。
async function readMedicalOrdersDB() {
    let raw;
    if (USE_POSTGRES) {
        const result = await query('SELECT data FROM json_store WHERE key = $1', [JSON_KEYS.medical_orders]);
        raw = result.rows.length ? result.rows[0].data : [];
    } else {
        raw = runtime.release ? readJsonFile(MEDICAL_ORDERS_FILE, null) : fs.existsSync(MEDICAL_ORDERS_FILE) ? fs.readFileSync(MEDICAL_ORDERS_FILE, 'utf8') : [];
    }
    const orders = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!Array.isArray(orders)) throw new Error('医疗订单存储格式无效');
    return orders;
}

let medicalMutationQueue = Promise.resolve();

// 回调必须同步，网络请求放在事务外；所有订单变更共用此入口。
function mutateMedicalOrdersDB(change) {
    const work = async () => {
        if (isMaintenance(runtime)) throw new Error('维护期间禁止订单写入');
        if (runtime.release && !USE_POSTGRES) readJsonFile(MEDICAL_ORDERS_FILE, null);
        if (USE_POSTGRES) {
            return withTransaction(async client => {
                await client.query("INSERT INTO json_store (key, data) VALUES ('medical_orders', '[]'::jsonb) ON CONFLICT (key) DO NOTHING");
                const result = await client.query("SELECT data FROM json_store WHERE key = 'medical_orders' FOR UPDATE");
                const raw = result.rows[0].data;
                const orders = typeof raw === 'string' ? JSON.parse(raw) : raw;
                if (!Array.isArray(orders)) throw new Error('医疗订单存储格式无效');
                const before = JSON.stringify(orders);
                const value = change(orders);
                if (value && typeof value.then === 'function') throw new Error('订单变更回调不能包含异步操作');
                if (before !== JSON.stringify(orders)) {
                    await client.query("UPDATE json_store SET data = $1::jsonb, updated_at = NOW() WHERE key = 'medical_orders'", [JSON.stringify(orders)]);
                }
                return value;
            });
        }
        // JSON 模式保持单进程串行，损坏文件不能被空数组覆盖。
        const orders = fs.existsSync(MEDICAL_ORDERS_FILE) ? JSON.parse(fs.readFileSync(MEDICAL_ORDERS_FILE, 'utf8')) : [];
        if (!Array.isArray(orders)) throw new Error('医疗订单存储格式无效');
        const before = JSON.stringify(orders);
        const value = change(orders);
        if (value && typeof value.then === 'function') throw new Error('订单变更回调不能包含异步操作');
        if (before !== JSON.stringify(orders)) {
            atomicJson(MEDICAL_ORDERS_FILE, orders);
        }
        return value;
    };
    const pending = medicalMutationQueue.then(work);
    medicalMutationQueue = pending.catch(() => {});
    return pending;
}

async function writeMedicalOrdersDB(data) {
    return mutateMedicalOrdersDB(orders => {
        orders.splice(0, orders.length, ...data);
        return true;
    });
}

async function readMedicalCertificationsDB() {
    return cache.getOrSet(CacheKeys.MEDICAL_CERTIFICATIONS, () => readJsonStore(JSON_KEYS.medical_certifications, []), 60 * 1000);
}

async function writeMedicalCertificationsDB(data) {
    cache.delete(CacheKeys.MEDICAL_CERTIFICATIONS);
    return writeJsonStore(JSON_KEYS.medical_certifications, data);
}

async function readMedicalPadsDB() {
    return cache.getOrSet(CacheKeys.MEDICAL_PADS, () => readJsonStore(JSON_KEYS.medical_pads, []), 5 * 60 * 1000);
}

async function writeMedicalPadsDB(data) {
    cache.delete(CacheKeys.MEDICAL_PADS);
    return writeJsonStore(JSON_KEYS.medical_pads, data);
}

async function readMedicalContactsDB() {
    return cache.getOrSet(CacheKeys.MEDICAL_CONTACTS, () => readJsonStore(JSON_KEYS.medical_contacts, []), 60 * 1000);
}

async function writeMedicalContactsDB(data) {
    cache.delete(CacheKeys.MEDICAL_CONTACTS);
    return writeJsonStore(JSON_KEYS.medical_contacts, data);
}

async function readMedicalRatingsDB() {
    return cache.getOrSet(CacheKeys.MEDICAL_RATINGS, () => readJsonStore(JSON_KEYS.medical_ratings, []), 60 * 1000);
}

async function writeMedicalRatingsDB(data) {
    cache.delete(CacheKeys.MEDICAL_RATINGS);
    return writeJsonStore(JSON_KEYS.medical_ratings, data);
}

async function readMedicalSmsLogsDB() {
    return cache.getOrSet(CacheKeys.MEDICAL_SMS_LOGS, () => readJsonStore(JSON_KEYS.medical_sms_logs, []), 60 * 1000);
}

async function writeMedicalSmsLogsDB(data) {
    cache.delete(CacheKeys.MEDICAL_SMS_LOGS);
    return writeJsonStore(JSON_KEYS.medical_sms_logs, data);
}

// ==================== 账号找回/注销申请存储 ====================

async function readAccountRequestsDB() {
    return cache.getOrSet(CacheKeys.ACCOUNT_REQUESTS, () => readJsonStore(JSON_KEYS.account_requests, []), 30 * 1000);
}

async function writeAccountRequestsDB(data) {
    cache.delete(CacheKeys.ACCOUNT_REQUESTS);
    return writeJsonStore(JSON_KEYS.account_requests, data);
}

// ==================== 操作审计日志存储 ====================
// 日志只追加、读取频率低，不走缓存

async function readAuditLogsDB() {
    return readJsonStore(JSON_KEYS.audit_logs, []);
}

async function writeAuditLogsDB(data) {
    return writeJsonStore(JSON_KEYS.audit_logs, data);
}

module.exports = {
    initStorage,
    readUsersDB,
    writeUsersDB,
    readCasesDB,
    writeCasesDB,
    readCaseCategoriesDB,
    writeCaseCategoriesDB,
    readApplicationsDB,
    writeApplicationsDB,
    readServicesConfig,
    writeServicesConfig,
    readReviewsDB,
    writeReviewsDB,
    readMedicalOrdersDB,
    writeMedicalOrdersDB,
    mutateMedicalOrdersDB,
    readMedicalCertificationsDB,
    writeMedicalCertificationsDB,
    readMedicalPadsDB,
    writeMedicalPadsDB,
    readMedicalContactsDB,
    writeMedicalContactsDB,
    readMedicalRatingsDB,
    writeMedicalRatingsDB,
    readMedicalSmsLogsDB,
    writeMedicalSmsLogsDB,
    readAccountRequestsDB,
    writeAccountRequestsDB,
    readAuditLogsDB,
    writeAuditLogsDB
};

