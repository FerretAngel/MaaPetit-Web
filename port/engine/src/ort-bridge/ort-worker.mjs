// Isolated ORT-WASM inference worker. Receives actual model bytes from Emscripten VFS;
// no server inference, URL model guessing, or constants in lieu of logits.
import * as ort from '../../node_modules/onnxruntime-web/dist/ort.wasm.min.mjs';
ort.env.wasm.numThreads=1;
ort.env.wasm.wasmPaths=new URL('../../node_modules/onnxruntime-web/dist/',import.meta.url).href;
const sessions=new Map();
const MAX_CACHED=8;
let stopped=false;
const shaHex=raw=>Array.from(new Uint8Array(raw),v=>v.toString(16).padStart(2,'0')).join('');
async function getSession(bytes) {
 if(!(bytes instanceof Uint8Array)||bytes.byteLength===0)throw Error('missing ONNX weights');
 const start=performance.now(),sha256=shaHex(await crypto.subtle.digest('SHA-256',bytes));
 const hashMs=performance.now()-start;
 let pending=sessions.get(sha256),cached=!!pending;
 if(!pending){
  if(sessions.size>=MAX_CACHED){
    const key=sessions.keys().next().value;
    const previous=sessions.get(key);sessions.delete(key);
    try{await (await previous).session.release();}catch{}
  }
  pending=(async()=>{
   const t=performance.now(),session=await ort.InferenceSession.create(bytes,{executionProviders:['wasm'],graphOptimizationLevel:'all'});
   return {session,createMs:performance.now()-t};
  })().catch(err=>{sessions.delete(sha256);throw err;});
 }
 sessions.delete(sha256);sessions.set(sha256,pending);
 return {...await pending,sha256,hashMs,cached};
}
function describe(session){
 if(session.inputNames.length!==1||session.outputNames.length!==1)throw Error('bridge requires exactly one input and output');
 const input=session.inputMetadata[0],output=session.outputMetadata[0];
 if(!input?.isTensor||input.type!=='float32'||!output?.isTensor||output.type!=='float32')throw Error('bridge requires float32 input/output');
 return {inputName:input.name,outputName:output.name,inputDims:input.shape.map(d=>typeof d==='number'?d:-1),outputDims:output.shape.map(d=>typeof d==='number'?d:-1)};
}
async function onMessage(msg,send) {
 if(msg.type==='init'){
  send({type:'ready',ortVersion:ort.env.versions,threads:ort.env.wasm.numThreads,executionProviders:['wasm']});return;
 }
 if(msg.type==='dispose'){stopped=true;for(const pending of sessions.values()){try{await (await pending).session.release();}catch{}}sessions.clear();return;}
 if(stopped||msg.type!=='request')return;
 const {id,opcode,modelBytes,shape,data}=msg;
 try {
  const entry=await getSession(modelBytes), {session}=entry, meta=describe(session);
  const timing={sha256:entry.sha256,hashMs:entry.hashMs,createMs:entry.createMs,cached:entry.cached};
  if(opcode===1){send({type:'result',id,opcode,shape:meta.inputDims,data:new Float32Array(0),meta,...timing});return;}
  if(opcode!==2)throw Error('unknown request opcode '+opcode);
  if(!Array.isArray(shape)||shape.length<1||shape.length>4||shape.some(x=>!Number.isSafeInteger(x)||x<=0))throw Error('invalid input dimensions');
  if(!(data instanceof Float32Array)||shape.reduce((a,b)=>a*b,1)!==data.length)throw Error('invalid input tensor size');
  if(!data.every(Number.isFinite))throw Error('non-finite input');
  if(shape.length!==meta.inputDims.length||shape.some((d,i)=>meta.inputDims[i]>0&&meta.inputDims[i]!==d))throw Error('input dimensions differ from model metadata');
  const inputSha256=shaHex(await crypto.subtle.digest('SHA-256',data.buffer));
  const t=performance.now(),outputs=await session.run({[meta.inputName]:new ort.Tensor('float32',data,shape)}), inferenceMs=performance.now()-t;
  const result=outputs[meta.outputName];if(!result||result.type!=='float32')throw Error('output missing or not float32');
  const values=Float32Array.from(result.data);
  if(!values.every(Number.isFinite))throw Error('non-finite output');
  const outputSha256=shaHex(await crypto.subtle.digest('SHA-256',values.buffer));
  send({type:'result',id,opcode,shape:Array.from(result.dims),data:values,meta,inferenceMs,inputSha256,outputSha256,...timing},[values.buffer]);
 }catch(error){send({type:'error',id,opcode,error:String(error?.stack||error)});}
}
// Serialize requests so sessions are never released while another inference shares them.
let queue=Promise.resolve();
function receive(msg,send){queue=queue.then(()=>onMessage(msg,send)).catch(error=>send({type:'error',id:msg.id,opcode:msg.opcode,error:String(error)}));}
if(typeof self!=='undefined'&&typeof self.postMessage==='function'){
 self.onmessage=e=>receive(e.data,(message,transfer=[])=>self.postMessage(message,transfer));
}else{
 const {parentPort}=await import('node:worker_threads');
 parentPort.on('message',msg=>receive(msg,(message,transfer=[])=>parentPort.postMessage(message,transfer)));
}
