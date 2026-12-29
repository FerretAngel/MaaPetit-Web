// Offline test-only runner: same production bundle, platform facade and Pyodide,
// exposing original pure inference methods (no task execution or remote I/O).
const {parentPort,workerData}=require('node:worker_threads');
const {readFileSync}=require('node:fs');
function rpc(json) {
 const shared=new SharedArrayBuffer(48*1024*1024+8),status=new Int32Array(shared,0,2);
 parentPort.postMessage({type:'rpc',payload:JSON.parse(json),shared});
 while(Atomics.load(status,0)===0)if(Atomics.wait(status,0,0,120000)==='timed-out')throw Error('Test host RPC timeout');
 const value=new TextDecoder().decode(new Uint8Array(shared,8,Atomics.load(status,1)));
 if(Atomics.load(status,0)!==1)throw Error(value);return value;
}
(async()=>{
 const py=await require(workerData.pyodide+'/pyodide.js').loadPyodide({indexURL:workerData.pyodide+'/',stdout:text=>parentPort.postMessage({type:'log',text}),stderr:text=>parentPort.postMessage({type:'log',text})});
 await py.loadPackage(['numpy','opencv-python']);
 py.unpackArchive(Uint8Array.from(readFileSync(workerData.bundle)),'zip',{extractDir:'/app'});
 py.FS.mkdirTree('/workspace');
 py.FS.writeFile('/fixture.png',Uint8Array.from(readFileSync(workerData.fixture)));
 py.globals.set('host_rpc',rpc);
 py.runPython("import sys,os; sys.path[:0]=['/app/adapter','/app/src']; os.chdir('/app'); import runtime_adapter; runtime_adapter.install(host_rpc)");
 await py.runPythonAsync(readFileSync(workerData.script,'utf8'));
 parentPort.postMessage({type:'done'});
})().catch(e=>parentPort.postMessage({type:'error',error:String(e)}));
