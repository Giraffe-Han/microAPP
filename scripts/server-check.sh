#!/usr/bin/env bash
# 服务器环境体检（只读，不修改任何东西）
# 用法：bash server-check.sh
set -uo pipefail

line() { printf '\n===== %s =====\n' "$1"; }

line "1. 系统与时间"
hostname
cat /etc/os-release 2>/dev/null | grep -E "^(PRETTY_NAME|VERSION_ID)="
uname -r
date '+%Y-%m-%d %H:%M:%S %Z'
echo "已运行: $(uptime -p 2>/dev/null || uptime)"

line "2. 资源"
nproc | sed 's/^/CPU核心: /'
free -m | awk '/Mem:/{printf "内存: 总%dMB 已用%dMB 可用%dMB\n",$2,$3,$7}'
df -h / /data 2>/dev/null | grep -vE "^Filesystem" | awk '{printf "磁盘 %-8s 总%s 已用%s(%s) 可用%s\n",$6,$2,$3,$5,$4}'

line "3. 运行时版本"
for c in node npm pm2 nginx psql docker git; do
  printf '%-8s: ' "$c"
  if command -v "$c" >/dev/null 2>&1; then
    case $c in
      node) node -v ;;
      npm) npm -v ;;
      pm2) pm2 -v 2>/dev/null | tail -1 ;;
      nginx) nginx -v 2>&1 | awk '{print $3}' ;;
      psql) psql --version | awk '{print $3}' ;;
      docker) docker --version | awk '{print $3}' | tr -d ',' ;;
      git) git --version | awk '{print $3}' ;;
    esac
  else echo "未安装"; fi
done

line "4. Node 进程与代码位置"
ps -eo pid,user,etime,rss,args | grep -E "[n]ode|[p]m2" | head -10
for pid in $(pgrep -f "node .*index.js" 2>/dev/null | head -3); do
  echo "--- PID $pid 工作目录: $(readlink -f /proc/$pid/cwd 2>/dev/null)"
  echo "    启动用户: $(ps -o user= -p $pid 2>/dev/null)"
done

line "5. PM2"
if command -v pm2 >/dev/null 2>&1; then
  pm2 list 2>/dev/null || echo "pm2 list 失败（可能需指定用户）"
  echo "--- pm2 进程守护者 ---"
  ps -eo user,args | grep -E "[P]M2" | head -3
else
  echo "未安装 pm2"
fi

line "6. 端口监听"
(ss -lntp 2>/dev/null || netstat -lntp 2>/dev/null) | grep -E "LISTEN" | head -15

line "7. PostgreSQL"
systemctl is-active postgresql 2>/dev/null || echo "postgresql 服务: 非 systemd 管理"
command -v psql >/dev/null 2>&1 && sudo -u postgres psql -tAc "select version()" 2>/dev/null | cut -c1-60
command -v psql >/dev/null 2>&1 && sudo -u postgres psql -tAc "\l" 2>/dev/null | awk '{print $1}' | grep -vE "^\||^-|template|^$" | head -8

line "8. Nginx 配置与证书"
nginx -T 2>/dev/null | grep -E "server_name|ssl_certificate |root |proxy_pass" | sed 's/^[ \t]*//' | head -20
echo "--- 证书到期 ---"
for f in $(nginx -T 2>/dev/null | awk '/ssl_certificate /{print $2}' | tr -d ';' | sort -u); do
  [ -f "$f" ] && echo "$f: $(openssl x509 -in "$f" -noout -subject -enddate 2>/dev/null | tr '\n' ' ')"
done

line "9. Docker"
command -v docker >/dev/null 2>&1 && docker ps --format "table {{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}" 2>/dev/null || echo "无 docker 或无权限"

line "10. 磁盘占用 TOP"
du -sh /data/* 2>/dev/null | sort -rh | head -8

line "11. 最近错误日志"
for d in /root/.pm2/logs /data/*/logs /data/*/backend/logs; do
  [ -d "$d" ] || continue
  echo "--- $d ---"
  ls -t "$d" 2>/dev/null | head -3
done

line "体检完成"
