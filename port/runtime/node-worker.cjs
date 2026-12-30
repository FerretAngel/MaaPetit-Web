// Node-only harness for the exact browser worker, no code fork.
const {parentPort,workerData}=require('node:worker_threads');
const {readFileSync}=require('node:fs');
global.postMessage=(message,transfer)=>parentPort.postMessage(message,transfer);
global.importScripts=()=>{global.loadPyodide=opts=>require(workerData.pyodide+'/pyodide.js').loadPyodide({...opts,indexURL:workerData.pyodide+'/'});};
const realFetch=global.fetch;
global.fetch=async url=>String(url).endsWith('/python.zip')?{ok:true,arrayBuffer:async()=>Uint8Array.from(readFileSync(workerData.bundle)).buffer}:realFetch(url);
require('./worker.js');
parentPort.on('message',data=>{
 if(data.type==='init')data.pyodideBase='file://'+workerData.pyodide+'/';
 global.onmessage({data});
});
