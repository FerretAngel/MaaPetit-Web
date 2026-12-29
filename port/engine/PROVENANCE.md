# Native engine/browser tensor port

Locked input:
- MaaPetit: `ade0bf34fcc4a582fa8562902400ab19e4c91908`; no changes in original Python business files or model assets by this port.
- MaaFramework `5.14.2`: [8061d5bcaa3f07afcc1008795913663f64de46c8](https://github.com/MaaXYZ/MaaFramework/tree/8061d5bcaa3f07afcc1008795913663f64de46c8), MaaUtils `6e9ba33f6ad835418097d9324c01c44a82825a2b`. Selective vendoring preserves license.
- FastDeploy (Maa official vcpkg lock, maa-fastdeploy 1.0.7 port8): [e962983da6daba7d0c12f6bf5f8ff7173be70982](https://github.com/MaaXYZ/FastDeploy/tree/e962983da6daba7d0c12f6bf5f8ff7173be70982). Downloaded codeload archive SHA512 `49a21a96a7858b46ef36298c1cf23848ac3eff4079f4371c10de3c0fe72fb24c0d5dc911227ed9ce162bc9541f6166866ea0b52901122014e1ca329da684f488`, matches locked upstream vcpkg hash. Only original vcpkg patch `fix-float16-libcxx-no-specializations.patch` applied for Emscripten libc++ compilation. Original FastDeploy CPU preprocessors, PPOCRv4 pipeline, DB polygon offset/unclip (Clipper), recognition postprocessor/CTC are actually compiled. The browser shim shadows only the native ORT backend header; actual ONNX is evaluated by Ort Web via mailbox. Same original padded batch tensor is sliced along batch axis and results concatenated; no per-line re-preprocessing.
- OpenCV upstream `49486f61fb25722cbcf586b7f4320921d46fb38e` (4.12) built by scripts/build-opencv.sh, with documented Emscripten libc++ iterator patch.
- Emscripten 7.0.5 `8a4769663e53a3b44b1da03809cb079b45e032a4`, emsdk checkout `8a318c8b9a41a21936328f0fdff3498d46b7b518`. ORT Web `1.31.1` package lock.

## Upstream core differences
14 existing MaaFramework source differences at first successful build:
- API/MaaFramework.cpp: statically construct official CustomControlUnit; unavailable native controller constructors return failure.
- Global/PluginMgr.cpp/.h: no native dynamic plugin loading.
- Resource/ResourceMgr.cpp/.h: change native inference providers to browser NN/ORT backend; original OCRResMgr restored.
- Vision/NeuralNetworkClassifier.cpp/.h and NeuralNetworkDetector.cpp/.h: native session replaced by browser tensor mailbox; retain the original OpenCV preprocessing/postprocessing.
- Task/Component/Recognizer.cpp: substitute native classifier/detector session lookup, fail unsupported type explicitly; original OCR and batch-prefetch functions restored. 
- Task/TaskBase.cpp: do not treat a genuinely unsupported recognizer as a successful inverse recognition.
- Task/Component/CommandAction.cpp: OS process commands unavailable.
- Controller/ControllerAgent.cpp/.h: old scroll patch was present at first build; restored byte-for-byte after coordinator approval. Original C++ explicit-position pipeline scroll retained; original Python direct scroll after normal hover handled by the browser SDK RemoteIO adapter (not a core patch). Final count 12 original source files differ.
MaaUtils one platform difference inherited. Added BrowserNNResMgr is platform-specific tensor bridge. Original Vision/OCRer.cpp/.h and Resource/OCRResMgr.cpp/.h hash-match the locked original, and actual PPOCRv4 original implementation is linked. No task-specific filters/permissions in this engine package.

## Verification and limits

Run npm --prefix port test from the repository root after building. The model smoke test uses deterministic synthetic tensors on the 12 original ONNX weights. The original OCR test uses the public Glenn shop screenshot. The comparison script checks the text, bounding boxes and scores against tests/native-reference.txt. The browser build records current WASM and asset hashes in BUILD-SHA256.txt.

The engine uses the original custom controller, ORT Web and FastDeploy OCR. Native plugins, platform executables and operating system commands are unavailable. OpenCV lacks xfeatures2d/SURF. The OpenCV worker cap leaves space in the eight-thread pool for the three Maa asynchronous runners and the logger. Worker disposal is covered by tests/worker-lifetime.cjs. These fixture tests do not verify gameplay or physical input delivery.
