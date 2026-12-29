import fs from 'node:fs';
import path from 'node:path';
import {Worker} from 'node:worker_threads';
import {createPythonRuntime} from './python.mjs';
import {createModelHost} from '../engine/src/model-host.mjs';
const here=import.meta.dirname,root=path.resolve(here,'../..'),pyodide=path.join(root,'.local/pyodide');
const models=JSON.parse(fs.readFileSync(here+'/assets/manifest.json')).models;
const ort=createModelHost({loadModel:p=>Uint8Array.from(fs.readFileSync(root+'/'+p)),workerFactory:()=>new Worker(new URL('../engine/src/ort-bridge/ort-worker.mjs',import.meta.url),{type:'module'})});
let inferred=0;
const python=await createPythonRuntime({workerFactory:()=>new Worker(new URL('./node-worker.cjs',import.meta.url),{workerData:{pyodide,bundle:here+'/assets/python.zip'}}),pyodideBase:'http://localhost/',packageUrl:'http://localhost/python.zip',onEvent:console.log,rpc:async p=>{
 const model=models[p.digest];if(!model)throw Error('Model missing');
 if(p.op==='modelDescribe')return ort.describe(model);
 if(p.op==='modelInfer'){const data=Uint8Array.from(Buffer.from(p.data,'base64'));const r=await ort.infer(model,p.shape,new Float32Array(data.buffer));inferred++;console.log('ACTUAL_INFER',model,p.shape,r.shape);return {shape:r.shape,data:Buffer.from(r.data.buffer,r.data.byteOffset,r.data.byteLength).toString('base64')}}
 throw Error('Unsupported test op '+p.op);
}});
const result=await python.compute({shape:[720,1280,3],dtype:'uint8',data:Buffer.alloc(720*1280*3,113).toString('base64'),confidence:.25});
console.log('ORIGINAL_DETECTOR_RESULT',JSON.stringify(result),'realInferenceCount',inferred);
python.dispose();await ort.dispose();
if(!inferred||!Array.isArray(result))process.exitCode=1;
