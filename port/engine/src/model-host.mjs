/** Raw tensor-only local ORT service for the original Python ONNX wrapper.
 * Model path resolution and file loading are owned by the runtime's virtual FS.
 * No task registry, model-by-task restrictions, output rewriting or prediction.
 */
export function createModelHost({loadModel, workerFactory=()=>new Worker(new URL('./ort-bridge/ort-worker.mjs',import.meta.url),{type:'module',name:'MaaModelWorker'}),timeoutMs=60000}={}){
 if(typeof loadModel!=='function')throw TypeError('A real model-byte loader is required');
 const worker=workerFactory(); const pending=new Map(); const bytesByPath=new Map(); let seq=0,disposed=false;
 let readyResolve,readyReject;const ready=new Promise((resolve,reject)=>{readyResolve=resolve;readyReject=reject;});
 const initTimer=setTimeout(()=>fail(Error('ORT worker initialization timed out')),timeoutMs);
 function fail(err){clearTimeout(initTimer);readyReject(err);for(const p of pending.values()){clearTimeout(p.timer);p.reject(err);}pending.clear();}
 function receive(msg){if(msg.type==='ready'){clearTimeout(initTimer);readyResolve(msg);return;}
   const p=pending.get(msg.id); if(!p)return;pending.delete(msg.id);clearTimeout(p.timer);
   if(msg.type==='error')p.reject(Error(msg.error||'ORT failure'));else if(msg.type==='result')p.resolve(msg);else p.reject(Error('Unexpected ORT response'));
 }
 if(typeof worker.addEventListener==='function'){worker.addEventListener('message',e=>receive(e.data));worker.addEventListener('error',e=>fail(Error(e.message||'ORT worker failed')));}
 else {worker.on('message',receive);worker.on('error',fail);}
 worker.postMessage({type:'init'});
 async function bytes(path){if(typeof path!=='string'||!path)throw TypeError('Model file path required');let p=bytesByPath.get(path);if(!p){p=Promise.resolve(loadModel(path)).then(data=>{if(!(data instanceof Uint8Array)||!data.length)throw Error(`Model file unavailable: ${path}`);return Uint8Array.from(data);}).catch(e=>{bytesByPath.delete(path);throw e;});bytesByPath.set(path,p);}return (await p).slice();}
 async function request(path,opcode,shape=[],data=new Float32Array(0)){if(disposed)throw Error('Model host disposed');await ready;const modelBytes=await bytes(path);if(disposed)throw Error('Model host disposed');const id=++seq;const copy=data.slice();
   return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{pending.delete(id);reject(Error('ORT inference timed out'));},timeoutMs);pending.set(id,{resolve,reject,timer});try{worker.postMessage({type:'request',id,opcode,modelBytes,shape,data:copy},[modelBytes.buffer,copy.buffer]);}catch(e){clearTimeout(timer);pending.delete(id);reject(e);}});
 }
 return Object.freeze({ready,async describe(path){const r=await request(path,1);return r.meta;},async infer(path,shape,data){if(!(data instanceof Float32Array)||!Array.isArray(shape)||shape.some(x=>!Number.isSafeInteger(x)||x<1)||shape.reduce((a,b)=>a*b,1)!==data.length)throw TypeError('Invalid input tensor');const r=await request(path,2,shape,data);return {shape:r.shape,data:r.data,meta:r.meta};},async dispose(){if(disposed)return;disposed=true;clearTimeout(initTimer);fail(Error('Model host disposed'));bytesByPath.clear();try{worker.postMessage({type:'dispose'});}catch{}await worker.terminate();}});
}
