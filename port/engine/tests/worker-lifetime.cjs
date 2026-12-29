const threads=require('node:worker_threads'),OldWorker=threads.Worker,workers=new Map();
class TrackedWorker extends OldWorker {
 constructor(...args){super(...args);workers.set(this.threadId,{label:String(args[0]).slice(-90),active:true});const record=workers.get(this.threadId);this.on('exit',()=>record.active=false);this.unref();}
}
threads.Worker=TrackedWorker;
const path=require('node:path'),root=process.env.MAA_THIN_ENGINE||path.resolve(__dirname,'..');
(async()=>{
 const createModule=require(root+'/wasm/engine.js');
 const {createEngine}=await import(root+'/src/index.mjs');
 function count(){return [...workers.values()].reduce((acc,r)=>(acc[r.active?'active':'exited']++,acc),{active:0,exited:0});}
 for(let i=1;i<=3;++i){
  const engine=await createEngine({createModule,locateFile:n=>path.join(root,'wasm',n),workerFactory:()=>new TrackedWorker(new URL('file://'+root+'/src/ort-bridge/ort-worker.mjs'),{type:'module'}),connected:()=>true,connectionId:'offline-lifetime-test',captureBroker:async()=>{throw Error('no capture')},actionBroker:async()=>({ok:false})});
  console.log('CREATE',i,count());await engine.dispose();await new Promise(r=>setTimeout(r,250));console.log('DISPOSE',i,count());if(count().active!==0)throw Error('Emscripten instance workers not disposed');
 }
 console.log('WORKERS',JSON.stringify([...workers.values()]));
})().catch(err=>{console.error(err);process.exitCode=1;});
