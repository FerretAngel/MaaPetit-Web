type CaptureConstructor = new (track: MediaStreamTrack) => { grabFrame(): Promise<ImageBitmap> };

// Read the actual track when the compositor has stopped painting a hidden video.
// Discard and close a late bitmap after cancellation or timeout.
export async function trackFrame(track: MediaStreamTrack, ms: number, signal?: AbortSignal) {
  const Capture = (globalThis as typeof globalThis & { ImageCapture?: CaptureConstructor }).ImageCapture;
  if (!Capture || signal?.aborted || ms <= 0) return null;
  const source = new Capture(track);
  return new Promise<ImageBitmap | null>((resolve) => {
    let settled = false;
    const cancel = () => finish(null);
    const timer = setTimeout(cancel, ms);
    function finish(frame: ImageBitmap | null) {
      if (settled) return frame?.close();
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      resolve(frame);
    }
    signal?.addEventListener('abort', cancel, { once: true });
    source.grabFrame().then(finish, cancel);
  });
}
