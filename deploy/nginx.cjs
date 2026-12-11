// 限定配置文件内的唯一域名 server；不对整个文件做正则替换。
function parse(text) {
  const tokens = [];
  for (let i = 0; i < text.length;) {
    if (/\s/.test(text[i])) { i++; continue; }
    if (text[i] === '#') { while (i < text.length && text[i] !== '\n') i++; continue; }
    const start = i;
    if ('{};'.includes(text[i])) { tokens.push({ value: text[i++], start, end: i }); continue; }
    let value = '';
    if (text[i] === '"' || text[i] === "'") {
      const quote = text[i++];
      while (i < text.length && text[i] !== quote) {
        if (text[i] === '\\') i++;
        value += text[i++];
      }
      if (text[i++] !== quote) throw new Error('Nginx 配置引号未闭合');
    } else {
      while (i < text.length && !/\s/.test(text[i]) && !'{};#'.includes(text[i])) value += text[i++];
    }
    tokens.push({ value, start, end: i });
  }
  let at = 0;
  function nodes(nested) {
    const result = [];
    while (at < tokens.length) {
      if (tokens[at].value === '}') { if (!nested) throw new Error('Nginx 配置括号错误'); return result; }
      const args = [], start = tokens[at].start;
      while (at < tokens.length && !['{', '}', ';'].includes(tokens[at].value)) args.push(tokens[at++].value);
      const token = tokens[at++];
      if (!token || !args.length || token.value === '}') throw new Error('Nginx 配置无法解析');
      const node = { args, start, open: token.end };
      if (token.value === '{') {
        node.children = nodes(true);
        if (!tokens[at] || tokens[at].value !== '}') throw new Error('Nginx 配置括号未闭合');
        node.close = tokens[at].start;
        node.end = tokens[at++].end;
      } else node.end = token.end;
      result.push(node);
    }
    if (nested) throw new Error('Nginx 配置括号未闭合');
    return result;
  }
  return nodes(false);
}
function targetServer(text) {
  const servers = parse(text).filter(n => n.args[0] === 'server' && n.children &&
    n.children.some(c => c.args[0] === 'server_name' && c.args.slice(1).includes('microapp.zndkfx.com')));
  if (servers.length !== 1) throw new Error('域名 server 定位不唯一，中止');
  const server = servers[0];
  const names = server.children.filter(n => n.args[0] === 'server_name');
  if (names.length !== 1 || names[0].args.length !== 2) throw new Error('目标 server 包含其他域名，中止');
  return server;
}
function patchNginx(text) {
  const server = targetServer(text);
  const roots = server.children.filter(n => n.args[0] === 'root');
  if (roots.length !== 1 || roots[0].args[1] !== '/usr/share/nginx/html') throw new Error('原站点 root 不符合预期');
  const locations = server.children.filter(n => n.args[0] === 'location');
  if (server.children.some(n => n.args[0] === 'include') || locations.some(n => /__releases|\/assets|index\.html/.test(n.args.join(' ')))) {
    throw new Error('站点存在未知 include 或资源规则，需人工核对');
  }
  const spa = locations.filter(n => n.args.length === 2 && n.args[1] === '/');
  if (spa.length !== 1 || spa[0].children.some(n => ['root', 'alias', 'include', 'expires'].includes(n.args[0]))) {
    throw new Error('SPA location 不符合预期');
  }
  const changes = [{ start: roots[0].start, end: roots[0].end, value: 'root /usr/share/nginx/microapp/current;' },
    { start: spa[0].close, end: spa[0].close, value: '\n        expires off;\n        add_header Cache-Control "no-store" always;\n    ' },
    { start: server.close, end: server.close, value: `
    # microapp-versioned-release
    location = /index.html {
        expires off;
        add_header Cache-Control "no-store" always;
    }
    location ^~ /__releases/ {
        alias /usr/share/nginx/microapp/releases/;
        autoindex off;
        disable_symlinks on;
        add_header Cache-Control "public, max-age=31536000, immutable";
        error_page 404 = @microapp_missing_asset;
    }
    location @microapp_missing_asset { return 404; }
    location ^~ /assets/ {
        alias /usr/share/nginx/microapp/releases/legacy-bb059ee/assets/;
        autoindex off;
        disable_symlinks on;
    }
` }];
  if (spa[0].children.some(n => n.args[0] === 'add_header' && n.args[1] === 'Cache-Control')) throw new Error('已有入口缓存规则，需人工核对');
  let updated = text;
  for (const c of changes.sort((a, b) => b.start - a.start)) updated = updated.slice(0, c.start) + c.value + updated.slice(c.end);
  if (updated.slice(0, server.start) !== text.slice(0, server.start) ||
      updated.slice(targetServer(updated).end) !== text.slice(server.end)) throw new Error('其他站点意外改变');
  return updated;
}
module.exports = { parse, targetServer, patchNginx };
