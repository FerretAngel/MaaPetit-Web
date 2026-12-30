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
/**
 * Pyodide 会自行获取 WASM、标准库与依赖包。仅在当前专用线程启动时
 * 为本地依赖增加网络错误定位，保留包管理器的完整性参数和流式编译。
 * @param {object} data 当前发布的运行时和 Python 包地址。
 * @returns {Promise<void>} 依赖和任务代码就绪。
 */
async function loadPython(data) {
 const {assetError,fetchAsset}=await import('./assets.mjs');
 const script=new URL('pyodide.js',data.pyodideBase);
 try{importScripts(script.href);}
 catch{throw assetError(script,'Python 引擎脚本','请求或执行失败');}
 const fetcher=globalThis.fetch;
 let failed;
 try{
  globalThis.fetch=async (url,init)=>{
   if(!String(url).startsWith(data.pyodideBase))return fetcher.call(globalThis,url,init);
   try{return await fetchAsset(url,'Python 依赖',{fetcher,init,stream:true});}
   catch(error){failed??=error;throw error;}
  };
  py=await loadPyodide({indexURL:data.pyodideBase,stdout:text=>postMessage({type:'log',text}),stderr:text=>postMessage({type:'log',text})});
  await py.loadPackage(['numpy','opencv-python']);
  if(failed)throw failed;
 }catch(error){
  throw failed??error;
 }finally{globalThis.fetch=fetcher;}
 const archive=await fetchAsset(data.packageUrl,'Python 任务包');
 try{py.unpackArchive(archive.buffer,'zip',{extractDir:'/app'});}
 catch{throw assetError(data.packageUrl,'Python 任务包','无法解压');}
}

globalThis.onmessage=async({data})=>{
 try{
  if(data.type==='init'){
   await loadPython(data);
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
   postMessage({type:'ready',registry,resourceReads:true});
  }else if(data.type==='resource'){
   const path=data.payload;
   if(typeof path!=='string'||!path.startsWith('resource/')||path.includes('\\')||
      path.split('/').some(part=>!part||part==='.'||part==='..'))throw Error('Invalid packaged resource path');
   const file='/app/'+path;
   if(!py.FS.analyzePath(file).exists){
    postMessage({type:'result',id:data.id,result:null});
    return;
   }
   // readFile 返回独立副本，直接转让给宿主，不转让 Pyodide 的 WASM 内存。
   const result=py.FS.readFile(file);
   postMessage({type:'result',id:data.id,result},[result.buffer]);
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
