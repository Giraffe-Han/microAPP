// 同目录唯一临时文件，rename 失败时原数据保持不变。
const fs = require('fs');
const crypto = require('crypto');
function atomicJson(file, value, io = fs) {
  const temporary = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    io.writeFileSync(temporary, JSON.stringify(value, null, 2), { flag: 'wx', mode: 0o600 });
    io.renameSync(temporary, file);
  } finally {
    try { io.unlinkSync(temporary); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  }
}
module.exports = { atomicJson };
