const { DatabaseSync } = require('node:sqlite');
const { serialize, deserialize } = require('node:v8');
const fs = require('node:fs');
const path = require('node:path');

const tables = ['applications', 'users', 'cases', 'case_categories', 'services_config', 'reviews',
    'medical_orders', 'medical_certifications', 'medical_pads', 'medical_contacts',
    'medical_ratings', 'medical_sms_logs', 'account_requests', 'audit_logs'];

function entries(table, data) {
    if (table === 'services_config') {
        if (data && typeof data === 'object' && !Array.isArray(data)) return Object.entries(data);
    } else if (Array.isArray(data)) {
        return data.map(row => [row?.id ?? null, row]);
    }
    throw new Error('业务数据格式错误：' + table);
}

function importLegacy(dir, release) {
    return tables.map(table => {
        const name = (table === 'applications' ? 'data' : table) + '.json';
        const file = path.join(dir, name);
        let data = table === 'services_config' ? {} : [];
        if (fs.existsSync(file)) {
            if (!fs.lstatSync(file).isFile()) throw new Error('无效迁移文件：' + name);
            data = JSON.parse(fs.readFileSync(file, 'utf8'));
        } else if (release) throw new Error('发布数据文件缺失：' + name);
        // 仅在新建本地库且没有旧配置时使用默认目录，保留已有的空配置和后台编辑。
        else if (table === 'services_config') data = require('./defaultServices');
        entries(table, data);
        return [table, data];
    });
}

function openStore({ DATA_DIR, release }) {
    const file = path.join(DATA_DIR, 'microapp.sqlite');
    const exists = fs.existsSync(file);
    if (!exists) {
        const source = importLegacy(DATA_DIR, release);
        // 首次建库先校验再发布。并发启动时只允许一个进程创建正式文件。
        const dir = fs.mkdtempSync(path.join(DATA_DIR, '.sqlite-init-'));
        const temp = path.join(dir, 'microapp.sqlite');
        try {
            fs.closeSync(fs.openSync(temp, 'wx', 0o600));
            connect(temp, source).close();
            try { fs.linkSync(temp, file); }
            catch (error) { if (error.code !== 'EEXIST') throw error; }
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    }
    const info = fs.lstatSync(file);
    if (!info.isFile() || !info.size) throw new Error('数据库文件异常，请检查备份，禁止自动覆盖');
    return connect(file);
}

function connect(file, source) {
    const db = new DatabaseSync(file);
    const versions = new WeakMap();
    function transaction(fn) {
        db.exec('BEGIN IMMEDIATE');
        try {
            const result = fn();
            db.exec('COMMIT');
            return result;
        } catch (error) {
            db.exec('ROLLBACK');
            throw error;
        }
    }
    function version(table) {
        return db.prepare('SELECT revision FROM revisions WHERE name=?').get(table).revision;
    }
    function read(table) {
        if (!tables.includes(table)) throw new Error('未知数据表');
        const revision = version(table);
        const rows = db.prepare('SELECT * FROM ' + table + ' ORDER BY position').all();
        const data = table === 'services_config'
            ? Object.fromEntries(rows.map(row => [row.id, deserialize(row.detail)]))
            : rows.map(row => deserialize(row.detail));
        versions.set(data, revision);
        return data;
    }
    function replace(table, data) {
        if (!tables.includes(table)) throw new Error('未知数据表');
        const rows = entries(table, data);
        db.prepare('UPDATE revisions SET revision=revision+1 WHERE name=?').run(table);
        db.prepare('DELETE FROM ' + table + ' WHERE position>=?').run(rows.length);
        const insert = db.prepare('INSERT INTO ' + table + ' (position,id,detail) VALUES (?,?,?) ' +
            'ON CONFLICT(position) DO UPDATE SET id=excluded.id, detail=excluded.detail ' +
            'WHERE detail IS NOT excluded.detail OR id IS NOT excluded.id');
        rows.forEach(([id, row], i) => insert.run(i, id == null ? null : String(id), serialize(row)));
    }
    try {
        db.exec('PRAGMA busy_timeout=5000');
        if (source) transaction(() => {
            db.exec('CREATE TABLE revisions(name TEXT PRIMARY KEY, revision INTEGER NOT NULL) STRICT');
            for (const [name, data] of source) {
                db.prepare('INSERT INTO revisions VALUES (?,0)').run(name);
                db.exec('CREATE TABLE ' + name + ' (position INTEGER PRIMARY KEY, id TEXT, detail BLOB NOT NULL) STRICT');
                db.exec('CREATE INDEX idx_' + name + '_id ON ' + name + '(id)');
                replace(name, data);
                require('node:assert/strict').deepEqual(read(name), data);
            }
            db.exec('PRAGMA user_version=1');
        });
        if (db.prepare('PRAGMA user_version').get().user_version !== 1 ||
            db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw new Error('数据库校验失败');
        for (const name of tables) {
            version(name);
            db.prepare('SELECT position,id,detail FROM ' + name + ' LIMIT 0');
        }
    } catch (error) {
        db.close();
        throw error;
    }
    return {
        read,
        write(table, data, snapshot = data) {
            return transaction(() => {
                // map / 展开创建的新数组需要关联原始读取版本。
                if ((snapshot !== data && !versions.has(snapshot)) ||
                    (versions.has(snapshot) && versions.get(snapshot) !== version(table)))
                    throw new Error('数据已更新，请刷新重试');
                replace(table, data);
                versions.set(data, version(table));
                return true;
            });
        },
        mutate(table, change) {
            return transaction(() => {
                const data = read(table);
                const before = serialize(data);
                const result = change(data);
                if (result && typeof result.then === 'function') throw new Error('订单变更回调不能包含异步操作');
                if (!before.equals(serialize(data))) replace(table, data);
                return result;
            });
        },
        close: () => db.close()
    };
}

module.exports = { openStore, tables };
