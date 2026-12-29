/** Test-only synthetic transport: no network or real device. Executes the
 * normal BrowserRuntimeHost and original pipeline, records local edges. */
import {createBrowserRuntimeHost} from '../index.mjs';

export async function fixtureTransport(url){
 const bitmap=await createImageBitmap(await (await fetch(url)).blob());
 const canvas=new OffscreenCanvas(bitmap.width,bitmap.height);
 const ctx=canvas.getContext('2d');ctx.drawImage(bitmap,0,0);
 const {data,width,height}=ctx.getImageData(0,0,bitmap.width,bitmap.height);bitmap.close();
 const events=[],heldKeys=new Set(),heldButtons=new Set();let connected=true,sequence=0;
 const ok={ok:true};
 const record=(type,args)=>{events.push({type,args,at:performance.now()});return connected?ok:{ok:false,reason:'synthetic transport disconnected'};};
 const transport={
  capture:async({signal}={})=>{
   if(!connected||signal?.aborted)throw Error('synthetic transport unavailable');
   events.push({type:'capture',at:performance.now()});return {rgba:new Uint8ClampedArray(data),width,height,sequence:++sequence,timestamp:performance.now()};
  },
  getState:()=>({connected,displayId:1,width,height,relativePointer:true,frameReady:connected}),
  subscribe:()=>()=>{},
  getAudioTrack:()=>null,
  waitForRelativeSupport:async()=>connected?ok:{ok:false,reason:'offline disconnected'},
  click:(...a)=>record('click',a),
  touchDown:(x,y,c=0)=>{heldButtons.add(c);return record('touchDown',[x,y,c]);},
  touchMove:(...a)=>record('touchMove',a),
  touchUp:(x,y,c=0)=>{heldButtons.delete(c);return record('touchUp',[x,y,c]);},
  swipe:async(...a)=>record('swipe',a.slice(0,6)),
  keyDown:k=>{heldKeys.add(k);return record('keyDown',[k]);},
  keyUp:k=>{heldKeys.delete(k);return record('keyUp',[k]);},
  scroll:(...a)=>record('scroll',a),
  relativeMove:(...a)=>record('relativeMove',a),
  relativeButton:(b,down)=>{down?heldButtons.add(b):heldButtons.delete(b);return record('relativeButton',[b,down]);},
  inputText:(...a)=>record('inputText',a),
  releaseAll:()=>{heldKeys.clear();heldButtons.clear();return record('releaseAll',[]);},
  disconnect:()=>{connected=false;},
 };
 return {transport,events,heldKeys,heldButtons};
}
export function fixtureWorkspace(initial={}){
 const files={...initial};const commits=[];let active=false;
 return {files,commits,storage:{async begin(){
  if(active)throw Error('Fixture workspace already held');active=true;
  return {files:{...files},async commit(changed,deleted){Object.assign(files,changed);for(const k of deleted)delete files[k];commits.push({changed:Object.keys(changed),deleted});},async close(){active=false;}};
 }}};
}
export async function originalFixtureRun({url,entry,overrides={},assets={},storage,signal}){
 const fixture=await fixtureTransport(url),memory=storage?null:fixtureWorkspace();
 const engineEvents=[];
 const host=await createBrowserRuntimeHost({remote:fixture.transport,storage:storage??memory.storage,assets,onEvent:e=>engineEvents.push(e)});
 try{
  const result=await host.runTask(entry,overrides,{signal});
  return {result,operations:fixture.events,engineEvents,state:host.getState(),files:memory?.files,commits:memory?.commits,heldKeys:[...fixture.heldKeys],heldButtons:[...fixture.heldButtons]};
 }finally{await host.dispose();}
}

/** Multiple original tasks on one actual products host, one workspace and one
 * engine resource lifecycle. Aborted task gets a new signal only. */
export async function originalFixtureSequence({url,tasks,assets={},storage}){
 const fixture=await fixtureTransport(url),memory=storage?null:fixtureWorkspace();
 const engineEvents=[],outcomes=[];
 const host=await createBrowserRuntimeHost({remote:fixture.transport,storage:storage??memory.storage,assets,onEvent:e=>engineEvents.push(e)});
 try{
  const prepared=await host.prepareResources();
  for(const task of tasks){
   const controller=new AbortController();
   let timer;
   if(Number.isFinite(task.abortAfterMs))timer=setTimeout(()=>controller.abort(),task.abortAfterMs);
   try{outcomes.push(await host.runTask(task.entry,task.overrides??{},{signal:controller.signal}));}
   finally{clearTimeout(timer);}
  }
  return {prepared,outcomes,operations:fixture.events,engineEvents,state:host.getState(),files:memory?.files,commits:memory?.commits,heldKeys:[...fixture.heldKeys],heldButtons:[...fixture.heldButtons]};
 }finally{await host.dispose();}
}
