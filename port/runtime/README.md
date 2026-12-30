# Browser runtime boundary

This is an independent compatibility adapter for the immutable project source.
It imports the actual original `maapetit.agent.main` and registers all of its
50 CustomActions and one CustomRecognition with real WASM MaaFramework.
It does not replace task manifests, custom parameters or agent decisions.

## Runtime contracts

- `createBrowserRuntimeHost({remote,storage,assets,onEvent,inference})` is the product
  entry. `inference.provider` accepts `wasm` or `webgpu`. The host reports the
  selected backend for each model. Call `await host.setInference(options)` only
  between tasks. `prepareResources()` performs actual native resource loading.
  `runTask(entry,overrides,{signal})` executes original Tasker; returns actual
  `{id,status,state}`. `stop`, `capture`, `getState`, and `dispose` are the
  host interface. `resourcesLoaded` indicates most recent successful resource
  preparation; the isolated worker/FS is reopened per original queued task.
- The only remote transport supplies raw RGBA screenshots and ordinary
  keyboard/mouse operations. The native CustomController preserves actual
  original down/up features, including original ordinary click duration,
  long press, hover and swipe. A bounded upload buffer accepts up to 32 MiB
  of RGBA pixels. OpenCV converts them to BGR before the original controller
  scales the image. Encoded images remain available to standalone engine users.
- Original Python uses the standard Maa SDK facade in `python/maa`.
  Native synchronous Context calls bridge a dedicated Pyodide Worker through
  a shared mailbox. Images and float tensors travel as typed views, with only
  metadata encoded as JSON. Each reentrant callback has a separate slot.
  NumPy owns received arrays, so earlier results survive buffer reuse.
- Persistent original data paths are under /workspace. Caller supplies an
  exclusive workspace lease and atomic commit. Original file_io writes retain
  original content/atomic rename and checkpoint immediately; other files are
  persisted in the ending snapshot, including failures. Browser lock replaces
  native cross-process file lock for this isolated workspace only.
- The native Python ONNX DLL factory gets a raw Float32Array browser provider
  and identifies the actual original model bytes by SHA-256. Original image
  processing/output decoding is unchanged. Pure visual async execution uses
  a separate Pyodide worker running the original detector method and raw
  browser ORT. Its pending job can be cancelled, executing WASM inference is
  not preemptible. Debug PNG saver uses actual completed local file futures.
- Original polling audio monitor uses the authorized remote receiver PCM via
  the audio platform adapter; detector and visual fallback remain original.
  No process-specific WASAPI stream, remote OS process/focus API, or general
  native DLL loading exists in the browser. Native process start/stop and
  arbitrary shell launch are unavailable. Not all original native threading
  dependencies are implemented (fertilizer, external catalog/aggregator,
  rhythm/background native capture still require dedicated validation).
- Original relative mouse operation requires actual official transport
  capability; absence is not silently simulated. The original foreground
  adapter reports only selected remote screen connection, not a pretend
  Windows window handle. Native keyboard text support is limited to the
  transport's actually supported characters; no claim of physical ACK.

## Local evidence (Node/WASM, not browser or game end-to-end)

`smoke-import.cjs`: actual Pyodide import, 50+1 registrations.
`smoke-native.mjs`: original LogMessageAction under real Tasker, status 3000.
`smoke-inspect.mjs`: actual project public screenshot fixture, original
InspectUIAction, original nested LogMessageAction, original diagnostic JSON
18 actual OCR texts, 3000. No keyboard/mouse sent.
`smoke-model-worker.mjs`: synthetic uniform frame, actual original
BeachDetectorAI preprocess/model/postprocess in real isolated worker,
real model input [1,3,544,960], output [1,19,10710], legitimate empty result.
`smoke-input-edges.mjs`: generic synthetic task and recorded no-target input
edges, actual native durations ~56ms click, ~206ms long press, ~54ms key click.
No actual remote host, account, game control, or physical delivery tested.

`pack.py` packages original all Python/non-Python source resources and
project resources, produces an exact model hash manifest. Browser-served
artifacts are /runtime-assets/python.zip, /runtime-assets/manifest.json,
pinned Pyodide package dir /runtime-assets/pyodide/, actual WASM engine
/runtime-assets/engine/{engine.js,engine.wasm}; original project resources
are also served at /maapetit-project/ for standalone access and older workers.

On first initialization the host transfers original resource bytes directly from
the unpacked Python filesystem to the engine. Up to four files are in flight.
Workers without this capability, and individual files missing from the archive,
fall back to static GET requests. Network failures and interrupted response
bodies have a three-attempt limit. Permanent HTTP errors identify the failing
path without including query strings. `smoke-assets.mjs` tests retries, failure
cleanup and the legacy fallback. `smoke-model-worker.mjs` compares each
transferred file with its original before testing the model.
