import fs from 'node:fs';
import path from 'node:path';
import {Worker} from 'node:worker_threads';
import createModule from '../wasm/engine.js';
import {createEngine} from '../src/index.mjs';
const here=import.meta.dirname,project=path.resolve(here,'../../..');
const fixture=path.join(project,'tests/fixtures/glenn_sell/glenn_sell_1_blackband_3star.png');
const frame=Uint8Array.from(fs.readFileSync(fixture));let captures=0,requests=[];
const engine=await createEngine({createModule,locateFile:name=>path.resolve(here,'../wasm',name),workerFactory:()=>new Worker(new URL('../src/ort-bridge/ort-worker.mjs',import.meta.url),{type:'module'}),connected:()=>true,connectionId:'offline-fixture',captureBroker:async()=>{captures++;return frame;},actionBroker:async e=>{requests.push(e.type);return {ok:e.type==='ReleaseAll'};},onEvent:e=>{if(e.kind==='inference'||e.kind==='callbackError'||e.kind==='ioError')console.log(JSON.stringify(e));}});
const root='/resources/test';
for(const file of ['det.onnx','rec.onnx','keys.txt'])engine.putFile(root+'/model/ocr/'+file,fs.readFileSync(path.join(project,'resource/model/ocr',file)));
engine.putFile(root+'/pipeline/test.json',new TextEncoder().encode(JSON.stringify({Start:{recognition:'DirectHit',action:'Custom',custom_action:'test.callback',pre_delay:0,post_delay:0,timeout:120000}})));
await engine.load(root);
let all,only;
engine.registerCustomAction('test.callback',async e=>{
 all=await e.context.runRecognitionDirect('OCR',{roi:[0,0,1280,720]});
 console.log('OCR_FULL',JSON.stringify(all));
 const parsed=JSON.parse(all.raw_detail),box=parsed.all?.find(x=>x.text)?.box;
 if(box){only=await e.context.runRecognitionDirect('OCR',{roi:box,only_rec:true});console.log('OCR_LINE',JSON.stringify(only));}
 const texts=parsed.all.map(x=>x.text);
 const expected=['格连商店','水生生物·海鱼','黑带软棘鱼','40.00cm'];
 const line=only?.raw_detail?JSON.parse(only.raw_detail).best:null;
 if(!expected.every(t=>texts.includes(t))||line?.text!==parsed.best.text||JSON.stringify(line.box)!==JSON.stringify(parsed.best.box))throw Error('Original screenshot expected OCR mismatch');
 return all.ok&&all.hit&&only?.ok&&only.hit;
});
const result=await engine.runTask('Start');
await engine.dispose();
console.log('TEST_OCR',JSON.stringify({result,captures,requests,fixture:path.relative(project,fixture),all,only}));
process.exitCode=result.status===3000&&captures>=2&&requests.every(x=>x==='ReleaseAll')?0:1;
