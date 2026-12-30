/** 从站点内的 CrossDesk 客户端建立远端桌面会话。 */
import type {ConnectOptions, DisplayMode, Packet, PeerSnapshot, RemotePeer} from './types';

type Embedded = {
  start(options: Pick<ConnectOptions,'deviceId'|'password'> & {timeoutMs:number}):Promise<void>;
  stop():void; snapshot():PeerSnapshot; onBeforeChange(listener:()=>void):void;
  requestResolution(id:number,key:string,mode:DisplayMode):boolean;
  send(action:Packet, channel:RTCDataChannel):boolean;
};
/** Opens only in response to the owner calling start with an explicitly selected desktop. */
export class CrossDeskPeer implements RemotePeer {
  private frame: HTMLIFrameElement | null = null;
  private child: Embedded | null = null;
  private listener: () => void = () => {};
  constructor(private readonly url = './crossdesk-client/index.html') {}
  async start(options: ConnectOptions & {timeoutMs: number}) {
    this.stop();
    if (options.signal?.aborted) throw new Error('连接已取消');
    const url = new URL(this.url, window.location.href);
    if (url.origin !== window.location.origin || url.protocol !== window.location.protocol) throw new Error('远程桌面客户端必须来自当前网站');
    const frame = document.createElement('iframe');
    this.frame = frame;
    frame.title = 'CrossDesk remote desktop session';
    // The visible application may display getVideo().srcObject. Keep the actual
    // decoder attached to a rendered document, but avoid an extra interactive UI.
    frame.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:0;pointer-events:none;border:0;';
    frame.setAttribute('aria-hidden','true'); frame.tabIndex = -1;
    frame.src = url.href;
    try {
      const child = await new Promise<Embedded>((resolve,reject)=>{
        let timer: ReturnType<typeof setTimeout>;
        const cleanup = ()=>{clearTimeout(timer);frame.removeEventListener('load',loaded);frame.removeEventListener('error',failed);options.signal?.removeEventListener('abort',abort);};
        const failed = ()=>{cleanup();reject(new Error('无法加载本地 CrossDesk 客户端'));};
        const abort = ()=>{cleanup();reject(new Error('连接已取消'));};
        const loaded=()=>{
          try {
            const api=(frame.contentWindow as Window & {ThinCrossDeskPeer?:Embedded})?.ThinCrossDeskPeer;
            cleanup();if (!api) reject(new Error('本地 CrossDesk 适配接口缺失'));else resolve(api);
          } catch (_) {failed();}
        };
        frame.addEventListener('load',loaded,{once:true});frame.addEventListener('error',failed,{once:true});
        options.signal?.addEventListener('abort',abort,{once:true});
        timer=setTimeout(failed,options.timeoutMs);
        document.body.append(frame);
      });
      if(this.frame!==frame || options.signal?.aborted) throw new Error('连接已取消');
      this.child=child;child.onBeforeChange(this.listener);
      const abort=()=>child.stop(); options.signal?.addEventListener('abort',abort,{once:true});
      try {await child.start({deviceId:options.deviceId,password:options.password,timeoutMs:options.timeoutMs});}
      finally {options.signal?.removeEventListener('abort',abort);}
      if(this.frame!==frame || options.signal?.aborted) throw new Error('连接已取消');
    } catch(e) {if(this.frame===frame)this.stop();throw e;}
  }
  stop(){ const child=this.child;this.child=null; try{child?.stop();}finally{this.frame?.remove();this.frame=null;} }
  snapshot():PeerSnapshot {return this.child?.snapshot() ?? {active:false,connected:false,networkReady:false,channel:null,peer:null,track:null,displayId:null,physicalDisplay:null,relative:null,ice:null,width:0,height:0,sequence:0,frameAt:null,video:null,audioTrack:null};}
  onBeforeChange(listener:()=>void){this.listener=listener;this.child?.onBeforeChange(listener);}
  requestResolution(id:number,key:string,mode:DisplayMode){return this.child?.requestResolution(id,key,mode)??false;}
  send(action:Packet,channel:RTCDataChannel){return this.child?.send(action,channel)===true;}
}
