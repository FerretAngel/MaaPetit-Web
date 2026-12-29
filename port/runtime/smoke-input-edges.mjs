import fs from 'node:fs';
import path from 'node:path';
import {Worker} from 'node:worker_threads';
import createModule from '../engine/wasm/engine.js';
import {createEngine} from '../engine/src/index.mjs';
const here=import.meta.dirname, root=path.resolve(here,'../..');
// Public repository image is used solely as an encoded image substrate.
// No actual remote connection, desktop, input emission or game.
const frame=Uint8Array.from(fs.readFileSync(root+'/tests/fixtures/glenn_sell/glenn_sell_1_blackband_3star.png'));
const edges=[];
const engine=await createEngine({createModule,locateFile:f=>path.resolve(here,'../engine/wasm',f),workerFactory:()=>new Worker(new URL('../engine/src/ort-bridge/ort-worker.mjs',import.meta.url),{type:'module'}),connected:()=>true,connectionId:'offline-io-test',captureBroker:async()=>frame,actionBroker:async e=>{edges.push({...e,at:performance.now()});return {ok:true};}});
engine.putFile('/resources/test/pipeline/test.json',new TextEncoder().encode(JSON.stringify({
 Start:{recognition:'DirectHit',action:'Click',target:[100,100,1,1],pre_delay:0,post_delay:0,next:['Long']},
 Long:{recognition:'DirectHit',action:'LongPress',target:[120,170,1,1],duration:200,pre_delay:0,post_delay:0,next:['Key']},
 Key:{recognition:'DirectHit',action:'ClickKey',key:65,pre_delay:0,post_delay:0},
})));
await engine.load('/resources/test');
const result=await engine.runTask('Start');await engine.dispose();
const actual=edges.filter(e=>['TouchDown','TouchUp','KeyDown','KeyUp'].includes(e.type));
console.log('ACTUAL_NATIVE_EDGE_SEQUENCE',JSON.stringify({result,actual,intervals:[actual[1]?.at-actual[0]?.at,actual[3]?.at-actual[2]?.at,actual[5]?.at-actual[4]?.at]}));
if(result.status!==3000||actual.map(e=>e.type).join(',')!=='TouchDown,TouchUp,TouchDown,TouchUp,KeyDown,KeyUp'||actual[1].at-actual[0].at<45||actual[3].at-actual[2].at<190||actual[5].at-actual[4].at<45)process.exitCode=1;
