/* Classic dedicated Pyodide worker. Only platform RPC; original Python unchanged. */
let py, dispatch;
const decoder=new TextDecoder();
function decode(shared,status){
 const length=Atomics.load(status,1);
 if(length<0||length>shared.byteLength-8)throw Error('Invalid RPC length');
 return decoder.decode(Uint8Array.from(new Uint8Array(shared,8,length)));
}
function invoke(id,payload){
 try{postMessage({type:'result',id,result:JSON.parse(dispatch(JSON.stringify(payload)))});}
 catch(error){postMessage({type:'error',id,error:String(error)});}
}
const mailboxPool=[];
let rpcDepth=0;
const largeResponse=new Set(['capture','recognition','recognitionDirect','runTask','runAction','actionDirect','modelInfer','computePoll']);
function rpc(json){
 const payload=JSON.parse(json),depth=rpcDepth++;
 // Reuse per-depth mailboxes. Nested Maa callbacks get a separate buffer;
 // normal small connection/stop checks do not allocate image-sized memory.
 const size=(largeResponse.has(payload.op)?48:4)*1024*1024+8;
 const slot=mailboxPool[depth]??={};
 const key=size>4*1024*1024+8?'large':'small';
 const shared=slot[key]??=new SharedArrayBuffer(size),status=new Int32Array(shared,0,2);
 Atomics.store(status,0,0);Atomics.store(status,1,0);
 try{
  postMessage({type:'rpc',payload,shared});
  for(;;){
   Atomics.wait(status,0,0);
   const state=Atomics.load(status,0),result=decode(shared,status);
   if(state===3){
    const request=JSON.parse(result);Atomics.store(status,0,0);
    invoke(request.id,request.payload);
    continue;
   }
   if(state===1)return result;
   throw Error(result);
  }
 }finally{rpcDepth--;}
}
globalThis.onmessage=async({data})=>{
 try{
  if(data.type==='init'){
   importScripts(new URL('pyodide.js',data.pyodideBase).href);
   py=await loadPyodide({indexURL:data.pyodideBase,stdout:text=>postMessage({type:'log',text}),stderr:text=>postMessage({type:'log',text})});
   await py.loadPackage(['numpy','opencv-python']);
   const response=await fetch(data.packageUrl);
   if(!response.ok)throw Error('Original Python package fetch failed '+response.status);
   py.unpackArchive(await response.arrayBuffer(),'zip',{extractDir:'/app'});
   py.FS.mkdirTree('/workspace');
   for(const [path,body]of Object.entries(data.files??{})){
    if(!path||path.startsWith('/')||path.split('/').some(x=>!x||x==='.'||x==='..'))throw Error('Invalid workspace path');
    const target='/workspace/'+path;py.FS.mkdirTree(target.slice(0,target.lastIndexOf('/')));py.FS.writeFile(target,body);
   }
   py.runPython("import sys,os; sys.path[:0]=['/app/adapter','/app/src']; os.chdir('/app'); import runtime_adapter");
   py.globals.set('host_rpc',rpc);
   const registry=JSON.parse(py.runPython('runtime_adapter.install(host_rpc)'));
   dispatch=py.runPython('runtime_adapter.dispatch');
   postMessage({type:'ready',registry});
  }else if(data.type==='dispatch')invoke(data.id,data.payload);
  else if(data.type==='compute'){
   let fn=py.runPython('from runtime_platform import compute_detection; compute_detection');
   try{postMessage({type:'result',id:data.id,result:JSON.parse(fn(JSON.stringify(data.payload)))});}finally{fn.destroy();}
  }else if(data.type==='snapshot'){
   const files={};
   function list(dir,prefix=''){
    for(const name of py.FS.readdir(dir)){
     if(name==='.'||name==='..')continue;
     const target=dir+'/'+name,key=prefix+name;
     if(py.FS.isDir(py.FS.stat(target).mode))list(target,key+'/');
     else files[key]=py.FS.readFile(target);
    }
   }
   list('/workspace');
   postMessage({type:'result',id:data.id,result:files});
  }
 }catch(error){postMessage({type:'error',id:data.id,error:String(error)});}
};
