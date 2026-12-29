// Local audio transport only: original connected desktop's receiver track,
// activated when the original Python KnockMonitor opens it. No mic or storage.
let prepared=null;
export function prepareAudio(){
 try {
  if(!prepared || prepared.state==='closed')prepared=new AudioContext({sampleRate:48000});
  // Calling resume synchronously within the original Start gesture unlocks
  // the context, but no media source is created until Python requests it.
  return prepared.resume().catch(()=>{});
 } catch(_) {return Promise.resolve();}
}
const encode=samples=>{
 const bytes=new Uint8Array(samples.buffer,samples.byteOffset,samples.byteLength);
 let out='';for(let i=0;i<bytes.length;i+=8192)out+=String.fromCharCode(...bytes.subarray(i,i+8192));return btoa(out);
};
export function createAudioHost({remote,onEvent=()=>{}}){
 let session=null;
 let lastReason=null;
 const report=(reason)=>{lastReason=reason;try{onEvent({kind:'audioStatus',message:reason});}catch(_){}};
 function detach(reason,reportError=false){
  const s=session;session=null;if(!s)return;
  clearInterval(s.timer);s.unsubscribe?.();s.track.removeEventListener('ended',s.loss);s.track.removeEventListener('mute',s.loss);
  try{s.node?.port.postMessage({type:'stop'});s.node?.disconnect();s.source?.disconnect();s.sink?.disconnect();}catch(_){}
  s.blocks=[];
  if(reportError)report(reason);
 }
 const valid=(s)=>session===s&&remote.getState().connected&&remote.getAudioTrack()===s.track&&s.track.readyState==='live'&&!s.track.muted&&s.ctx.state==='running';
 async function start(){
  detach('Previous audio monitor stopped');
  const track=remote.getAudioTrack();
  if(!remote.getState().connected||!track||track.readyState!=='live'||track.muted)return {ok:false,reason:'远程音轨不可用，继续原视觉流程'};
  const ctx=prepared;
  if(!ctx||ctx.state!=='running'||ctx.sampleRate!==48000||!ctx.audioWorklet)return {ok:false,reason:'浏览器音频上下文不可用，继续原视觉流程'};
  const s={ctx,track,blocks:[],lastSeq:0,lastEnd:null,lastAt:performance.now(),startedAt:performance.now(),timer:null,loss:null};
  session=s;lastReason=null;
  s.loss=()=>{if(session===s)detach('远程音轨已结束或静音，继续原视觉流程',true);};
  try{
   await ctx.audioWorklet.addModule(new URL('./pcm-worklet.js',import.meta.url));
   if(!valid(s))throw Error('远程音轨已变更');
   s.source=ctx.createMediaStreamSource(new MediaStream([track]));
   s.node=new AudioWorkletNode(ctx,'maa-remote-pcm',{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[1],channelCountMode:'max'});
   s.sink=ctx.createGain();s.sink.gain.value=0;
   s.node.port.onmessage=e=>{
    if(!valid(s)){if(session===s)detach('远程音轨不可用，继续原视觉流程',true);return;}
    const m=e.data;
    if(m?.type!=='pcm'||m.sampleRate!==48000||!(m.samples instanceof Float32Array)||m.samples.length!==960||!m.samples.every(v=>Number.isFinite(v)&&v>=-1&&v<=1)||m.sequence!==s.lastSeq+1||
      !Number.isSafeInteger(m.position)||m.position<0||(s.lastEnd!==null&&(m.gap||m.position!==s.lastEnd))){
     detach('远程音频 PCM 不连续，继续原视觉流程',true);return;
    }
    s.lastSeq=m.sequence;s.lastEnd=m.position+960;s.lastAt=performance.now();
    // Original reader/detector processing may be busy briefly. A 4-second
    // bounded buffer is memory only. Actual discarded audio is unavailable,
    // rather than silently counting a transport gap as audio quietness.
    if(s.blocks.length>=200){detach('远程音频读取积压，继续原视觉流程',true);return;}
    s.blocks.push({position:m.position,at:s.lastAt,samples:m.samples});
   };
   s.source.connect(s.node).connect(s.sink).connect(ctx.destination);
   track.addEventListener('ended',s.loss,{once:true});track.addEventListener('mute',s.loss,{once:true});
   s.unsubscribe=remote.subscribe?.(()=>{if(session===s&&!valid(s))s.loss();});
   s.timer=setInterval(()=>{if(!valid(s)||performance.now()-s.lastAt>600){if(session===s)detach('远程音频没有连续 PCM，继续原视觉流程',true);}},100);
   report('当前音频来源：远程桌面混音（非单进程采集）');
   return {ok:true,source:'system',sampleRate:48000};
  }catch(e){if(session===s)detach('远程音频打开失败，继续原视觉流程',true);return {ok:false,reason:String(e)};}
 }
 function drain(){
  const s=session;
  if(!s||!valid(s)||performance.now()-s.lastAt>600){if(s)detach('远程音频没有连续 PCM，继续原视觉流程',true);return {ok:false,reason:lastReason??'音频采集未运行',blocks:[]};}
  const blocks=s.blocks.splice(0),now=performance.now();
  return {ok:true,blocks:blocks.map(b=>({position:b.position,age:Math.max(0,(now-b.at)/1000),pcm:encode(b.samples)}))};
 }
 return {
  async rpc(p){switch(p.op){case 'audioStart':return start();case 'audioDrain':return drain();case 'audioStop':detach('Audio monitor stopped');return true;default:throw Error('Unknown audio operation');}},
  async close(){detach('Audio monitor closed');},
  async dispose(){detach('Audio monitor disposed');const ctx=prepared;prepared=null;await ctx?.close().catch(()=>{});}
 };
}
