import fs from 'node:fs';
import path from 'node:path';
import {Worker} from 'node:worker_threads';
import {createEngine} from '../engine/src/index.mjs';
import createModule from '../engine/wasm/engine.js';
import {createPythonRuntime} from './python.mjs';
const here=import.meta.dirname, root=path.resolve(here,'../..'),pyodide=path.join(root,'.local/pyodide');
const frame=Uint8Array.from(fs.readFileSync(root+'/tests/fixtures/glenn_sell/glenn_sell_1_blackband_3star.png'));
const events=[],callbacks=new Map();let captures=0;
const engine=await createEngine({createModule,locateFile:f=>path.resolve(here,'../engine/wasm',f),workerFactory:()=>new Worker(new URL('../engine/src/ort-bridge/ort-worker.mjs',import.meta.url),{type:'module'}),connected:()=>true,connectionId:'offline',onEvent:e=>{events.push(e);if(e.kind==='callbackError'||e.kind==='ioError')console.log(JSON.stringify(e));},captureBroker:async()=>{captures++;return frame;},actionBroker:async e=>({ok:e.type==='ReleaseAll'})});
const py=await createPythonRuntime({workerFactory:()=>new Worker(new URL('./node-worker.cjs',import.meta.url),{workerData:{pyodide,bundle:here+'/assets/python.zip'}}),pyodideBase:'http://localhost/',packageUrl:'http://localhost/python.zip',onEvent:console.log,rpc:async p=>{
 if(p.op==='checkpoint')return true;
 if(p.op==='connected')return true;if(p.op==='stopping')return false;
 const c=callbacks.get(p.callbackId);if(!c)throw Error('Missing context '+p.op);
 if(p.op==='capture')return Buffer.from(await c.capture()).toString('base64');
 if(p.op==='nodeData')return c.getNodeData(p.entry);
 if(p.op==='runTask')return c.runTask(p.entry,p.override);
 if(p.op==='recognition')return c.runRecognition(p.entry,p.override,p.image?Uint8Array.from(Buffer.from(p.image,'base64')):undefined);
 if(p.op==='input')return false;
 throw Error('Unexpected test RPC '+p.op);
}});
console.log('ORIGINAL_REGISTRY',py.registry.actions.length,py.registry.recognitions.length);
const json=JSON.parse(fs.readFileSync(here+'/assets/manifest.json'));
for(const f of json.files.filter(f=>f.startsWith('resource/')))engine.putFile('/resources/project/'+f.slice(9),Uint8Array.from(fs.readFileSync(root+'/'+f)));
function handler(e){const {context,image,...rest}=e;callbacks.set(e.id,context);return py.invoke({...rest,...(image?{image:Buffer.from(image).toString('base64')}:{})}).finally(()=>callbacks.delete(e.id));}
for(const n of py.registry.actions)engine.registerCustomAction(n,handler);
for(const n of py.registry.recognitions)engine.registerCustomRecognition(n,handler);
await engine.load('/resources/project');
const result=await engine.runTask('MaaPetit_InspectUI',{MaaPetit_InspectUI:{custom_action_param:{save_snapshot:true}}});
console.log('ACTUAL_ORIGINAL_RESULT',result,'captures',captures);
const files=await py.snapshot();for(const [name,data] of Object.entries(files)){if(name.startsWith('debug/calibration/')&&name.endsWith('.json'))console.log('ACTUAL_ORIGINAL_INSPECTION',Buffer.from(data).toString());}
console.log('ENGINE_EVENTS',events.filter(e=>e.kind==='callback'||e.kind==='callbackError').map(e=>({kind:e.kind,node:e.nodeName,name:e.customActionName,error:e.error})));
py.dispose();await engine.dispose();
if(result.status!==3000)process.exitCode=1;
