// Main-thread bridge for one synchronous Emscripten pthread mailbox.
// The UI polls nonblocking; only the native C++ pthread waits through Atomics/futex.
export const ABI=Object.freeze({
 WORDS:23, STATE:0, SERIAL:1, OPCODE:2, MODEL_PTR:3, MODEL_LEN:4,
 INPUT_PTR:5, INPUT_COUNT:6, INPUT_RANK:7, INPUT_DIMS:8,
 OUTPUT_PTR:12, OUTPUT_CAP:13, OUTPUT_COUNT:14, OUTPUT_RANK:15, OUTPUT_DIMS:16,
 ERROR_PTR:20, ERROR_CAP:21, ERROR_LEN:22,
 IDLE:0,SUBMITTED:1,CLAIMED:2,OK:3,FAILED:4,WRITING:5,
 METADATA:1,INFER:2
});
const MAX_MODEL_BYTES=32*1024*1024, MAX_INPUT=3*1280*1280, MAX_OUTPUT=24*1024*1024,MAX_ERR=512;
const workerURL=new URL('./ort-worker.mjs',import.meta.url);
export function createOrtBridge({module, requestPtr, pollIntervalMs=2, timeoutMs=40000,
 workerFactory=()=>new Worker(workerURL,{type:'module',name:'MaaOrtWasmWorker'}), onEvent=()=>{}, captureTensors=false}) {
 if(typeof requestPtr==='function')requestPtr=requestPtr();
 if(!Number.isSafeInteger(requestPtr)||requestPtr<=0||requestPtr%4!==0)throw Error('invalid mailbox pointer');
 if(!(module?.HEAPU8?.buffer instanceof SharedArrayBuffer))throw Error('bridge requires shared WASM memory / Emscripten pthread');
 let worker, active=null, disposed=false, readyResolve,readyReject,readyStatus=false;
 const ready=new Promise((resolve,reject)=>{readyResolve=resolve;readyReject=reject;});
 const events=[], trace=[];
 function event(e){events.push(e);if(events.length>256)events.shift();try{onEvent(e);}catch{}}
 function views(){const buffer=module.HEAPU8.buffer;return {buffer,box:new Int32Array(buffer,requestPtr,ABI.WORDS)};}
 function checkedView(buffer,Type,ptr,count,max){
  if(!Number.isInteger(ptr)||ptr<0||ptr%Type.BYTES_PER_ELEMENT||!Number.isInteger(count)||count<0||count>max||ptr+count*Type.BYTES_PER_ELEMENT>buffer.byteLength)throw Error('invalid mailbox memory range');
  return new Type(buffer,ptr,count);
 }
 function writeResponse(msg){
  const {buffer,box}=views();
  // Guard against expired or replaced requests. No output writes until C++ no longer has permission to cancel.
  if(Atomics.load(box,ABI.SERIAL)!==msg.id||Atomics.compareExchange(box,ABI.STATE,ABI.CLAIMED,ABI.WRITING)!==ABI.CLAIMED)return false;
  if(Atomics.load(box,ABI.SERIAL)!==msg.id){Atomics.store(box,ABI.STATE,ABI.CLAIMED);return false;}
  let status=ABI.OK, message='';
  try{
   if(msg.type!=='result')throw Error(msg.error||'ORT Worker failure');
   const shape=msg.shape||[], data=msg.data||new Float32Array(0);
   if(shape.length<1||shape.length>4||shape.some(v=>!Number.isInteger(v)||(msg.opcode===ABI.METADATA?v===0:v<=0)))throw Error('invalid returned shape');
   const cap=box[ABI.OUTPUT_CAP];
   if(data.length>cap||cap>MAX_OUTPUT)throw Error('output exceeds mailbox capacity');
   if(msg.opcode===ABI.INFER&&shape.reduce((a,b)=>a*b,1)!==data.length)throw Error('output dimensions/count mismatch');
   if(msg.opcode===ABI.METADATA&&data.length!==0)throw Error('invalid metadata payload');
   checkedView(buffer,Float32Array,box[ABI.OUTPUT_PTR],cap,MAX_OUTPUT).set(data);
   box[ABI.OUTPUT_COUNT]=data.length;box[ABI.OUTPUT_RANK]=shape.length;box.fill(0,ABI.OUTPUT_DIMS,ABI.OUTPUT_DIMS+4);box.set(shape,ABI.OUTPUT_DIMS);box[ABI.ERROR_LEN]=0;
  }catch(error){
   status=ABI.FAILED;message=String(error?.message||error);
   box[ABI.OUTPUT_COUNT]=0;box[ABI.OUTPUT_RANK]=0;
   try{const dest=checkedView(buffer,Uint8Array,box[ABI.ERROR_PTR],box[ABI.ERROR_CAP],MAX_ERR), source=new TextEncoder().encode(message), len=Math.min(dest.length,source.length);dest.set(source.subarray(0,len));box[ABI.ERROR_LEN]=len;}
   catch{box[ABI.ERROR_LEN]=0;}
  }
  Atomics.store(box,ABI.STATE,status);Atomics.notify(box,ABI.STATE);
  event({type:status===ABI.OK?'completed':'failed',id:msg.id,opcode:msg.opcode,shape:msg.shape,dataCount:msg.data?.length||0,inputSha256:msg.inputSha256,outputSha256:msg.outputSha256,meta:msg.meta,sha256:msg.sha256,cached:msg.cached,hashMs:msg.hashMs,createMs:msg.createMs,inferenceMs:msg.inferenceMs,error:message||undefined});
  return {status,error:message||undefined};
 }
 function onMessage(msg){
  if(disposed)return;
  if(msg.type==='ready'){readyStatus=true;readyResolve(msg);event(msg);return;}
  if(msg.id!==active?.id){event({type:'stale',id:msg.id});return;}
  clearTimeout(active.timer);const completed=active;active=null;const accepted=writeResponse(msg);
  if(accepted&&captureTensors&&completed.opcode===ABI.INFER){trace.push({id:msg.id,opcode:msg.opcode,inputShape:completed.shape,inputName:msg.meta?.inputName,inputSha256:msg.inputSha256,inputValues:Array.from(completed.inputCopy||[]),outputShape:msg.shape,outputName:msg.meta?.outputName,outputSha256:msg.outputSha256,outputValues:Array.from(msg.data||[]),modelSha256:msg.sha256,state:accepted.status,error:accepted.error||msg.error});if(trace.length>32)trace.shift();}
 }
 function workerFailed(error){
  const message=String(error?.message||error);
  if(!readyStatus)readyReject(Error(message));
  if(active){clearTimeout(active.timer);writeResponse({type:'error',id:active.id,opcode:active.opcode,error:message});active=null;}
  event({type:'worker-error',error:message});
 }
 function attach(){
  worker=workerFactory();
  if(typeof worker.addEventListener==='function'){worker.addEventListener('message',e=>onMessage(e.data));worker.addEventListener('error',workerFailed);}
  else {worker.on('message',onMessage);worker.on('error',workerFailed);}
  worker.postMessage({type:'init'});
 }
 attach();
 function poll(){
  if(disposed||!readyStatus)return;
  const {buffer,box}=views();
  if(active&&Atomics.load(box,ABI.SERIAL)!==active.id){clearTimeout(active.timer);active=null;}
  if(Atomics.compareExchange(box,ABI.STATE,ABI.SUBMITTED,ABI.CLAIMED)!==ABI.SUBMITTED)return;
  const id=Atomics.load(box,ABI.SERIAL),opcode=box[ABI.OPCODE];
  try{
   const modelBytes=checkedView(buffer,Uint8Array,box[ABI.MODEL_PTR],box[ABI.MODEL_LEN],MAX_MODEL_BYTES).slice();
   if(modelBytes.length===0)throw Error('empty model');
   let data=new Float32Array(0),shape=[];
   if(opcode===ABI.INFER){
    const rank=box[ABI.INPUT_RANK];
    if(rank<1||rank>4)throw Error('input rank outside 1..4');
    shape=Array.from(box.subarray(ABI.INPUT_DIMS,ABI.INPUT_DIMS+rank));
    data=checkedView(buffer,Float32Array,box[ABI.INPUT_PTR],box[ABI.INPUT_COUNT],MAX_INPUT).slice();
    if(shape.some(d=>d<=0)||shape.reduce((a,b)=>a*b,1)!==data.length)throw Error('invalid input dimensions/count');
   }else if(opcode!==ABI.METADATA)throw Error('invalid opcode');
   if(Atomics.load(box,ABI.SERIAL)!==id||Atomics.load(box,ABI.STATE)!==ABI.CLAIMED)return;
   const timer=setTimeout(()=>{
     if(active?.id!==id)return;
     active=null;writeResponse({type:'error',id,opcode,error:'ORT worker timeout'});
     // Replace the timed-out worker to avoid stalling future requests.
     worker.terminate();readyStatus=false;attach();
   },timeoutMs);
   active={id,opcode,timer,shape,inputCopy:captureTensors&&opcode===ABI.INFER?data.slice():null};
   event({type:'submitted',id,opcode,modelBytes:modelBytes.length,inputCount:data.length,shape});
   worker.postMessage({type:'request',id,opcode,modelBytes,shape,data},[modelBytes.buffer,data.buffer]);
  }catch(e){writeResponse({type:'error',id,opcode,error:String(e?.message||e)});}
 }
 const timer=setInterval(poll,pollIntervalMs);
 return {ready,events,trace,poll,dispose(){if(disposed)return;disposed=true;clearInterval(timer);if(active){clearTimeout(active.timer);writeResponse({type:'error',id:active.id,opcode:active.opcode,error:'bridge disposed'});active=null;}worker.terminate();}};
}
