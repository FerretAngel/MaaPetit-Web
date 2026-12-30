/** Thin browser host: original C++ Tasker, original Python callback registry,
 * browser workspace, and one remote IO transport. No task policy/schema.
 */
import {createEngine} from '../engine/src/index.mjs';
import {createModelHost} from '../engine/src/model-host.mjs';
import {createPythonRuntime} from './python.mjs';
import {assetError, fetchAsset, stageResources} from './assets.mjs';
import {createAudioHost} from '../audio/audio-host.mjs';

const rootURL=path=>new URL(path,globalThis.location?.href??'http://localhost/').href;
/**
 * Decode workspace checkpoints, using the native decoder when available.
 * @param {string} value Standard Base64, without a data URL prefix.
 * @returns {Uint8Array} Owned bytes suitable for workspace storage.
 */
function fromBase64(value){
 if(typeof Uint8Array.fromBase64==='function')return Uint8Array.fromBase64(value);
 const text=atob(value),bytes=new Uint8Array(text.length);
 for(let i=0;i<text.length;i++)bytes[i]=text.charCodeAt(i);
 return bytes;
}
const equal=(a,b)=>a?.length===b.length&&a.every((v,i)=>v===b[i]);
let modulePromise;

/**
 * 加载一次引擎脚本。网络中断时移除失败的元素，不保留失败的 Promise。
 * @param {string} url 当前发布的 engine.js 地址。
 * @returns {Promise<Function>} Emscripten 工厂。
 */
export async function browserModule(url) {
 if (modulePromise) return modulePromise;
 modulePromise = new Promise((resolve, reject) => {
  const script = document.createElement('script');
  script.src = url;
  script.onload = () => {
   if (typeof globalThis.createMaaEngine === 'function') resolve(globalThis.createMaaEngine);
   else reject(assetError(url, '任务引擎脚本', '缺少引擎入口'));
  };
  script.onerror = () => {
   script.remove();
   reject(assetError(url, '任务引擎脚本', '网络请求失败'));
  };
  document.head.append(script);
 }).catch(error => {
  modulePromise = undefined;
  throw error;
 });
 return modulePromise;
}
/**
 * Dispatch original model calls without serializing tensor bytes. Pyodide
 * waits on the shared slot until the host has consumed its input.
 * @param {object} host Model worker service.
 * @param {Record<string,string>} models SHA-256 to original model path.
 * @param {object} request Python RPC metadata and shared Float32Array view.
 * @returns {Promise<object>} Model metadata or raw output tensor.
 */
export async function rawModelRpc(host,models,request){
 const path=models[request.digest];
 if(typeof path!=='string')throw Error('Model digest not in original resource manifest');
 if(request.op==='modelDescribe')return host.describe(path);
 if(request.op!=='modelInfer')throw Error('Only raw tensor operations belong to compute worker');
 const {shape,data,meta}=await host.infer(path,request.shape,request.data);
 return {shape,data,provider:meta?.provider};
}
async function perform(remote,e,signal){
 const {x,y,x2,y2,key,contact,dx,dy,duration,text}=e;
 if(signal?.aborted)return {ok:false,reason:'Cancelled'};
 if(!e.cleanup)await remote.waitForInput?.(signal);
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
  case 'RelativeMove':{
   const support=await remote.waitForRelativeSupport?.({signal});
   if(signal?.aborted)return {ok:false,reason:'Cancelled'};
   if(support?.ok===false)return support;
   return remote.relativeMove(dx,dy);
  }
  case 'Scroll':return remote.scroll(dx,dy,x,y);
  case 'InputText':return remote.inputText(text);
  case 'ReleaseAll':{const value=await remote.releaseAll();return value?.ok===false?value:{ok:true};}
  default:return {ok:false,reason:'Remote transport has no '+e.type};
 }
}
export async function createBrowserRuntimeHost({remote,storage,assets={},inference={},onEvent=()=>{}}){
 if(!remote||!storage)throw TypeError('Original remote and workspace required');
 const assetRoot=assets.runtimeRoot??'./runtime-assets';
 const projectRoot=assets.projectRoot??'./maapetit-project';
 const manifestURL=rootURL(assetRoot+'/manifest.json');
 const data=await fetchAsset(manifestURL,'资源清单');
 let manifest;
 try{manifest=JSON.parse(new TextDecoder().decode(data));}
 catch{throw assetError(manifestURL,'资源清单','无效的 JSON');}
 if(manifest?.runtimeError)throw Error(manifest.runtimeError);
 if(!Array.isArray(manifest?.files)||!manifest.models)throw assetError(manifestURL,'资源清单','缺少文件列表或模型索引');
 const getFile=(path,signal)=>fetchAsset(rootURL(projectRoot+'/'+path),'任务资源',{signal});
 const createModule=assets.createModule??await browserModule(rootURL(assetRoot+'/engine/engine.js'));
 const audioHost=createAudioHost({remote,onEvent});
 let wasmModulePromise,resourcesStaged=false;
 // Emscripten 自带流式编译和二次下载，保留原有回退，避免叠加网络请求。
 const sharedModule=options=>wasmModulePromise??=Promise.resolve().then(()=>createModule(options)).catch(error=>{
  wasmModulePromise=undefined;
  if(/fetch|network|wasm.*load/i.test(String(error)))throw assetError(options.locateFile('engine.wasm'),'任务引擎 WASM','网络请求失败');
  throw error;
 });
 const callbacks=new Map();
 let engine, python, computePython, current, disposed=false,engineDirty=false,nativeRegistered=false;
 // 模型首次上传直接读取已装载的原始字节，避免 Worker 再次请求同一文件。
 const loadModel=path=>resourcesStaged&&engine&&path.startsWith('resource/')
  ? engine.module.FS.readFile('/resources/project/'+path.slice('resource/'.length))
  : getFile(path);
 const modelHost=createModelHost({loadModel,models:manifest.models,workerFactory:assets.modelWorkerFactory,inference,onEvent});
 const modelRpc=p=>rawModelRpc(modelHost,manifest.models,p);
 const jobs=new Map();let jobSerial=0;
 const connection=()=>{
  const state=remote.getState();
  return state.connected || (!!current && state.phase==='connecting');
 };
 let lastRemote=remote.getState();
 const unsubscribe=remote.subscribe?.(()=>{
  const now=remote.getState();
  const ended=!now.connected&&now.phase!=='connecting';
  if((lastRemote.connected||lastRemote.phase==='connecting')&&(ended||now.displayId!==lastRemote.displayId)){
   engineDirty=true;
   resourcesLoaded=false;
   current?.abort();
  }
  lastRemote=now;
 });
 const capture=options=>remote.capture(options);
 async function initialize(){
  const workspace=await storage.begin();
  let committed={...workspace.files};
  try{
   if(engineDirty&&engine){await engine.dispose();engine=undefined;nativeRegistered=false;}
   engineDirty=false;
   if(!engine)engine=await createEngine({createModule:sharedModule,binaryFrames:true,inference,models:manifest.models,ownsModule:false,locateFile:filename=>rootURL(assetRoot+'/engine/'+filename),workerFactory:assets.engineWorkerFactory,connected:connection,connectionId:String(remote.getState().displayId??'remote'),onEvent,actionBroker:(e,{signal})=>perform(remote,e,signal),captureBroker:capture});
   const runtimeOptions={workerFactory:assets.pythonWorkerFactory,pyodideBase:rootURL(assetRoot+'/pyodide/'),packageUrl:rootURL(assetRoot+'/python.zip'),onEvent};
   python=await createPythonRuntime({...runtimeOptions,files:workspace.files,rpc:async p=>{
    if(p.op==='modelDescribe'||p.op==='modelInfer')return modelRpc(p);
    if(p.op.startsWith('audio'))return audioHost.rpc(p);
    if(p.op==='computeSubmit'){
     if(current?.signal.aborted)throw Error('Cancelled');
     // The submitting worker reuses its mailbox immediately after receiving
     // the job id. Snapshot now, then transfer ownership to the visual worker.
     if(!(p.data instanceof Uint8Array))throw TypeError('Visual worker needs image bytes');
     p={...p,data:p.data.slice()};
     const id=++jobSerial,job={done:false};jobs.set(id,job);
     computePython??=createPythonRuntime({...runtimeOptions,files:{},rpc:modelRpc});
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
    if(p.op==='relativeButton'||p.op==='scroll'){
     const signal=current?.signal;
     if(signal?.aborted&&(p.op==='scroll'||p.down))return false;
     if(p.op==='scroll'||p.down){
      await remote.waitForInput?.(signal);
      if(signal?.aborted||signal!==current?.signal)return false;
     }
     if(p.op==='relativeButton'&&p.down){
      const support=await remote.waitForRelativeSupport?.({signal});
      if(signal?.aborted||signal!==current?.signal)return false;
      if(support?.ok===false){
       onEvent({kind:'ioError',operation:p.op,error:support.reason,message:support.reason});
       return false;
      }
     }
     const result=p.op==='scroll'?remote.scroll(p.dx,p.dy,p.x,p.y):remote.relativeButton(['left','right','middle'][p.button],p.down);
     if(!result.ok)onEvent({kind:'ioError',operation:p.op,error:result.reason,message:result.reason});
     return result.ok;
    }
    if(p.op==='checkpoint'){
     const data=fromBase64(p.data);
     await workspace.commit({[p.path]:data},[]);committed[p.path]=data;return true;
    }
    const c=callbacks.get(p.callbackId);
    if(!c){if(p.op==='setLogDirectory')return true;throw Error('Original Context unavailable: '+p.op);}
    switch(p.op){
     case 'capture':return c.capture();
     case 'resolution':{const r=await c.getResolution();return [r.width??0,r.height??0];}
     case 'rawSize':return c.setScreenshotUseRawSize(p.enabled);
     case 'input':if(current?.signal.aborted&&!['KeyUp','TouchUp'].includes(p.kind))return false;return (await c.input(p.kind,p.args)).ok;
     case 'nodeData':return c.getNodeData(p.entry);
     case 'overridePipeline':return c.overridePipeline(p.override);
     case 'runTask':return c.runTask(p.entry,p.override);
     case 'recognition':return c.runRecognition(p.entry,p.override,p.data?{data:p.data,width:p.width,height:p.height}:undefined);
     case 'recognitionDirect':return c.runRecognitionDirect(p.entry,p.override,p.data?{data:p.data,width:p.width,height:p.height}:undefined);
     case 'runAction':return c.runAction(p.entry,p.override,p.box);
     case 'actionDirect':return c.runActionDirect(p.entry,p.override,p.box);
     default:throw Error('Browser platform operation unavailable: '+p.op);
    }
   }});
   function invoke(e){
    return (async()=>{
     callbacks.set(e.id,e.context);
     try{const {context,...payload}=e;return await python.invoke(payload);}
     finally{callbacks.delete(e.id);}
    })();
   }
   if(!resourcesStaged){
    await stageResources(manifest.files,python,engine,getFile);
    resourcesStaged=true;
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
  /**
   * Apply the same execution settings to Python and native models while idle.
   * @param {object} options The requested provider and optional thread cap.
   * @returns {Promise<void>} Resolves after both hosts finish switching.
   */
  async setInference(options){
   if(disposed||running||preparing)throw Error('Original runtime busy or disposed');
   preparing=true;
   try{
    await modelHost.setInference(options);
    await engine?.setInference(options);
    inference={...options};
   }finally{preparing=false;}
  },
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
   const cancelled=()=>{current?.abort();const released=remote.releaseAll();if(released?.ok===false)onEvent({kind:'ioError',operation:'ReleaseAll',message:released.reason,error:released.reason});};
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
