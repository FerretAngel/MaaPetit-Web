"""Browser audio capture boundary for the original KnockMonitor API.

Original KnockDetector and KnockGate are reused without source changes. A
synchronous host RPC drains bounded 48 kHz PCM from the authorized receiver
track; because WebAssembly Python cannot use the native capture-reader thread,
the platform monitor processes PCM on the original gate's normal state polls.
"""
from __future__ import annotations

import base64
from collections import deque
import time
import numpy as np


def install():
    from maapetit.agent import fishing_audio as original
    from runtime_adapter import call

    class BrowserKnockMonitor:
        def __init__(self, process_id=None):
            self.process_id = process_id
            self._running = False
            self._source = None
            self._reason = None
            self._events = []
            self._last_signal_at = None
            self._detector = original.KnockDetector(original.SAMPLE_RATE)
            self._fed = 0
            self._timeline = deque(maxlen=32)
            self._position = None

        def start(self, *, stopped=lambda: False):
            if stopped() or self._running:
                return
            try:
                result = call("audioStart")
                self._running = bool(result["ok"])
                self._source = result.get("source")
                self._reason = result.get("reason")
            except Exception as exc:
                self._reason = str(exc)
            if stopped():
                self.stop()

        def stop(self):
            self._running = False
            try:
                call("audioStop")
            except Exception:
                pass

        def _retire(self, reason):
            self._reason = reason
            self.stop()

        def _poll(self):
            if not self._running:
                return
            try:
                result = call("audioDrain")
                now = time.perf_counter()
                if not result["ok"]:
                    self._retire(result.get("reason") or "远程音频不可用")
                    return
                for block in result["blocks"]:
                    samples = np.frombuffer(base64.b64decode(block["pcm"], validate=True), dtype="<f4")
                    if samples.size != 960 or not np.all(np.isfinite(samples)):
                        raise ValueError("PCM block invalid")
                    position = block["position"]
                    if self._position is not None and position != self._position:
                        raise ValueError("PCM sample gap")
                    self._position = position + samples.size
                    # Clock alignment is local receipt, not remote physical capture.
                    block_end = now - max(0., float(block["age"]))
                    block_t = block_end - samples.size / original.SAMPLE_RATE
                    if float(np.sqrt(np.mean(samples * samples))) >= original._SIGNAL_RMS_MIN:
                        self._last_signal_at = block_end
                    self._timeline.append((self._fed, int(samples.size), block_t))
                    for index in self._detector.feed(samples):
                        stamp = next((t + (index-start)/original.SAMPLE_RATE for start, count, t in reversed(self._timeline) if start <= index < start+count), block_t)
                        self._events.append(stamp)
                    self._events = self._events[-64:]
                    self._fed += samples.size
            except Exception as exc:
                self._retire(str(exc))

        @property
        def running(self):
            self._poll()
            return self._running

        @property
        def source(self):
            return self._source

        @property
        def failure_reason(self):
            return self._reason

        def signal_age(self):
            self._poll()
            if not self._running or self._last_signal_at is None:
                return None
            return max(0., time.perf_counter() - self._last_signal_at)

        def events(self):
            self._poll()
            return list(self._events)

    # Installed before original action modules import their capture monitor.
    # The original detector and gate classes are unchanged.
    original.KnockMonitor = BrowserKnockMonitor
