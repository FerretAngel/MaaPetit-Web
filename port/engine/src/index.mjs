/** Asynchronous ABI for the original MaaFramework CustomController and Context. */
import {createOrtBridge} from './ort-bridge/bridge.mjs';
const terminal = new Set([3000,4000,0]);
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export async function createEngine({createModule,locateFile,workerFactory,connected,connectionId,onEvent=()=>{},actionBroker,captureBroker,ownsModule=true}){
 if(typeof connected!=='function'||typeof actionBroker!=='function'||typeof captureBroker!=='function')throw TypeError('Actual controller functions required');
 const module=await createModule({locateFile});
 const ort=createOrtBridge({module,requestPtr:module._maa_browser_nn_mailbox,workerFactory,onEvent:e=>onEvent({kind:'inference',...e})});
 await ort.ready;
 let handle=module.ccall('web_engine_create','number',['number','string'],[+!!connected(),String(connectionId||'')]);
 if(!handle){ort.dispose();if(ownsModule)module.PThread?.terminateAllThreads();throw Error('Maa engine creation failed');}
 const call=(name,result,types=[],args=[])=>module.ccall('web_engine_'+name,result,['number',...types],[handle,...args]);
 let lastCaptureError;
 let disposed=false,running=false,stopRequested=false,serial=0;
 const callbacks=new Map(),recognizers=new Map(),active=new Set(),pending=new Map(),hostRequests=new Map();
 const emit=e=>{try{onEvent(e);}catch(error){console.error(error);}};
 const live=()=>{if(disposed||!handle)throw Error('Maa engine disposed');};
 const bytesAt=token=>{const n=call('capture_size','number',['string'],[token]);const p=call('capture_ptr','number');if(!p||!n)throw Error('Native image unavailable');return module.HEAPU8.slice(p,p+n);};
 function command(id,op,payload={},image){
  live();const token='command-'+(++serial);
  return new Promise((resolve,reject)=>{
   pending.set(token,{id,op,resolve,reject});let ok;
   if(image!==undefined){
    if(!(image instanceof Uint8Array)||!image.length){pending.delete(token);reject(TypeError('Encoded image required'));return;}
    const ptr=module._malloc(image.length);try{if(!ptr)throw Error('Image allocation failed');module.HEAPU8.set(image,ptr);ok=call('command_image','number',['string','string','string','string','number','number'],[id,token,op,JSON.stringify(payload),ptr,image.length]);}finally{if(ptr)module._free(ptr);}
   }else ok=call('command','number',['string','string','string','string'],[id,token,op,JSON.stringify(payload)]);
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
   return bytesAt(response.imageToken);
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
  let image;try{if(recognition)image=bytesAt(e.imageToken);}catch(error){emit({kind:'callbackError',id:e.id,error:String(error)});}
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
  const respond=(accepted,bytes)=>{
   if(replied||disposed)return;replied=true;hostRequests.delete(e.id);
   let ptr=0;try{
    if(bytes?.length){ptr=module._malloc(bytes.length);if(!ptr)throw Error('Host allocation failed');module.HEAPU8.set(bytes,ptr);}
    call('host_reply','number',['string','number','number','number'],[e.id,+accepted,ptr,bytes?.length??0]);
   }catch(error){emit({kind:'ioError',operation:e.type||'capture',error:String(error)});call('host_reply','number',['string','number','number','number'],[e.id,0,0,0]);}finally{if(ptr)module._free(ptr);}
  };
  cancel.signal.addEventListener('abort',()=>respond(false),{once:true});
  Promise.resolve().then(async()=>{
   if(cancel.signal.aborted)return;
   if(e.kind==='captureRequest'){
    lastCaptureError=undefined;
    const bytes=await captureBroker({signal:cancel.signal});
    if(!(bytes instanceof Uint8Array)||!bytes.length)throw Error('Actual screenshot unavailable');
    respond(true,bytes);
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
 const timer=setInterval(pump,5);
 async function waitTerminal(fn,signal){for(;;){const result=fn();if(terminal.has(result))return result;if(signal?.aborted)throw signal.reason||Error('Cancelled');await delay(15);}}
 if(await waitTerminal(()=>call('connection','number'))!==3000){clearInterval(timer);ort.dispose();call('dispose','number');if(ownsModule)module.PThread?.terminateAllThreads();throw Error('Actual controller connection failed');}
 const stop=()=>{
  if(disposed||!running)return false;
  stopRequested=true;
  const requested=Boolean(call('stop','number'));
  for(const h of hostRequests.values())if(!h.cleanup)h.cancel.abort();
  return requested;
 };
 return {
  module,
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
  async dispose(){if(disposed)return;if(running)throw Error('Stop and await Maa Tasker before dispose');while(!call('dispose','number')){pump();await delay(15);}disposed=true;clearInterval(timer);ort.dispose();handle=0;if(ownsModule)module.PThread?.terminateAllThreads();}
 };
}
