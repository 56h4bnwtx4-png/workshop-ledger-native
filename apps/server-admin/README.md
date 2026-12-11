# 车间记账 · Windows 服务器控制台

这是多账号云端服务的 Windows 桌面管理端。管理员无需每次 SSH 登录 Linux 服务器，即可通过 HTTPS 管理客户账号、设备名额、快照和 CSV 导出。

## 当前连接

- 固定服务器：`https://47-101-39-110.sslip.io`
- 服务版本：`0.3.0`
- 登录类型：平台管理员账号（不是客户车间账号）

服务器地址已经写入程序，登录页不提供修改入口；程序只保存管理员账号，不保存密码。管理会话保存在 Electron 独立会话分区中；退出登录会通知服务器注销会话并清理本机会话。

## 可以在软件里完成

- 查看服务器是否在线、服务版本和响应时间
- 创建客户账号、设置车间名称和到期日期
- 停用、启用、软删除和恢复客户账号
- 重置客户临时密码，并强制客户下次登录修改
- 查看 iPad、安卓和 Windows 设备绑定
- 紧急解绑设备的写入或 Windows 只读名额
- 立即生成指定车间的全量快照
- 下载任意已生成快照
- 主动永久删除任意单份快照（需二次确认，并写入审计日志）
- 导出当前账号全部账单为 UTF-8 CSV（不含提交时间）
- 查看存储占用和最近审计日志

客户账号下仍使用现有 `/platform` 页面，因此服务端业务规则保持不变；本程序只是安全的 Windows 管理外壳，不包含 SSH 私钥、root 密码或任何客户密码。

## 安全设计

- 远程来源只允许当前服务器的 `/platform` 路径
- 本地渲染层启用 `contextIsolation`、`sandbox`，关闭 `nodeIntegration`
- 外部弹窗默认阻止
- 权限请求默认拒绝
- 登录表单通过同源隐藏页面提交，密码不写入磁盘
- 登录会话由 Chromium/Windows 安全存储管理
- 退出登录时向服务器发送 `/platform/logout`，随后清除本机 Cookie 和站点存储
- 下载统一保存到：`%USERPROFILE%\Downloads\车间记账服务器下载`

## 开发运行

```powershell
npm ci
npm start
```

## 自动化验证

```powershell
npm test
```

真实服务器冒烟测试需要临时在环境变量中提供平台管理员凭据。凭据不得写入源码或提交到仓库：

```powershell
$env:WORKSHOP_ADMIN_SMOKE = "1"
$env:WORKSHOP_ADMIN_SMOKE_LOGIN = "1"
$env:WORKSHOP_ADMIN_SMOKE_USERNAME = "<平台管理员账号>"
$env:WORKSHOP_ADMIN_SMOKE_PASSWORD = "<平台管理员密码>"
npm run smoke
```

冒烟测试会验证：

1. 本地 Windows 界面和 preload 桥接成功加载
2. `/health` 在线
3. 平台管理员真实登录成功
4. 客户账号列表加载成功
5. 客户详情页包含设备管理、密码重置、CSV 导出和立即快照
6. 退出登录后服务器会话失效

## 打包

```powershell
npm run dist
```

输出目录：`../server-admin-dist`
- NSIS 安装版
- 免安装便携版
- `win-unpacked` 解包目录

## 服务器管理员密码规则

平台管理员密码只配置在服务器 `/opt/workshop-cloud/.env`，由 Docker Compose 注入。不要把密码写进本仓库、安装包、README 或 Git。需要修改时，按服务端部署手册更新 `.env` 并运行密码同步命令。
