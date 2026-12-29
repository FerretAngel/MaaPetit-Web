import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, Loader2, Settings2, Wifi, WifiOff, CheckCircle } from 'lucide-react';
import { getInterfaceLangKey } from '@/i18n';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { DisclosureChevron } from '@/components/ui/Disclosure';
import { useAppStore } from '@/stores/appStore';
import { resolveI18nText } from '@/services/contentResolver';
import type { ConnectionPanelProps } from '@/components/connection/ConnectionPanel';
import { remoteController } from '../../../web-adapters/remote-io';
import { setBrowserConnection } from './host';
import { readSavedConnection, saveConnection, forgetConnectionPassword } from './connectionCredentials';

/** Original connection panel shell. Only the native device-selection fields
 * are replaced with the actual remote-desktop authentication form. */
export function CrossDeskConnectionPanel({portalTarget, headless=false, forceExpanded=false, panelId='connection-panel'}:ConnectionPanelProps){
  const {t}=useTranslation();
  const activeId=useAppStore(s=>s.activeInstanceId);
  const pi=useAppStore(s=>s.projectInterface);
  const translations=useAppStore(s=>s.interfaceTranslations[getInterfaceLangKey(s.language)]);
  const active=useAppStore(s=>s.instances.find(i=>i.id===s.activeInstanceId));
  const selected=useAppStore(s=>activeId?s.selectedResource[activeId]:undefined);
  const expanded=useAppStore(s=>s.connectionPanelExpanded);
  const setExpanded=useAppStore(s=>s.setConnectionPanelExpanded);
  const loaded=useAppStore(s=>!!activeId&&s.instanceResourceLoaded[activeId]);
  const setConnectionStatus=useAppStore(s=>s.setInstanceConnectionStatus);
  const setController=useAppStore(s=>s.setSelectedController);
  const setResource=useAppStore(s=>s.setSelectedResource);
  const [remote,setRemote]=useState(()=>remoteController.getState());
  const [deviceId,setDeviceId]=useState('');
  const [password,setPassword]=useState('');
  const [remember,setRemember]=useState(false);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const resources=(pi?.resource??[]).filter(r=>!r.controller?.length||r.controller.includes('petit_windows'));
  const resource=resources.find(r=>r.name===selected)??resources[0];
  useEffect(()=>{const unsubscribe=remoteController.subscribe(setRemote);return()=>{unsubscribe();};},[]);
  useEffect(()=>{
    let cancelled=false;void readSavedConnection().then(saved=>{if(!cancelled){setDeviceId(saved.deviceId);setPassword(saved.password);setRemember(saved.remember);}}).catch(()=>{});
    return()=>{cancelled=true;};
  },[]);
  useEffect(()=>{
    if(!activeId)return;
    setBrowserConnection(activeId);
    setConnectionStatus(activeId,remote.connected?'Connected':remote.phase==='connecting'?'Connecting':'Disconnected');
  },[activeId,remote.connected,remote.phase,setConnectionStatus]);
  // The original logical Windows profile selects the original task/schema;
  // it is not a claim that the browser has native window handles.
  useEffect(()=>{
    if(!activeId||!pi)return;
    if(active?.controllerName!=='petit_windows')setController(activeId,'petit_windows');
    if(resource&&selected!==resource.name)setResource(activeId,resource.name);
  },[activeId,pi,active?.controllerName,resource,selected,setController,setResource]);
  if(!activeId||!pi||(headless&&!portalTarget))return null;
  const isExpanded=forceExpanded||expanded;
  async function submit(){
    setError('');setBusy(true);
    try{
      await remoteController.connect({deviceId:deviceId.trim(),password});
      if(!remoteController.getState().connected)throw new Error('远程桌面尚未完成连接');
      await saveConnection(deviceId.trim(),password,remember);
    }catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}
  }
  const form=(
  <div id={panelId??undefined} className={clsx('bg-bg-elevated rounded-lg overflow-hidden',!forceExpanded&&'ring-1 ring-inset ring-border')}>
    {!forceExpanded&&<button type="button" onClick={()=>setExpanded(!expanded)} className={clsx('w-full flex items-center justify-between px-3 py-2 hover:bg-bg-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/50 outline-none',isExpanded?'rounded-t-lg':'rounded-lg')}>
      <div className="flex items-center gap-2"><Settings2 className="w-4 h-4 text-text-secondary"/><span className="text-sm font-medium text-text-primary">{t('connection.title')}</span></div>
      <div className="flex items-center gap-2">
        <span className={clsx('flex items-center gap-1 text-xs',remote.connected?'text-success':'text-text-muted')}>{remote.connected?<Wifi className="w-3 h-3"/>:<WifiOff className="w-3 h-3"/>}{remote.connected?'CrossDesk':t('controller.disconnected')}</span>
        {loaded&&<CheckCircle className="w-3.5 h-3.5 text-success"/>}<DisclosureChevron expanded={isExpanded}/>
      </div>
    </button>}
    <div className="grid transition-[grid-template-rows] duration-150 ease-out" style={{gridTemplateRows:isExpanded?'1fr':'0fr'}}>
      <div className="overflow-hidden min-h-0">{!forceExpanded&&<div className="border-t border-border"/>}
        <div className="p-3 space-y-3">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-reading font-semibold text-text-primary">CrossDesk</span>
              <a href="https://www.crossdesk.cn/download/" target="_blank" rel="noopener noreferrer" className="text-xs text-accent underline underline-offset-4">官网下载 CrossDesk ↗</a>
            </div>
            <ol className="list-decimal pl-4 space-y-1 text-xs leading-5 text-text-secondary">
              <li>在运行游戏的电脑上安装并打开 CrossDesk，保持客户端在线。</li>
              <li>在此输入那台电脑显示的设备 ID 和连接密码，点击「连接」。如有控制请求，请在游戏电脑上允许。</li>
              <li>看到画面尺寸后，将游戏置于前台并保持画面无遮挡，再启动任务。</li>
            </ol>
            <form className="space-y-2" onSubmit={e=>{e.preventDefault();void submit();}}>
              <label className="block text-sm">设备 ID<input required name="username" autoComplete="username" value={deviceId} disabled={busy||remote.connected} onChange={e=>setDeviceId(e.target.value)} className="w-full px-2.5 py-1.5 rounded-lg border border-border bg-bg-tertiary"/></label>
              <label className="block text-sm">连接密码<input required name="password" type="password" autoComplete="current-password" value={password} disabled={busy||remote.connected} onChange={e=>setPassword(e.target.value)} className="w-full px-2.5 py-1.5 rounded-lg border border-border bg-bg-tertiary"/></label>
              <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={remember} onChange={e=>{setRemember(e.target.checked);if(!e.target.checked)void forgetConnectionPassword();}}/>记住密码</label>
              {remote.connected?<button type="button" className="w-full px-2.5 py-1.5 rounded-lg border border-border hover:bg-bg-hover" onClick={()=>void remoteController.disconnect()}>{t('controller.disconnect')}</button>:<button type="submit" className="w-full flex items-center justify-center gap-2 px-2.5 py-1.5 rounded-lg border border-border hover:bg-bg-hover disabled:opacity-50" disabled={busy||!deviceId.trim()||!password}>{busy&&<Loader2 className="w-4 h-4 animate-spin"/>}{busy?t('controller.connecting'):'连接'}</button>}
            </form>
            {remote.connected&&remote.frameReady&&<span className="text-xs text-success">{remote.width} × {remote.height}</span>}
            {(error||remote.error)&&<div role="alert" className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-error/10 text-error text-xs"><AlertCircle className="w-3.5 h-3.5 shrink-0"/>{error||remote.error}</div>}
          </div>
          <div className="border-t border-border"/>
          <select aria-label={t('resource.selectResource')} className="w-full px-2.5 py-1.5 rounded-lg border border-border bg-bg-tertiary text-sm" value={resource?.name??''} disabled={!!active?.isRunning} onChange={e=>setResource(activeId,e.target.value)}>
            {resources.map(r=><option key={r.name} value={r.name}>{resolveI18nText(r.label,translations)||r.name}</option>)}
          </select>
        </div>
      </div>
    </div>
  </div>);
  return portalTarget?createPortal(form,portalTarget):form;
}
