> SQLite 版本升级请先阅读 [数据库与迁移](../../backend/QUICK_REFERENCE.md)。以下旧 JSON 备份与回滚流程仅适用于迁移前的版本。数据库开始接收写入后不得直接回退到旧数据文件。

# 运维记录 (Operations and Maintenance)

> 更新日期：2026-11-30
> 项目：低空综合服务平台
> 下方历史部署步骤仅用于追溯，不作为现行执行手册。

## 当前执行台账：用户体系更新前备份

| 项目 | 状态与证据 |
|------|------------|
| 当前已提交版本 | 本地 HEAD 为 `bb059ee`；后端包版本 `1.0.0`；尚无发布 tag |
| 用户体系与密码升级 | 本地代码存在，但尚未提交；包含 RBAC、密码策略、验证码及用户迁移脚本 |
| 发布内容风险 | 本地暂存区含 `.smoke-backend` 密钥副本和测试数据；忽略规则已补，但未自动取消原暂存 |
| 服务器操作能力 | 非交互 SSH 认证失败；用户需在终端输入密码执行服务器步骤 |
| 本轮备份工具 | `scripts/backup-production.sh` 已落盘；Bash 语法检查及 8 项隔离工具桩测试通过；先 `--plan`，维护窗口停写后才执行 `--execute` |
| 生产备份结果 | 待用户执行与回传，不能记为已完成 |
| 版本更新结果 | 尚未执行；备份验证和发布清单确认通过后推进 |
| 数据库范围 | 本批保持 JSON 模式，不执行 PostgreSQL 切换或 `migrate:pg` |

### 第 1 步：上传并预检（不停止服务）

本机 PowerShell 执行，仅传输运维脚本，不覆盖项目代码：

```powershell
scp -P 2202 "D:\low-altitude\develop\dkzhfw-platform\scripts\backup-production.sh" "root@39.172.120.254:/root/backup-production.sh"
ssh -p 2202 root@39.172.120.254
```

服务器上执行：

```bash
bash /root/backup-production.sh --plan
```

预检核对 PM2 入口、JSON 格式、配置路径、Nginx 和磁盘容量。当前已知缺少生产 `.env`，须在后续更新前补齐；缺少配置不等于已确认 JWT 使用公开密钥，需核对实际服务器代码。不得在对话中输出 `.env`、PM2 原始配置或私钥正文。

### 第 2 步：正式备份（需用户确认维护窗口）

预检通过后，由用户确认停写窗口；同时停止工作区内其他写入进程、迁移和导入任务。禁止在备份期间改代码或写静态产物。脚本不会自动停服、启动、拉代码或迁移数据库。

```bash
pm2 stop low-altitude-server
bash /root/backup-production.sh --execute
```

备份输出至 `/root/low-altitude-backups/pre-user-update-<时间戳>-<随机标识>/`，不在 Git 工作区内。覆盖业务 JSON（含账号申请和审计）、上传、线上代码及配置、SSL 文件、后端现有依赖、Nginx 实际静态产物和配置、PM2 配置、Git 对象及未提交差异；图片缓存、普通运行日志、旧备份和本地测试副本不包含在内。敏感原始配置仅保存在权限受控的备份目录。

验收要求：压缩包可读、Git 对象校验通过、JSON 在隔离目录恢复后与源文件一致、`SHA256SUMS` 全部通过、存在 `COMPLETE.txt`。这属于恢复抽检，不代表已演练完整服务恢复；同机备份也不替代异机灾备。

本批尚未准备好发布版本，备份后先恢复原服务，避免长时间等待本地整理：

```bash
pm2 restart low-altitude-server
curl -fsS --connect-timeout 5 --max-time 15 http://127.0.0.1:8090/api/services/config -o /dev/null
```

备份失败且未更新代码或迁移数据时，保持现场、恢复原服务并回传错误；不得把失败目录当作可用回滚点。只回传备份路径和成功/失败摘要，不回传备份内容。只重启目标 PM2 进程，不删除进程或全量恢复 PM2 列表。

### 第 3 步：版本更新前门禁（尚未执行）

- 获得有效备份点后，确认本次发布文件清单；取消误暂存的测试副本需用户确认，不执行 `git add -A`。
- 明确用户体系变更与其他待提交改动的范围，完成测试、用户确认的提交和正式发布 tag；不得部署未提交工作区。
- 使用锁文件和 `npm ci`，保留旧代码、后端依赖和 Nginx 旧产物，更新前核验生产配置。
- 强制验证码上线须同步兼容前后端及小程序，不能让旧客户端无法登录。
- `migrate:rbac` 先预览；正式用户迁移、root 初始化时必须停写，核对角色和业务范围，防止旧缓存回写。
- 换 JWT 密钥会使存量登录态失效，必须事先确认。恢复旧业务数据也会撤销备份后的改密或订单，不得用旧 JSON 静默覆盖新数据。
- 上线验收覆盖旧用户登录、注册、弱密码改密、root 登录、管理员权限与业务数据范围、审计和主要业务读写。通过后记录发布 tag、commit、备份点及结果。

### 证书续期记录的证据边界

此前收到新证书预检与旧证书备份输出：新证书有效至 2027-06-03 UTC，旧证书备份路径已由用户确认。当前对话未收到替换脚本输出及公网指纹验证，状态仍为“切换结果待确认”；不得根据曾提供的命令或历史记忆推断更新成功。

---

## 一、服务器信息

| 项目 | 值 |
|------|-----|
| 域名 | microapp.zndkfx.com |
| 服务器 IP | 39.172.120.254 |
| 部署目录 | /data/low-altitude |
| 后端目录 | /data/low-altitude/backend |
| 后端端口 | 8090 |
| PM2 进程名 | low-altitude-server |

---

## 二、2026-01-20 部署记录

### 2.1 本次更新内容

1. **更新畅行温州 SSO 测试环境配置**
   - 请求地址：`https://dev.jieyisoft.com:11296`
   - SM2 私钥：由受控渠道提供，禁止明文记录
   - SM4 密钥：由受控渠道提供，禁止明文记录

2. **修复 SM4 密钥格式问题**
   - 支持32位hex字符串直接使用
   - 支持16位UTF-8字符串自动转换

3. **新增文件**
   - `backend/test-platform.js` - 平台连通性测试脚本
   - `docs/implementation/用户体系完善工作计划.md` - 工作计划文档

### 2.2 历史部署步骤（已废弃，禁止照此执行）

此记录保留用于追溯。删除锁文件、直接拉分支最新提交和以 stash 混合运行数据不符合现行规范。

```bash
# 1. 进入项目目录
cd /data/low-altitude

# 2. 备份并拉取代码
git stash
git pull

# 3. 进入后端目录
cd backend

# 4. 安装依赖（重要：确保所有依赖安装完整）
rm -rf node_modules package-lock.json
npm install

# 如果缺少依赖，手动安装：
npm install axios cors sm-crypto pg xlsx lowdb multer express body-parser jsonwebtoken bcryptjs

# 5. 重启服务
pm2 delete low-altitude-server
PORT=8090 pm2 start index.js --name "low-altitude-server" --cwd /data/low-altitude/backend
pm2 save

# 6. 验证服务
pm2 status
pm2 logs low-altitude-server --lines 5
curl http://localhost:8090/api/services/config
```

### 2.3 遇到的问题

| 问题 | 原因 | 解决方案 |
|------|------|---------|
| git pull 冲突 | 服务器有本地修改的数据文件 | `git stash` 暂存后再 pull |
| MODULE_NOT_FOUND | npm install 未完整安装依赖 | 手动安装缺失的包 |
| PM2 使用旧配置 | PM2 缓存了旧的工作目录 | 删除进程后用 `--cwd` 重新创建 |

---

## 三、畅行温州 SSO 对接

### 3.1 SSO 入口地址

给畅行温州配置的入口地址：
```
https://microapp.zndkfx.com/sso/login
```

参数名：`jyauthcode`

完整 URL 格式：
```
https://microapp.zndkfx.com/sso/login?jyauthcode={authcode}
```

### 3.2 SSO 流程

1. 用户在畅行温州App点击入口
2. 畅行温州App获取临时授权码
3. WebView 打开 `https://microapp.zndkfx.com/sso/login?jyauthcode=xxx`
4. 后端重定向到 `/#/home?authcode=xxx`
5. 前端检测 authcode，调用 `/api/sso/login`
6. 后端验证授权码，返回用户信息和 JWT
7. 用户自动登录

### 3.3 测试环境配置

> 更新日期：2026-01-20

| 配置项 | 值 |
|--------|-----|
| 平台地址 | https://dev.jieyisoft.com:11296 |
| joininstid | 00000015 |
| authinstid | 00000015 |
| instid | 00000001 |
| mchntid | 150000150001 |
| chnlid | 03 |
| SM2 私钥 | 由受控渠道提供，禁止入库 |
| SM4 密钥 | 由受控渠道提供，禁止入库 |

移除正文中的凭据不代表 Git 历史中的副本已清除；须核实使用范围并与第三方协调轮换。

### 3.4 连通性测试

```bash
cd /data/low-altitude/backend
node test-platform.js

# 带 authcode 测试
node test-platform.js <authcode>
```

---

## 四、常用运维命令

### 4.1 服务管理

```bash
# 查看服务状态
pm2 status

# 查看日志
pm2 logs low-altitude-server --lines 20

# 只看错误日志
pm2 logs low-altitude-server --err --lines 20

# 重启服务
pm2 restart low-altitude-server

# 停止服务
pm2 stop low-altitude-server

# 删除服务
pm2 delete low-altitude-server

# 启动服务
PORT=8090 pm2 start index.js --name "low-altitude-server" --cwd /data/low-altitude/backend

# 保存 PM2 配置
pm2 save
```

### 4.2 历史代码更新（已废弃，禁止照此执行）

下面为旧操作记录，不作为发布命令。现行更新须通过本文开头的备份与版本门禁，不使用 stash 搬动运行数据，不直接部署分支最新提交。

```bash
cd /data/low-altitude
git stash          # 暂存本地修改
git pull           # 拉取最新代码
git stash pop      # 恢复本地修改（可选）

cd backend
npm install        # 安装依赖
pm2 restart low-altitude-server
```

### 4.3 历史前端构建与部署（已废弃）

线上实际静态入口位于 `lacomnginx2:/usr/share/nginx/html`，不只依赖 `backend/public`。更新前须保存该目录的实际产物，按确定发布版本部署；下方旧记录不能直接用于覆盖线上目录。

```bash
# 本地构建
cd frontend/h5
npm install
npm run build

# 将 dist 内容复制到服务器
# backend/public/ 目录
```

### 4.4 历史 Nginx 配置示例（不代表当前线上配置）

已确认线上证书文件名为 `microapp.zndkfx.com.pem` / `microapp.zndkfx.com.key`，通过宿主机目录只读挂载。更新前以 `lacomnginx2` 实际配置为准，不应用下方示例覆盖共享网关。

```nginx
server {
    listen 443 ssl;
    server_name microapp.zndkfx.com;

    ssl_certificate /etc/nginx/cert/zndkfx.com.pem;
    ssl_certificate_key /etc/nginx/cert/zndkfx.com.key;

    location / {
        proxy_pass http://127.0.0.1:8090;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
}
```

---

## 五、待完成事项

- [ ] 服务器依赖安装完成后验证服务正常
- [ ] 前端重新构建并部署
- [ ] 与畅行温州联调测试 SSO
- [ ] Phase 1：管理员登录入口开发

---

## 六、相关文档

- [用户体系完善工作计划](./用户体系完善工作计划.md)
- [畅行温州接入文档](../畅行温州接入文档.md)
- [后端部署说明](../../backend/部署说明.md)
