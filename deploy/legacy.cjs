// 仅生成 bb059ee 的首发回退桥：不修改密码、权限、订单逻辑，不恢复数据。
function bridgeLegacyIndex(source, maintenanceFile, gitSha) {
  function once(text, old, next) {
    if (text.split(old).length !== 2) throw new Error('旧版启动结构不符合已核验桥接条件');
    return text.replace(old, next);
  }
  const guard = `require('fs').existsSync(${JSON.stringify(maintenanceFile)})`;
  const middleware = `
// 首发兼容桥：维护期间不开放业务，健康检查不读取业务存储。
app.get('/api/health', (req, res) => res.set('Cache-Control', 'no-store').json({version:'1.0.0',gitSha:${JSON.stringify(gitSha)},ready:true,maintenance:${guard}}));
app.use((req,res,next) => {
  const api = req.path === '/api' || req.path.startsWith('/api/');
  if (${guard} && api) return res.status(503).json({success:false,code:'MAINTENANCE'});
  next();
});
`;
  let result = once(source, 'const app = express();', 'const app = express();' + middleware);
  result = once(result, 'await ensureDefaultCases();', `if (!${guard}) await ensureDefaultCases();`);
  if (result.includes('await checkAdminAccounts();')) result = once(result, 'await checkAdminAccounts();', `if (!${guard}) await checkAdminAccounts();`);
  result = once(result, 'startTimeoutChecker();', `if (!${guard}) startTimeoutChecker();`);
  return result;
}
module.exports = { bridgeLegacyIndex };
