import fs from 'node:fs';
import path from 'node:path';
import {Worker} from 'node:worker_threads';
import {createModelHost} from '../src/model-host.mjs';
const here=import.meta.dirname,root=path.resolve(here,'../../..'),pyodide=process.env.PYODIDE_ROOT||path.join(root,'.local/pyodide');
const models=JSON.parse(fs.readFileSync(root+'/port/runtime/assets/manifest.json')).models;
const ort=createModelHost({loadModel:p=>Uint8Array.from(fs.readFileSync(root+'/'+p)),workerFactory:()=>new Worker(new URL('../src/ort-bridge/ort-worker.mjs',import.meta.url),{type:'module'})});
let raw=[],result=[],errors=[],geometry=[],geometryErrors=[];
const worker=new Worker(new URL('./python-visual-worker.cjs',import.meta.url),{workerData:{pyodide,bundle:root+'/port/runtime/assets/python.zip',script:here+'/python-visual-smoke.py',fixture:root+'/tests/fixtures/glenn_sell/glenn_sell_1_blackband_3star.png'}});
function respond(shared,status,value){const bytes=new TextEncoder().encode(status===1?JSON.stringify(value):String(value));const header=new Int32Array(shared,0,2);if(bytes.length>shared.byteLength-8)return respond(shared,2,'Response exceeds mailbox');new Uint8Array(shared,8,bytes.length).set(bytes);Atomics.store(header,1,bytes.length);Atomics.store(header,0,status);Atomics.notify(header,0);}
try {
 await new Promise((resolve,reject)=>{
  worker.on('error',reject);worker.on('exit',code=>{if(code!==0)reject(Error('worker exit '+code));});
  worker.on('message',message=>{
   if(message.type==='log'){console.log(message.text);if(message.text.startsWith('VISUAL_RESULT '))result.push(JSON.parse(message.text.slice(14)));if(message.text.startsWith('VISUAL_ERROR '))errors.push(JSON.parse(message.text.slice(13)));if(message.text.startsWith('GEOMETRY_RESULT '))geometry.push(JSON.parse(message.text.slice(16)));if(message.text.startsWith('GEOMETRY_ERROR '))geometryErrors.push(JSON.parse(message.text.slice(15)));return;}
   if(message.type==='error'){reject(Error(message.error));return;}
   if(message.type==='done'){resolve();return;}
   if(message.type==='rpc'){
    const p=message.payload;
    Promise.resolve().then(async()=>{
     const model=models[p.digest];if(!model)throw Error('Unmapped model digest '+p.digest);
     if(p.op==='modelDescribe')return ort.describe(model);
     if(p.op==='modelInfer'){const data=Uint8Array.from(Buffer.from(p.data,'base64'));const r=await ort.infer(model,p.shape,new Float32Array(data.buffer));raw.push(model);console.log('ACTUAL_INFER',model,p.shape,r.shape);return {shape:r.shape,data:Buffer.from(r.data.buffer,r.data.byteOffset,r.data.byteLength).toString('base64')};}
     throw Error('Unexpected op '+p.op);
    }).then(v=>respond(message.shared,1,v),e=>respond(message.shared,2,e));
   }
  });
 });
 console.log('SUMMARY',JSON.stringify({results:result.map(x=>x.name),errors:errors.map(x=>x.name),uniqueInferred:[...new Set(raw)],rawCalls:raw.length,geometry:geometry.map(x=>x.name),geometryErrors:geometryErrors.map(x=>x.name)}));
 if(result.length!==11||errors.length||new Set(raw).size!==11||geometry.length!==3||geometryErrors.length)process.exitCode=1;
}finally{await worker.terminate();await ort.dispose();}
