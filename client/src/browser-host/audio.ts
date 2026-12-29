import { isBrowserHost } from './mode';
type AudioModule = { prepareAudio(): Promise<void> };
let audio: AudioModule | undefined;
// Preload the exact same ES module URL as the runtime. A task click calls it
// synchronously (browser user activation); no audio source is attached here.
if (isBrowserHost()) {
  const url = '/runtime-assets/audio/audio-host.mjs';
  void import(/* @vite-ignore */ url).then(module => { audio = module as AudioModule; }).catch(() => {});
}
export function prepareAudio() {return audio?.prepareAudio() ?? Promise.resolve();}
