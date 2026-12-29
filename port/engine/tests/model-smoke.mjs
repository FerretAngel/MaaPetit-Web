import {createModelHost} from '../src/model-host.mjs';
import {Worker} from 'node:worker_threads';
import {readdir,readFile} from 'node:fs/promises';
import {resolve,relative} from 'node:path';
import {createHash} from 'node:crypto';
const resource=resolve(import.meta.dirname,'../../../resource/model');
const files=[];async function walk(d){for(const e of await readdir(d,{withFileTypes:true})){const p=resolve(d,e.name);if(e.isDirectory())await walk(p);else if(e.name.endsWith('.onnx'))files.push(p);}}await walk(resource);
const host=createModelHost({loadModel:p=>readFile(p),workerFactory:()=>new Worker(new URL('../src/ort-bridge/ort-worker.mjs',import.meta.url),{type:'module'}),timeoutMs:90000});
try {
 for(const path of files.sort()){
  const meta=await host.describe(path);const name=relative(resource,path);
  const shape=meta.inputDims.map((d,i)=>d>0?d: i===0?1:name==='ocr/rec.onnx'?(i===2?48:320): (i===2?192:320));
  const input=new Float32Array(shape.reduce((a,b)=>a*b,1));for(let i=0;i<input.length;i++)input[i]=(i%251)/250;
  const start=performance.now(),result=await host.infer(path,shape,input);let min=Infinity,max=-Infinity;for(const v of result.data){if(!Number.isFinite(v))throw Error(`${name} nonfinite`);min=Math.min(min,v);max=Math.max(max,v);}
  if(result.shape.reduce((a,b)=>a*b,1)!==result.data.length)throw Error(`${name} shape mismatch`);
  console.log(JSON.stringify({name,sha256:createHash('sha256').update(await readFile(path)).digest('hex'),input:shape,output:result.shape,finite:true,min,max,ms:Math.round(performance.now()-start)}));
 }
 // Preserve FastDeploy whole-batch preprocessing: each sample retains the exact
 // same padded width. Check whether split scheduling changes ONNX predictions.
 const path=resolve(resource,'ocr/rec.onnx'),shape=[2,3,48,320];const input=new Float32Array(shape.reduce((a,b)=>a*b,1));for(let i=0;i<input.length;i++)input[i]=((i*19)%251)/125-1;
 const batched=await host.infer(path,shape,input);const split=[];const n=input.length/2;for(let i=0;i<2;i++)split.push((await host.infer(path,[1,3,48,320],input.slice(i*n,(i+1)*n))).data);
 const joined=new Float32Array(split[0].length+split[1].length);joined.set(split[0]);joined.set(split[1],split[0].length);if(joined.length!==batched.data.length)throw Error('batch geometry mismatch');let delta=0,l1=0,neq=0;for(let i=0;i<joined.length;i++){const d=Math.abs(joined[i]-batched.data[i]);delta=Math.max(delta,d);l1+=d;if(d!==0)neq++;}console.log(JSON.stringify({name:'ocr/rec batch compare',shape:batched.shape,values:joined.length,maxAbsoluteDifference:delta,meanAbsoluteDifference:l1/joined.length,nonidentical:neq}));
}finally{await host.dispose();}
