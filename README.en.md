# MaaPetit-Web

**A browser companion for Petit Planet** · [简体中文](README.md) / English

[![Web CI](https://github.com/FerretAngel/MaaPetit-Web/actions/workflows/ci.yml/badge.svg)](https://github.com/FerretAngel/MaaPetit-Web/actions/workflows/ci.yml)
[![Deploy Pages](https://github.com/FerretAngel/MaaPetit-Web/actions/workflows/deploy-pages.yml/badge.svg?branch=main)](https://github.com/FerretAngel/MaaPetit-Web/actions/workflows/deploy-pages.yml)
[![AGPL-3.0-only](https://img.shields.io/badge/license-AGPL--3.0--only-54665e)](LICENSE)

**[Open the web app](https://ferretangel.github.io/MaaPetit-Web/)** · [Quick start](#quick-start) · [Self-host](#development-and-deployment) · [Report an issue](https://github.com/FerretAngel/MaaPetit-Web/issues) · [Upstream](https://github.com/architect9331/MaaPetit)

MaaPetit-Web is an independently maintained browser port of [architect9331/MaaPetit](https://github.com/architect9331/MaaPetit). Browse collections, plan crops and look up recipes from the web app. For automation, the browser runs image recognition and task logic while **CrossDesk runs on the gaming PC**. You can use these features without installing the MaaPetit desktop client or running a MaaPetit backend.

> See [recent Pages deployments](https://github.com/FerretAngel/MaaPetit-Web/actions/workflows/deploy-pages.yml) or [run the app locally](#development-and-deployment).

![Daily task settings in the web app, shown in Chinese](docs/images/web-overview.png)

## Quick start

1. Open the web app in the latest desktop Chrome and read the usage notice. To browse the guides and planners, choose **Choose Later** and continue to the main screen without connecting.
2. For automation, [install and run CrossDesk](https://www.crossdesk.cn/download/) on an authorized Windows gaming PC. Keep it online and launch *Petit Planet* manually.
3. On the [CrossDesk connection screen](docs/images/web-crossdesk.png), enter the **device ID** and **connection password** shown on the PC, then select **Connect**. Verify any control request before approving it on the PC. You can also open the connection panel from the bottom left of the main screen.
4. Wait for the screen dimensions to appear and check the remote preview. Keep the game in the foreground and unobstructed. Check that the selected resources and aspect ratio match the game.
5. Try one task first. For example, select the daily preset, enable only the mailbox task and keep read mail. Review the settings, then select **Start Tasks**. Keep the tab open and watch the log. If you choose **Connect and start** when prompted, the selected tasks start as soon as the connection succeeds.

## Task resources and inference acceleration

- Opening a production build starts a background download of the task engine, Python environment, models and templates. The first visit uses about **250 MiB** even if you only browse the guides. Later visits to the same site in the same browser reuse IndexedDB entries and download only changed or missing files. If storage is blocked, full or cleared, starting a task may require another download.
- Under [Settings → Display & Engine](docs/images/web-inference.png), turn on **GPU inference acceleration (WebGPU)** to try the GPU the next time you start tasks. The default CPU backend selects the WASM thread count automatically. Unsupported browsers, devices and models fall back to the CPU. After inference starts, the switch shows the most recently used backend and any fallback reason. Performance depends on the device.

## What changes in the browser?

| Feature | MaaPetit desktop | MaaPetit-Web |
| --- | --- | --- |
| Task engine and recognition | Native engine and Python | WebAssembly, Pyodide and ONNX Runtime Web in the browser |
| Game control | Native controllers | Remote video and keyboard/mouse input through CrossDesk |
| Planning | Desktop workbenches | Browse collections, crops, compost, flower breeding and recipes without a remote session |
| Launch and exit | Can control game processes | Start and close the game manually. Leave the exit task unchecked |
| QQ notifications and icon proxy | Local services | Unavailable on static sites. Some icons may show placeholders |
| Data and updates | Local files and client updates | Settings and records in the browser. Reload for new versions |

The port includes presets for daily claims, fishing, beachcombing and cooking. Hardware, video quality and input support can affect results. Individual tasks still need live testing. The [upstream task guide](docs/en-us/manual/features/README.md) covers the shared tasks. Its desktop installation, window binding and global hotkey instructions apply only to the native client.

## Privacy and risks

- This free, unofficial open-source project has no affiliation with the game developer or publisher. Automation may violate game rules, lead to account restrictions or bans, or consume items unintentionally. Review the [upstream risk notice](docs/en-us/manual/risk-disclaimer.md) before proceeding.
- CrossDesk transports desktop video, input and available audio. Connect only to devices you are authorized to control. Close sensitive windows and disconnect when finished. Select **Clear saved connection** to remove the saved device ID and password.
- Browser storage follows the [same-origin policy](https://developer.mozilla.org/en-US/docs/Web/Security/Same-origin_policy). Projects under the same GitHub Pages hostname can share storage even at different paths. Leave password saving off and consider a dedicated domain for long-term use. Records do not automatically transfer across origins or browsers, and clearing site data can delete them.

## How it works

```mermaid
flowchart LR
    Site[Static site] -->|App and models| UI
    subgraph Browser
        UI[React UI] <--> DB[(IndexedDB)]
        UI --> Host[Task runtime]
        Host <--> Python[Pyodide · Python]
        Host <--> Engine[MaaFramework · OpenCV WASM]
        Engine <--> Model[ONNX Runtime Web]
        Host <--> Remote[CrossDesk Web Client]
    end
    Remote <-->|WebRTC| PC[Gaming PC]
```

## Development and deployment

Use Node.js 24, pnpm 10, Bash, Python 3, uv, Git, curl, tar, xz, patch and shasum. Run these commands from the repository root.

```bash
bash port/install.sh
npm --prefix port run build
npm --prefix port start
```

Open [the local app](http://127.0.0.1:18856/). For UI development, run `pnpm --dir client install --frozen-lockfile` followed by `pnpm --dir client dev`. Without the compiled engine this only previews the interface.

- **GitHub Pages** — In Settings → Pages → Source, select [GitHub Actions](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site). Pull requests and pushes to `main` run checks based on the changed files. Pushes affecting the site deploy after the checks pass. In Actions, run **Deploy Pages** on `main` to publish manually or **Full Test** to check the code without publishing. [See the checks and deployment rules](docs/en-us/develop/testing-and-ci.md).
- **Self-hosting** — After installation, run `MAAPETIT_PAGES_BASE=/ npm --prefix port run build` for the domain root, or set the base to the published subdirectory including both slashes. Serve the contents of the generated **client/dist-browser/** folder over HTTPS at that path. See the [Nginx / 1Panel configuration and verification commands](port/README.md) for isolation headers and MIME types.

## Troubleshooting

**Why does the page reload on first visit?** The Pages build uses a Service Worker to enable the cross-origin isolation required for multithreaded WebAssembly. If it keeps reloading or reports isolation failure, open the site in its own Chrome tab, allow Service Workers and verify the deployment path.

**Why can I see the app but not start a task?** Check that the remote preview is ready. On a self-hosted site, check the runtime requests for 404s and verify that `crossOriginIsolated` returns `true` in DevTools. Opening the HTML file directly will not work.

Report problems to [MaaPetit-Web Issues](https://github.com/FerretAngel/MaaPetit-Web/issues). Include the browser version, hosting setup, reproduction steps and sanitized logs. Omit device IDs, passwords and keys. Black out the player UID in the lower right of game screenshots before sharing.

## Credits and license

Thanks to the [MaaPetit authors and contributors](https://github.com/architect9331/MaaPetit/graphs/contributors), [MaaFramework](https://github.com/MaaXYZ/MaaFramework), [MXU](https://github.com/MistEO/MXU), [CrossDesk](https://github.com/kunkundi/crossdesk), [Pyodide](https://github.com/pyodide/pyodide), [OpenCV](https://github.com/opencv/opencv) and [ONNX Runtime](https://github.com/microsoft/onnxruntime). Upstream also credits [MaaCommonAssets](https://github.com/MaaXYZ/MaaCommonAssets), [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR), [XXB](https://github.com/mywen35-beep/XXB) and [Bugu Tunes / Tingpu](https://github.com/Yun-19999/xingbugudi-music-tool).

[This project's source code](https://github.com/FerretAngel/MaaPetit-Web) remains licensed under **[AGPL-3.0-only](LICENSE)**. Game assets belong to their respective rights holders. See [third-party notices](THIRD_PARTY_NOTICES.md), [licenses](licenses/), [engine sources and modifications](port/engine/PROVENANCE.md) and the [CrossDesk adapter notes](web-adapters/remote-io/README.md).
