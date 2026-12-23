// 隔离测试：使用合成数据和工具桩，不连接服务器、不触碰真实用户或密钥。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const workspace = path.resolve(__dirname, '..');
const script = path.join(__dirname, 'backup-production.sh');
const bash = process.env.BACKUP_TEST_BASH || (process.platform === 'win32'
  ? 'C:/Program Files/Git/bin/bash.exe' : '/bin/bash');

function fixture(options = {}) {
  const parent = path.join(workspace, '.smoke-backend');
  fs.mkdirSync(parent, { recursive: true });
  const base = fs.mkdtempSync(path.join(parent, 'backup-fixture-'));
  const root = path.join(base, 'project');
  const output = path.join(base, 'backups');
  const bin = path.join(base, 'bin');
  const staticDir = path.join(base, 'static');
  function write(relative, content) {
    const target = path.join(base, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, { mode: 0o700 });
  }
  write('project/backend/index.js', '// 隔离入口，不运行应用\n');
  write('project/backend/users.json', options.invalidJson ? '{not-json' : '[{"id":"synthetic-user"}]');
  write('project/backend/audit_logs.json', '[]');
  write('project/backend/account_requests.json', '[]');
  write('project/backend/package.json', '{"version":"1.0.0"}');
  write('project/backend/node_modules/dotenv/index.js', 'exports.parse = text => Object.fromEntries(String(text).trim().split(/\\n/).filter(Boolean).map(line => line.split("=")));\n');
  write('project/backend/public/uploads/synthetic.txt', '合成上传文件\n');
  write('project/docs/ssl cert/microapp.zndkfx.com.pem', '合成证书占位文件，非真实证书\n');
  write('project/docs/ssl cert/microapp.zndkfx.com.key', '合成私钥占位文件，非真实凭证\n');
  write('static/index.html', '<html>合成前端产物</html>');
  if (options.filePostgres) write('project/backend/.env', 'USE_POSTGRES=1\n');
  if (options.secret) write('project/backend/.jwt-secret', 'SYNTHETIC_NOT_A_CREDENTIAL');
  const pm2 = [{ name: 'low-altitude-server', pm2_env: {
    status: options.status || 'stopped',
    pm_cwd: path.join(root, 'backend'),
    pm_exec_path: path.join(root, 'backend/index.js'),
    ...(options.postgres ? { USE_POSTGRES: '1' } : {}),
    JWT_SECRET: 'SYNTHETIC_NOT_A_CREDENTIAL'
  } }];
  write('pm2.json', JSON.stringify(pm2));
  write('bin/id', '#!/usr/bin/env bash\nprintf "0\\n"\n');
  // Windows 沙箱不能模拟 Linux root/chmod；只对测试目录创建操作替身。
  if (process.platform === 'win32') {
    write('bin/install', '#!/usr/bin/env bash\n[ "$1" = -d ] || exit 1\nmkdir -p -- "${@: -1}"\n');
  }
  write('bin/df', '#!/usr/bin/env bash\nprintf "Filesystem 1024-blocks Used Available Capacity Mounted\\nfixture 999999999 1 ' + (options.lowSpace ? '1' : '999999998') + ' 1%% /\\n"\n');
  write('bin/pm2', '#!/usr/bin/env node\nprocess.stdout.write(require("fs").readFileSync(process.env.BACKUP_FIXTURE + "/pm2.json"));\n');
  write('bin/git', `#!/usr/bin/env bash
shift 2
case "$1" in
    rev-parse) printf '1111111111111111111111111111111111111111\\n' ;;
    status|diff) exit 0 ;;
    bundle)
        case "$2" in
            create) printf '合成 Git 对象工具桩\\n' > "$3" ;;
            verify) exit 0 ;;
            *) exit 1 ;;
        esac ;;
    *) exit 1 ;;
esac
`);
  write('bin/docker', `#!/usr/bin/env bash
case "$1" in
    inspect) printf '[]\\n' ;;
    exec)
        case "$3" in
            nginx) printf '合成 Nginx 配置检查通过\\n' ;;
            du) printf '1\\t/usr/share/nginx/html\\n' ;;
            tar)
                [ "\u0024{BACKUP_FAIL_STATIC:-0}" = 0 ] || exit 9
                static="$BACKUP_STATIC"
                if command -v cygpath >/dev/null; then static=$(cygpath -u "$static"); fi
                tar -cf - -C "$static" . | gzip -c ;;
            *) exit 1 ;;
        esac ;;
    *) exit 1 ;;
esac
`);
  return { base, root, output, bin, staticDir };
}

function run(f, mode, extra = {}) {
  const normalized = value => value.replace(/\\/g, '/');
  // 路径在 Bash 内转换，工具桩仅作用于此子进程。
  const result = spawnSync(bash, ['-c',
    'bin="$BACKUP_BIN"; root="$3"; out="$4"; if command -v cygpath >/dev/null; then bin=$(cygpath -u "$bin"); root=$(cygpath -u "$root"); out=$(cygpath -u "$out"); fi; export PATH="$bin:$PATH"; exec bash "$1" "$2" --root "$root" --backup-root "$out"',
    'backup-test', normalized(script), mode, normalized(f.root), normalized(f.output)], {
    encoding: 'utf8', timeout: 60000,
    env: { ...process.env, BACKUP_BIN: f.bin, BACKUP_FIXTURE: f.base,
      BACKUP_STATIC: normalized(f.staticDir), ...extra }
  });
  assert.equal(result.error, undefined, String(result.error));
  assert.ok(!(result.stdout + result.stderr).includes('SYNTHETIC_NOT_A_CREDENTIAL'), '禁止输出配置或密钥正文');
  return result;
}

test('预检允许在线服务且不生成正式备份', () => {
  const f = fixture({ status: 'online' });
  const result = run(f, '--plan');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(fs.existsSync(f.output), false);
  assert.match(result.stdout, /未建立正式备份/);
});

test('正式备份拒绝在线服务，不自动停服', () => {
  const f = fixture({ status: 'online' });
  const result = run(f, '--execute');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /必须先停止/);
  assert.equal(fs.existsSync(f.output), false);
});

for (const options of [{ postgres: true }, { filePostgres: true }, { lowSpace: true }]) {
  test('预检拒绝不符合范围或容量条件：' + JSON.stringify(options), () => {
    const f = fixture(options);
    const result = run(f, '--plan');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, options.lowSpace ? /空间不足/ : /PostgreSQL 已启用/);
    assert.equal(fs.existsSync(f.output), false);
  });
}

test('停写备份包含业务文件与产物，校验通过才生成完成标记', () => {
  const f = fixture({ secret: true });
  const result = run(f, '--execute');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const dirs = fs.readdirSync(f.output);
  assert.equal(dirs.length, 1);
  const out = path.join(f.output, dirs[0]);
  for (const name of ['project.tar.gz', 'backend-dependencies.tar.gz', 'nginx-static.tar.gz',
    'pm2-private.json', 'SHA256SUMS', 'json-check.json', 'COMPLETE.txt']) {
    assert.ok(fs.existsSync(path.join(out, name)), name);
  }
  const records = JSON.parse(fs.readFileSync(path.join(out, 'json-check.json'), 'utf8'));
  assert.ok(records.some(r => r.file === 'account_requests.json'));
  assert.ok(records.some(r => r.file === 'audit_logs.json'));
});

test('无效 JSON 不能获得备份完成标记', () => {
  const f = fixture({ invalidJson: true });
  const result = run(f, '--execute');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /JSON 解析失败/);
  if (fs.existsSync(f.output)) {
    for (const dir of fs.readdirSync(f.output)) assert.equal(fs.existsSync(path.join(f.output, dir, 'COMPLETE.txt')), false);
  }
});

test('Nginx 静态产物备份失败不生成完成标记', () => {
  const f = fixture();
  const result = run(f, '--execute', { BACKUP_FAIL_STATIC: '1' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /备份失败，勿更新或迁移/);
  for (const dir of fs.readdirSync(f.output)) assert.equal(fs.existsSync(path.join(f.output, dir, 'COMPLETE.txt')), false);
});
