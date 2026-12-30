/** Connection state belongs to the remote desktop, not to individual tasks. */
export type ConnectionPhase = 'idle' | 'connecting' | 'connected' | 'disconnected' | 'error';
export type MouseButton = 'left' | 'right' | 'middle';
export type Result = Readonly<{ok: boolean; reason?: string}>;
export type ConnectOptions = { deviceId: string; password: string; signal?: AbortSignal; timeoutMs?: number };
export type CaptureOptions = { signal?: AbortSignal; timeoutMs?: number };
export type Frame = Readonly<{width: number; height: number; rgba: Uint8ClampedArray; sequence: number; timestamp: number}>;
export type DisplayMode = Readonly<{width:number; height:number}>;
type DisplayOptions = {
  displayModes?: readonly DisplayMode[];
  resolutionStatus?: 'waiting'|'unsupported'|'ready'|'pending'|'applied'|'failed'|'timeout'|'closed';
};
export type RemoteState = Readonly<DisplayOptions & {
  phase: ConnectionPhase; connected: boolean; networkReady: boolean; frameReady: boolean;
  width: number; height: number; frameSequence: number;
  displayId: number | null; relativePointer: boolean | null; physicalDisplay: PhysicalDisplay | null;
  /** Failure to enqueue a release on the original channel; not absence of physical ACK. */
  releaseUncertain: boolean; error: string | null;
}>;
export type MousePacket = {type: 0; mouse: {x: number; y: number; s: number; flag: number; relative?: true; dx?: number; dy?: number}};
export type KeyPacket = {type: 1; keyboard: {key_value: number; flag: 0 | 1}};
export type Packet = MousePacket | KeyPacket;
export type PhysicalDisplay = Readonly<{key: string; width: number; height: number}>;
export type PeerSnapshot = DisplayOptions & {
  active: boolean; connected: boolean; networkReady: boolean; channel: RTCDataChannel | null; peer: object | null;
  track: MediaStreamTrack | null; displayId: number | null; physicalDisplay: PhysicalDisplay | null; relative: boolean | null; ice: string | null;
  width: number; height: number; sequence: number; frameAt: number | null;
  video: HTMLVideoElement | null; audioTrack: MediaStreamTrack | null;
};
/** One official peer session; no task or application semantics. */
export interface RemotePeer {
  start(options: ConnectOptions & {timeoutMs: number}): Promise<void>;
  stop(): void;
  snapshot(): PeerSnapshot;
  onBeforeChange(listener: () => void): void;
  requestResolution?(id:number, key:string, mode:DisplayMode):boolean;
  send(action: Packet, channel: RTCDataChannel): boolean;
}
