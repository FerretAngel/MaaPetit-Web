# MaaPetit-Web

**《星布谷地》浏览器助手** · 简体中文 / [English](README.en.md)

[![Web CI](https://github.com/FerretAngel/MaaPetit-Web/actions/workflows/ci.yml/badge.svg)](https://github.com/FerretAngel/MaaPetit-Web/actions/workflows/ci.yml)
[![Deploy Pages](https://github.com/FerretAngel/MaaPetit-Web/actions/workflows/deploy-pages.yml/badge.svg?branch=main)](https://github.com/FerretAngel/MaaPetit-Web/actions/workflows/deploy-pages.yml)
[![AGPL-3.0-only](https://img.shields.io/badge/license-AGPL--3.0--only-54665e)](LICENSE)

**[打开网页版](https://ferretangel.github.io/MaaPetit-Web/)** · [快速开始](#快速开始) · [自行部署](port/README.md) · [反馈问题](https://github.com/FerretAngel/MaaPetit-Web/issues) · [原始项目](https://github.com/architect9331/MaaPetit)

MaaPetit-Web 是基于 [architect9331/MaaPetit](https://github.com/architect9331/MaaPetit) 独立维护的浏览器移植版。查图鉴、规划种植和搭配食谱，打开网页即可使用。运行自动化任务时，浏览器负责识别画面和执行任务，**游戏电脑需要运行 CrossDesk**。无需安装 MaaPetit 桌面客户端或另起 MaaPetit 后端。

> 可查看[最近的发布记录](https://github.com/FerretAngel/MaaPetit-Web/actions/workflows/deploy-pages.yml)，或[在本地运行](#本地开发与部署)。

![网页版日常领奖自动流与任务选项](docs/images/web-overview.png)

## 快速开始

1. 使用最新版桌面 Chrome 打开网页版，阅读使用须知。只想查资料时，选择「稍后再选」，在连接页点击「进入主界面」即可。
2. 要运行任务，先在获授权的 Windows 游戏电脑上[安装并启动 CrossDesk](https://www.crossdesk.cn/download/)，让它保持在线。手动启动《星布谷地》。
3. 在[连接 CrossDesk](docs/images/web-crossdesk.png) 页面输入该电脑显示的**设备 ID** 和**连接密码**，点击「连接」。若电脑弹出控制请求，请核对后允许。也可稍后在主界面左下角展开连接面板。
4. 等待显示画面尺寸，检查远端预览。保持游戏处于前台、无遮挡，确保资源语言和画面比例与游戏相符。
5. 先试一项任务。例如选「日常领奖」预设，只勾选「领取飞件箱」，保留已读飞件，核对后点击「开始任务」。请保持标签页打开并观察运行日志。若启动时提示「连接并启动任务」，连接成功后会直接执行所选任务。

## 任务资源与推理加速

- 正式版打开后会在后台下载并缓存任务引擎、Python 环境、模型和模板。首次约需 **250 MiB**，只查资料也会触发下载。下次用同一浏览器打开同一站点时会复用 IndexedDB 中的内容，只更新变化或缺失的资源。存储被禁用、空间不足或缓存被清理时，启动任务可能需要重新下载。
- 在[设置 → 画面与识别引擎](docs/images/web-inference.png)打开「GPU 推理加速（WebGPU）」，下次启动任务时尝试使用显卡。默认使用 CPU，自动选择 WASM 线程数。浏览器、设备或模型不支持 WebGPU 时会自动改用 CPU。首次推理后可在开关下方查看最近使用的后端和回退原因。不同设备上的加速效果可能不同。

## 与桌面版的区别

| 能力 | MaaPetit 桌面版 | MaaPetit-Web |
| --- | --- | --- |
| 任务与识别 | 本机原生引擎和 Python | 浏览器内运行 WebAssembly、Pyodide 和 ONNX Runtime Web |
| 游戏控制 | 系统原生控制器 | 通过 CrossDesk 接收远端画面并发送键鼠操作 |
| 资料与规划 | 桌面工作台 | 无需连接设备即可查看图鉴、作物堆肥、花朵杂交和料理食谱 |
| 游戏启动与退出 | 可操作游戏进程 | 需手动操作，预设里的「关闭游戏」请保持未勾选 |
| QQ 通知与图标代理 | 由本机服务提供 | 纯静态站点不提供这些接口，部分图标可能显示占位图 |
| 数据与更新 | 本地文件、客户端更新 | 配置和记录保存在当前浏览器，刷新网页获取新版本 |

网页保留日常领奖、钓鱼、赶海、做菜等任务预设。实际可用性取决于远端设备、画面和输入能力，尚未逐项完成实机验证。可参考原版的[任务说明](docs/zh-cn/manual/features/README.md)，桌面安装、窗口绑定和全局快捷键说明不适用于网页版。

## 隐私与风险

- 这是免费、非官方的开源项目，与游戏开发商和运营商无关。使用自动化工具可能违反游戏规则，导致账号受限、封禁或误耗物品。请先阅读[原版风险说明](docs/zh-cn/manual/risk-disclaimer.md)，自行评估风险。
- CrossDesk 会传输远程桌面画面、输入和可用的音频。只连接你有权控制的设备，关闭敏感窗口，任务结束后断开连接。需要移除本机保存的设备 ID 和密码时，点击「清除已保存的连接信息」。
- 浏览器按[同源策略](https://developer.mozilla.org/zh-CN/docs/Web/Security/Same-origin_policy)管理本地存储。同一 GitHub Pages 域名下的项目即使路径不同，也可能共享存储。建议保持「记住密码」关闭，长期使用可部署到独立域名。切换域名、浏览器或清除站点数据后，原记录不会自动迁移或恢复。

## 工作原理

```mermaid
flowchart LR
    Site[静态站点] -->|下载程序和模型| UI
    subgraph Browser[浏览器]
        UI[React 界面] <--> DB[(IndexedDB)]
        UI --> Host[任务运行时]
        Host <--> Python[Pyodide · Python]
        Host <--> Engine[MaaFramework · OpenCV WASM]
        Engine <--> Model[ONNX Runtime Web]
        Host <--> Remote[CrossDesk Web Client]
    end
    Remote <-->|WebRTC| PC[运行游戏的电脑]
```

## 本地开发与部署

在仓库根目录使用 Node.js 24、pnpm 10、Python 3、uv 和 Bash。完整工具依赖与增量构建见[构建和部署指南](port/README.md)。

```bash
bash port/install.sh
npm --prefix port run build
npm --prefix port start
```

访问 [本地网页版](http://127.0.0.1:18856/)。只调试界面可先运行 `pnpm --dir client install --frozen-lockfile` 和 `pnpm --dir client dev`。缺少引擎时只能预览。

- **GitHub Pages**　在仓库 Settings → Pages → Source 选择 [GitHub Actions](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)。面向 `main` 的 PR 和推送按改动范围运行检查。影响网页的改动通过检查后自动发布到 Pages。需要手动发布时，在 Actions 运行 **Deploy Pages**。只想验证代码时，运行 **Full Test**。[查看检查范围与发布条件](docs/zh-cn/develop/testing-and-ci.md)
- **Nginx / 1Panel**　使用 HTTPS 托管构建目录，按[部署指南](port/README.md)配置子路径、跨源隔离和 WASM 类型。

## 常见问题

**为什么首次打开时页面会刷新？** Pages 版通过 Service Worker 建立跨源隔离，多线程 WASM 需要这个环境。若反复刷新或提示隔离失败，请直接在 Chrome 新标签页打开，允许站点使用 Service Worker，并检查部署路径。

**能进页面但任务无法运行？** 先确认远端画面已就绪。若为自托管站点，请检查运行时资源是否返回 404，以及开发者工具中 `crossOriginIsolated` 是否为 `true`。请勿直接双击 HTML 文件。

请向 [MaaPetit-Web Issues](https://github.com/FerretAngel/MaaPetit-Web/issues) 提供浏览器版本、部署方式、复现步骤及脱敏日志。请勿公开设备 ID、密码或密钥，分享游戏截图前遮黑右下角 UID。

## 致谢与许可

感谢 [MaaPetit 原作者与贡献者](https://github.com/architect9331/MaaPetit/graphs/contributors)、[MaaFramework](https://github.com/MaaXYZ/MaaFramework)、[MXU](https://github.com/MistEO/MXU)、[CrossDesk](https://github.com/kunkundi/crossdesk)、[Pyodide](https://github.com/pyodide/pyodide)、[OpenCV](https://github.com/opencv/opencv) 和 [ONNX Runtime](https://github.com/microsoft/onnxruntime)。感谢 [MaaCommonAssets](https://github.com/MaaXYZ/MaaCommonAssets)、[PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR)、[XXB](https://github.com/mywen35-beep/XXB) 和[布谷小调 / 听谱](https://github.com/Yun-19999/xingbugudi-music-tool) 对上游项目的贡献。

[本项目源码](https://github.com/FerretAngel/MaaPetit-Web)沿用 **[AGPL-3.0-only](LICENSE)**。游戏素材归各自权利人所有。另见[第三方声明](THIRD_PARTY_NOTICES.md)、[许可证](licenses/)、[引擎源码与修改记录](port/engine/PROVENANCE.md)及 [CrossDesk 适配说明](web-adapters/remote-io/README.md)。
