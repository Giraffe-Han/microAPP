/**
 * 安全配置管理
 * 集中管理所有敏感配置,避免硬编码
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const LEGACY_DEFAULT_JWT_SECRET = 'change-this-to-random-string-in-production';

/**
 * JWT 密钥来源：优先环境变量 JWT_SECRET；未配置时在本地生成随机密钥并持久化到文件，
 * 保证不会再使用代码内的公开默认值（可被任意人用来伪造令牌）。
 * 密钥文件已加入 .gitignore，重启后保持不变，已登录用户无需重新登录。
 */
function resolveJwtSecret() {
  const fromEnv = process.env.JWT_SECRET;
  if (fromEnv && fromEnv !== LEGACY_DEFAULT_JWT_SECRET) {
    if (process.env.RELEASE_MODE === '1' && (fromEnv.length < 32 || new Set(fromEnv).size < 12 || /change-this|example|replace|changeme/i.test(fromEnv))) throw new Error('发布 JWT_SECRET 未达到强随机密钥要求');
    return { secret: fromEnv, source: 'env' };
  }

  if (process.env.RELEASE_MODE === '1') throw new Error('发布模式必须显式配置强 JWT_SECRET');
  const secretFile = process.env.JWT_SECRET_FILE || path.join(__dirname, '.jwt-secret');
  try {
    if (fs.existsSync(secretFile)) {
      const stored = fs.readFileSync(secretFile, 'utf8').trim();
      if (stored.length >= 32) return { secret: stored, source: 'file' };
    }
    const generated = crypto.randomBytes(48).toString('hex');
    fs.writeFileSync(secretFile, generated, { mode: 0o600 });
    return { secret: generated, source: 'file' };
  } catch (err) {
    // 文件不可写时退化为进程内随机密钥：安全但重启后需重新登录
    return { secret: crypto.randomBytes(48).toString('hex'), source: 'ephemeral', error: err.message };
  }
}

const jwtSecret = resolveJwtSecret();

function finiteNumber(value, fallback, min, max = Number.MAX_SAFE_INTEGER) {
  const number = Number(value);
  return Number.isFinite(number) && value !== undefined && value !== '' ? Math.max(min, Math.min(max, number)) : fallback;
}

// 从环境变量读取配置,提供安全的默认值
const config = {
  // JWT 配置
  jwt: {
    secret: jwtSecret.secret,
    secretSource: jwtSecret.source,
    accessTokenTTL: process.env.ACCESS_TOKEN_TTL || '30m',
    refreshTokenTTL: process.env.REFRESH_TOKEN_TTL || '7d'
  },

  // 微信配置
  wechat: {
    // 小程序配置
    appId: process.env.WX_APPID || '',
    appSecret: process.env.WX_SECRET || '',
    // 公众号配置(用于H5网页授权登录)
    mpAppId: process.env.WX_MP_APPID || '',
    mpAppSecret: process.env.WX_MP_SECRET || ''
  },

  // SSO 配置
  sso: {
    apiUrl: process.env.SSO_API_URL || '',
    apiKey: process.env.SSO_API_KEY || ''
  },

  // 图形验证码配置（登录、注册、发送短信验证码）
  captcha: {
    // 设为 0 可关闭图形验证（仅建议本地调试使用）
    enabled: process.env.CAPTCHA_ENABLED !== '0',
    length: parseInt(process.env.CAPTCHA_LENGTH) || 4,
    ttl: parseInt(process.env.CAPTCHA_TTL_MS) || 3 * 60 * 1000
  },

  // 短信验证码配置
  sms: {
    // log: 仅写日志的模拟通道；aliyun / tencent 待接入
    provider: process.env.SMS_PROVIDER || 'log',
    // 设为 1 后注册除图形码外还强制校验短信验证码
    requireOnRegister: process.env.SMS_REQUIRE_ON_REGISTER === '1',
    codeLength: parseInt(process.env.SMS_CODE_LENGTH) || 6,
    codeTTL: parseInt(process.env.SMS_CODE_TTL_MS) || 5 * 60 * 1000,
    resendInterval: parseInt(process.env.SMS_RESEND_INTERVAL_MS) || 60 * 1000,
    // 仅显式开启时接口回传验证码（本地联调用），未设置 NODE_ENV 的服务器不会回传
    exposeDevCode: process.env.SMS_EXPOSE_DEV_CODE === '1' || process.env.NODE_ENV === 'development',
    aliyun: {
      accessKeyId: process.env.SMS_ALIYUN_ACCESS_KEY_ID || '',
      accessKeySecret: process.env.SMS_ALIYUN_ACCESS_KEY_SECRET || '',
      signName: process.env.SMS_ALIYUN_SIGN_NAME || '',
      templateCode: process.env.SMS_ALIYUN_TEMPLATE_CODE || ''
    },
    tencent: {
      secretId: process.env.SMS_TENCENT_SECRET_ID || '',
      secretKey: process.env.SMS_TENCENT_SECRET_KEY || '',
      sdkAppId: process.env.SMS_TENCENT_SDK_APP_ID || '',
      signName: process.env.SMS_TENCENT_SIGN_NAME || '',
      templateId: process.env.SMS_TENCENT_TEMPLATE_ID || ''
    }
  },

  // 数据库配置
  database: {
    usePostgres: process.env.USE_POSTGRES === '1',
    pg: {
      host: process.env.PG_HOST || '127.0.0.1',
      port: parseInt(process.env.PG_PORT) || 5432,
      user: process.env.PG_USER || 'postgres',
      password: process.env.PG_PASSWORD || '',
      database: process.env.PG_DATABASE || 'lowaltitude',
      ssl: process.env.PG_SSL === 'true'
    }
  },

  // 物流对接默认关闭；来源标识由双方约定，不使用示例标识。
  logistics: {
    enabled: process.env.LOGISTICS_ENABLED === '1',
    baseUrl: process.env.LOGISTICS_BASE_URL || '',
    sourceSystem: (process.env.LOGISTICS_SOURCE_SYSTEM || '').trim(),
    timeoutMs: finiteNumber(process.env.LOGISTICS_TIMEOUT_MS, 5000, 1000, 15000),
    pollIntervalMs: finiteNumber(process.env.LOGISTICS_POLL_INTERVAL_MS, 60000, 10000, 2147483647),
    autoCompleteHours: finiteNumber(process.env.MEDICAL_AUTO_COMPLETE_HOURS, 24, 1),
    contactName: process.env.LOGISTICS_CONTACT_NAME || '',
    contactPhone: process.env.LOGISTICS_CONTACT_PHONE || ''
  },

  // 文件上传配置
  upload: {
    dir: require('./runtimePaths').resolvePaths().UPLOAD_DIR,
    maxSize: parseInt(process.env.MAX_FILE_SIZE) || 50 * 1024 * 1024, // 50MB
    allowedTypes: (process.env.ALLOWED_FILE_TYPES || 'image/jpeg,image/png,image/gif,video/mp4').split(',')
  },

  // 服务器配置
  server: {
    port: parseInt(process.env.PORT) || 3000,
    env: process.env.NODE_ENV || 'development',
    // 反向代理信任范围：默认只信任本机与内网地址（Nginx 容器 172.17.x）传来的 X-Forwarded-For
    trustProxy: process.env.TRUST_PROXY || 'loopback, linklocal, uniquelocal',
    corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:5173',
    baseUrl: process.env.BASE_URL || 'http://localhost:3000',
    frontendUrl: process.env.FRONTEND_URL || 'http://localhost:5173'
  },

  // SM2 加密配置
  sm2: {
    privateKey: process.env.SM2_PRIVATE_KEY || '',
    publicKey: process.env.SM2_PUBLIC_KEY || ''
  }
};

// 验证关键配置
function validateConfig() {
  const warnings = [];

  if (config.jwt.secretSource === 'ephemeral') {
    warnings.push('WARNING: JWT secret file is not writable, using an in-memory secret. Users must re-login after restart. Set JWT_SECRET in .env.');
  }

  if (!config.wechat.appId || !config.wechat.appSecret) {
    warnings.push('WARNING: WeChat app credentials not configured. WeChat login will not work.');
  }

  if (!config.wechat.mpAppId || !config.wechat.mpAppSecret) {
    warnings.push('WARNING: WeChat MP credentials not configured. WeChat MP OAuth will not work.');
  }

  if (config.logistics.enabled) {
    let url;
    try { url = new URL(config.logistics.baseUrl); } catch { throw new Error('启用物流对接时必须配置 LOGISTICS_BASE_URL'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('物流地址必须为不含凭据和查询参数的 HTTP/HTTPS 地址');
    if (!config.logistics.sourceSystem.trim()) throw new Error('启用物流对接时必须配置 LOGISTICS_SOURCE_SYSTEM');
    if (url.protocol === 'http:') warnings.push('物流接口按当前文档使用 HTTP 无鉴权，配送信息存在明文传输风险；请限制访问并按平台通知升级 HTTPS 和签名。');
  }

  if (config.server.env === 'production') {
    if (config.jwt.secret.length < 32) {
      throw new Error('JWT_SECRET must be at least 32 characters in production');
    }
    if (!config.captcha.enabled) {
      warnings.push('WARNING: CAPTCHA_ENABLED=0 in production. Login/register are not protected against automated attempts.');
    }
  }

  return {
    valid: warnings.length === 0 || config.server.env !== 'production',
    warnings
  };
}

// 打印配置信息(隐藏敏感信息)
function printConfig() {
  console.log('=== Configuration ===');
  console.log(`Environment: ${config.server.env}`);
  console.log(`Port: ${config.server.port}`);
  console.log(`Database: ${config.database.usePostgres ? 'PostgreSQL' : 'JSON File'}`);
  console.log(`JWT Secret: ${config.jwt.secretSource === 'env' ? 'from JWT_SECRET' : config.jwt.secretSource === 'file' ? 'from .jwt-secret file' : 'ephemeral'}`);
  console.log(`WeChat AppID: ${config.wechat.appId ? 'configured' : 'not set'}`);
  console.log(`WeChat MP AppID: ${config.wechat.mpAppId ? 'configured' : 'not set'}`);
  console.log(`Captcha (login/register): ${config.captcha.enabled ? 'enabled' : 'disabled'}`);
  console.log(`SMS Provider: ${config.sms.provider}`);
  console.log('=====================');
}

module.exports = {
  config,
  validateConfig,
  printConfig
};
