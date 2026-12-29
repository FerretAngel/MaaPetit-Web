const {loadPyodide}=require('../../.local/pyodide/pyodide.js');
const fs=require('node:fs');
(async()=>{
 const py=await loadPyodide({indexURL:require('node:path').resolve(__dirname,'../../.local/pyodide')+'/'});
 await py.loadPackage(['numpy','opencv-python']);
 py.unpackArchive(Uint8Array.from(fs.readFileSync('port/runtime/assets/python.zip')),'zip',{extractDir:'/app'});
 py.runPython("import sys, os; sys.path[:0]=['/app/adapter','/app/src']; os.chdir('/app'); import runtime_adapter");
 py.globals.set('host_rpc',()=>{throw Error('No RPC permitted for import test');});
 console.log(py.runPython('runtime_adapter.install(host_rpc)'));
})().catch(e=>{console.error(e);process.exitCode=1;});
