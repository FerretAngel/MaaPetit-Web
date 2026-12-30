/** Offline checks for shared tensor mailboxes and the raw controller image ABI. */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {Worker} from 'node:worker_threads';
import createModule from '../engine/wasm/engine.js';
import {createEngine} from '../engine/src/index.mjs';
import {writeMailbox} from './python.mjs';

// Exercise the classic worker with an immediate host. A nested recognition
// has to read its own image without overwriting the calling context's result.
let outer,inner;
const image={width:2,height:1,data:Uint8Array.of(1,2,3,4,5,6)};
const received=new Uint8Array(6);
const input=new Float32Array([9,1,2,3,9]);
const output=new Float32Array(2);
const borrow=data=>({getBuffer:()=>({data:new Uint8Array(data.buffer,data.byteOffset,data.byteLength),release(){}})});
const worker=runInNewContext(readFileSync(new URL('./worker.js',import.meta.url),'utf8')+
 '\n;({rpc,copyBinary,setDispatch(fn){dispatch=fn;}})',{
 TextDecoder,Uint8Array,Float32Array,
 postMessage(msg){
  if(msg.type==='result'){
   assert.equal(msg.id,'nested');
   writeMailbox(outer,1,{hit:true});return;
  }
  if(msg.payload.op==='recognition'){
   outer=msg.shared;
   writeMailbox(outer,3,{id:'nested',payload:{image}});
  }else if(msg.payload.op==='modelInfer'){
   inner=msg.shared;
   assert.notEqual(inner,outer);
   assert.deepEqual([...msg.payload.data],[1,2,3]);
   writeMailbox(inner,1,{shape:[2],data:input.subarray(2,4)});
  }else throw Error('Unexpected test operation');
 }
});
worker.setDispatch(json=>{
 assert.deepEqual(JSON.parse(json),{width:2,height:1});
 worker.copyBinary(borrow(received));
 assert.deepEqual(received,image.data);
 const metadata=worker.rpc('{"op":"modelInfer"}',borrow(input.subarray(1,4)));
 assert.deepEqual(JSON.parse(metadata),{shape:[2]});
 worker.copyBinary(borrow(output));
 assert.deepEqual([...output],[2,3]);
 return 'true';
});
assert.equal(worker.rpc('{"op":"recognition"}'),'{"hit":true}');
assert.throws(()=>writeMailbox(new SharedArrayBuffer(20),1,{data:image.data}),/exceeds/);

// Asymmetric RGBA pixels expose RGB/BGR swaps. Preserve both images across
// successive captures and verify the recognition callback receives its crop.
let captures=0,recognized=false;
const engine=await createEngine({
 createModule,binaryFrames:true,connected:()=>true,connectionId:'synthetic',
 locateFile:name=>new URL('../engine/wasm/'+name,import.meta.url).pathname,
 workerFactory:()=>new Worker(new URL('../engine/src/ort-bridge/ort-worker.mjs',import.meta.url),{type:'module'}),
 captureBroker:async()=>{
  const rgba=new Uint8ClampedArray(1280*720*4);
  rgba.set([13,47,++captures,255]);
  return {width:1280,height:720,rgba};
 },
 actionBroker:async()=>({ok:true}),
});
try{
 engine.putFile('/resources/binary/pipeline/check.json',new TextEncoder().encode(JSON.stringify({
  Start:{recognition:'DirectHit',action:'Custom',custom_action:'test',pre_delay:0,post_delay:0},
  Inspect:{recognition:'Custom',custom_recognition:'inspect',action:'DoNothing'}
 })));
 engine.registerCustomRecognition('inspect',async event=>{
  assert.deepEqual(event.image,image);
  recognized=true;
  return {box:[0,0,1,1]};
 });
 engine.registerCustomAction('test',async({context})=>{
  const first=await context.capture();
  const previous=captures;
  const second=await context.capture();
  assert.deepEqual([first.width,first.height],[1280,720]);
  assert.deepEqual([...first.data.slice(0,3)],[previous,47,13]);
  assert.deepEqual([...second.data.slice(0,3)],[previous+1,47,13]);
  await assert.rejects(context.runRecognition('Inspect',{},{...image,width:3}),/Invalid BGR/);
  return (await context.runRecognition('Inspect',{},image)).hit;
 });
 await engine.load('/resources/binary');
 const task=await engine.runTask('Start');
 assert.equal(task.status,3000);
 assert.equal(recognized,true);
}finally{await engine.dispose();}
console.log('Verified binary callback nesting, bounded tensor views and raw BGR capture.');
