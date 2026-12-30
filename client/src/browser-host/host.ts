/** In-process implementation of the existing host HTTP/event contract.
 * Task entries and pipeline overrides are supplied by the original UI compiler.
 * No task-name tables, synthetic recognition, or additional business decisions.
 */
import i18n from '@/i18n';
import { browserInference, updateInferenceBackend } from './inference';
import { transformQQ } from './connectionCredentials';
import { notifyRun } from './qqNotification';
import { createWorkspace, type Workspace } from './workspace';
import { emitHostEvent } from './events';
import { isBrowserHost, isPages, projectRoot, runtimeRoot } from './mode';
import { requestAccountData } from './accountData';
import { defaultConfig, isValidMxuConfig, type MxuConfig } from '@/types/config';
import { remoteController } from '../../../web-adapters/remote-io';
import { sanitizeCredentialBackup } from '@/services/configService';
import type { ActiveRun } from '@/services/maaService';

let storedWorkspace:Workspace|undefined;
function workspace(){return storedWorkspace??=createWorkspace();}
const encoder = new TextEncoder(), decoder = new TextDecoder();
const configPath = 'config/mxu-MaaPetit.json', metaPath = 'config/browser-host-revision.json';
let configReady:Promise<void>|undefined;
function prepareConfig(){
 return configReady??=(async()=>{
  // Previous browser-local UI configuration was already projected to exclude
  // credentials. Preserve surviving original values; never amend old storage.
  const raw=localStorage.getItem('MaaPetit-browser-local-config-v1');if(!raw)return;
  try{const old=JSON.parse(raw);if(!isValidMxuConfig(old.config))return;
   const safe=sanitizeCredentialBackup(JSON.stringify(old.config));if(!safe)return;
   await workspace().transaction([configPath,metaPath],files=>files[configPath]?{} as Record<string,Uint8Array>:{[configPath]:encoder.encode(safe),[metaPath]:encoder.encode('0')});
  }catch{/* Old invalid data is not overwritten; current workspace remains independent. */}
 })();
}
async function localConfig():Promise<MxuConfig>{await prepareConfig();return transformQQ(await readJson(configPath,defaultConfig),'load');}

const states = new Map<string, Instance>();
type Task = {entry: string; pipeline_override: string; selected_task_id?: string};
type Instance = {resource: boolean; active: ActiveRun | null; abort?: AbortController; tasks: Map<number, Task>; statuses: Record<string,string>; mappings: Record<string,string>; index: number; overall: string|null};
let serial = 0;
const holds = new Map<number,string>();
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), {status, headers:{'content-type':'application/json'}});
const empty = () => new Response(null,{status:204});
const state = (id:string) => {
  let s=states.get(id); if (!s) {s={resource:false,active:null,tasks:new Map(),statuses:{},mappings:{},index:0,overall:null}; states.set(id,s);}
  return s;
};
const changed = (id:string, kind:string) => emitHostEvent({type:'state-changed',payload:{instance_id:id,kind}});
const callback = (id:string,message:string,details:Record<string,unknown>) => emitHostEvent({type:'maa-callback',payload:{instance_id:id,message,details:JSON.stringify(details)}});
const output = (id:string,line:string,stream='stderr') => emitHostEvent({type:'maa-agent-output',payload:{instance_id:id,line,stream}});
function asObject(v: unknown): Record<string,unknown> { return v && typeof v==='object' ? v as Record<string,unknown> : {}; }
async function readJson<T>(path:string,fallback:T):Promise<T> {const data=await workspace().read(path);return data?JSON.parse(decoder.decode(data)) as T:fallback;}
interface RuntimeHost {
  /** 在空闲时更新下一轮任务的推理后端。 */
  setInference(options: ReturnType<typeof browserInference>): Promise<void>;
  prepareResources(): Promise<unknown>;
  runTask(entry:string, overrides:unknown, options:{signal:AbortSignal}):Promise<unknown>;
  getState(): unknown;
  dispose(): Promise<unknown>|unknown;
}
let runtime:Promise<RuntimeHost>|undefined;
let failedImports = 0;
let owner:string|undefined;
let currentId:number|undefined;
let currentEntry:string|undefined;
let nativeId:unknown;
let terminal:{name:string;details:Record<string,unknown>}|undefined;
let resourceEvents:{name:string;details:Record<string,unknown>}[]|undefined;
let loadedResourceEvidence:{name:string;details:Record<string,unknown>}|undefined;
function runtimeEvent(event:unknown) {
  const e=asObject(event);
  if (e.kind === 'inference') {
    updateInferenceBackend(e);
    return;
  }
  if(e.kind==='event'&&typeof e.name==='string'&&e.name.startsWith('Resource.Loading.')){
    const evidence={name:e.name,details:asObject(typeof e.details==='string'?JSON.parse(e.details):e.details)};
    resourceEvents?.push(evidence);
    if(e.name==='Resource.Loading.Succeeded')loadedResourceEvidence=evidence;
  }
  if(!owner)return;
  if(states.get(owner)?.abort?.signal.reason==='manual' && e.kind==='ioError' && e.operation!=='ReleaseAll')return;
  if(e.kind==='event' && typeof e.name==='string'){
    // The queue assigns the original host-facing task identifier; retain all other Maa details.
    let details=asObject(typeof e.details==='string'?JSON.parse(e.details):e.details);
    if (currentId!==undefined) {
      if (e.name==='Tasker.Task.Starting' && details.entry===currentEntry && nativeId===undefined) nativeId=details.task_id;
      if (nativeId!==undefined && details.task_id===nativeId) details={...details,task_id:currentId};
    }
    if (currentId!==undefined && details.task_id===currentId && (e.name==='Tasker.Task.Succeeded'||e.name==='Tasker.Task.Failed')){terminal={name:e.name,details};return;}
    callback(owner,e.name,details);
  } else if(e.kind==='log'||e.kind==='callbackError'||e.kind==='ioError') {
    output(owner,String(e.line??e.message??e.error??''), String(e.stream??'stdout'));
  } else if(e.kind==='agentEvent') {
    emitHostEvent({type:'maa-agent-event',payload:e.payload});
  }
}
/**
 * 首次创建时读取设置，此后只在准备或启动任务时切换，状态检查不干预运行中的任务。
 * @param {boolean} configure 是否同步本轮任务的加速选项。
 * @returns {Promise<RuntimeHost>} 共享的浏览器引擎。
 */
async function getRuntime(configure = false){
  const { useAppStore } = await import('@/stores/appStore');
  const inference = browserInference(useAppStore.getState().globalOptionValues.DirectMLAcceleration);
  if(!runtime){
    // Single shared worker/engine; connection and data adapters are not duplicated.
    const moduleUrl = runtimeRoot + '/runtime/index.mjs';
    // 浏览器会记住失败的动态导入。仅失败后换模块标识，片段不会改变网络路径。
    const specifier = failedImports ? moduleUrl + '#retry-' + failedImports : moduleUrl;
    runtime = import(/* @vite-ignore */ specifier)
      .catch(() => {
        failedImports++;
        throw new Error(i18n.t('pages.runtimeImportFailed', { path: moduleUrl }));
      })
      .then(m => m.createBrowserRuntimeHost({
        remote: remoteController, storage: workspace(), assets: { projectRoot, runtimeRoot },
        onEvent: runtimeEvent, inference,
      }) as Promise<RuntimeHost>);
    runtime.catch(()=>{runtime=undefined;});
  }
  const engine = await runtime;
  if (configure) await engine.setInference(inference);
  return engine;
}
export function getBrowserRemote(){return remoteController;}
export async function readBrowserDataText(path:string){const value=await workspace().read(path);if(!value)throw new Error('原数据文件尚未生成');return decoder.decode(value);}
export function legacyProfileNames(){return workspace().legacyNames();}
export async function importLegacyProfile(name:string){await workspace().importLegacy(name);for(const type of ['fishing-stats-changed','harvest-stats-changed','cuisine-record-changed','wishlist-changed'] as const)emitHostEvent({type});}
export function setBrowserConnection(id:string){
  state(id); changed(id,'controller');
}
let previousConnection = remoteController.getState().connected;
let previousPhase = remoteController.getState().phase;
let priorRemoteKey='';
if(isBrowserHost())remoteController.subscribe(remote=>{
  const key=JSON.stringify([remote.phase,remote.networkReady,remote.releaseUncertain]);
  if(key!==priorRemoteKey){
    priorRemoteKey=key;
    const event={time:new Date().toISOString(),phase:remote.phase,connected:remote.connected,networkReady:remote.networkReady,frameReady:remote.frameReady,width:remote.width,height:remote.height,relativePointer:remote.relativePointer,releaseUncertain:remote.releaseUncertain};
    void workspace().update('logs/browser-connection.json',old=>encoder.encode(JSON.stringify([...(old?JSON.parse(decoder.decode(old)):[]),event].slice(-1000)))).catch(()=>{});
  }
  if (previousConnection===remote.connected && previousPhase===remote.phase) return;
  previousConnection=remote.connected;previousPhase=remote.phase;
  for(const [id,s] of states){
    if(remote.phase==='disconnected'||remote.phase==='error'){
      s.resource=false;
      loadedResourceEvidence=undefined;
      s.abort?.abort('disconnected');
      if(s.active&&owner!==id){s.active=null;s.abort=undefined;s.overall='Failed';changed(id,'run-finished');}
    }
    changed(id,'controller');
  }
});
function newRun(id:string,s:Instance){
  if([...states.values()].some(v=>v.active))throw new Error('已有任务正在运行');
  const run={id:crypto.randomUUID(),startedAt:Date.now(),trigger:'manual' as const,policy:null};
  s.active=run;s.abort=new AbortController();s.tasks.clear();s.statuses={};s.mappings={};s.index=0;s.overall=null;changed(id,'preparing');return run.id;
}
async function stop(id:string,s:Instance){
  if(!s.active)return 'noLongerActive';
  if(s.abort?.signal.aborted)return 'alreadyStopping';
  // runTask already forwards this signal to the native tasker.
  s.abort?.abort('manual');
  changed(id,'stopping');
  if(owner!==id){s.active=null;s.abort=undefined;s.overall=null;changed(id,'run-finished');}
  return 'requested';
}
function queue(id:string,s:Instance,tasks:Task[]){
  if(!remoteController.getState().connected)throw new Error('尚未连接 CrossDesk 设备');
  if(owner!==undefined)throw new Error('浏览器本地运行引擎正在执行其他任务');
  if(!s.active)newRun(id,s);
  if(!s.abort)throw new Error('任务取消状态异常');
  const ids=tasks.map(t=>{const taskId=++serial;s.tasks.set(taskId,t);s.statuses[taskId]='pending';if(t.selected_task_id)s.mappings[taskId]=t.selected_task_id;return taskId;});
  const signal=s.abort.signal;
  owner=id;
  // The native transport also returns the queued IDs before executing callbacks.
  setTimeout(async()=>{
    let allSucceeded=true;const run=s.active;
    try{
      const engine=await getRuntime(true);
      for(const taskId of ids){
        if(signal.aborted){allSucceeded=false;break;}
        const task=s.tasks.get(taskId)!;currentId=taskId;currentEntry=task.entry;nativeId=undefined;terminal=undefined;s.statuses[taskId]='running';s.overall='Running';changed(id,'task-started');
        try{
          const result=await engine.runTask(task.entry,JSON.parse(task.pipeline_override||'{}'),{signal});
          if(signal.aborted)break;
          const r=asObject(result);
          const succeeded=r.status===3000&&r.state==='completed';
          s.statuses[taskId]=succeeded?'succeeded':'failed';
          allSucceeded &&= succeeded;
          if(!succeeded)output(id,typeof r.reason==='string'?r.reason:'任务执行未成功');
        }catch(error){
          if(signal.aborted)break;
          s.statuses[taskId]='failed';allSucceeded=false;output(id,error instanceof Error?error.message:String(error));
        }
        // The shared native task has completed and original Python writes have
        // now committed. Deliver its terminal callback only at this point.
        const observed=terminal as {name:string;details:Record<string,unknown>}|undefined;
        if(s.statuses[taskId]==='succeeded'&&observed?.name==='Tasker.Task.Succeeded')callback(id,observed.name,observed.details);
        else if(s.statuses[taskId]==='failed')callback(id,'Tasker.Task.Failed',observed?.name==='Tasker.Task.Failed'?observed.details:{entry:task.entry,task_id:taskId,reason:'原任务执行或数据提交失败'});
        else {s.statuses[taskId]='failed';allSucceeded=false;callback(id,'Tasker.Task.Failed',{entry:task.entry,task_id:taskId,reason:'原引擎未返回终态回调'});}
        s.index++;changed(id,'task-progress');
      }
    }catch(error){
      allSucceeded=false;
      if(!signal.aborted)output(id,error instanceof Error?error.message:String(error));
    }finally{
      const stopped=signal.reason==='manual';
      const completed=allSucceeded&&!signal.aborted;
      for(const taskId of ids){
        if(s.statuses[taskId]!=='pending'&&s.statuses[taskId]!=='running')continue;
        const details={entry:s.tasks.get(taskId)?.entry,task_id:taskId};
        if(stopped){
          s.statuses[taskId]='idle';
          callback(id,'Tasker.Task.Stopped',details);
        }else{
          s.statuses[taskId]='failed';
          callback(id,'Tasker.Task.Failed',{...details,reason:signal.aborted?'WebRTC 连接已结束':'原任务未能启动'});
        }
      }
      s.overall=stopped?null:completed?'Succeeded':'Failed';
      if(run) {
        const item={
          id:run.id,instance:id,startedAt:run.startedAt,finishedAt:Date.now(),trigger:run.trigger,
          outcome:stopped?'stopped':completed?'completed':'failed',
          tasks:ids.map(key=>[key,s.statuses[key]==='idle'?'Stopped':s.statuses[key]==='succeeded'?'Succeeded':'Failed']),
          expected:ids.length,
        };
        if (!isPages) {
          const entries = ids.map(key => s.tasks.get(key)!.entry);
          void localConfig().then(config => notifyRun(config, item.outcome, entries))
            .catch(() => output(id, 'QQ 通知未确认，请检查机器人绑定和消息权限'));
        }
        try{await workspace().update('logs/browser-run-history.json',old=>encoder.encode(JSON.stringify([item,...(old?JSON.parse(decoder.decode(old)):[])])));}catch(error){output(id,'运行记录保存失败: '+String(error));}
      }
      s.active=null;s.abort=undefined;owner=undefined;currentId=undefined;currentEntry=undefined;nativeId=undefined;changed(id,'tasks-completed');changed(id,'run-finished');
      for(const type of ['fishing-stats-changed','harvest-stats-changed','redeem-codes-changed','fertilizer-timer-changed','cuisine-record-changed','wishlist-changed','integrity-changed'] as const)emitHostEvent({type});
    }
  },0);
  return {taskIds:ids};
}
async function pngResponse(){
  const frame=await remoteController.capture({timeoutMs:10000});
  const canvas=document.createElement('canvas');canvas.width=frame.width;canvas.height=frame.height;
  const ctx=canvas.getContext('2d');if(!ctx)throw new Error('无法读取画面');
  ctx.putImageData(new ImageData(new Uint8ClampedArray(frame.rgba),frame.width,frame.height),0,0);
  const image=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,'image/png'));
  if(!image)throw new Error('截图编码失败');
  return new Response(image,{headers:{'content-type':'image/png'}});
}
const logsPath='logs/browser-ui.json';
export async function browserHostFetch(input:RequestInfo|URL,init?:RequestInit):Promise<Response>{
  const request=new Request(new URL(input instanceof Request?input.url:String(input),location.href),init??(input instanceof Request?input:undefined));
  const url=new URL(request.url), path=url.pathname.slice(4), method=request.method;
  try {
    if(path==='/background-image'){
      if(method==='POST'){
        const bytes=new Uint8Array(await request.arrayBuffer());
        const png=bytes.length>8&&[137,80,78,71,13,10,26,10].every((v,i)=>bytes[i]===v);
        const jpg=bytes[0]===255&&bytes[1]===216&&bytes[2]===255;
        const webp=decoder.decode(bytes.slice(0,4))==='RIFF'&&decoder.decode(bytes.slice(8,12))==='WEBP';
        if(!png&&!jpg&&!webp)return json({error:'无效图像'},400);
        const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),v=>v.toString(16).padStart(2,'0')).join('');
        const name=hash+'.'+(png?'png':jpg?'jpg':'webp');
        await workspace().replace('config/background/'+name,bytes);return json(name);
      }
      if(method==='GET'){
        const name=url.searchParams.get('name')??'';
        if(!/^[0-9a-f]{64}\.(png|jpg|webp)$/.test(name))return json({error:'背景图片不存在'},404);
        const bytes=await workspace().read('config/background/'+name);
        if(!bytes)return json({error:'背景图片不存在'},404);
        return new Response(new Uint8Array(bytes),{headers:{'content-type':name.endsWith('jpg')?'image/jpeg':'image/'+name.split('.').pop()}});
      }
    }
    const body=method==='GET'||method==='DELETE'||!request.body?{}:asObject(await request.json());
    if(path==='/config'){
      await prepareConfig();
      if(method==='GET')return json({config:await localConfig(),revision:await readJson(metaPath,0),lockedSecrets:[]});
      if(method==='PUT'||method==='POST'){
        if(!isValidMxuConfig(body.config))return json({error:'配置格式无效'},422);
        // Atomic revision + config in one original-path file transaction, serialized across tabs.
        const encryptedConfig=await transformQQ(body.config,'save');
        let revision=-1;
        await workspace().transaction([configPath,metaPath],files=>{
          const current=files[metaPath]?Number(JSON.parse(decoder.decode(files[metaPath]))):0;
          if(body.revision!==current)return {} as Record<string,Uint8Array>;
          revision=current+1;
          return {[configPath]:encoder.encode(JSON.stringify(encryptedConfig)),[metaPath]:encoder.encode(JSON.stringify(revision))};
        });
        if(revision<0)return json({detail:'conflict'},409);
        emitHostEvent({type:'config-changed',payload:{revision,change:typeof body.change==='string'?body.change:null}});
        return json({revision,lockedSecrets:[]});
      }
    }
    if (['/account-state','/redeem-codes','/redeem-codes/status','/fishing-stats','/harvest-stats','/fishing-stats/clear','/harvest-stats/clear','/stats-accounts/delete','/backpack','/backpack/scan','/cuisine-record','/wishlist','/ingredient-groups'].includes(path)) {
      const config=await localConfig();return json(await requestAccountData(workspace(),method,url,body,config.settings.multiAccountStats!==false));
    }
    if(path==='/config/backups'){
      const prefix='config/backups/';
      if(method==='GET')return json((await workspace().list(prefix)).map(p=>p.slice(prefix.length)).sort().reverse());
      if(method==='POST'){
        const config=await localConfig(),safe=sanitizeCredentialBackup(JSON.stringify(config));
        if(!safe)throw Error('无法安全备份配置');
        const date=new Date().toISOString().replace(/[-:]/g,'').replace('T','-').slice(0,15);
        const name='mxu-MaaPetit-'+date+'-'+crypto.randomUUID().slice(0,8)+'.json';
        await workspace().replace(prefix+name,encoder.encode(safe));
        const backups=(await workspace().list(prefix)).sort().reverse();
        for(const stale of backups.slice(10))await workspace().remove(stale);
        return json(name);
      }
    }
    if(path==='/config/export'&&method==='POST'){
      if(body.backup==null){const safe=sanitizeCredentialBackup(JSON.stringify(await localConfig()));return safe?json(JSON.parse(safe)):json({error:'无法安全导出配置'},500);}
      if(typeof body.backup!=='string'||!/^mxu-MaaPetit-[a-zA-Z0-9.-]+\.json$/.test(body.backup))return json({error:'无效备份名'},400);
      const backup=await readJson<unknown>('config/backups/'+body.backup,null);return backup?json(backup):json({error:'指定备份不存在'},404);
    }
    if(path==='/credentials'&&method==='GET')return json({storage:'unavailable',available:false,cdkConfigured:false,githubPatConfigured:false,credentialVersion:0,legacyPending:false,error:'浏览器本地版没有原宿主系统凭据库'});
    if(path==='/notifications/history'&&method==='GET')return json({error:'浏览器本地版不运行宿主通知服务'},403);
    if(path==='/diagnostics/integrity'||path==='/diagnostics/integrity/recheck'){
      // 桌面签名校验不适用于静态资源，网页没有可上报的安装包校验结果。
      return json(null);
    }
    if(path==='/storage/usage'&&method==='POST'){
      let logsBytes=0,visionBytes=0,onErrorBytes=0,cacheBytes=0;
      for(const name of await workspace().list()){
        const size=(await workspace().read(name))?.byteLength??0;
        if(name.startsWith('logs/'))logsBytes+=size;else if(name.startsWith('cache/'))cacheBytes+=size;else if(name.startsWith('debug/'))(name.includes('on_error')?onErrorBytes+=size:visionBytes+=size);
      }
      return json({logsBytes,visionBytes,onErrorBytes,cacheBytes,webviewTotalBytes:0,webviewCacheBytes:0,webviewRuntimeBytes:0,webviewRuntimeInUse:false,webviewCleanupScheduled:false});
    }
    if((path==='/storage/logs'||path==='/storage/cleanup')&&method==='POST'){
      if(!body.confirmed)return json({error:'请确认清理'},400);
      if([...states.values()].some(s=>s.active))return json({error:'请先停止运行任务'},409);
      const prefix=path==='/storage/logs'?'logs/':'cache/';
      const lease=await workspace().begin();
      try{const paths=Object.keys(lease.files).filter(p=>p.startsWith(prefix)&&p!==body.excludeFileName);const freedBytes=paths.reduce((n,p)=>n+lease.files[p].byteLength,0);await lease.commit({},paths);return path==='/storage/logs'?json(paths.length):json({deletedFiles:paths.length,freedBytes,webviewCleanupScheduled:false});}finally{await lease.close();}
    }
    if(path==='/maa/initialized'){
      // The host factory is ready before a controller exists; native resources only become
      // loaded via prepareResources after the real remote connection.
      try{const engine=await getRuntime();const ready=asObject(engine.getState()).engineFactoryLoaded===true;return json({initialized:ready,version:ready?'5.14.2':null});}catch(error){return json({initialized:false,version:null,error:String(error)},503);}
    }
    if(path==='/maa/state'){
      const connected=remoteController.getState().connected;
      return json({instances:Object.fromEntries([...states].map(([id,s])=>[id,{connected,resource_loaded:s.resource,tasker_inited:s.resource,is_running:!!s.active,active_run:s.active,task_run_state:{statuses:Object.fromEntries(Object.entries(s.mappings).map(([task,selected])=>[selected,s.statuses[task]])),mappings:s.mappings,pending_task_ids:s.active?[...s.tasks.keys()]:[],current_task_index:s.active?s.index:0,overall_status:s.overall}}])),cached_adb_devices:[],cached_win32_windows:[],cached_wlroots_sockets:[],cached_gamescope_instances:[]});
    }
    if(path==='/maa/devices'||path==='/maa/windows'||path==='/maa/wlroots-sockets'||path==='/maa/gamescope-instances')return json([]);
    if(path==='/system/locked')return json({error:'浏览器无法读取远端 Windows 锁屏状态'},501);
    if(path==='/system/is-elevated')return json({elevated:false});
    if(path==='/maa/save-draw')return json(false); // Native debug image flag is not an IO action.
    if(path==='/preflight'){
      // Same original duplicate-key reminder, no launcher filesystem checks.
      const values=Object.values(asObject(body.values)).filter(v=>typeof v==='string'&&v);
      const duplicates=[...new Set(values.filter((v,i)=>values.indexOf(v)!==i))];
      return json(duplicates.length?[{id:'duplicate-keys',duplicates:duplicates.join(', ')}]:[]);
    }
    if(path==='/assets/project'||path==='/local-file'){
      let name=url.searchParams.get('path')??'';if(name.startsWith(projectRoot+'/'))name=name.slice(projectRoot.length+1);
      if(name.split('/').some(p=>p==='..')||name.startsWith('/')||name.includes('\\'))return json({error:'Invalid project asset'},400);
      return fetch(projectRoot+'/'+name);
    }
    if(path==='/runs'&&method==='GET')return json(await readJson('logs/browser-run-history.json',[]));
    if((path==='/album-sync'||path==='/bag-scan')&&method==='GET'){
      const session=url.searchParams.get('session')??'';
      if(!/^[0-9a-f]{32}$/.test(session))return json({error:'无效扫描会话'},400);
      const report=await readJson<Record<string,unknown>|null>('cache'+path+'.json',null);
      return json(report?.session===session?report:null);
    }
    if(path==='/fertilizer-timer'&&method==='GET'){
      const timer=await readJson<Record<string,unknown>|null>('config/fertilizer-timer.json',null);
      return json(timer&&!timer.cleared?{...timer,host_now:Date.now()}:null);
    }
    if(path==='/fertilizer-timer/clear'&&method==='POST'){
      await workspace().update('config/fertilizer-timer.json',old=>{const timer=old?JSON.parse(decoder.decode(old)):null;if(!timer||timer.id!==body.id)return old??encoder.encode('null');return encoder.encode(JSON.stringify({...timer,cleared:true}));});emitHostEvent({type:'fertilizer-timer-changed'});return json(null);
    }
    if((path==='/fishing/flick-calibration/reset'||path==='/fishing/cast-aim-calibration/reset')&&method==='POST'){
      const flick=path.includes('flick-calibration'), mode=String(body.mode);
      if(!body.confirmed||!(flick?['pond','coastal','adaptive_pond','adaptive_coastal']:['pond','coastal']).includes(mode))return json({error:'无效校准清除请求'},400);
      if([...states.values()].some(s=>s.active))return json({error:'请先停止任务再清除标定'},409);
      const prefix=flick?'config/flick_calibration/':'config/cast_aim_v2/';
      const size='[1-9][0-9]*x[1-9][0-9]*',sector='(?:right|down_right|down|down_left|left|up_left|up|up_right)';
      const re=new RegExp(flick?'^'+mode+'-'+size+'\\.json$':'^(?:(?:'+mode+'|local-'+mode+'|reach-'+mode+')-'+size+'|view-'+mode+'-'+size+'-'+sector+'|speed-'+mode+'-'+size+'(?:-'+sector+')?)\\.json$');
      const lease=await workspace().begin();
      try{const paths=Object.keys(lease.files).filter(p=>p.startsWith(prefix)&&re.test(p.slice(prefix.length)));await lease.commit({},paths);return json(paths.length);}finally{await lease.close();}
    }
    if(path==='/logs'&&method==='GET')return json(await readJson<Record<string,unknown[]>>(logsPath,{}));
    if(path.startsWith('/logs/')){
      const id=decodeURIComponent(path.slice(6));
      await workspace().update(logsPath,data=>{
        const logs=data?JSON.parse(decoder.decode(data)) as Record<string,unknown[]>:{};
        if(method==='DELETE')delete logs[id];else if(method==='POST')logs[id]=[...(logs[id]??[]),body];
        return encoder.encode(JSON.stringify(logs));
      });return empty();
    }
    const m=/^\/maa\/instances\/([^/]+)(?:\/(.*))?$/.exec(path);
    if(m){
      const id=decodeURIComponent(m[1]), action=m[2]??'', s=state(id);
      if(!action&&method==='PUT'){changed(id,'created');return empty();}
      if(!action&&method==='DELETE'){await stop(id,s);for(const [h,owner]of holds)if(owner===id)holds.delete(h);states.delete(id);changed(id,'destroyed');return empty();}
      if(action==='disconnect'){if(s.active||[...holds.values()].includes(id))return json({outcome:'busy'});await remoteController.disconnect();return json({outcome:'released'});}
      if(action==='screenshot')return pngResponse();
      if(action==='connect'){
        if(body.type!=='CrossDeskBrowser')throw new Error('此浏览器宿主仅接收 CrossDesk 远程 I/O 控制器');
        if(!remoteController.getState().connected)throw new Error('尚未连接 CrossDesk 设备');
        const connId=++serial;setTimeout(()=>callback(id,'Controller.Action.Succeeded',{ctrl_id:connId,action:'Connect'}),0);changed(id,'controller');return json({connId});
      }
      if(action==='resource/load'){
        const paths=body.paths as string[];
        if(!Array.isArray(paths)||paths.length!==1||paths[0]!==projectRoot+'/resource')throw new Error('此浏览器宿主加载原 MaaPetit 默认资源包');
        const engine=await getRuntime(true);
        if(resourceEvents)throw new Error('资源正在加载');
        const evidence:{name:string;details:Record<string,unknown>}[]=[];resourceEvents=evidence;
        try{
          const prepared=asObject(await engine.prepareResources());if(prepared.status!==3000||asObject(engine.getState()).resourcesLoaded!==true)throw new Error('原 MaaFramework 资源加载失败');
          const success=evidence.find(e=>e.name==='Resource.Loading.Succeeded')??loadedResourceEvidence;
          if(!success)throw new Error('原 MaaFramework 未报告资源加载成功');
          s.resource=true;const resId=++serial;
          setTimeout(()=>{for(const e of (evidence.length?evidence:[success]))callback(id,e.name,{...e.details,res_id:resId,path:paths[0]});changed(id,'resource');},0);
          return json({resIds:[resId]});
        }finally{resourceEvents=undefined;}
      }
      if(action==='resource'&&method==='DELETE'){s.resource=false;changed(id,'resource');return empty();}
      if(action==='tasks/begin')return json(newRun(id,s));
      if(action==='tasks/renew')return empty();
      if(action==='window-hold'){const holdId=++serial;holds.set(holdId,id);return json({holdId});}
      if(action.startsWith('window-hold/')){const holdId=Number(action.slice(12));if(holds.get(holdId)===id)holds.delete(holdId);return empty();}
      if(action==='tasks/start'||action==='tasks/run'){
        if(!Array.isArray(body.tasks)||!body.tasks.length)throw new Error('无可运行任务');
        if(body.run_id&&s.active?.id!==body.run_id)throw new Error('任务已结束');
        return json(queue(id,s,body.tasks as Task[]));
      }
      if(action==='tasks/stop')return json(await stop(id,s));
      const p=/^tasks\/(\d+)\/pipeline$/.exec(action);
      if(p){const key=Number(p[1]), task=s.tasks.get(key);if(!task||s.statuses[key]!=='pending')return json({success:false});task.pipeline_override=String(body.pipelineOverride);return json({success:true});}
    }
    return json({error:'浏览器本地宿主尚未实现此原生接口',path},501);
  }catch(error){return json({error:error instanceof Error?error.message:String(error)},typeof asObject(error).status==='number'?Number(asObject(error).status):400);}
}
