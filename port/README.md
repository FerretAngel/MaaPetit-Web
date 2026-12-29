# MaaPetit 浏览器本地版

在项目根目录执行下列命令。macOS Apple Silicon 使用 Node.js 22.18+ 或 24、npm、pnpm、Python 3、Git 和 Chrome。客户端的 packageManager 指定 pnpm 版本。uv 按 .python-version 和 uv.lock 安装本地 Python 测试环境。

    ./port/install.sh
    npm --prefix port run build
    ./MaaPetit.command

启动器先检查端口，随后只监听 http://127.0.0.1:18856 。保持主机名和端口一致，浏览器才能继续使用同一来源下的 IndexedDB、配置和连接记录。

安装脚本按锁文件安装客户端、服务端和推理依赖。首次从 Git 检出时还会下载 Pyodide 0.26.4、MaaDeps 头文件、Emscripten 7.0.5、CMake、Ninja 和 OpenCV 4.12 源码，应用编译兼容补丁并生成静态库。这些工具和资源在本机的 .local 目录中。已安装完整依赖后可直接重复构建。手动重编 OpenCV 使用 port/engine/scripts/build-opencv.sh。

完整构建会重新打包原版 Python、任务和模型，编译 WASM，再生成 client/dist-browser。只更新前端时可执行 node port/build-browser.mjs。分发资源的哈希清单在 client/dist-browser/BUILD-SHA256.txt。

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
