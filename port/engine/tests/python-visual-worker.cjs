// Offline test-only runner: same production bundle, platform facade and Pyodide,
// exposing original pure inference methods (no task execution or remote I/O).
const {parentPort,workerData}=require('node:worker_threads');
const {readFileSync}=require('node:fs');
// Run the classic worker's exact shared mailbox code in this isolated test worker.
global.postMessage=message=>parentPort.postMessage(message);
const workerPath=require('node:path').join(__dirname,'../../runtime/worker.js');
const {rpc,copyBinary}=require('node:vm').runInThisContext(
 readFileSync(workerPath,'utf8')+'\n;({rpc,copyBinary})', {filename:workerPath}
);
(async()=>{
 const py=await require(workerData.pyodide+'/pyodide.js').loadPyodide({indexURL:workerData.pyodide+'/',stdout:text=>parentPort.postMessage({type:'log',text}),stderr:text=>parentPort.postMessage({type:'log',text})});
 await py.loadPackage(['numpy','opencv-python']);
 py.unpackArchive(Uint8Array.from(readFileSync(workerData.bundle)),'zip',{extractDir:'/app'});
 py.FS.mkdirTree('/workspace');
 py.FS.writeFile('/fixture.png',Uint8Array.from(readFileSync(workerData.fixture)));
 py.globals.set('host_rpc',rpc);
 py.globals.set('host_copy',copyBinary);
 py.runPython("import sys,os; sys.path[:0]=['/app/adapter','/app/src']; os.chdir('/app'); import runtime_adapter; runtime_adapter.install(host_rpc,host_copy)");
 await py.runPythonAsync(readFileSync(workerData.script,'utf8'));
 parentPort.postMessage({type:'done'});
})().catch(e=>parentPort.postMessage({type:'error',error:String(e)}));
