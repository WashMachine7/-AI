# 服务器部署与验收记录

验收日期：2026-12-02（Asia/Shanghai）。

## 在线入口

- 网站：https://1.95.122.113/pc-build/
- 登录方式：单人访问密码。密码保存在服务器 `/root/pc-build-assistant-access.txt` 和本机项目目录的 `访问凭据.txt`，不放入部署包。
- 浏览器扩展：https://1.95.122.113/pc-build/downloads/xianyu-extension.zip

## 已安装服务

- 系统：Debian 12，运行时 Node.js 22.23.5。
- 服务：`pc-build-assistant.service`，已设为开机启动，`Restart=on-failure`。
- 应用目录：`/opt/pc-build-assistant/app`。
- 运行账号：`pcbuild`；应用只监听 `127.0.0.1:3100`，由已有 Nginx 提供 HTTPS。
- 配置：`/etc/pc-build-assistant.env`，权限 `600 root:root`。
- 报价：`/var/lib/pc-build-assistant/offers.json`，权限 `600 pcbuild:pcbuild`，位于应用目录外。
- 部署包 SHA256：`27DEC3E82D5A589BD8CAE5F8810E9DE7C21E136792D8405A8D614DB29BEA4FE6`。
- 包内仅含 `.env.example` 模板，不含私有 `.env` 或网站访问密码。

## 实测结果

- 本机及服务器测试均为 58 项通过、0 项失败。
- 外网 HTTPS 页面、前端脚本和扩展下载均返回 HTTP 200；`/pc-build` 自动跳转到 `/pc-build/`。
- 未登录访问 API 返回 401；正确密码可登录；Cookie 带 `HttpOnly`、`Secure`、`SameSite=Strict`，路径为 `/pc-build/`；退出后 API 再次返回 401。
- 预算 5000 元，办公演示为 4903 元 / 7 件，游戏演示为 4972 元 / 8 件，创作演示为 4562 元 / 8 件；三种结果均明确标为演示。
- 真实报价池为空且演示关闭时，接口返回缺失部件提示，不生成虚构实时报价。
- 临时报价新增、重新读取、复核改价、再次读取和删除均通过；验收后报价池恢复为 0 条。
- 主动重启服务后仍为 `active/running`，开机启动状态为 `enabled`；HTTPS 再次返回 200。
- 原有根路径仍返回原来的客户端验证 API 响应。
- 自动浏览器视觉检查因本机会话无法验证当前浏览器地址而停止，因此没有宣称完成视觉验收。

## 实时价格的待接通项

拼多多适配器已经部署，但当前 `PDD_CLIENT_ID`、`PDD_CLIENT_SECRET`、`PDD_PID` 为空。查询接口实测返回明确的 `503 / PDD_NOT_CONFIGURED`。取得有效的多多进宝应用凭据及权限后，在服务器配置文件中填写这三项，再重启服务；真实平台响应尚未验收。

闲鱼采用用户自行挑选商品、填写链接与价格、复核后保存的流程；当前没有启用闲鱼自动搜索。硬件规格目录仍是首版的小规模目录。

## 日常维护

在服务器上检查或重启服务：

```sh
systemctl status pc-build-assistant.service --no-pager
systemctl restart pc-build-assistant.service
journalctl -u pc-build-assistant.service -n 50 --no-pager
```

更新应用前备份 `/var/lib/pc-build-assistant/offers.json` 和 `/etc/pc-build-assistant.env`；配置文件含秘密，应保持仅 root 可读。安装程序会备份原 Nginx 站点配置，并在配置验证或重新加载失败时恢复。
