/** Compare transferred files with the original project and run a real detector. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {stageResources} from './assets.mjs';
import path from 'node:path';
import {Worker} from 'node:worker_threads';
import {createPythonRuntime} from './python.mjs';
import {createModelHost} from '../engine/src/model-host.mjs';
const here=import.meta.dirname,root=path.resolve(here,'../..'),pyodide=path.join(root,'.local/pyodide');
const {models,files}=JSON.parse(fs.readFileSync(here+'/assets/manifest.json'));
const ort=createModelHost({loadModel:p=>Uint8Array.from(fs.readFileSync(root+'/'+p)),workerFactory:()=>new Worker(new URL('../engine/src/ort-bridge/ort-worker.mjs',import.meta.url),{type:'module'})});
let inferred=0;
const python=await createPythonRuntime({workerFactory:()=>new Worker(new URL('./node-worker.cjs',import.meta.url),{workerData:{pyodide,bundle:here+'/assets/python.zip'}}),pyodideBase:'http://localhost/',packageUrl:'http://localhost/python.zip',onEvent:console.log,rpc:async p=>{
 const model=models[p.digest];if(!model)throw Error('Model missing');
 if(p.op==='modelDescribe')return ort.describe(model);
 if(p.op==='modelInfer'){const r=await ort.infer(model,p.shape,p.data);inferred++;console.log('ACTUAL_INFER',model,p.shape,r.shape);return {shape:r.shape,data:r.data}}
 throw Error('Unsupported test op '+p.op);
}});
try {
 const copied=new Set();
 await stageResources(files,python,{
  putFile(name,bytes){
   const source=name.replace(/^\/resources\/project\//,'resource/');
   assert.equal(Buffer.compare(fs.readFileSync(root+'/'+source),bytes),0,source);
   copied.add(source);
  }
 },path=>assert.fail('Unexpected network fallback for '+path));
 assert.deepEqual(copied,new Set(files.filter(p=>p.startsWith('resource/'))));
 assert.equal(await python.readResource('resource/unpublished-test-file'),null);
 await assert.rejects(python.readResource('resource/../interface.json'),/Invalid packaged resource/);
 console.log('Verified',copied.size,'packaged resources without an additional fetch');
 const result=await python.compute({shape:[720,1280,3],dtype:'uint8',data:new Uint8Array(720*1280*3).fill(113),confidence:.25});
console.log('ORIGINAL_DETECTOR_RESULT',JSON.stringify(result),'realInferenceCount',inferred);
 assert.ok(inferred && Array.isArray(result));
}finally{
 python.dispose();await ort.dispose();
}
