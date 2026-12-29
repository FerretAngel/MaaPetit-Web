# Browser engine port

This package supplies actual MaaFramework and FastDeploy OCR in WebAssembly,
with the original model tensor inference delegated to ONNX Runtime Web.
See PROVENANCE.md for pinned sources, exact compatibility differences and evidence.

Install JS dependencies with `npm ci` from this directory. To use the already
verified local Emscripten/OpenCV dependency installation, run
`npm run build` (or configure the paths in scripts/build.py through
MAA_BUILD_DEPS, EMSDK_ROOT, OPENCV_INSTALL,
BOOST_INCLUDE, NINJA). Serve `wasm/engine.js` and `wasm/engine.wasm`
together and package ORT Web's `dist` WASM assets with the worker. Emscripten
pthreads require browser cross-origin isolation.

Reproduce offline Node fixture tests:
```sh
npm run test:models
npm run test:ocr
```
The former checks all original project ONNX weights and raw batch equivalence;
the latter checks the actual original OCR pipeline on a public project fixture.
Neither test connects to any remote device or sends keyboard/mouse input.
