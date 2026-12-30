/** Remote desktop capture, coordinate mapping and held-input ownership. */
import {trackFrame} from './track-frame';
import {CrossDeskPeer} from './crossdesk-peer';
import type {CaptureOptions, ConnectOptions, DisplayMode, Frame, MouseButton, Packet, PeerSnapshot, RemotePeer, RemoteState, Result} from './types';
const initial: RemoteState = {phase:'idle',connected:false,networkReady:false,frameReady:false,width:0,height:0,frameSequence:0,displayId:null,relativePointer:null,physicalDisplay:null,displayModes:undefined,resolutionStatus:undefined,releaseUncertain:false,error:null};
const ok=():Result=>({ok:true});
const fail=(reason:string):Result=>({ok:false,reason});
const flags: Record<MouseButton,readonly [number,number]>={left:[1,2],right:[3,4],middle:[5,6]};
const button=(v:MouseButton|number):MouseButton|null=>typeof v==='number'?(['left','right','middle'] as const)[v]??null:flags[v]?v:null;
type Position = {x:number;y:number;channel:RTCDataChannel;relative?:true};
type Basis = {width:number;height:number;physicalDisplay:PeerSnapshot['physicalDisplay'];track:MediaStreamTrack|null;displayId:number|null;channel:RTCDataChannel};
const cancelError=()=>new Error('操作已取消');
// Check decoded pixels before any scaling by the recognition engine.
const usableSize=(width:number,height:number)=>width>=1280&&height>=720&&width*9===height*16;
const usableStream=(s:PeerSnapshot)=>s.networkReady&&s.resolutionStatus!=='pending'&&usableSize(s.width,s.height);
const sameDisplay=(a:PeerSnapshot['physicalDisplay'],b:PeerSnapshot['physicalDisplay'])=>!a&&!b||!!a&&!!b&&a.key===b.key&&a.width===b.width&&a.height===b.height;
const displayChanged=(a:PeerSnapshot['physicalDisplay'],b:PeerSnapshot['physicalDisplay'])=>!!a&&!!b&&!sameDisplay(a,b);
function wait(ms:number,signal?:AbortSignal):Promise<void>{return new Promise((resolve,reject)=>{if(signal?.aborted){reject(cancelError());return;}const abort=()=>{clearTimeout(id);reject(cancelError());};const id=setTimeout(()=>{signal?.removeEventListener('abort',abort);resolve();},ms);signal?.addEventListener('abort',abort,{once:true});});}
/** Only the ordinary remote desktop I/O adapter; no task, model or scene knowledge. */
export class RemoteController {
  private peer:RemotePeer|null=null; private connectAbort:AbortController|null=null;
  private state:RemoteState=initial; private listeners=new Set<(state:RemoteState)=>void>();
  private keys=new Map<number,RTCDataChannel>(); private buttons=new Map<MouseButton,Position>();
  private lastPoint:Position|null=null; private basis:Basis|null=null; private generation=0;
  private motionRevision=0;
  private pixels:CanvasRenderingContext2D|null=null;
  private nextRead=0;
  private completedRead=0;
  private lastVideoSequence=-1;
  private stalledSequence=-1;
  private timer:ReturnType<typeof setInterval>|null=null;
  private observed:PeerSnapshot|null=null; private relativePeer:object|null=null; private relativeCapability:boolean|null=null;
  constructor(private readonly factory:()=>RemotePeer=()=>new CrossDeskPeer()){}
  getState(){this.poll();return this.state;}
  subscribe(listener:(state:RemoteState)=>void){this.listeners.add(listener);listener(this.getState());return ()=>this.listeners.delete(listener);}
  private update(patch:Partial<RemoteState>){const next={...this.state,...patch};if(Object.keys(next).every(k=>next[k as keyof RemoteState]===this.state[k as keyof RemoteState]))return;this.state=next;for(const fn of this.listeners){try{fn(next);}catch(_){}}}
  private reliable(channel:RTCDataChannel|null){return !!channel&&channel.readyState==='open'&&channel.ordered===true&&channel.maxPacketLifeTime===null&&channel.maxRetransmits===null;}
  private poll(){
    const s=this.peer?.snapshot();if(!s)return;
    const old=this.observed;
    // Actual type-3 HostInfo describes the host, not an individual channel.
    // Never transfer this observation to a different RTCPeerConnection.
    if(s.peer!==this.relativePeer){this.relativePeer=s.peer;this.relativeCapability=null;}
    if(s.peer&&s.relative!==null)this.relativeCapability=s.relative;
    // Revoke old coordinate basis only on actual endpoint change, never decoder resize.
    if(old&&(old.channel!==s.channel||old.track!==s.track||old.displayId!==s.displayId||displayChanged(old.physicalDisplay,s.physicalDisplay))){
      this.releaseAll();this.basis=null;this.lastPoint=null;this.lastVideoSequence=-1;
    }
    if(old?.connected&&!s.connected){this.releaseAll();this.basis=null;}
    // Do not use the pre-outage frame when ICE recovers before video does.
    if(!usableStream(s))this.stalledSequence=s.sequence;
    const displayModes=old?.displayModes===s.displayModes?this.state.displayModes:
      s.displayModes?.filter(m=>usableSize(m.width,m.height)).sort((a,b)=>a.width-b.width);
    this.observed=s;
    this.update({connected:s.connected,networkReady:s.networkReady,displayModes,resolutionStatus:s.resolutionStatus,
      frameReady:usableStream(s)&&s.sequence!==this.stalledSequence&&!!s.frameAt&&Date.now()-s.frameAt<=2000&&!!s.width&&!!s.height&&!!s.track,
      phase:s.connected?'connected':s.active||this.connectAbort?'connecting':'disconnected',
      width:s.width,height:s.height,frameSequence:s.sequence,displayId:s.displayId,relativePointer:this.relativeCapability,physicalDisplay:sameDisplay(this.state.physicalDisplay,s.physicalDisplay)?this.state.physicalDisplay:s.physicalDisplay});
  }
  async connect(options:ConnectOptions){
    this.disconnect(); const generation=++this.generation;
    const attempt=new AbortController();this.connectAbort=attempt;
    const abort=()=>attempt.abort();options.signal?.addEventListener('abort',abort,{once:true});
    if(options.signal?.aborted)attempt.abort();
    this.update({...initial,phase:'connecting'});
    const peer=this.factory(); this.peer=peer;
    peer.onBeforeChange(()=>{if(this.peer===peer){this.releaseAll();this.basis=null;this.lastPoint=null;this.lastVideoSequence=-1;}});
    this.timer=setInterval(()=>this.poll(),100);
    try{
      await peer.start({...options,signal:attempt.signal,timeoutMs:options.timeoutMs??30000});
      if(this.generation!==generation||attempt.signal.aborted)throw cancelError();
      this.poll(); if(!this.state.connected)throw new Error('远程连接尚未可用');
    }catch(e){if(this.generation===generation){this.disconnect();this.update({phase:'error',error:e instanceof Error?e.message:'远程连接失败'});}throw e;}
    finally{options.signal?.removeEventListener('abort',abort);if(this.connectAbort===attempt)this.connectAbort=null;}
  }
  disconnect():Result{
    this.generation++;this.stalledSequence=-1;this.pixels=null;this.lastVideoSequence=-1;this.connectAbort?.abort();this.connectAbort=null;
    const result=this.releaseAll();const peer=this.peer;this.peer=null;
    if(this.timer!==null){clearInterval(this.timer);this.timer=null;}
    try{peer?.stop();}finally{this.keys.clear();this.buttons.clear();this.basis=null;this.lastPoint=null;this.observed=null;this.relativePeer=null;this.relativeCapability=null;this.update({...initial,phase:peer?'disconnected':'idle',releaseUncertain:!result.ok,error:result.reason??null});}
    return result;
  }
  /** Only a user selection may change the current remote monitor. */
  requestResolution(displayKey:string,mode:DisplayMode):boolean{
    const state=this.getState();
    if(!state.networkReady||state.displayId===null||state.physicalDisplay?.key!==displayKey||
       state.resolutionStatus==='pending'||!state.displayModes?.includes(mode))return false;
    const sent=this.peer?.requestResolution?.(state.displayId,displayKey,mode)??false;
    this.poll();
    return sent;
  }
  getVideo(){return this.peer?.snapshot().video??null;}
  getAudioTrack(){const s=this.peer?.snapshot();return s?.connected&&s.audioTrack?.readyState==='live'?s.audioTrack:null;}
  /**
   * Read the latest decoded frame. Reuse the canvas, never the returned pixels.
   * @param {CaptureOptions} options Deadline and cancellation signal for this read.
   * @returns {Promise<Frame>} RGBA image with its original display coordinates.
   */
  async capture(options:CaptureOptions={}):Promise<Frame>{
    const deadline=Date.now()+(options.timeoutMs??Infinity),generation=this.generation;
    const previous=this.peer?.snapshot();if(!previous?.active)throw new Error('尚未连接远程桌面');
    const read=++this.nextRead;
    do{
      if(options.signal?.aborted||this.generation!==generation||read<this.completedRead)throw cancelError();
      this.poll();
      const s=this.peer?.snapshot();
      if(!s?.active)throw new Error('远程桌面连接已结束');
      if(usableStream(s) && s.channel && s.track?.readyState==='live' && !s.track.muted && s.video){
        const age=s.frameAt===null?Infinity:Date.now()-s.frameAt;
        const fresh=s.video.readyState>=2 && age>=0 && age<=250 && s.sequence!==this.stalledSequence && s.sequence!==this.lastVideoSequence;
        // Hidden tabs can stall compositor callbacks. Read the live track
        // instead, dropping its bitmap when newer decoded pixels are available.
        const bitmap=fresh?null:await trackFrame(s.track,Math.min(250,deadline-Date.now()),options.signal).catch(()=>null);
        try{
          if(options.signal?.aborted||generation!==this.generation||read<this.completedRead)throw cancelError();
          const a=this.peer?.snapshot();
          if(!a?.active)throw new Error('远程桌面连接已结束');
          // The track may have stalled or changed during grabFrame. Discard its
          // pixels and sample the live session again after recovery.
          if(!usableStream(a)||a.channel!==s.channel||a.track!==s.track||a.video!==s.video||
             a.displayId!==s.displayId||displayChanged(a.physicalDisplay,s.physicalDisplay)){
            await wait(50,options.signal);
            continue;
          }
          const updated=a.sequence>s.sequence&&a.video.readyState>=2&&a.frameAt!==null&&Date.now()-a.frameAt<=250;
          const video=fresh||updated;
          const source=video?a.video:bitmap;
          const w=video?a.video.videoWidth:bitmap?.width??0,h=video?a.video.videoHeight:bitmap?.height??0;
          if(source && usableSize(w,h) && a.width===w && a.height===h && Date.now()<=deadline){
            if(w*h>8*1024*1024)throw new Error('远程画面超过 32 MiB 截图限制');
            const ctx=this.pixels??=document.createElement('canvas').getContext('2d',{willReadFrequently:true});
            if(!ctx)throw new Error('浏览器无法读取视频帧');
            if(ctx.canvas.width!==w)ctx.canvas.width=w;
            if(ctx.canvas.height!==h)ctx.canvas.height=h;
            ctx.drawImage(source,0,0,w,h);
            const rgba=ctx.getImageData(0,0,w,h).data;
            this.completedRead=read;
            this.lastVideoSequence=a.sequence;
            this.basis={width:w,height:h,physicalDisplay:a.physicalDisplay,track:a.track,displayId:a.displayId,channel:a.channel};
            return {width:w,height:h,rgba,sequence:a.sequence,timestamp:video?a.frameAt!:Date.now()};
          }
        }finally{bitmap?.close();}
      }
      await wait(Math.min(usableStream(s)?10:100,deadline-Date.now()),options.signal);
    }while(Date.now()<deadline);
    throw new Error('等待远程桌面画面超时');
  }
  /** Pause new task inputs during an outage. Releases must still run immediately. */
  async waitForInput(signal?:AbortSignal){
    const generation=this.generation;
    while(true){
      if(signal?.aborted||generation!==this.generation)throw cancelError();
      const state=this.getState();
      if(state.phase==='disconnected'||state.phase==='error'||state.phase==='idle')throw new Error('远程桌面连接已结束');
      if(state.frameReady)return;
      // A hidden video can still have live frames. Probe without replacing the
      // coordinate basis of the screenshot used to plan this input.
      const track=this.observed?.track;
      if(state.networkReady&&state.resolutionStatus!=='pending'&&usableSize(state.width,state.height)&&track?.readyState==='live'&&!track.muted){
        const frame=await trackFrame(track,250,signal).catch(()=>null);
        if(frame){
          const {width,height}=frame;
          frame.close();
          this.poll();
          const current=this.observed;
          if(!signal?.aborted&&generation===this.generation&&current?.track===track&&usableStream(current)&&
             width===current.width&&height===current.height)return;
        }
      }
      await wait(100,signal);
    }
  }
  private ready():PeerSnapshot|null{this.poll();const s=this.peer?.snapshot();return s&&usableStream(s)&&this.reliable(s.channel)&&!this.state.releaseUncertain?s:null;}
  private send(packet:Packet,channel:RTCDataChannel):Result{
    if(!this.peer?.send(packet,channel))return fail('远程输入未能发送到当前控制通道');return ok();
  }
  private point(x:number,y:number):Position|null{
    const s=this.ready();if(!s?.channel||!Number.isFinite(x)||!Number.isFinite(y))return null;
    const b=this.basis??{width:s.width,height:s.height,physicalDisplay:s.physicalDisplay,channel:s.channel,track:s.track,displayId:s.displayId};
    if(b.channel!==s.channel||b.track!==s.track||b.displayId!==s.displayId||displayChanged(b.physicalDisplay,s.physicalDisplay)||b.width<=0||b.height<=0||x<0||y<0||x>=b.width||y>=b.height)return null;
    // A different aspect ratio denotes incompatible geometry; the original caller can capture it again.
    if(s.width>0&&s.height>0&&Math.abs(b.width*s.height-s.width*b.height)>Math.max(b.width,b.height,s.width,s.height))return null;
    return {x:(x+0.5)/b.width,y:(y+0.5)/b.height,channel:s.channel};
  }
  private mouse(p:Position,flag:number,s=0):Result{return this.send({type:0,mouse:{x:p.x,y:p.y,s,flag,...(p.relative?{relative:true as const}:{})}},p.channel);}
  click(x:number,y:number,b:MouseButton='left'):Result{if(this.buttons.has(b))return fail('对应鼠标按钮仍处于按下状态');const down=this.touchDown(x,y,b);return down.ok?this.touchUp(x,y,b):down;}
  move(x:number,y:number):Result{const p=this.point(x,y);if(!p)return fail('远程画面坐标或控制通道不可用');const r=this.mouse(p,0);if(r.ok){this.lastPoint=p;for(const b of this.buttons.keys())this.buttons.set(b,p);}return r;}
  touchDown(x:number,y:number,c:MouseButton|number=0):Result{const b=button(c);const p=this.point(x,y);if(!b||!p)return fail('远程画面坐标、按钮或控制通道不可用');if(this.buttons.has(b))return ok();const r=this.mouse(p,flags[b][0]);if(r.ok){this.buttons.set(b,p);this.lastPoint=p;}return r;}
  touchMove(x:number,y:number,_contact:MouseButton|number=0):Result{return this.move(x,y);}
  touchUp(_x?:number,_y?:number,c:MouseButton|number=0):Result{
    const b=button(c);if(!b)return fail('远程鼠标按钮不可用');const p=this.buttons.get(b);if(!p)return ok();
    const r=this.mouse(p,flags[b][1]);if(r.ok)this.buttons.delete(b);else this.update({releaseUncertain:true,error:r.reason??null});return r;
  }
  async swipe(x1:number,y1:number,x2:number,y2:number,durationMs:number,contact:MouseButton|number=0,signal?:AbortSignal):Promise<Result>{
    if(signal?.aborted)return fail('操作已取消');if(!Number.isFinite(durationMs)||durationMs<0)return fail('拖动时间无效');
    const generation=this.generation,revision=this.motionRevision;const b=button(contact);if(!b||this.buttons.has(b))return fail('对应鼠标按钮不可用或仍处于按下状态');const r=this.touchDown(x1,y1,contact);if(!r.ok)return r;
    const t=performance.now();let result=ok();
    try{
      do{
        if(!this.getState().frameReady)await this.waitForInput(signal);
        if(signal?.aborted||generation!==this.generation||revision!==this.motionRevision)throw cancelError();
        const f=durationMs===0?1:Math.min(1,(performance.now()-t)/durationMs);
        result=this.touchMove(x1+(x2-x1)*f,y1+(y2-y1)*f,contact);
        if(!result.ok||f===1)break;
        await wait(Math.min(16,durationMs),signal);
      }while(true);
    }catch(e){result=fail(e instanceof Error?e.message:'拖动失败');}
    finally{if(generation===this.generation&&revision===this.motionRevision){const up=this.touchUp(undefined,undefined,contact);if(!up.ok)result=up;}}
    return result;
  }
  keyDown(vk:number):Result{const s=this.ready();if(!s?.channel||!Number.isInteger(vk)||vk<1||vk>255)return fail('远程控制通道或标准键码不可用');if(this.keys.has(vk))return ok();const r=this.send({type:1,keyboard:{key_value:vk,flag:0}},s.channel);if(r.ok)this.keys.set(vk,s.channel);return r;}
  keyUp(vk:number):Result{const c=this.keys.get(vk);if(!c)return ok();const r=this.send({type:1,keyboard:{key_value:vk,flag:1}},c);if(r.ok)this.keys.delete(vk);else this.update({releaseUncertain:true,error:r.reason??null});return r;}
  /** Native WHEEL_DELTA units; signed positive is up/right. Optional coords are raw screenshot px. */
  scroll(dx:number,dy:number,x?:number,y?:number):Result{
    const s=this.ready();if(!s?.channel)return fail('远程控制通道不可用');const p=x!==undefined&&y!==undefined?this.point(x,y):this.lastPoint??this.point((this.basis?.width??s.width)/2|0,(this.basis?.height??s.height)/2|0);
    if(!p||p.channel!==s.channel||p.relative)return fail('远程滚动位置不可用');
    if(![dx,dy].every(v=>Number.isInteger(v)&&v%120===0))return fail('远程滚动量不是标准 WHEEL_DELTA 整数倍');
    for(const [value,flag] of [[dy,7],[dx,8]]){if(value){const r=this.mouse(p,flag,value/120);if(!r.ok)return r;}}
    return ok();
  }
  async waitForRelativeSupport({signal,timeoutMs=2500}:CaptureOptions={}):Promise<Result>{
    const generation=this.generation,selected=this.peer?.snapshot().peer;
    let deadline=Date.now()+timeoutMs;
    if(!selected)return fail('远程控制通道不可用');
    do{
      if(generation!==this.generation||signal?.aborted)return fail('操作已取消');
      this.poll();const s=this.peer?.snapshot();
      if(!s?.active||s.peer!==selected)return fail('远程会话已变更');
      if(this.relativeCapability===false)return fail('远端明确不支持相对鼠标协议');
      if(!usableStream(s)){
        try{await this.waitForInput(signal);}catch(error){return fail(String(error));}
        deadline=Date.now()+timeoutMs;
        continue;
      }
      if(this.relativeCapability===true&&this.ready())return ok();
      try{await wait(25,signal);}catch(_){return fail('操作已取消');}
    }while(Date.now()<deadline);
    return this.relativeCapability===true?fail('远程控制通道暂不可用'):fail('当前远端尚未收到相对鼠标能力声明');
  }
  relativeMove(dx:number,dy:number):Result{const s=this.ready();if(!s?.channel)return fail('远程控制通道不可用');if(this.relativeCapability!==true)return fail(this.relativeCapability===false?'远端明确不支持相对鼠标协议':'当前控制通道尚未收到远端相对鼠标能力声明');if(!Number.isSafeInteger(dx)||!Number.isSafeInteger(dy))return fail('相对移动量不是整数');const r=this.send({type:0,mouse:{x:0,y:0,s:0,flag:0,relative:true,dx,dy}},s.channel);return r;}
  relativeButton(b:MouseButton,down:boolean):Result{const s=this.ready();if(!down)return this.touchUp(undefined,undefined,b);if(!s?.channel||this.relativeCapability!==true||!flags[b])return fail('当前控制通道未确认相对按钮协议');if(this.buttons.has(b))return ok();const p:Position={x:0,y:0,channel:s.channel,relative:true};const r=this.mouse(p,flags[b][0]);if(r.ok)this.buttons.set(b,p);return r;}
  /** Sends ordinary Windows virtual-key edges for alphanumeric ASCII, not confirmed field text. */
  inputText(text:string):Result{
    if(!/^[A-Za-z0-9 ]*$/.test(text))return fail('官方已核实的标准键输入仅支持 ASCII 字母、数字与空格；未启用剪贴板覆写或 Unicode 注入');
    const shifts=[16,160,161];if(shifts.some(k=>this.keys.has(k)))return fail('请先释放 Shift 键');
    for(const c of text){const upper=c>='A'&&c<='Z';const vk=c.toUpperCase().charCodeAt(0);if(this.keys.has(vk))return fail('文本所需键当前已按下');let r=upper?this.keyDown(160):ok();if(!r.ok)return r;r=this.keyDown(vk);const up=this.keyUp(vk),shiftUp=upper?this.keyUp(160):ok();if(!r.ok||!up.ok||!shiftUp.ok)return !r.ok?r:!up.ok?up:shiftUp;}
    return ok();
  }
  releaseAll():Result{
    this.motionRevision++;
    let result=ok(); // No remote physical ACK exists: this records only local enqueue.
    for(const [b,p] of this.buttons){const r=this.mouse(p,flags[b][1]);if(r.ok)this.buttons.delete(b);else result=r;}
    for(const [vk,channel] of this.keys){const r=this.send({type:1,keyboard:{key_value:vk,flag:1}},channel);if(r.ok)this.keys.delete(vk);else result=r;}
    if(!result.ok)this.update({releaseUncertain:true,error:'原控制通道无法发送抬起事件，请检查远端输入状态并重新连接'});
    else if(this.state.releaseUncertain)this.update({releaseUncertain:false,error:null});
    return result;
  }
}
