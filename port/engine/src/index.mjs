/** Asynchronous ABI for the original MaaFramework CustomController and Context. */
import {createOrtBridge} from './ort-bridge/bridge.mjs';
const terminal = new Set([3000,4000,0]);
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export async function createEngine({createModule,locateFile,workerFactory,inference,models,connected,connectionId,onEvent=()=>{},actionBroker,captureBroker,binaryFrames=false,ownsModule=true}){
 if(typeof connected!=='function'||typeof actionBroker!=='function'||typeof captureBroker!=='function')throw TypeError('Actual controller functions required');
 const module=await createModule({locateFile});
 const ort=createOrtBridge({module,inference,models,requestPtr:module._maa_browser_nn_mailbox,workerFactory,onEvent:e=>onEvent({kind:'inference',...e})});
 try{await ort.ready;}
 catch{
  // No engine handle exists yet, so the caller cannot dispose this polling bridge.
  await ort.dispose();
  if(ownsModule)module.PThread?.terminateAllThreads();
  throw Error('推理线程加载失败 runtime-assets/engine/src/ort-bridge/ort-worker.mjs');
 }
 let handle=module.ccall('web_engine_create','number',['number','string','number'],[+!!connected(),String(connectionId||''),+binaryFrames]);
 if(!handle){await ort.dispose();if(ownsModule)module.PThread?.terminateAllThreads();throw Error('Maa engine creation failed');}
 const call=(name,result,types=[],args=[])=>module.ccall('web_engine_'+name,result,['number',...types],[handle,...args]);
 let lastCaptureError;
 let disposed=false,running=false,stopRequested=false,serial=0;
 const callbacks=new Map(),recognizers=new Map(),active=new Set(),pending=new Map(),hostRequests=new Map();
 const emit=e=>{try{onEvent(e);}catch(error){console.error(error);}};
 const live=()=>{if(disposed||!handle)throw Error('Maa engine disposed');};
 // A single scratch allocation is safe because each C++ entry point copies
 // the input before returning. Never hold a HEAP view across a call or await.
 const maxBytes=32*1024*1024;
 let scratch=0,capacity=0;
 /** Copy one bounded input into the engine, reusing its upload buffer. */
 function upload(bytes){
  if(!bytes?.byteLength||bytes.byteLength>maxBytes)throw RangeError('Image size out of range');
  if(bytes.byteLength>capacity){
   if(scratch)module._free(scratch);
   scratch=0;capacity=0;
   scratch=module._malloc(bytes.byteLength);
   if(!scratch)throw Error('Image allocation failed');
   capacity=bytes.byteLength;
  }
  module.HEAPU8.set(bytes,scratch);
  return scratch;
 }
 /** Consume a native image token before another callback can reuse the snapshot. */
 function readFrame({imageToken,width,height}){
  const n=call('capture_size','number',['string'],[imageToken]);
  const p=call('capture_ptr','number');
  if(!p||!n||n>maxBytes||p+n>module.HEAPU8.byteLength)throw Error('Native image unavailable');
  const data=module.HEAPU8.slice(p,p+n);
  if(!binaryFrames)return data;
  if(!(width>0&&height>0&&width*height*3===n))throw Error('Invalid BGR frame');
  return {width,height,data};
 }
 function command(id,op,payload={},image){
  live();const token='command-'+(++serial);
  return new Promise((resolve,reject)=>{
   pending.set(token,{id,op,resolve,reject});let ok;
   try{
    if(image!==undefined){
     const bytes=image.data??image;
     if(!(bytes instanceof Uint8Array))throw TypeError('Image bytes required');
     if(image.data){
      if(!(Number.isSafeInteger(image.width)&&Number.isSafeInteger(image.height)&&image.width>0&&image.height>0&&image.width*image.height*3===bytes.length))throw RangeError('Invalid BGR input');
      payload={...payload,width:image.width,height:image.height};
     }
     ok=call('command_image','number',['string','string','string','string','number','number'],[id,token,op,JSON.stringify(payload),upload(bytes),bytes.length]);
    }else ok=call('command','number',['string','string','string','string'],[id,token,op,JSON.stringify(payload)]);
   }catch(error){pending.delete(token);reject(error);return;}
   if(!ok){pending.delete(token);reject(Error('Maa context callback unavailable'));}
  });
 }
 const override=x=>typeof x==='string'?x:JSON.stringify(x??{});
 const contextFor=e=>({
  getTaskId:()=>e.taskId,
  getNodeData:entry=>command(e.id,'nodeData',{entry}),
  overridePipeline:async value=>(await command(e.id,'overridePipeline',{override:override(value)})).applied===true,
  capture:async()=>{
   const response=await command(e.id,'capture');
   if(!response?.ok||!response.imageToken)throw Error(lastCaptureError || response?.error || '截图未返回图像');
   return readFrame(response);
  },
  connected:async()=>(await command(e.id,'connected')).connected,
  getResolution:()=>command(e.id,'resolution'),
  setScreenshotUseRawSize:async enabled=>(await command(e.id,'rawSize',{enabled})).ok,
  stopping:async()=>(await command(e.id,'stopping')).stopping,
  runTask:(entry,value)=>command(e.id,'runTask',{entry,override:override(value)}),
  runRecognition:(entry,value,image)=>command(e.id,'recognition',{entry,override:override(value)},image),
  runRecognitionDirect:(entry,value,image)=>command(e.id,'recognitionDirect',{entry,override:override(value)},image),
  runAction:(entry,value,box=[0,0,0,0])=>command(e.id,'runAction',{entry,override:override(value),box}),
  runActionDirect:(entry,value,box=[0,0,0,0])=>command(e.id,'actionDirect',{entry,override:override(value),box}),
  input:(kind,args={})=>command(e.id,'input',{kind,...args}),
  releaseAll:async()=> (await command(e.id,'releaseAll')).released===true,
 });
 function dispatch(e){
  const recognition=e.kind==='recognitionCallback';active.add(e.id);
  const handler=(recognition?recognizers:callbacks).get(recognition?e.customRecognitionName:e.customActionName);
  let image;try{if(recognition)image=readFrame(e);}catch(error){emit({kind:'callbackError',id:e.id,error:String(error)});}
  Promise.resolve().then(async()=>{
   if(!handler)throw Error('Original custom callback not registered');
   const result=await handler({...e,context:contextFor(e),...(recognition?{image}: {})});
   return recognition ? {success:!!result?.box,box:result?.box??null,detail:JSON.stringify(result?.detail??{})} : {success:result===true||result?.success===true};
  }).catch(error=>{emit({kind:'callbackError',id:e.id,error:String(error)});return {success:false};}).then(result=>{
   if(!disposed&&active.has(e.id))call('command','number',['string','string','string','string'],[e.id,'','finish',JSON.stringify(result)]);
  });
 }
 function service(e){
  const cancel=new AbortController();hostRequests.set(e.id,{cancel,cleanup:e.cleanup});
  let replied=false;
  const respond=(accepted,frame)=>{
   if(replied||disposed)return;
   replied=true;hostRequests.delete(e.id);
   const reply=(ok,ptr=0,size=0,width=0,height=0)=>call('host_reply','number',['string','number','number','number','number','number'],[e.id,+ok,ptr,size,width,height]);
   try{
    if(!frame)return reply(accepted);
    if(frame instanceof Uint8Array)return reply(accepted,upload(frame),frame.length);
    const {rgba,width,height}=frame;
    if(!(rgba instanceof Uint8ClampedArray||rgba instanceof Uint8Array)||!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<=0||height<=0||rgba.length!==4*width*height)throw Error('Invalid RGBA input');
    reply(accepted,upload(rgba),rgba.length,width,height);
   }catch(error){
    if(e.kind==='captureRequest')lastCaptureError=String(error);
    emit({kind:'ioError',operation:e.type||'capture',error:String(error)});
    reply(false);
   }
  };
  cancel.signal.addEventListener('abort',()=>respond(false),{once:true});
  Promise.resolve().then(async()=>{
   if(cancel.signal.aborted)return;
   if(e.kind==='captureRequest'){
    lastCaptureError=undefined;
    const frame=await captureBroker({signal:cancel.signal});
    if(!frame)throw Error('Actual screenshot unavailable');
    respond(true,frame);
   }else{
    const result=await actionBroker(e,{signal:cancel.signal});
    if(!result?.ok)emit({kind:'ioError',operation:e.type,error:result?.reason||'RemoteIO rejected the input'});
    respond(result?.ok===true);
   }
  }).catch(error=>{if(e.kind==='captureRequest')lastCaptureError=String(error);emit({kind:'ioError',operation:e.type||'capture',error:String(error)});respond(false);});
 }
 function pump(){
  if(disposed)return;call('connection_state',null,['number'],[+!!connected()]);
  for(const e of JSON.parse(call('poll','string'))){
   if(e.kind!=='recognitionCallback')emit(e);
   if(e.kind==='callback'||e.kind==='recognitionCallback')dispatch(e);
   else if(e.kind==='actionRequest'||e.kind==='captureRequest')service(e);
   else if(e.kind==='hostResult'){hostRequests.get(e.id)?.cancel.abort();}
   else if(e.kind==='callbackResult'){
    const p=pending.get(e.token);if(!p)continue;pending.delete(e.token);
    if(p.id!==e.id){p.reject(Error('Maa callback identity mismatch'));continue;}
    // Native false is a real operation result. Do not reinterpret a recognition
    // miss, missing optional node, or an unsupported input as a success.
    p.resolve(e.response);
   }else if(e.kind==='callbackEnd'){
    active.delete(e.id);for(const [key,p]of pending)if(p.id===e.id){pending.delete(key);p.reject(Error('Maa context ended'));}
   }
  }
 }
 // Emscripten wakes the UI for queued work even when background timers
 // are throttled. Keep a low-frequency fallback for connection changes.
 const wake=id=>{if(id===handle)pump();};
 module.maaWake=wake;
 const timer=setInterval(pump,100);
 function releasePump(){
  clearInterval(timer);
  if(module.maaWake===wake)delete module.maaWake;
  if(scratch)module._free(scratch);
  scratch=capacity=0;
 }
 async function waitTerminal(fn,signal){for(;;){const result=fn();if(terminal.has(result))return result;if(signal?.aborted)throw signal.reason||Error('Cancelled');await delay(15);}}
 if(await waitTerminal(()=>call('connection','number'))!==3000){releasePump();await ort.dispose();call('dispose','number');if(ownsModule)module.PThread?.terminateAllThreads();throw Error('Actual controller connection failed');}
 const stop=()=>{
  if(disposed||!running)return false;
  stopRequested=true;
  const requested=Boolean(call('stop','number'));
  for(const h of hostRequests.values())if(!h.cleanup)h.cancel.abort();
  return requested;
 };
 return {
  module,
  /**
   * 仅在任务外切换推理设备并释放旧 Worker 的会话。
   * @param {object} options 推理后端与线程数。
   * @returns {Promise<void>} 新 Worker 已就绪。
   */
  async setInference(options) {
    live();
    if (running) throw Error('Cannot change inference backend during a task');
    await ort.setInference(options);
  },
  putFile(path,data){live();if(!path.startsWith('/resources/'))throw Error('Invalid resource path');module.FS.mkdirTree(path.slice(0,path.lastIndexOf('/')));module.FS.writeFile(path,data);},
  async load(path,{signal}={}){live();if(running||!path.startsWith('/resources/'))throw Error('Invalid load');if(!call('load','number',['string'],[path])||await waitTerminal(()=>call('load_status','number'),signal)!==3000||!call('bind','number'))throw Error('Maa resource load/bind failed');},
  registerCustomAction(name,handler){if(running||typeof handler!=='function'||!call('register','number',['string'],[name]))throw Error('Maa CustomAction registration failed: '+name);callbacks.set(name,handler);},
  registerCustomRecognition(name,handler){if(running||typeof handler!=='function'||!call('register_recognition','number',['string'],[name]))throw Error('Maa CustomRecognition registration failed: '+name);recognizers.set(name,handler);},
  async runTask(entry,value={}, {signal}={}){
   live();if(running)throw Error('Maa Tasker already running');if(signal?.aborted)return {id:'0',status:0,state:'cancelled'};
   if(!connected())throw Error('Remote controller disconnected');
   stopRequested=false;const id=call('post','string',['string','string'],[entry,override(value)]);if(id==='0')throw Error('Maa Tasker post failed');running=true;
   signal?.addEventListener('abort',stop,{once:true});
   try{
    if(signal?.aborted)stop();const status=await waitTerminal(()=>call('status','number'));
    // Original node/pipeline timeouts remain authoritative. No adapter task cap.
    while(call('running','number'))await delay(15);
    return {id,status,state:stopRequested||signal?.aborted?'cancelled':status===3000?'completed':status===4000?'failed':'cancelled'};
   }finally{signal?.removeEventListener('abort',stop);running=false;pump();}
  },
  stop,
  async dispose(){if(disposed)return;if(running)throw Error('Stop and await Maa Tasker before dispose');while(!call('dispose','number')){pump();await delay(15);}disposed=true;releasePump();await ort.dispose();handle=0;if(ownsModule)module.PThread?.terminateAllThreads();}
 };
}
