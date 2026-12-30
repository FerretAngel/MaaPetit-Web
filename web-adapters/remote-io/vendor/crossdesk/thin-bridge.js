// Interface to the unmodified official send() and WebRTC session implementation.
// The parent RemoteController owns the only held-input ledger.
(() => {
  'use strict';
  let operation = 0, sequence = 0, frameAt = null, seenTrack = null, callback = null;
  const video = elements.video;
  // Compositor callbacks can pause for the embedded WebRTC video.
  // Count decoded frames too, without refreshing timestamps on a stalled stream.
  let decoded = 0;
  let beforeChange = null;
  const changed = () => { try { beforeChange?.(); } catch (_) {} };
  window.ThinCrossDeskBeforeChannelChange = changed;
  window.ThinCrossDeskBeforeDisplayChange = changed;
  function track() { return video?.srcObject?.getVideoTracks?.()[0] || null; }
  function sampleFrame() {
    callback = null;
    const current = track();
    if (seenTrack !== current) { seenTrack = current; frameAt = null; decoded = 0; }
    if (thinConnectRequested && current && video.videoWidth && video.videoHeight) {
      sequence++; frameAt = Date.now();
    }
    watchFrame();
  }
  function watchFrame() {
    if (callback === null && video?.requestVideoFrameCallback && thinConnectRequested)
      callback = video.requestVideoFrameCallback(sampleFrame);
  }
  function snapshot() {
    const channel = control.dataChannel;
    const current = track();
    if (seenTrack !== current) { seenTrack = current; frameAt = null; decoded = 0; }
    const count = video?.getVideoPlaybackQuality?.().totalVideoFrames ?? 0;
    if (current?.readyState === 'live' && !current.muted && count > decoded && video.readyState >= 2) {
      sequence++; frameAt = Date.now();
    }
    decoded = count;
    const ice = pc?.iceConnectionState ?? null;
    const displayId = Number.isInteger(control.displayId) ? control.displayId : Number(elements.displaySelect?.value || 0);
    const mode = pc?.crossdeskDisplayResolutions?.display(displayId);
    const connected = Boolean(isConnectionSessionActive && channel?.readyState === 'open' && ice !== 'failed' && ice !== 'closed');
    return {
      active: isConnectionSessionActive && ice !== 'closed' && ice !== 'failed',
      channel: channel?.readyState === 'open' ? channel : null,
      peer: pc,
      displayId, physicalDisplay: mode ? {key:mode.display_key,width:mode.width,height:mode.height} : null,
      videoPreference: pc?.crossdeskVideoSettings?.state.selection.preference,
      videoStatus: pc?.crossdeskVideoSettings?.state.status,
      track: current,
      relative: control.supportsRelativeMouse,
      ice, connected, networkReady: connected && (ice === 'connected' || ice === 'completed'),
      width: video?.videoWidth || 0, height: video?.videoHeight || 0,
      sequence, frameAt,
      video, audioTrack: elements.audio?.srcObject?.getAudioTracks?.().find(t=>t.readyState==='live') || null,
      loginRejected
    };
  }
  function stop() {
    operation++; changed(); thinConnectRequested = false;
    if (callback !== null) { video?.cancelVideoFrameCallback?.(callback); callback = null; }
    if (isConnectionSessionActive) disconnect();
    clearTimeout(reconnectTimer); reconnectTimer = null;
    clearTimeout(connectHintTimer); connectHintTimer = null;
    clearConnectionTimeout(); clearIceDisconnectedTimeout(); stopHeartbeat();
    const socket = websocket; websocket = null;
    try { socket?.close(); } catch (_) {}
    isLoggedIn = false; sessionTicket = null; frameAt = null; seenTrack = null;
    elements.transmissionPwdInput.value = ''; elements.transmissionIdInput.value = '';
    setSignalingConnectionState(SignalingConnectionState.disconnected);
  }
  async function start({deviceId,password,timeoutMs}) {
    stop(); const id = operation;
    if (!deviceId || typeof password !== 'string' || password.length !== 6) throw new Error('请输入设备 ID 与 6 位密码');
    thinConnectRequested = true; loginRejected = false; reconnectAttempt = 0;
    elements.transmissionIdInput.value = deviceId;
    elements.transmissionPwdInput.value = password;
    watchFrame(); connectSignaling(false);
    const deadline = Date.now() + timeoutMs;
    const until = async (predicate) => {
      while (!predicate()) {
        if (operation !== id || !thinConnectRequested) throw new Error('连接已取消');
        if (Date.now() >= deadline) throw new Error('连接超时');
        if (loginRejected) throw new Error('信令登录被拒绝');
        await new Promise(resolve=>setTimeout(resolve, 40));
      }
    };
    try {
      await until(()=>isLoggedIn && isSignalingOpen());
      connect(); elements.transmissionPwdInput.value = '';
      await until(()=>{
        if (!isConnectionSessionActive) throw new Error('官方连接失败或被远端关闭');
        return snapshot().networkReady;
      });
      control.setViewOnly(false);
    } catch (e) { if (operation === id) stop(); throw e; }
  }
  window.ThinCrossDeskPeer = {
    start, stop, snapshot,
    onBeforeChange(listener) { beforeChange = listener; },
    requestVideoPreference(preference) {
      const settings = pc?.crossdeskVideoSettings;
      return settings?.request({ ...settings.state.selection, preference }) ?? false;
    },
    send(action, channel) { return control.dataChannel === channel && channel?.readyState === 'open' && control.send(action) === true; }
  };
})();
