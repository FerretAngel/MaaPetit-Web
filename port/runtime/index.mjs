/** Thin browser host: original C++ Tasker, original Python callback registry,
 * browser workspace, and one remote IO transport. No task policy/schema.
 */
import {createEngine} from '../engine/src/index.mjs';
import {createModelHost} from '../engine/src/model-host.mjs';
import {createPythonRuntime} from './python.mjs';
import {createAudioHost} from '../audio/audio-host.mjs';

const rootURL=path=>new URL(path,globalThis.location?.href??'http://localhost/').href;
const bytesToBase64=bytes=>{
 let s='';for(let i=0;i<bytes.length;i+=32768)s+=String.fromCharCode(...bytes.subarray(i,i+32768));
 return btoa(s);
};
const fromBase64=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
async function fetchBytes(url){const r=await fetch(url);if(!r.ok||r.headers.get('content-type')?.includes('text/html'))throw Error('Resource unavailable '+url+' '+r.status);return new Uint8Array(await r.arrayBuffer());}
const equal=(a,b)=>a?.length===b.length&&a.every((v,i)=>v===b[i]);
let modulePromise;
async function browserModule(url){
 if(!modulePromise)modulePromise=new Promise((resolve,reject)=>{
  const script=document.createElement('script');script.src=url;script.onload=()=>typeof globalThis.createMaaEngine==='function'?resolve(globalThis.createMaaEngine):reject(Error('Maa engine factory unavailable'));script.onerror=()=>reject(Error('Maa engine script unavailable'));document.head.append(script);
 });
 return modulePromise;
}
function imagePng(frame){
 const canvas=new OffscreenCanvas(frame.width,frame.height);
 canvas.getContext('2d').putImageData(new ImageData(frame.rgba,frame.width,frame.height),0,0);
 return canvas.convertToBlob({type:'image/png'}).then(b=>b.arrayBuffer()).then(b=>new Uint8Array(b));
}
async function perform(remote,e,signal){
 const {x,y,x2,y2,key,contact,dx,dy,duration,text}=e;
 if(signal?.aborted)return {ok:false,reason:'Cancelled'};
 switch(e.type){
  case 'Click':return remote.click(x,y,['left','right','middle'][contact??0]);
  case 'Swipe':return remote.swipe(x,y,x2,y2,duration,contact??0,signal);
  case 'KeyDown':return remote.keyDown(key);
  case 'KeyUp':return remote.keyUp(key);
  case 'ClickKey':{
   const d=remote.keyDown(key);
   if(!d.ok)return d;return remote.keyUp(key);
  }
  case 'TouchDown':return remote.touchDown(x,y,contact??0);
  case 'TouchMove':return remote.touchMove(x,y,contact??0);
  case 'TouchUp':return remote.touchUp(undefined,undefined,contact??0);
  case 'RelativeMove':{const support=await remote.waitForRelativeSupport?.({signal});if(support?.ok===false)return support;return remote.relativeMove(dx,dy);}
  case 'Scroll':return remote.scroll(dx,dy,x,y);
  case 'InputText':return remote.inputText(text);
  case 'ReleaseAll':{const value=await remote.releaseAll();return value?.ok===false?value:{ok:true};}
  default:return {ok:false,reason:'Remote transport has no '+e.type};
 }
}
export async function createBrowserRuntimeHost({remote,storage,assets={},onEvent=()=>{}}){
 if(!remote||!storage)throw TypeError('Original remote and workspace required');
 const assetRoot=assets.runtimeRoot??'./runtime-assets';
 const projectRoot=assets.projectRoot??'./maapetit-project';
 const mResponse=await fetch(rootURL(assetRoot+'/manifest.json'));
 if(!mResponse.ok)throw Error('Original asset manifest unavailable');
 const manifest=await mResponse.json();
 if(manifest.runtimeError)throw Error(manifest.runtimeError);
 const getFile=path=>fetchBytes(rootURL(projectRoot+'/'+path));
 const audioHost=createAudioHost({remote,onEvent});
 const modelHost=createModelHost({loadModel:getFile,workerFactory:assets.modelWorkerFactory});
 const createModule=assets.createModule??await browserModule(rootURL(assetRoot+'/engine/engine.js'));
 let wasmModulePromise,resourcesStaged=false;
 const sharedModule=options=>wasmModulePromise??=(Promise.resolve(createModule(options)).catch(error=>{wasmModulePromise=undefined;throw error;}));
 const callbacks=new Map();
 let engine, python, computePython, current, disposed=false,engineDirty=false,nativeRegistered=false;
 const jobs=new Map();let jobSerial=0;
 const connection=()=>remote.getState().connected;
 let lastRemote=remote.getState();
 const unsubscribe=remote.subscribe?.(()=>{const now=remote.getState();if(lastRemote.connected&&(!now.connected||now.displayId!==lastRemote.displayId)){engineDirty=true;resourcesLoaded=false;if(current){current.abort();engine?.stop();}}lastRemote=now;});
 const capture=options=>remote.capture(options);
 async function initialize(){
  const workspace=await storage.begin();
  let committed={...workspace.files};
  try{
   if(engineDirty&&engine){await engine.dispose();engine=undefined;nativeRegistered=false;}
   engineDirty=false;
   if(!engine)engine=await createEngine({createModule:sharedModule,ownsModule:false,locateFile:filename=>rootURL(assetRoot+'/engine/'+filename),workerFactory:assets.engineWorkerFactory,connected:connection,connectionId:String(remote.getState().displayId??'remote'),onEvent,actionBroker:(e,{signal})=>perform(remote,e,signal),captureBroker:async({signal})=>imagePng(await capture({signal}))});
   // The engine reads original resource layout from its own real FS, not a
   // copy of the Python business registry or a per-task packaging allowlist.
   if(!resourcesStaged){await Promise.all(manifest.files.filter(path=>path.startsWith('resource/')).map(async path=>engine.putFile('/resources/project/'+path.slice('resource/'.length),await getFile(path))));resourcesStaged=true;}
   const runtimeOptions={workerFactory:assets.pythonWorkerFactory,pyodideBase:rootURL(assetRoot+'/pyodide/'),packageUrl:rootURL(assetRoot+'/python.zip'),onEvent};
   async function rawModelRpc(p){
    if(p.op==='modelDescribe'||p.op==='modelInfer'){
     const path=manifest.models[p.digest];if(!path)throw Error('Model digest not in original resource manifest');
     if(p.op==='modelDescribe')return modelHost.describe(path);
     const data=fromBase64(p.data),tensor=new Float32Array(data.buffer);
     const out=await modelHost.infer(path,p.shape,tensor);
     return {shape:out.shape,data:bytesToBase64(new Uint8Array(out.data.buffer,out.data.byteOffset,out.data.byteLength))};
    }
    throw Error('Only raw tensor operations belong to compute worker');
   }
   python=await createPythonRuntime({...runtimeOptions,files:workspace.files,rpc:async p=>{
    if(p.op==='modelDescribe'||p.op==='modelInfer')return rawModelRpc(p);
    if(p.op.startsWith('audio'))return audioHost.rpc(p);
    if(p.op==='computeSubmit'){
     const id=++jobSerial,job={done:false};jobs.set(id,job);
     computePython??=createPythonRuntime({...runtimeOptions,files:{},rpc:rawModelRpc});
     job.promise=Promise.resolve(computePython).then(w=>{if(job.cancelled)return null;job.started=true;return w.compute(p);}).then(result=>{if(!job.cancelled)job.result=result;},error=>{job.error=String(error);}).finally(()=>{job.done=true;});
     return id;
    }
    if(p.op==='computePoll'){
     const job=jobs.get(p.id);if(!job)throw Error('Unknown compute job');
     if(!job.done){if(p.wait===null)await job.promise;else if(Number(p.wait)>0)await Promise.race([job.promise,new Promise(r=>setTimeout(r,p.wait*1000))]);}
     return {done:job.done,result:job.result,error:job.error};
    }
    if(p.op==='computeCancel'){const job=jobs.get(p.id);if(!job||job.started||job.done)return false;job.cancelled=true;job.done=true;job.error='Cancelled';return true;} // original futures allow cancellation before computation starts

    if(p.op==='connected')return connection();
    if(p.op==='releaseAll')return remote.releaseAll().ok;
    if(p.op==='stopping')return (current?.signal.aborted??false)||(await callbacks.get(p.callbackId)?.stopping()??false);
    if(p.op==='stop'){current?.abort();engine.stop();const r=remote.releaseAll();if(r?.ok===false)onEvent({kind:'ioError',operation:'ReleaseAll',message:r.reason,error:r.reason});return true;}
    if(p.op==='relativeButton'||p.op==='scroll'){if(current?.signal.aborted&&(p.op==='scroll'||p.down))return false;if(p.op==='relativeButton'&&p.down){const support=await remote.waitForRelativeSupport?.({signal:current?.signal});if(support?.ok===false){onEvent({kind:'ioError',operation:p.op,error:support.reason,message:support.reason});return false;}}const r=p.op==='scroll'?remote.scroll(p.dx,p.dy,p.x,p.y):remote.relativeButton(['left','right','middle'][p.button],p.down);if(!r.ok)onEvent({kind:'ioError',operation:p.op,error:r.reason,message:r.reason});return r.ok;}
    if(p.op==='checkpoint'){
     const data=fromBase64(p.data);
     await workspace.commit({[p.path]:data},[]);committed[p.path]=data;return true;
    }
    const c=callbacks.get(p.callbackId);
    if(!c){if(p.op==='setLogDirectory')return true;throw Error('Original Context unavailable: '+p.op);}
    switch(p.op){
     case 'capture':return bytesToBase64(await c.capture());
     case 'resolution':{const r=await c.getResolution();return [r.width??0,r.height??0];}
     case 'rawSize':return c.setScreenshotUseRawSize(p.enabled);
     case 'input':if(current?.signal.aborted&&!['KeyUp','TouchUp'].includes(p.kind))return false;return (await c.input(p.kind,p.args)).ok;
     case 'nodeData':return c.getNodeData(p.entry);
     case 'overridePipeline':return c.overridePipeline(p.override);
     case 'runTask':return c.runTask(p.entry,p.override);
     case 'recognition':return c.runRecognition(p.entry,p.override,p.image?fromBase64(p.image):undefined);
     case 'recognitionDirect':return c.runRecognitionDirect(p.entry,p.override,p.image?fromBase64(p.image):undefined);
     case 'runAction':return c.runAction(p.entry,p.override,p.box);
     case 'actionDirect':return c.runActionDirect(p.entry,p.override,p.box);
     default:throw Error('Browser platform operation unavailable: '+p.op);
    }
   }});
   function invoke(e){
    return (async()=>{
     callbacks.set(e.id,e.context);
     try{const {context,image,...payload}=e;return await python.invoke({...payload,...(image?{image:bytesToBase64(image)}:{})});}
     finally{callbacks.delete(e.id);}
    })();
   }
   if(!nativeRegistered){
    for(const name of python.registry.actions)engine.registerCustomAction(name,invoke);
    for(const name of python.registry.recognitions)engine.registerCustomRecognition(name,invoke);
    await engine.load('/resources/project');nativeRegistered=true;
   }
   return {workspace,async flush(){
    const files=await python.snapshot(),changed={};
    for(const [name,value]of Object.entries(files))if(!equal(committed[name],value))changed[name]=value;
    const deleted=Object.keys(committed).filter(name=>!(name in files));
    await workspace.commit(changed,deleted);committed=files;
   }};
  }catch(error){python?.dispose();python=undefined;try{await engine?.dispose();}finally{engine=undefined;nativeRegistered=false;resourcesLoaded=false;await workspace.close();}throw error;}
 }
 let running=false,scope,resourcesLoaded=false,preparing=false;
 return {
  getState:()=>({running,preparing,resourcesLoaded,engineFactoryLoaded:true,connected:connection()}),
  async prepareResources(){
   if(disposed||running||preparing)throw Error("Original runtime busy or disposed");
   if(!connection())throw Error("Remote control disconnected");
   if(resourcesLoaded&&nativeRegistered&&!engineDirty)return {status:3000};
   preparing=true;resourcesLoaded=false;
   try{scope=await initialize();resourcesLoaded=true;return {status:3000};}
   finally{python?.dispose();if(computePython){const cp=await computePython.catch(()=>null);cp?.dispose();computePython=undefined;}jobs.clear();await scope?.workspace.close();python=scope=undefined;preparing=false;}
  },
  capture,
  async runTask(entry,overrides={}, {signal}={}){
   if(disposed||running||preparing)throw Error('Original Tasker busy or disposed');
   if(!connection())throw Error('Remote control disconnected');
   running=true;current=new AbortController();
   const cancelled=()=>{current?.abort();engine?.stop();const released=remote.releaseAll();if(released?.ok===false)onEvent({kind:'ioError',operation:'ReleaseAll',message:released.reason,error:released.reason});};
   signal?.addEventListener('abort',cancelled,{once:true});
   if(signal?.aborted)cancelled();
   try{
    scope=await initialize();resourcesLoaded=true;
    const result=await engine.runTask(entry,overrides,{signal:current.signal});
    return result;
   }finally{
    signal?.removeEventListener('abort',cancelled);
    try{await scope?.flush();}finally{try{await audioHost.close();await remote.releaseAll();}finally{
     python?.dispose();if(computePython){const cp=await computePython.catch(()=>null);cp?.dispose();computePython=undefined;}jobs.clear();await scope?.workspace.close();
     python=scope=current=undefined;running=false;
    }}
   }
  },
  stop(){current?.abort();engine?.stop();const released=remote.releaseAll();if(released?.ok===false)onEvent({kind:'ioError',operation:'ReleaseAll',message:released.reason,error:released.reason});return running;},
  async dispose(){if(running||preparing)throw Error('Stop and await original Tasker first');disposed=true;unsubscribe?.();try{await engine?.dispose();}finally{engine=undefined;nativeRegistered=false;await audioHost.dispose();await modelHost.dispose();}if(wasmModulePromise){const module=await wasmModulePromise;module.PThread?.terminateAllThreads();wasmModulePromise=undefined;resourcesStaged=false;}}
 };
}
