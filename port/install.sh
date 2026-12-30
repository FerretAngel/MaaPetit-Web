#!/bin/bash
# 在 Linux 和 macOS 的项目目录中安装浏览器构建依赖。
set -euo pipefail
cd "$(dirname "$0")/.."
export UV_PYTHON_INSTALL_DIR="$PWD/.local/python" UV_LINK_MODE=copy
export PATH="$PWD/.local/tools/bin:$PATH"
native="$PWD/.local/native"
sdk="$native/toolchain/emsdk"
tools="$native/toolchain/utilenv"
headers="$native/framework-wasm/headers"
deps="$native/stage2-framework-engine/deps"

# 按需准备本地项目环境或原生编译工具使用的 uv。
ensure_uv() {
  if ! command -v uv >/dev/null; then
    python3 -m pip install --target .local/tools uv==0.14.0
  fi
}

# Linux 浏览器 CI 的构建脚本只用 Python 标准库，视觉测试在 Pyodide 内运行。
# Windows 的独立 Python 作业和本地安装仍使用完整的项目依赖。
if [[ "${CI:-}" == true && "$(uname -s)" == Linux ]]; then
  echo "Linux browser CI: skipping host Python project environment"
else
  ensure_uv
  uv sync --frozen
fi
pnpm --dir client install --frozen-lockfile
npm ci --prefix port
npm ci --prefix port/engine
mkdir -p .local/pyodide
while read -r sha name; do
  if [[ ! -f .local/pyodide/$name ]]; then
    curl -fsSL --retry 3 "https://cdn.jsdelivr.net/pyodide/v0.26.4/full/$name" -o ".local/pyodide/$name.part"
    echo "$sha  .local/pyodide/$name.part" | shasum -a 256 --check
    mv ".local/pyodide/$name.part" ".local/pyodide/$name"
  fi
done < port/runtime/pyodide.sha256
(cd .local/pyodide && shasum -a 256 --check ../../port/runtime/pyodide.sha256)

# CI 仅在工具链和全部引擎输入完全匹配时复用两个编译文件。
if [[ "${1:-}" == "--reuse-engine" ]]; then
  test -s port/engine/wasm/engine.js
  test -s port/engine/wasm/engine.wasm
  echo "Reusing compiled engine; skipping native tools, headers and OpenCV"
  exit 0
fi

mkdir -p "$deps" "$headers"
if [[ ! -x "$tools/bin/ninja" || ! -x "$tools/cmake/data/bin/cmake" ]]; then
  ensure_uv
  uv pip install --target "$tools" cmake==4.5.2 ninja==1.13.2
fi
if [[ ! -f "$sdk/.emscripten" ]]; then
  mkdir -p "$sdk"
  curl -fsSL --retry 3 https://codeload.github.com/emscripten-core/emsdk/tar.gz/8a318c8b9a41a21936328f0fdff3498d46b7b518 |
    tar -xz -C "$sdk" --strip-components=1
  "$sdk/emsdk" install 7.0.5
  "$sdk/emsdk" activate 7.0.5
fi
# 只提取 Boost 和 Eigen 头文件，Linux 与 macOS 均由 em++ 编译目标代码。
if [[ ! -d "$headers/vcpkg/installed/maa-arm64-osx/include/boost" ]]; then
  archive="$headers/MaaDeps.tar.xz"
  curl -fsSL --retry 3 https://github.com/MaaXYZ/MaaDeps/releases/download/v2.12.6/MaaDeps-arm64-osx-devel.tar.xz -o "$archive"
  echo "f4ce5b35a0827178d128bf65f053c0a16e0163038a700d752de9b4e02966db1f  $archive" | shasum -a 256 --check
  tar -xJf "$archive" -C "$headers" ./vcpkg/installed/maa-arm64-osx/include/{boost,eigen3}
  rm "$archive"
fi
# 重编旧版将本机绝对路径写入构建摘要的静态库。
core="$deps/opencv-install/lib/libopencv_core.a"
if [[ -f "$core" ]] && grep -aFq -e '-ffile-prefix-map=./.local/native/' "$core"; then
  exit 0
fi
if [[ ! -f "$deps/opencv-src/CMakeLists.txt" ]]; then
  mkdir -p "$deps/opencv-src"
  curl -fsSL --retry 3 https://codeload.github.com/opencv/opencv/tar.gz/49486f61fb25722cbcf586b7f4320921d46fb38e |
    tar -xz -C "$deps/opencv-src" --strip-components=1
fi
if ! grep -q '#include <iterator>' "$deps/opencv-src/modules/calib3d/src/stereo_geom.cpp"; then
  patch -d "$deps/opencv-src" -p1 < port/engine/scripts/opencv-4.12-emscripten-libcxx24-iterator.patch
fi
port/engine/scripts/build-opencv.sh
