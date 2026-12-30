# MaaPetit 浏览器本地版

## 在 client 目录启动

使用 Node.js 22.18+ 或 24 和 pnpm。客户端的 packageManager 指定 pnpm 版本。在项目根目录执行以下命令即可开发网页。

    cd client
    pnpm install --frozen-lockfile
    pnpm dev

打开 http://127.0.0.1:18856 。刚检出仓库或清理过构建产物时，可以预览界面、配置任务和打开 CrossDesk 连接页。终端提示“仅预览网页”时无法执行自动化任务。单独调试 QQ 通知还需在 client 目录运行 `npm ci --prefix ../port`。

## 首次构建完整网页版

先停止开发服务。在 client 目录运行以下命令，安装依赖并编译浏览器引擎。

    pnpm setup:browser
    pnpm dev

完整构建需要 Bash、npm、Python 3、uv（或可用的 python3 -m pip）、Git、curl、tar、xz、patch 和 shasum。uv 按 .python-version 和 uv.lock 安装本地 Python 测试环境。使用 Chrome 运行任务。

也可以在项目根目录分步构建并启动静态服务。

    ./port/install.sh
    npm --prefix port run build
    npm --prefix port start

macOS 还可用 `./MaaPetit.command` 启动。保持主机名和端口一致，浏览器才能继续使用同一来源下的 IndexedDB、配置和连接记录。

安装脚本按锁文件安装客户端、服务端和推理依赖。首次从 Git 检出时还会下载 Pyodide 0.26.4、MaaDeps 头文件、Emscripten 7.0.5、CMake、Ninja 和 OpenCV 4.12 源码，应用编译兼容补丁并生成静态库。这些工具和资源在本机的 .local 目录中。已安装完整依赖后可直接重复构建。手动重编 OpenCV 使用 port/engine/scripts/build-opencv.sh。

完整构建会重新打包原版 Python、任务和模型，编译 WASM，再生成 client/dist-browser。只更新前端时可执行 node port/build-browser.mjs。分发资源的哈希清单在 client/dist-browser/BUILD-SHA256.txt。

## 在 client 目录开发和预览

pnpm dev 使用 Vite 热更新，直接读取本地资源，不依赖 dist-browser。修改 Python 源码后需重新运行 python3 ../port/runtime/pack.py，修改 C++ 后需重新编译 WASM。

执行 pnpm build 更新浏览器静态产物，然后执行 pnpm preview 预览。开发、预览和启动器共用 http://127.0.0.1:18856 ，切换前先按 Ctrl+C 停止当前服务。桌面版使用 pnpm dev:desktop 和 pnpm build:desktop。

浏览器负责运行 WASM 和 Python。静态部署需要设置 COOP 和 COEP 响应头。QQ 绑定、推送和部分信息页图标使用现有的本地 HTTP 接口，单独托管静态文件不会提供这些接口。

## 部署到 1Panel 静态站点

将 `client/dist-browser/` 内的文件复制到站点根目录，启用 HTTPS。在 OpenResty 的站点 `server` 块内添加以下配置。若已有对应规则，合并到原规则中。

    add_header Cross-Origin-Opener-Policy "same-origin" always;
    add_header Cross-Origin-Embedder-Policy "require-corp" always;
    location ~ \.mjs$ {
        types { application/javascript mjs; }
    }

检查配置并重载后刷新页面。在浏览器开发者工具中确认 `crossOriginIsolated` 为 `true`、`/runtime-assets/runtime/index.mjs` 返回 JavaScript 类型、`/runtime-assets/engine/engine.wasm` 返回 `application/wasm`。若模块返回 `application/octet-stream`，即使 HTTP 状态为 200，浏览器也会拒绝动态导入。

## 验证

    .venv/bin/python scripts/release.py check
    .venv/bin/python -m pytest
    .venv/bin/ty check src scripts build
    pnpm --dir client run build
    pnpm --dir client test
    npm --prefix port test
    # 本地服务已启动时执行
    npm --prefix port run test:browser

浏览器测试使用临时 Chrome 上下文、本机 WebRTC 和仓库中的截图。QQ 测试使用模拟接口。连接真实设备、操作游戏和向真实账号推送消息需单独验证。原版桌面测试包含 Windows DirectML 平台专用用例。
