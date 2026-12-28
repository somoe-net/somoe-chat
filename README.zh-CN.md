# Somoe Chat

[English](./README.md) | **简体中文**

一个自托管的 [Matrix](https://matrix.org/) 聊天 Web 客户端，手账纸胶带风格界面，默认对接 [Tuwunel](https://github.com/matrix-construct/tuwunel) 等 Matrix 家庭服务器。

- 项目官网：<https://chat.somoe.net>
- 在线体验：<https://chat.somoe.xyz>
- 开源仓库：<https://github.com/somoe-net/somoe-chat>
- 更新日志：[CHANGELOG.md](./CHANGELOG.md)

不依赖任何 Matrix SDK：客户端层（登录 / 同步 / 房间 / 媒体）为纯 `fetch` 实现的 Client-Server API v3，构建产物为纯静态文件，克隆、改配置、构建、托管四步即可跑起一个属于自己的聊天室。

## 页面展示

**登录页**

![登录页](public/intro/somoe-chat-login.webp)

**注册页**

![注册页](public/intro/somoe-chat-register.webp)

**聊天主页**

![聊天主页](public/intro/somoe-chat-home.webp)

**空间页**

![空间页](public/intro/somoe-chat-space.webp)

**空间信息**

![空间信息](public/intro/somoe-chat-space-info.webp)

**创建房间**

![创建房间](public/intro/somoe-chat-room-create.webp)

**设置**

![设置](public/intro/somoe-chat-settings.webp)

**通知设置**

![通知设置](public/intro/somoe-chat-settings-notice.webp)

**深色模式**

![深色模式](public/intro/somoe-chat-dark-mode.webp)

**AMOLED 模式**

![AMOLED 模式](public/intro/somoe-chat-amoled-mode.webp)

## 功能亮点

- **多通道登录**：密码登录、SSO（OpenID Connect）、扫码登录（MSC4108）、游客访问；支持注册开放（邀请码 + 邮箱验证）与昵称 / Matrix ID 注册流；登录页服务器下拉支持「互联联邦」分组（外站账号可直接登录）
- **消息能力**：回复与话题串、消息编辑与撤回、划词引用、表情回应、@提及、Markdown 渲染与代码语法高亮、防剧透文本、GFM 表格、投票、转发、书签收藏、消息操作菜单（右键 / 悬停 / 长按）、Ctrl/Cmd+Enter 全模式发送
- **多媒体**：图片 / 文件 / 语音消息（波形可视化）、表情包、图片灯箱、链接预览卡、语音播报
- **表情包自主导入**：不内置任何表情包数据；设置 → 表情包 支持多选图片或导入 ZIP 压缩包创建本地表情包（存于本机 IndexedDB，按包分组显示在表情面板，点击以 `m.sticker` 发送），支持重命名 / 删除；另支持接收并使用联邦房间共享表情包、云同步「我的贴纸」与 Unicode emoji 分类
- **LX 分享卡片**：音乐 / 文章 / 动态 / 友链四类分享协议解析，卡片与富文本双渲染模式，可全局切换
- **房间信息与路由**：菜单式房间信息面板（概况 / 资料 / 成员 / 空间 / 话题 / 媒体 / 定时 / 功能 / 管理 / 分享 / 统计 / 导出 / 更多），房间 ID 写入 URL、刷新与深链接自动恢复房间
- **房间管理**：房间二维码邀请、批量邀请、成员面板、房间备注与置顶、话题与通知设置、房间统计、房间搜索、聊天记录导出
- **数据手账**：聊天记录导出（Markdown / 自包含 HTML，含统计四宫格、24 小时分布、发言榜，可选打包媒体 ZIP）、会话设备管理
- **体验细节**：手账 / 纯色 / 圣诞三套主题风格（亮暗双版）与 AMOLED、强调色色板、界面字体（系统 / 站酷快乐体 / Inter）与字重、界面缩放、聊天宽度、应用锁 PIN、通知历史面板、节日氛围特效、双击快捷回应、无边距（edge-to-edge）模式

## 技术栈

- Vue 3 + TypeScript + Vite
- Tailwind CSS 4
- 自研 Matrix 客户端层（登录 / 同步 / 房间 / 媒体；不含 E2EE）
- qrcode、jsqr、fflate 等轻量依赖

## 文档

- [快速开始](./docs/快速开始.md)——环境、安装、开发、构建、部署（含 nginx 示例）、配置项、本地存储键
- [架构简介](./docs/架构简介.md)——目录结构、分层、同步数据流、消息渲染管线、状态与持久化

## 本地开发

```bash
pnpm install
pnpm dev     # 开发服务器，默认 http://localhost:5173
pnpm build   # 类型检查 + 生产构建，产物在 dist/
```

## 配置

所有配置集中在 `src/config/`，构建前按需修改：

- [`chat.config.ts`](./src/config/chat.config.ts)——全局配置：品牌、默认服务器、同步参数、界面尺寸等
- [`instance.ts`](./src/config/instance.ts)——站点实例配置：互联联邦站点列表、关于页链接与主理人卡、注册联系邮箱、自动加入房间（干净模板见 [`instance.example.ts`](./src/config/instance.example.ts)）

多数个性化项留空即自动隐藏对应 UI：联邦列表留空则登录页与关于页不显示「互联联邦」区块，主理人卡置 `null` 则关于页不展示，联系邮箱留空则注册页不显示申请入口。

## 部署

`pnpm build` 产出的 `dist/` 为纯静态文件，任意静态托管 / 反向代理即可部署（nginx 同域反代示例见[快速开始](./docs/快速开始.md)）；也可以打包为桌面客户端分发。

## 素材版权与免责声明

本仓库**代码**以 [MITNC-1.1（MIT + No Capture License）](./LICENSE) 发布（source-available，非 OSI 开源协议）；代码许可不覆盖素材：

- **表情包素材**：仓库不再内置任何 QQ / 微信 / 角色贴纸 / Lottie 等表情包数据与素材，表情包全部由用户自行导入到本机浏览器使用。用户导入的图片 / ZIP 及其发送内容由用户自行负责版权合规。
- **字体**：`public/font/Inter/`（SIL Open Font License，见该目录 `LICENSE.txt`）与 `public/ZCOOLKuaiLe-Regular/`（站酷快乐体，版权归原权利人所有）。

### 侵权删除

若你认为本仓库任何内容侵犯了你的合法权益，请通过 [GitHub Issues](https://github.com/somoe-net/somoe-chat/issues) 或作者博客 <https://somoe.xyz> 联系并附上权利说明，核实后我们会第一时间删除对应内容。

## License

[MITNC-1.1（MIT + No Capture License）](./LICENSE)
