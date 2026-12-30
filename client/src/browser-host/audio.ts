/** 提前加载音频模块，以便在用户手势中创建音频上下文。 */
import { isBrowserHost, isPages, runtimeRoot } from './mode';
type AudioModule = { prepareAudio(): Promise<void> };
let audio: AudioModule | undefined;
// Preload the exact same ES module URL as the runtime. A task click calls it
// synchronously (browser user activation); no audio source is attached here.
if (isBrowserHost() && (!isPages || window.crossOriginIsolated)) {
  const url = runtimeRoot + '/audio/audio-host.mjs';
  void import(/* @vite-ignore */ url).then(module => { audio = module as AudioModule; }).catch(() => {});
}
export function prepareAudio() {return audio?.prepareAudio() ?? Promise.resolve();}
