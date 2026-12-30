# MaaPetit-Web 构建与部署

[中文使用教程](../README.md) · [English quick start](../README.en.md) · [引擎来源](engine/PROVENANCE.md) · [远程输入适配](../web-adapters/remote-io/README.md)

所有命令从仓库根目录执行。日常使用只需打开已部署的网页，以下步骤面向本地开发和自行托管。

## 预览界面

使用 Node.js 22.18+ 或 24，推荐仓库锁定的 24.13.0。安装 pnpm 10.28.0 后执行以下命令。

```bash
pnpm --dir client install --frozen-lockfile
pnpm --dir client dev
```

访问 [http://127.0.0.1:18856/](http://127.0.0.1:18856/)。终端提示「仅预览网页」时可调试界面、任务配置和连接表单，运行自动化任务前还需完成下一节。单独调试本地 QQ 通知时先执行 `npm ci --prefix port`。

## 完整构建

先停止预览服务，准备好 Bash、npm、Python 3、uv（或可用的 `python3 -m pip`）、Git、curl、tar、xz、patch 和 shasum。

```bash
bash port/install.sh
npm --prefix port run build
npm --prefix port start
```

前两步也可合并为 `pnpm --dir client setup:browser`。安装脚本根据 `.python-version` 和 `uv.lock` 创建测试环境，并按各自锁文件安装前端、服务端和推理依赖。首次运行会在 `.local/` 准备 Pyodide、MaaDeps 头文件、Emscripten、CMake、Ninja 和 OpenCV 源码，并编译 OpenCV 静态库。完整构建会编译 WASM、打包 Python、任务及模型，生成 `client/dist-browser/` 和其中的 `BUILD-SHA256.txt`。

- 更改 React 界面时使用 `pnpm --dir client dev` 热更新。已有引擎且只需重新打包静态资源时运行 `node port/build-browser.mjs`。
- 修改 Python 源码后，开发模式下运行 `python3 port/runtime/pack.py`。更新静态产物可执行 `pnpm --dir client run build`。修改 C++ 后需再运行 `npm --prefix port run build`。手动重编 OpenCV 使用 `port/engine/scripts/build-opencv.sh`。
- `pnpm --dir client preview` 和 `npm --prefix port start` 使用同一个本机地址，切换前先停止已有服务。macOS 也可使用 `./MaaPetit.command`。切换主机名或端口会改变浏览器存储来源。

## GitHub Pages 自动发布

1. 在仓库 **Settings → Pages → Build and deployment → Source** 选择 [GitHub Actions](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)。如仓库尚未启用 Actions，先在 Actions 页启用。
2. 检查发布路径。默认项目站点为 `https://ferretangel.github.io/MaaPetit-Web/`，无需配置变量。若绑定独立域名并部署在根路径，在 **Settings → Secrets and variables → Actions → Variables** 新增仓库变量 `MAAPETIT_PAGES_BASE`，将值设为 `/`。
3. 推送到 `main` 后，Deploy Pages 会根据改动选择检查。影响发布文件的改动通过检查且仍是 `main` 最新提交时才会部署。需要重新发布已有代码时，从 **Actions → Deploy Pages → Run workflow** 选择 `main`。面向 `main` 的拉取请求只做检查。
4. 从工作流的部署记录打开站点，确认首次打开后跨源隔离就绪、连接表单可用，并检查关于页对应的源码版本。工作流中的线上检查不连接真实设备。请勿把游戏账号、CrossDesk 密码或个人配置放进仓库或部署变量。

现行工作流位于 [`.github/workflows/`](../.github/workflows/)。[上游工作流存档](../.github/upstream-workflows/) 供对照，桌面打包与镜像发布由原项目维护。

## 检查范围与编译缓存

- 打开 Actions 中的 **CI plan** 摘要查看本次选择的检查，**CI timings** 列出已完成作业和步骤的用时。只需验证时可手动运行 **Full Test**。默认全检，勾选 `web_only` 可只跑项目清单、前端和浏览器相关检查，两种模式都不部署。详见[路径规则](../docs/zh-cn/develop/testing-and-ci.md)。
- 命中对应版本的 `engine.js` 和 `engine.wasm` 时，CI 通过 `bash port/install.sh --reuse-engine` 跳过原生工具链准备与编译。更改运行时 JavaScript 会重新打包，单独修改这些文件不影响 WASM 缓存键。更改 C++ 源码、平台头文件、第三方源码、引擎构建脚本或安装脚本会更新缓存键。未命中时仍可复用匹配的 OpenCV 依赖及 ccache 编译结果。
- 本地可用 `python3 .github/scripts/ci-plan.py --paths client/src/main.tsx` 查看单个或多个仓库相对路径会选择哪些检查。`deploy` 表示改动影响网页发布，PR 和 Full Test 不会因此发布。

## 本地验证静态部署

完成依赖安装后，使用与发布站点一致的路径重新构建。以下命令以项目子目录为例，需安装 Chrome。

```bash
export MAAPETIT_PAGES_BASE=/MaaPetit-Web/
export MAAPETIT_SOURCE_REVISION="$(git rev-parse HEAD)"
npm --prefix port run build
npm --prefix port run test:pages
unset MAAPETIT_PAGES_BASE MAAPETIT_SOURCE_REVISION
```

- 设置 `MAAPETIT_PAGES_BASE` 会启用静态模式。路径以 `/` 开头和结尾，目录名可使用英文字母、数字、下划线、点和短横线。根站点使用 `/`。不设置该变量时生成本机版，保留本地 QQ 通知、图标代理等 API 调用。两种构建共用输出目录，切换模式时要重新构建。
- `MAAPETIT_SOURCE_REVISION` 用于将源码入口指向打包提交。发布前请确保对应提交已推送，且构建目录没有未提交的源码修改。
- `test:pages` 启动临时静态服务，以不带自定义隔离响应头的子目录验证首次加载、CrossDesk 客户端、WASM 和 Python。普通本机启动器在根路径提供隔离头，无法模拟同样的环境。

## Nginx 或 1Panel 自托管

使用专用 HTTPS 域名。根路径示例如下，部署到子目录时将 `/` 换成实际前缀，并把文件放到对应目录下。

```bash
MAAPETIT_PAGES_BASE=/ MAAPETIT_SOURCE_REVISION="$(git rev-parse HEAD)" npm --prefix port run build
```

只上传 `client/dist-browser/` 内的文件。保留目录结构，包括运行时下的 `node_modules` 资源目录。纯静态站点不运行 `port/routes.mjs`，因此没有本机通知和图标代理接口。

在 Nginx 或 1Panel 的 OpenResty 站点 `server` 块中合并以下规则。检查配置后重载，避免子级 `location` 中的其他 `add_header` 覆盖隔离头。

```nginx
add_header Cross-Origin-Opener-Policy "same-origin" always;
add_header Cross-Origin-Embedder-Policy "require-corp" always;

location ~ \.mjs$ {
    types { application/javascript mjs; }
}
location ~ \.wasm$ {
    types { application/wasm wasm; }
}
```

打开站点，在开发者工具中检查以下项目。

- `crossOriginIsolated` 为 `true` 且 `typeof SharedArrayBuffer` 为 `"function"`。服务器已提供[跨源隔离响应头](https://developer.mozilla.org/en-US/docs/Web/API/Window/crossOriginIsolated)时，网页仍会注册 Service Worker 来预取任务资源，无需为隔离刷新页面。GitHub Pages 等无法配置响应头的站点由 `pages-isolation.js` 处理，首次访问会自动刷新一次。
- 站点路径下的 `runtime-assets/runtime/index.mjs` 应返回 JavaScript，`runtime-assets/engine/engine.wasm` 应返回 `application/wasm`。若返回 HTML，检查是否将缺失资源重写到首页。若返回 404，核对构建时的路径与实际挂载路径。
- 在连接前检查网页来源。浏览器存储按源隔离，同一域名下的不同路径可能共享本地配置。请勿在不受信任的站点中输入设备密码。

## 任务资源缓存与推理

- 构建脚本根据 `browserAssets()` 的公开文件白名单将 `runtime-assets/` 和 `maapetit-project/resource/` 下的 SHA-256 写入 `pages-isolation.js`。请随每次发布更新该脚本，不要给它配置长期不可变缓存。Vite 开发模式不预取资源。
- 浏览器在后台按作用域创建 `MaaPetit-runtime:<站点地址>` 数据库，以内容摘要存储去重的文件。开发者工具的 Application → IndexedDB → assets 可查看这些条目。主页面、Python 和推理 Worker 共用它们。回访会补齐缺失资源、删除失效摘要，命中时再校验内容。该资源库不存设备凭据、用户配置或 API 响应。它与工作区和连接记录分开，清除整个站点数据会同时删除用户记录。
- 后台下载不阻塞界面。若 IndexedDB 不可用或写入配额不足，任务按需从网络加载。网站仍需要正常的网络连接。限制 Service Worker 的浏览器需由服务器直接提供隔离响应头。
- 网页[加速开关](../docs/images/web-inference-dark.png)沿用配置项 `DirectMLAcceleration`，关闭时使用 WASM CPU，开启后尝试 WebGPU。默认线程数由可用 CPU 核心数和隔离状态决定。浏览器不读取桌面版的 DirectML 设备编号，运行中的任务不会因切换开关而中断。

## 本地检查

```bash
uv run --no-project python scripts/release.py check
uv run --frozen pytest tests/test_web_ci.py tests/test_docs_and_mcp.py -v
uv run --frozen ty check src scripts build
pnpm --dir client run build
pnpm --dir client test
npm --prefix port test
# 另一个终端启动本机版服务后执行
npm --prefix port run test:browser
```

本机 `npm --prefix port test` 默认串行执行。在内存充足的环境中可用 `MAAPETIT_TEST_JOBS=2 npm --prefix port test` 并行运行引擎适配与运行时两组测试。

浏览器测试使用临时 Chrome 上下文、本机 WebRTC 和仓库测试素材。QQ 测试使用模拟接口。实际设备连接、游戏任务和向真实账号推送消息需单独验证。运行全量 Python 测试可用 `uv run --frozen pytest -v`，其中包含 Windows DirectML 专用用例。
