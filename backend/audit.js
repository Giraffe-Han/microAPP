/**
 * 操作审计日志
 * 记录后台敏感操作（谁、何时、从哪个IP、对什么、做了什么），供 root/平台管理员追溯
 */
const { randomUUID } = require('crypto');
const { logger } = require('./logger');
const { readAuditLogsDB, writeAuditLogsDB } = require('./storage');

// 只保留最近的若干条，避免整表读写过大
const MAX_AUDIT_LOGS = parseInt(process.env.AUDIT_LOG_MAX) || 5000;

const AUDIT_ACTIONS = {
  'auth.login': '后台账号登录',
  'auth.login_failed': '后台账号登录失败',
  'auth.change_password': '修改密码',
  'user.create': '新建后台账号',
  'user.update': '编辑用户信息',
  'user.role': '调整角色/数据范围',
  'user.reset_password': '重置密码',
  'user.cancel': '注销账号',
  'application.update': '处理服务申请',
  'application.export': '导出服务申请',
  'service.config': '修改服务配置',
  'case.change': '修改案例/分类',
  'review.moderate': '审核/删除评价',
  'system.settings': '修改系统设置',
  'agreement.edit': '编辑协议',
  'account_request.handle': '处理账号申请',
  'root.init': '初始化 root 账号',
  'rbac.migrate': '权限数据迁移'
};

// 串行写入，防止并发的读-改-写互相覆盖
let writeChain = Promise.resolve();

function appendAuditLog(entry) {
  const record = {
    id: randomUUID(),
    time: new Date().toISOString(),
    ...entry
  };
  writeChain = writeChain
    .then(async () => {
      const logs = await readAuditLogsDB();
      const list = Array.isArray(logs) ? logs : [];
      list.push(record);
      const trimmed = list.length > MAX_AUDIT_LOGS ? list.slice(list.length - MAX_AUDIT_LOGS) : list;
      await writeAuditLogsDB(trimmed);
    })
    .catch(err => {
      // 审计写入失败不能影响业务请求，但要留痕
      logger.error('Audit log write failed', { error: err.message, action: record.action });
    });
  return writeChain;
}

/**
 * 在请求上下文中记录审计日志
 * @param {object} req express 请求（取操作人与IP）
 * @param {string} action AUDIT_ACTIONS 中的 key
 * @param {object} info { targetType, targetId, detail, actor }，actor 缺省取 req.user
 */
function audit(req, action, info = {}) {
  const actor = info.actor || req?.user || null;
  return appendAuditLog({
    action,
    actorId: actor?.id || null,
    actorName: actor?.name || actor?.username || actor?.phone || '',
    actorRole: actor?.role || '',
    ip: req?.ip || '',
    targetType: info.targetType || '',
    targetId: info.targetId != null ? String(info.targetId) : '',
    detail: info.detail || {}
  });
}

module.exports = {
  AUDIT_ACTIONS,
  audit,
  appendAuditLog
};
