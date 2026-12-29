import fs from 'node:fs';
import path from 'node:path';
import {Worker} from 'node:worker_threads';
import createModule from '../../engine/wasm/engine.js';
import {createEngine} from '../../engine/src/index.mjs';
const fixture=Uint8Array.from(fs.readFileSync(path.resolve(import.meta.dirname,'../../../tests/fixtures/glenn_sell/glenn_sell_1_blackband_3star.png')));
const e=await createEngine({createModule,locateFile:f=>path.resolve(import.meta.dirname,'../../engine/wasm',f),workerFactory:()=>new Worker(new URL('../../engine/src/ort-bridge/ort-worker.mjs',import.meta.url),{type:'module'}),connected:()=>true,connectionId:'offline',captureBroker:async()=>{if(rejectCapture)throw Error('模拟视频流中断');return fixture;},actionBroker:async()=>({ok:true})});
let calls=0,rejectCapture=false,observed;
e.putFile('/resources/synthetic/pipeline/task.json',new TextEncoder().encode(JSON.stringify({Normal:{recognition:'DirectHit',action:'Custom',custom_action:'test',pre_delay:0,post_delay:0},Stop:{recognition:'DirectHit',action:'Custom',custom_action:'stop',pre_delay:0,post_delay:0}})));
e.registerCustomAction('test',async ({context})=>{
 calls++;
 if(calls!==1)return true;
 await context.capture();
 rejectCapture=true;
 try{await context.capture()}catch(error){observed=error.message}
 finally{rejectCapture=false}
 if(observed!=='Error: 模拟视频流中断')throw Error('Missing capture diagnosis: '+observed);
 return (await context.capture()).length>0;
});
e.registerCustomAction('stop',async ()=>{await new Promise(r=>setTimeout(r,1000));return true;});
await e.load('/resources/synthetic');
const a=await e.runTask('Normal');
const controller=new AbortController();setTimeout(()=>controller.abort(),100);
const b=await e.runTask('Stop',{}, {signal:controller.signal});
const c=await e.runTask('Normal');
const d=await e.runTask('Normal');
await e.dispose();
console.log('ACTUAL_REPEATED_TASKER',JSON.stringify({a,b,c,d,calls,remainingPthreads:e.module.PThread?.unusedWorkers?.length,remainingRunning:e.module.PThread?.runningWorkers?.length}));
if([a,c,d].some(x=>x.status!==3000)||b.state!=='cancelled'||calls!==3||e.module.PThread?.unusedWorkers?.length!==0||(e.module.PThread?.runningWorkers?.length??0)!==0)process.exitCode=1;

console.log('Capture failure evidence',observed);if(observed!=='Error: 模拟视频流中断')process.exitCode=1;
