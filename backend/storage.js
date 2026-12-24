const { USE_POSTGRES, ensureJsonStoreTable, query, withTransaction } = require('./db/pg');

const { resolvePaths, isMaintenance } = require('./runtimePaths');
const runtime = resolvePaths();
let database;
function localStore() {
    return database ||= require('./db/sqlite').openStore(runtime);
}

const TABLES = {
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

async function initStorage() {
    if (USE_POSTGRES) await ensureJsonStoreTable();
    else localStore();
}

async function readCollection(key, fallback) {
    if (!USE_POSTGRES) return localStore().read(key);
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

async function writeCollection(key, data, snapshot) {
    if (isMaintenance(runtime)) throw new Error('维护期间禁止业务写入');
    if (!USE_POSTGRES) return localStore().write(key, data, snapshot);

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
    return readCollection(TABLES.users, []);
}

async function writeUsersDB(data, snapshot) {
    return writeCollection(TABLES.users, data, snapshot);
}

async function readCasesDB() {
    return readCollection(TABLES.cases, []);
}

async function writeCasesDB(data) {
    return writeCollection(TABLES.cases, data);
}

async function readCaseCategoriesDB() {
    const defaults = [
        { id: 1, name: '无人机物流', service: '无人机物流服务' },
        { id: 4, name: '无人机吊运', service: '无人机吊运服务' },
        { id: 5, name: '无人机表演', service: '航空表演' }
    ];
    const data = await readCollection(TABLES.case_categories, null);
    if (Array.isArray(data) && data.length) return data;
    if (!runtime.release && !isMaintenance(runtime)) await writeCollection(TABLES.case_categories, defaults);
    return defaults;
}

async function writeCaseCategoriesDB(data) {
    return writeCollection(TABLES.case_categories, data);
}

async function readApplicationsDB() {
    return readCollection(TABLES.applications, []);
}

async function writeApplicationsDB(data) {
    return writeCollection(TABLES.applications, data);
}

async function readServicesConfig() {
    return readCollection(TABLES.services_config, {});
}

async function writeServicesConfig(data) {
    return writeCollection(TABLES.services_config, data);
}

async function readReviewsDB() {
    return readCollection(TABLES.reviews, []);
}

async function writeReviewsDB(data) {
    return writeCollection(TABLES.reviews, data);
}

// ==================== 医疗配送模块存储 ====================

// 订单每次读取最新快照，避免轮询、多进程及签收读到旧缓存。
async function readMedicalOrdersDB() {
    let raw;
    if (USE_POSTGRES) {
        const result = await query('SELECT data FROM json_store WHERE key = $1', [TABLES.medical_orders]);
        raw = result.rows.length ? result.rows[0].data : [];
    } else {
        raw = localStore().read('medical_orders');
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
        return localStore().mutate('medical_orders', change);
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
    return readCollection(TABLES.medical_certifications, []);
}

async function writeMedicalCertificationsDB(data) {
    return writeCollection(TABLES.medical_certifications, data);
}

async function readMedicalPadsDB() {
    return readCollection(TABLES.medical_pads, []);
}

async function writeMedicalPadsDB(data) {
    return writeCollection(TABLES.medical_pads, data);
}

async function readMedicalContactsDB() {
    return readCollection(TABLES.medical_contacts, []);
}

async function writeMedicalContactsDB(data) {
    return writeCollection(TABLES.medical_contacts, data);
}

async function readMedicalRatingsDB() {
    return readCollection(TABLES.medical_ratings, []);
}

async function writeMedicalRatingsDB(data) {
    return writeCollection(TABLES.medical_ratings, data);
}

async function readMedicalSmsLogsDB() {
    return readCollection(TABLES.medical_sms_logs, []);
}

async function writeMedicalSmsLogsDB(data) {
    return writeCollection(TABLES.medical_sms_logs, data);
}

// ==================== 账号找回/注销申请存储 ====================

async function readAccountRequestsDB() {
    return readCollection(TABLES.account_requests, []);
}

async function writeAccountRequestsDB(data) {
    return writeCollection(TABLES.account_requests, data);
}

// ==================== 操作审计日志存储 ====================
// 日志只追加、读取频率低，不走缓存

async function readAuditLogsDB() {
    return readCollection(TABLES.audit_logs, []);
}

async function writeAuditLogsDB(data) {
    return writeCollection(TABLES.audit_logs, data);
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

