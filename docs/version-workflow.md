# microAPP 版本迭代指南

## 一次只做一个主题

日常使用短期分支。main 保存审核通过的代码，生产运行的具体版本以部署记录和标签为准。分支切换不会切换本地 SQLite 文件、环境变量和未跟踪文件。涉及数据迁移时先备份，用测试库验收。

| 操作 | 含义 | 本次示例 |
| --- | --- | --- |
| branch | 独立开发线 | fix/sqlite-user-updates |
| commit | 本地保存一次可追溯的修改 | 修复 SQLite 写入 |
| push | 同步分支到 GitHub | origin/fix/sqlite-user-updates |
| Pull Request，简称 PR | 提出合并请求，展示改动和测试结果 | 从修复分支合入 main |
| tag | 为已验证的提交标记版本 | v1.1.1，示例，尚未发布 |

## 从下一次需求开始

下面以新增订单搜索为例，在项目根目录执行。先看状态，已有工作先保存，避免带到另一个分支。

```sh
git status -sb
git switch main
git pull --ff-only origin main
git switch -c feat/order-search
```

修改代码后，运行检查。项目使用 Node.js 22.13 或更新的 22.x。首次使用先在 backend 和 frontend/h5 各运行一次 npm ci。

```sh
node --test backend/*.test.cjs deploy/*.test.cjs scripts/*.test.cjs frontend/h5/*.test.mjs
npm --prefix frontend/h5 run build
git diff
git add -p
git diff --cached --check
git diff --cached --stat
git commit -m "feat: 支持按订单号搜索"
git push -u origin feat/order-search
```

git add -p 按段选择已有文件的改动。新文件用 git add 加具体路径。不要提交账号密码、环境配置、数据库、备份和用户上传内容。首次推送需要 GitHub 写入授权。若 HTTPS 推送提示无法读取用户名，可用 GitHub CLI 的 gh auth login 和 gh auth setup-git 完成授权，或使用已授权的 GitHub 连接。

在 GitHub 打开 Pull requests → New pull request。base 选 main，compare 选刚推送的分支。写清目的、验证、数据影响和回退办法。未完成时选 Draft。继续修改只需在同一分支提交并推送，PR 会自动更新。检查 Files changed，测试通过且确认可合并后选 Squash and merge。多人协作时建议要求其他人审核。

合并后回到本地同步。以下示例使用上面的订单搜索分支名。确认 PR 已合并后再删除远端开发分支。Squash 后本地 git branch -d 可能拒绝删除，可先保留并核对 PR。

```sh
git switch main
git pull --ff-only origin main
git branch -d feat/order-search
```

## 单独安排正式发布

现有后端和 H5 包版本均为 1.1.0。按语义化版本约定，兼容修复可用 1.1.1，兼容新功能可用 1.2.0，不兼容变更可用 2.0.0。实际版本按上次正式发布以来的全部变化确定。

1. 在发布准备分支中同步 backend 与 frontend/h5 的 package.json 和 package-lock.json，更新变更说明。deploy/release.cjs 会核对四个文件与标签。
2. 通过 PR 合入 main，核对测试、构建及数据库备份恢复。检查 git tag -l 和 git ls-remote --tags origin，确认目标版本未占用。
3. 只有正式发布获确认后才在已验证的 main 提交上创建带注释标签，例如 git tag -a v1.1.1 -m "SQLite 稳定性修复"，再运行 git push origin v1.1.1。不要移动已发布标签。
4. 按项目运维流程单独部署，记录版本和提交。标签不会备份数据库。出现问题先核对数据结构兼容性，代码修复通过新 PR 或 revert 提交完成，禁止强推 main。
