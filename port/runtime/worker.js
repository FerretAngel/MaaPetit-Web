/** Classic dedicated Pyodide worker. JSON carries metadata only. */
let py,dispatch,incoming;
const decoder=new TextDecoder();
const mailboxPool=[];
let rpcDepth=0,allocated=0;
const largeResponse=new Set(['capture','recognition','recognitionDirect','runTask','runAction','actionDirect','modelInfer','computePoll','computeSubmit']);

/**
 * Copy incoming bytes directly into a Python-owned NumPy array. Python may
 * retain previous images and model outputs after this mailbox is reused.
 * @param {object} target Pyodide buffer proxy of the contiguous destination.
 * @returns {void}
 */
function copyBinary(target){
 const source=incoming;
 incoming=undefined;
 const view=target.getBuffer('u8');
 try{
  if(!source||source.byteLength!==view.data.byteLength)throw RangeError('Invalid binary RPC response size');
  view.data.set(source);
 }finally{view.release();}
}

/** Dispatch an original callback with its optional image outside JSON. */
function invoke(id,payload,image){
 try{
  incoming=image;
  postMessage({type:'result',id,result:JSON.parse(dispatch(JSON.stringify(payload)))});
 }catch(error){postMessage({type:'error',id,error:String(error)});}
 finally{incoming=undefined;}
}

/**
 * Use one bounded shared mailbox per active depth, reusing the same storage
 * for request and response. Python waits, the UI and ORT workers never block.
 * @param {string} json Operation metadata serialized by the Python adapter.
 * @param {object} [binary] A contiguous Python buffer borrowed during upload.
 * @returns {string} Response metadata for the Python caller.
 */
function rpc(json,binary){
 const payload=JSON.parse(json);
 const depth=rpcDepth;
 if(depth>=16)throw RangeError('RPC nesting limit exceeded');
 const size=(largeResponse.has(payload.op)?48:4)*1024*1024+16;
 let shared=mailboxPool[depth];
 if(!shared||shared.byteLength<size){
  const next=allocated+size-(shared?.byteLength??0);
  if(next>160*1024*1024+16*16)throw RangeError('RPC mailbox memory limit exceeded');
  shared=mailboxPool[depth]=new SharedArrayBuffer(size);
  allocated=next;
 }
 const status=new Int32Array(shared,0,4);
 status.fill(0);
 if(binary){
  const view=binary.getBuffer('u8');
  try{
   const n=view.data.byteLength;
   if(n>size-16)throw RangeError('RPC request exceeds allocated mailbox');
   if(payload.op==='modelInfer'&&n%4!==0)throw RangeError('Unaligned tensor input');
   const data=new Uint8Array(shared,16,n);
   data.set(view.data);
   payload.data=payload.op==='modelInfer'?new Float32Array(shared,16,n/4):data;
  }finally{view.release();}
 }
 rpcDepth++;
 try{
  postMessage({type:'rpc',payload,shared});
  for(;;){
   Atomics.wait(status,0,0);
   const state=Atomics.load(status,0),length=Atomics.load(status,1),n=Atomics.load(status,2);
   if(length<0||n<0||length+n>size-16)throw Error('Invalid RPC length');
   // Chrome TextDecoder accepts ordinary views only. Copy the small JSON header.
   const result=decoder.decode(new Uint8Array(shared,16,length).slice());
   const bytes=n?new Uint8Array(shared,16+length,n):undefined;
   if(state===3){
    const request=JSON.parse(result);
    Atomics.store(status,0,0);
    invoke(request.id,request.payload,bytes);
    continue;
   }
   if(state===1){incoming=bytes;return result;}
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
   py.globals.set('host_copy',copyBinary);
   const registry=JSON.parse(py.runPython('runtime_adapter.install(host_rpc,host_copy)'));
   dispatch=py.runPython('runtime_adapter.dispatch');
   postMessage({type:'ready',registry});
  }else if(data.type==='dispatch'){
   const {image,...payload}=data.payload;
   invoke(data.id,image?{...payload,width:image.width,height:image.height}:payload,image?.data);
  }
  else if(data.type==='compute'){
   let fn=py.runPython('from runtime_platform import compute_detection; compute_detection');
   const {data:bytes,...metadata}=data.payload;
   incoming=bytes;
   try{postMessage({type:'result',id:data.id,result:JSON.parse(fn(JSON.stringify(metadata)))});}finally{incoming=undefined;fn.destroy();}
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
