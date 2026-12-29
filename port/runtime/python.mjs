/* Reentrant Maa Context callbacks use the same blocked worker's mailbox. */
export async function createPythonRuntime({workerFactory,pyodideBase,packageUrl,files={},onEvent=()=>{},rpc}){
 const worker=workerFactory?.()??new Worker(new URL('./worker.js',import.meta.url),{name:'MaaPython'});
 const pending=new Map(),mailboxes=[];let seq=0,disposed=false;
 let resolveReady,rejectReady;
 const ready=new Promise((resolve,reject)=>{resolveReady=resolve;rejectReady=reject;});
 function fail(error){rejectReady(error);for(const p of pending.values())p.reject(error);pending.clear();}
 function write(shared,status,payload){
  const bytes=new TextEncoder().encode(payload);
  const dst=new Uint8Array(shared,8),header=new Int32Array(shared,0,2);
  if(bytes.length>dst.length){return write(shared,2,'RPC response exceeds allocated mailbox');}
  dst.set(bytes);Atomics.store(header,1,bytes.length);Atomics.store(header,0,status);Atomics.notify(header,0);
 }
 function receive(msg){
  if(msg.type==='ready'){resolveReady(msg.registry);return;}
  if(msg.type==='log'){onEvent({kind:'log',message:msg.text});return;}
  if(msg.type==='rpc'){
   const box={shared:msg.shared,callbackId:msg.payload.callbackId};mailboxes.push(box);
   Promise.resolve().then(()=>rpc(msg.payload)).then(result=>write(box.shared,1,JSON.stringify(result??null)),error=>write(box.shared,2,String(error))).finally(()=>{
    const i=mailboxes.indexOf(box);if(i>=0)mailboxes.splice(i,1);
   });return;
  }
  if(msg.type==='error'&&msg.id===undefined){fail(Error(msg.error));return;}
  const p=pending.get(msg.id);if(!p)return;pending.delete(msg.id);
  if(msg.type==='error')p.reject(Error(msg.error));else p.resolve(msg.result);
 }
 if(worker.addEventListener){worker.addEventListener('message',e=>receive(e.data));worker.addEventListener('error',e=>fail(Error(e.message)));}
 else{worker.on('message',receive);worker.on('error',fail);}
 worker.postMessage({type:'init',pyodideBase,packageUrl,files});
 const registry=await ready;
 function request(type,payload){
  if(disposed)throw Error('Python runtime disposed');
  const id=++seq;
  return new Promise((resolve,reject)=>{
   pending.set(id,{resolve,reject});
   const parent=mailboxes.at(-1);
   if(type==='dispatch'&&parent&&Atomics.load(new Int32Array(parent.shared,0,2),0)===0){
    write(parent.shared,3,JSON.stringify({id,payload}));
   }else worker.postMessage({type,id,payload});
  });
 }
 return {registry,invoke:payload=>request('dispatch',payload),snapshot:()=>request('snapshot'),compute:payload=>request('compute',payload),dispose(){disposed=true;fail(Error('Python runtime disposed'));worker.terminate();}};
}
