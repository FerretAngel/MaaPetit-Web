#!/bin/bash
# Rebuild the OpenCV WASM libraries from the pinned, patched sources.
set -euo pipefail
cd "$(dirname "$0")/../../../.local/native"
export PATH="$PWD/toolchain/utilenv/cmake/data/bin:$PWD/toolchain/utilenv/bin:$PWD/toolchain/emsdk/upstream/emscripten:$PATH"
cd stage2-framework-engine/deps
D="$PWD"
grep -q '#include <iterator>' opencv-src/modules/calib3d/src/stereo_geom.cpp
emcmake cmake -S opencv-src -B opencv-build -G Ninja \
 -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX="$D/opencv-install" \
 -DCMAKE_C_FLAGS="-pthread -fexceptions -msimd128 -ffile-prefix-map=$D/opencv-src=opencv" -DCMAKE_CXX_FLAGS="-pthread -fexceptions -msimd128 -ffile-prefix-map=$D/opencv-src=opencv" \
 -DCMAKE_C_FLAGS_RELEASE="-O2 -DNDEBUG" -DCMAKE_CXX_FLAGS_RELEASE="-O2 -DNDEBUG" \
 -DBUILD_LIST=core,imgproc,imgcodecs,features2d,calib3d,flann \
 -DBUILD_SHARED_LIBS=OFF -DBUILD_TESTS=OFF -DBUILD_PERF_TESTS=OFF -DBUILD_EXAMPLES=OFF \
 -DBUILD_DOCS=OFF -DBUILD_opencv_apps=OFF -DBUILD_opencv_js=OFF -DBUILD_opencv_python2=OFF -DBUILD_opencv_python3=OFF -DBUILD_JAVA=OFF \
 -DBUILD_ZLIB=ON -DBUILD_PNG=ON -DBUILD_JPEG=ON -DBUILD_WEBP=OFF -DBUILD_TIFF=OFF \
 -DWITH_PNG=ON -DPNG_HARDWARE_OPTIMIZATIONS=OFF -DWITH_JPEG=ON -DWITH_TIFF=OFF -DWITH_WEBP=OFF -DWITH_OPENJPEG=OFF -DWITH_JASPER=OFF -DWITH_OPENEXR=OFF -DWITH_AVIF=OFF -DWITH_JPEGXL=OFF \
 -DWITH_PROTOBUF=OFF -DWITH_ITT=OFF -DWITH_IPP=OFF -DWITH_OPENCL=OFF -DWITH_OPENGL=OFF -DWITH_QUIRC=OFF \
 -DWITH_FFMPEG=OFF -DWITH_GSTREAMER=OFF -DWITH_GTK=OFF -DWITH_QT=OFF -DWITH_1394=OFF -DWITH_V4L=OFF \
 -DWITH_EIGEN=OFF -DWITH_LAPACK=OFF -DWITH_TBB=OFF -DWITH_PTHREADS_PF=ON -DCPU_BASELINE= -DCPU_DISPATCH=

# OpenCV 在构建摘要中嵌入绝对路径，编译器的 -ffile-prefix-map 无法改写字符串常量。
python3 - <<'PY'
from pathlib import Path

summary = Path("opencv-build/modules/core/version_string.inc")
workspace = Path.cwd().parents[3]
summary.write_text(summary.read_text().replace(str(workspace), "."))
PY

cmake --build opencv-build --parallel "${JOBS:-4}"
cmake --install opencv-build
