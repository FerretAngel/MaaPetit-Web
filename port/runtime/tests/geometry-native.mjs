import fs from 'node:fs';
import path from 'node:path';
import {Worker} from 'node:worker_threads';
import {deflateSync} from 'node:zlib';
import createModule from '../../engine/wasm/engine.js';
import {createEngine} from '../../engine/src/index.mjs';

// Synthetic uniform RGB PNG with known dimensions; no real remote target.
const makePng=(width,height)=>{
 const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32BE(n>>>0);return b;};
 const table=Uint32Array.from({length:256},(_,n)=>{for(let i=0;i<8;i++)n=n&1?0xedb88320^(n>>>1):n>>>1;return n;});
 const chunk=(name,body)=>{const type=Buffer.from(name),data=Buffer.concat([type,body]);let crc=0xffffffff;for(const x of data)crc=table[(crc^x)&255]^(crc>>>8);return Buffer.concat([u32(body.length),data,u32(crc^0xffffffff)]);};
 const ihdr=Buffer.concat([u32(width),u32(height),Buffer.from([8,2,0,0,0])]);const pixels=Buffer.alloc((3*width+1)*height,99);for(let y=0;y<height;y++)pixels[y*(3*width+1)]=0;
 return Uint8Array.from(Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ihdr),chunk('IDAT',deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))]));
};
const dimensions=bytes=>{const b=Buffer.from(bytes);return [b.readUInt32BE(16),b.readUInt32BE(20)];};
const sizes=[[704,396],[832,468],[1920,1080],[704,396]],frames=sizes.map(([w,h])=>makePng(w,h));
let stage=0,captures=0;
const edges=[],results=[];
const engine=await createEngine({createModule,locateFile:f=>path.resolve(import.meta.dirname,'../../engine/wasm',f),workerFactory:()=>new Worker(new URL('../../engine/src/ort-bridge/ort-worker.mjs',import.meta.url),{type:'module'}),connected:()=>true,connectionId:'synthetic-abrcodec',captureBroker:async()=>{captures++;await new Promise(r=>setTimeout(r,stage===1?45:5));return frames[stage];},actionBroker:async e=>{edges.push({...e,stage});return {ok:true};}});
engine.putFile('/resources/synthetic/pipeline/direct.json',new TextEncoder().encode(JSON.stringify({Start:{recognition:'DirectHit',action:'Custom',custom_action:'geometry',pre_delay:0,post_delay:0,timeout:30000}})));
engine.registerCustomAction('geometry',async e=>{
 for(stage=0;stage<sizes.length;stage++){
  const [width,height]=sizes[stage];
  const normal=dimensions(await e.context.capture());
  const rawResolution=await e.context.getResolution();
  if(!await e.context.setScreenshotUseRawSize(true))throw Error('Native raw option rejected');
  const raw=dimensions(await e.context.capture());
  if(!await e.context.setScreenshotUseRawSize(false))throw Error('Native normal option rejected');
  const restored=dimensions(await e.context.capture());
  const input=await e.context.input('Click',{x:640,y:360});
  const edge=edges.find(x=>x.stage===stage&&x.type==='TouchDown');
  const row={width,height,normal,rawResolution,raw,restored,edge,input};results.push(row);
  if(normal.join(',')!=='1280,720'||restored.join(',')!=='1280,720'||raw.join(',')!==sizes[stage].join(',')||rawResolution.width!==width||rawResolution.height!==height||!input.ok||edge?.x!==width/2||edge?.y!==height/2)throw Error('Original native scale mismatch '+JSON.stringify(row));
 }
 return true;
});
await engine.load('/resources/synthetic');
const result=await engine.runTask('Start');await engine.dispose();
console.log('ORIGINAL_NATIVE_GEOMETRY',JSON.stringify({result,results,captures}));
if(result.status!==3000||results.length!==sizes.length)process.exitCode=1;
