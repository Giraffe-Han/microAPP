// 仅向空 PostgreSQL 库迁移已校验的 SQLite 快照，避免用过期 JSON 覆盖线上记录。
const fs = require('node:fs');
const path = require('node:path');
const { loadEnvironment, resolvePaths } = require('../runtimePaths');
loadEnvironment();
const { USE_POSTGRES, ensureJsonStoreTable, withTransaction } = require('./pg');
const { openStore, tables } = require('./sqlite');

async function migrate() {
    const paths = resolvePaths();
    if (!USE_POSTGRES || !fs.existsSync(path.join(paths.DATA_DIR, 'microapp.sqlite'))) {
        throw new Error('请先初始化 SQLite，停写后设置 USE_POSTGRES=1 并配置 PostgreSQL 连接');
    }
    const source = openStore(paths);
    try {
        await ensureJsonStoreTable();
        await withTransaction(async client => {
            await client.query('LOCK TABLE json_store IN EXCLUSIVE MODE');
            if ((await client.query('SELECT 1 FROM json_store LIMIT 1')).rowCount) throw new Error('目标库已有记录，拒绝覆盖');
            for (const key of tables) {
                const data = JSON.stringify(source.read(key));
                const result = await client.query('INSERT INTO json_store(key,data) VALUES ($1,$2::jsonb) RETURNING data', [key, data]);
                require('node:assert/strict').deepEqual(result.rows[0].data, JSON.parse(data));
            }
        });
    } finally { source.close(); }
}
migrate().then(() => process.exit(0), err => {
    console.error('迁移失败', err.code || err.name);
    process.exit(1);
});
