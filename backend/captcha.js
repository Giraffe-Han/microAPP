/**
 * 图形验证码
 * 字形由随机扰动的笔画路径绘制（不使用 <text>），再经 sharp 栅格化为 PNG 返回，
 * 脚本无法直接从响应内容中读出验证码；sharp 不可用时回退为 SVG
 */
const crypto = require('crypto');
const { config } = require('./config');
const { logger } = require('./logger');

// 剔除易混淆字符 0/O/1/I/L/Z/2
const CHARS = '3456789ABCDEFGHJKMNPQRSTUVWXY';

// 笔画字库：每个字符由若干折线组成，坐标基于 4×6 网格（y 轴向下）
const GLYPHS = {
  3: [[[0, 0.6], [1, 0], [3, 0], [4, 0.9], [4, 2], [3, 2.9], [1.6, 2.9]], [[3, 2.9], [4, 3.9], [4, 5.1], [3, 6], [1, 6], [0, 5.4]]],
  4: [[[3, 6], [3, 0], [0, 4], [4, 4]]],
  5: [[[4, 0], [0.5, 0], [0.2, 2.7], [2.6, 2.5], [4, 3.4], [4, 5], [3, 6], [1, 6], [0, 5.2]]],
  6: [[[3.6, 0], [1.6, 0.5], [0.2, 2.4], [0, 4.5], [1, 6], [3, 6], [4, 5], [4, 3.9], [3, 3], [1, 3], [0.1, 3.8]]],
  7: [[[0, 0], [4, 0], [1.4, 6]]],
  8: [[[2, 3], [0.5, 2.3], [0.5, 0.8], [2, 0], [3.5, 0.8], [3.5, 2.3], [2, 3], [0.2, 3.9], [0.2, 5.3], [2, 6], [3.8, 5.3], [3.8, 3.9], [2, 3]]],
  9: [[[3.9, 2.2], [3, 3], [1, 3], [0, 2.2], [0, 0.8], [1, 0], [3, 0], [4, 1], [4, 3], [3.2, 5], [1, 6]]],
  A: [[[0, 6], [2, 0], [4, 6]], [[0.7, 4], [3.3, 4]]],
  B: [[[0, 0], [0, 6], [3, 6], [4, 5.2], [4, 3.8], [3, 3], [0, 3]], [[0, 0], [2.8, 0], [3.7, 0.8], [3.7, 2.2], [2.8, 3]]],
  C: [[[4, 0.8], [3, 0], [1, 0], [0, 1.2], [0, 4.8], [1, 6], [3, 6], [4, 5.2]]],
  D: [[[0, 0], [0, 6], [2.5, 6], [4, 4.5], [4, 1.5], [2.5, 0], [0, 0]]],
  E: [[[4, 0], [0, 0], [0, 6], [4, 6]], [[0, 3], [3, 3]]],
  F: [[[4, 0], [0, 0], [0, 6]], [[0, 3], [3, 3]]],
  G: [[[4, 0.8], [3, 0], [1, 0], [0, 1.2], [0, 4.8], [1, 6], [3, 6], [4, 5], [4, 3.5], [2.2, 3.5]]],
  H: [[[0, 0], [0, 6]], [[4, 0], [4, 6]], [[0, 3], [4, 3]]],
  J: [[[1.5, 0], [4, 0]], [[3, 0], [3, 5], [2, 6], [1, 6], [0, 5]]],
  K: [[[0, 0], [0, 6]], [[4, 0], [0, 3.6]], [[1.3, 2.5], [4, 6]]],
  M: [[[0, 6], [0, 0], [2, 3.5], [4, 0], [4, 6]]],
  N: [[[0, 6], [0, 0], [4, 6], [4, 0]]],
  P: [[[0, 6], [0, 0], [3, 0], [4, 0.9], [4, 2.4], [3, 3.2], [0, 3.2]]],
  Q: [[[1, 0], [3, 0], [4, 1.2], [4, 4.8], [3, 6], [1, 6], [0, 4.8], [0, 1.2], [1, 0]], [[2.5, 4.5], [4.2, 6.3]]],
  R: [[[0, 6], [0, 0], [3, 0], [4, 0.9], [4, 2.4], [3, 3.2], [0, 3.2]], [[1.8, 3.2], [4, 6]]],
  S: [[[4, 0.8], [3, 0], [1, 0], [0, 0.9], [0, 2.2], [1, 3], [3, 3], [4, 3.8], [4, 5.1], [3, 6], [1, 6], [0, 5.2]]],
  T: [[[0, 0], [4, 0]], [[2, 0], [2, 6]]],
  U: [[[0, 0], [0, 5], [1, 6], [3, 6], [4, 5], [4, 0]]],
  V: [[[0, 0], [2, 6], [4, 0]]],
  W: [[[0, 0], [1, 6], [2, 2.5], [3, 6], [4, 0]]],
  X: [[[0, 0], [4, 6]], [[4, 0], [0, 6]]],
  Y: [[[0, 0], [2, 3]], [[4, 0], [2, 3], [2, 6]]]
};

const WIDTH = 120;
const HEIGHT = 44;
const COLORS = ['#2f7ef7', '#667eea', '#e8663d', '#3f9d5a', '#8e44ad', '#c0392b'];

// captchaId -> { code, expiresAt }
const store = new Map();

// 单实例内存上限，超出时按过期时间淘汰最旧的记录
const MAX_ENTRIES = 5000;

function randomInt(max) {
  return crypto.randomInt(max);
}

// [min, max) 区间的随机小数
function randomFloat(min, max) {
  return min + (randomInt(10000) / 10000) * (max - min);
}

function pick(list) {
  return list[randomInt(list.length)];
}

function randomCode(length) {
  let code = '';
  for (let i = 0; i < length; i++) {
    code += CHARS[randomInt(CHARS.length)];
  }
  return code;
}

const fmt = n => n.toFixed(1);

/**
 * 把一个字符的笔画按随机缩放、倾斜、旋转、抖动变换到画布坐标，输出 path 的 d 属性
 */
function glyphPath(char, cx, cy) {
  const scale = randomFloat(3.7, 4.5);
  const skew = randomFloat(-0.25, 0.25);
  const angle = randomFloat(-0.35, 0.35);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);

  return GLYPHS[char].map(stroke => stroke.map(([gx, gy], index) => {
    let x = (gx - 2) * scale;
    const y = (gy - 3) * scale;
    x += y * skew;
    const jx = x + randomFloat(-0.7, 0.7);
    const jy = y + randomFloat(-0.7, 0.7);
    const px = cx + jx * cos - jy * sin;
    const py = cy + jx * sin + jy * cos;
    return `${index === 0 ? 'M' : 'L'}${fmt(px)} ${fmt(py)}`;
  }).join(' ')).join(' ');
}

/**
 * 生成 SVG 图形：笔画字形 + 干扰曲线 + 噪点
 */
function buildSvg(text) {
  const step = (WIDTH - 36) / Math.max(text.length - 1, 1);

  const glyphs = text.split('').map((char, index) => {
    const cx = 18 + index * step + randomFloat(-2, 2);
    const cy = HEIGHT / 2 + randomFloat(-3, 3);
    const strokeWidth = fmt(randomFloat(2.2, 3));
    return `<path d="${glyphPath(char, cx, cy)}" fill="none" stroke="${pick(COLORS)}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" />`;
  }).join('');

  const curves = Array.from({ length: 3 }, () => {
    const y = () => fmt(randomFloat(4, HEIGHT - 4));
    const d = `M0 ${y()} C${fmt(randomFloat(20, 50))} ${y()} ${fmt(randomFloat(70, 100))} ${y()} ${WIDTH} ${y()}`;
    return `<path d="${d}" fill="none" stroke="${pick(COLORS)}" stroke-width="${fmt(randomFloat(1, 2))}" stroke-opacity="0.6" />`;
  }).join('');

  const dots = Array.from({ length: 36 }, () => {
    return `<circle cx="${randomInt(WIDTH)}" cy="${randomInt(HEIGHT)}" r="${fmt(randomFloat(0.6, 1.4))}" fill="${pick(COLORS)}" fill-opacity="0.6" />`;
  }).join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">`
    + `<rect width="${WIDTH}" height="${HEIGHT}" fill="#f7f8fa" />`
    + dots + glyphs + curves
    + '</svg>';
}

/**
 * 清理过期记录；容量超限时淘汰最早过期的记录
 */
function evict() {
  const now = Date.now();
  for (const [id, item] of store.entries()) {
    if (item.expiresAt <= now) store.delete(id);
  }

  if (store.size <= MAX_ENTRIES) return;

  const sorted = [...store.entries()].sort((a, b) => a[1].expiresAt - b[1].expiresAt);
  const overflow = store.size - MAX_ENTRIES;
  for (let i = 0; i < overflow; i++) {
    store.delete(sorted[i][0]);
  }
}

/**
 * 生成验证码
 * @returns {{ captchaId: string, svg: string, expiresIn: number }}
 */
function createCaptcha() {
  evict();

  const code = randomCode(config.captcha.length);
  const captchaId = crypto.randomUUID();

  store.set(captchaId, {
    code: code.toUpperCase(),
    expiresAt: Date.now() + config.captcha.ttl
  });

  return {
    captchaId,
    svg: buildSvg(code),
    expiresIn: Math.floor(config.captcha.ttl / 1000)
  };
}

/**
 * 校验验证码（一次性消费：无论成败都失效，避免重放与暴力枚举）
 * @returns {{ ok: boolean, message?: string }}
 */
function verifyCaptcha(captchaId, input) {
  if (!config.captcha.enabled) {
    return { ok: true };
  }

  if (!captchaId || !input) {
    return { ok: false, message: '请输入图形验证码' };
  }

  const item = store.get(captchaId);
  store.delete(captchaId);

  if (!item) {
    return { ok: false, message: '验证码已失效，请点击图片刷新' };
  }

  if (item.expiresAt <= Date.now()) {
    return { ok: false, message: '验证码已过期，请点击图片刷新' };
  }

  if (String(input).trim().toUpperCase() !== item.code) {
    return { ok: false, message: '图形验证码错误' };
  }

  return { ok: true };
}

let pngFallbackLogged = false;

/**
 * 输出 data URL：优先 PNG（2 倍分辨率，高清屏不发虚；微信小程序 image 组件也只支持位图）
 * sharp 不可用时回退 SVG
 */
async function renderCaptchaImage(svg) {
  try {
    const sharp = require('sharp');
    const png = await sharp(Buffer.from(svg), { density: 144 }).png().toBuffer();
    return `data:image/png;base64,${png.toString('base64')}`;
  } catch (err) {
    if (!pngFallbackLogged) {
      pngFallbackLogged = true;
      logger.warn('图形验证码 PNG 转码失败，回退 SVG', { error: err.message });
    }
    return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
  }
}

// 定期清理过期验证码
setInterval(evict, 60 * 1000).unref();

module.exports = {
  createCaptcha,
  verifyCaptcha,
  renderCaptchaImage
};
