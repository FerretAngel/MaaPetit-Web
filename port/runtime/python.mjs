/** Reentrant Maa Context callbacks use the same blocked worker's mailbox. */
const encoder=new TextEncoder();

/**
 * Publish metadata and an optional byte view together. State 3 temporarily
 * yields the mailbox to a nested recognition, which owns its own RPC slot.
 * @param {SharedArrayBuffer} shared Worker-owned, fixed-capacity response slot.
 * @param {number} state 1 for success, 2 for errors, 3 for callback dispatch.
 * @param {unknown} result Serializable metadata and optional typed array.
 * @returns {void}
 */
export function writeMailbox(shared,state,result){
 const header=new Int32Array(shared,0,4);
 let body=result,bytes;
 if(state===1&&ArrayBuffer.isView(result?.data)){
  const {data,...metadata}=result;
  body=metadata;bytes=data;
 }else if(state===3&&result.payload.image){
  const {image,...payload}=result.payload;
  body={id:result.id,payload:{...payload,width:image.width,height:image.height}};
  bytes=image.data;
 }
 const metadata=encoder.encode(state===2?String(body):JSON.stringify(body??null));
 const length=bytes?.byteLength??0;
 if(metadata.length+length>shared.byteLength-16)throw RangeError('RPC response exceeds allocated mailbox');
 const dst=new Uint8Array(shared,16);
 dst.set(metadata);
 if(length)dst.set(new Uint8Array(bytes.buffer,bytes.byteOffset,length),metadata.length);
 Atomics.store(header,1,metadata.length);
 Atomics.store(header,2,length);
 Atomics.store(header,0,state);
 Atomics.notify(header,0);
}

/** Create the isolated Pyodide endpoint and pair its synchronous calls with host promises. */
export async function createPythonRuntime({workerFactory,pyodideBase,packageUrl,files={},onEvent=()=>{},rpc}){
 const worker=workerFactory?.()??new Worker(new URL('./worker.js',import.meta.url),{name:'MaaPython'});
 const pending=new Map(),mailboxes=[];let seq=0,disposed=false,resourceReads=false;
 let resolveReady,rejectReady;
 const ready=new Promise((resolve,reject)=>{resolveReady=resolve;rejectReady=reject;});
 function fail(error){rejectReady(error);for(const p of pending.values())p.reject(error);pending.clear();}
 async function respond(msg){
  const box={shared:msg.shared,callbackId:msg.payload.callbackId};
  mailboxes.push(box);
  try{
   const result=await rpc(msg.payload);
   writeMailbox(box.shared,1,result);
  }catch(error){
   writeMailbox(box.shared,2,String(error).slice(0,4096));
  }finally{
   const i=mailboxes.indexOf(box);if(i>=0)mailboxes.splice(i,1);
  }
 }
 function receive(msg){
  if(disposed)return;
  if(msg.type==='ready'){resourceReads=msg.resourceReads===true;resolveReady(msg.registry);return;}
  if(msg.type==='log'){onEvent({kind:'log',message:msg.text});return;}
  if(msg.type==='rpc'){void respond(msg);return;}
  if(msg.type==='error'&&msg.id===undefined){fail(Error(msg.error));return;}
  const p=pending.get(msg.id);if(!p)return;pending.delete(msg.id);
  if(msg.type==='error')p.reject(Error(msg.error));else p.resolve(msg.result);
 }
 if(worker.addEventListener){worker.addEventListener('message',e=>receive(e.data));worker.addEventListener('error',e=>fail(Error(e.message || 'Python Worker 加载失败 runtime-assets/runtime/worker.js')));}
 else{worker.on('message',receive);worker.on('error',fail);}
 worker.postMessage({type:'init',pyodideBase,packageUrl,files});
 let registry;
 try{registry=await ready;}catch(error){worker.terminate();throw error;}
 function request(type,payload){
  if(disposed)throw Error('Python runtime disposed');
  const id=++seq;
  return new Promise((resolve,reject)=>{
   pending.set(id,{resolve,reject});
   const parent=mailboxes.at(-1);
   try{
    if(type==='dispatch'&&parent&&Atomics.load(new Int32Array(parent.shared,0,4),0)===0){
     writeMailbox(parent.shared,3,{id,payload});
    }else{
     const data=type==='compute'?payload.data:payload?.image?.data;
     const transfer=data?.buffer instanceof ArrayBuffer&&data.byteLength===data.buffer.byteLength?[data.buffer]:[];
     worker.postMessage({type,id,payload},transfer);
    }
   }catch(error){pending.delete(id);reject(error);}
  });
 }
 return {registry,readResource:resourceReads?path=>request('resource',path):undefined,invoke:payload=>request('dispatch',payload),snapshot:()=>request('snapshot'),compute:payload=>request('compute',payload),dispose(){disposed=true;fail(Error('Python runtime disposed'));worker.terminate();}};
}
