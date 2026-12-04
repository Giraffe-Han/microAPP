/**
 * 认证和权限中间件
 */
const jwt = require('jsonwebtoken');
const { config } = require('../config');
const { logger } = require('../logger');
const { readUsersDB } = require('../storage');
const { toPublicUser, hasPermission } = require('../permissions');

function readBearerToken(req) {
  const authHeader = req.headers.authorization || '';
  return authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
}

/**
 * 校验访问令牌并按 sub 从用户表加载最新账号
 * 角色/权限一律以数据库为准，令牌里的 role 仅作兼容保留
 */
async function loadUserFromToken(token) {
  const payload = jwt.verify(token, config.jwt.secret);
  // refresh token 只能用于 /api/auth/refresh，不能当访问令牌使用
  if (payload.type === 'refresh') {
    const err = new Error('refresh token used as access token');
    err.name = 'JsonWebTokenError';
    throw err;
  }
  const users = await readUsersDB();
  return users.find(u => u.id === payload.sub) || null;
}

/**
 * 验证 JWT Token 有效性
 */
async function authRequired(req, res, next) {
  const token = readBearerToken(req);
  if (!token) {
    return res.status(401).json({ success: false, message: '未登录或登录已过期' });
  }

  try {
    const user = await loadUserFromToken(token);
    if (!user) {
      return res.status(401).json({ success: false, message: '用户不存在或登录已失效' });
    }
    req.user = toPublicUser(user);
    next();
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({ success: false, message: '令牌已过期', code: 'TOKEN_EXPIRED' });
    }
    logger.debug('JWT verification failed', { error: err.message });
    return res.status(401).json({ success: false, message: '登录已过期，请重新登录' });
  }
}

/**
 * 可选认证 - 如果有 token 则验证,没有则跳过
 */
async function optionalAuth(req, res, next) {
  const token = readBearerToken(req);
  if (!token) return next();

  try {
    const user = await loadUserFromToken(token);
    if (user) req.user = toPublicUser(user);
  } catch (err) {
    // Token 无效,但不阻塞请求
    logger.debug('Optional auth failed', { error: err.message });
  }
  next();
}

/**
 * 验证用户角色（历史接口兼容，新代码请使用 permissionRequired）
 */
function roleRequired(allowedRoles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ success: false, message: '未认证' });
    }
    if (!allowedRoles.includes(req.user.role)) {
      logger.warn('Unauthorized role access attempt', {
        userId: req.user.id,
        role: req.user.role,
        requiredRoles: allowedRoles,
        path: req.originalUrl
      });
      return res.status(403).json({ success: false, message: '权限不足' });
    }
    next();
  };
}

/**
 * 验证功能权限，传入多个权限点时需全部具备
 * 被管理员重置过密码、或密码不符合现行规则、尚未自行改密的账号暂不允许使用后台权限
 */
function permissionRequired(...permissions) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ success: false, message: '未登录或登录已过期' });
    }
    const missing = permissions.filter(p => !hasPermission(req.user, p));
    if (missing.length) {
      logger.warn('Permission denied', {
        userId: req.user.id,
        role: req.user.role,
        missing,
        path: req.originalUrl
      });
      return res.status(403).json({ success: false, message: '无权限访问' });
    }
    if (req.user.mustChangePassword === true) {
      return res.status(403).json({
        success: false,
        code: 'MUST_CHANGE_PASSWORD',
        message: '请先设置新密码后再使用管理功能'
      });
    }
    next();
  };
}

/**
 * 请求速率限制 (简单实现)
 * 依赖 app 设置 trust proxy 后 req.ip 才是真实客户端地址
 */
const rateLimitMap = new Map();
let rateLimiterSeq = 0;

function rateLimit(options = {}) {
  const {
    windowMs = 15 * 60 * 1000, // 15分钟
    maxRequests = 100
  } = options;
  // 每个限流器实例独立计数，避免不同接口共用一个额度
  const limiterId = ++rateLimiterSeq;

  return (req, res, next) => {
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const key = `${limiterId}|${ip}`;
    const now = Date.now();
    const windowStart = now - windowMs;

    const requests = (rateLimitMap.get(key) || []).filter(time => time > windowStart);

    if (requests.length >= maxRequests) {
      logger.warn('Rate limit exceeded', { ip, path: req.originalUrl, requests: requests.length });
      return res.status(429).json({
        success: false,
        message: '请求过于频繁,请稍后重试'
      });
    }

    requests.push(now);
    rateLimitMap.set(key, requests);
    next();
  };
}

/**
 * 登录失败计数：按账号与按IP分别统计，只统计失败次数
 * 账号维度防止针对单个账号的暴力破解，IP 维度防止撞库
 */
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES_PER_ACCOUNT = parseInt(process.env.LOGIN_MAX_FAILURES_PER_ACCOUNT) || 5;
const LOGIN_MAX_FAILURES_PER_IP = parseInt(process.env.LOGIN_MAX_FAILURES_PER_IP) || 30;
const loginFailureMap = new Map();

function recentFailures(key, now = Date.now()) {
  return (loginFailureMap.get(key) || []).filter(time => time > now - LOGIN_WINDOW_MS);
}

function checkLoginAllowed(ip, account) {
  const now = Date.now();
  const checks = [
    { key: `acct:${String(account).toLowerCase()}`, max: LOGIN_MAX_FAILURES_PER_ACCOUNT },
    { key: `ip:${ip}`, max: LOGIN_MAX_FAILURES_PER_IP }
  ];
  for (const { key, max } of checks) {
    const failures = recentFailures(key, now);
    if (failures.length >= max) {
      const retryAfterMs = failures[0] + LOGIN_WINDOW_MS - now;
      return { ok: false, retryAfterMinutes: Math.max(1, Math.ceil(retryAfterMs / 60000)) };
    }
  }
  return { ok: true };
}

function recordLoginFailure(ip, account) {
  const now = Date.now();
  for (const key of [`acct:${String(account).toLowerCase()}`, `ip:${ip}`]) {
    const failures = recentFailures(key, now);
    failures.push(now);
    loginFailureMap.set(key, failures);
  }
}

function clearLoginFailures(account) {
  loginFailureMap.delete(`acct:${String(account).toLowerCase()}`);
}

/**
 * 定期清理速率限制数据
 */
setInterval(() => {
  const now = Date.now();
  const windowMs = 15 * 60 * 1000;

  for (const [key, requests] of rateLimitMap.entries()) {
    const recent = requests.filter(time => time > now - windowMs);
    if (recent.length === 0) {
      rateLimitMap.delete(key);
    } else {
      rateLimitMap.set(key, recent);
    }
  }
  for (const [key] of loginFailureMap.entries()) {
    const recent = recentFailures(key, now);
    if (recent.length === 0) {
      loginFailureMap.delete(key);
    } else {
      loginFailureMap.set(key, recent);
    }
  }
}, 60 * 1000).unref(); // 每分钟清理一次，不阻止脚本进程退出

module.exports = {
  authRequired,
  optionalAuth,
  roleRequired,
  permissionRequired,
  rateLimit,
  checkLoginAllowed,
  recordLoginFailure,
  clearLoginFailures
};
