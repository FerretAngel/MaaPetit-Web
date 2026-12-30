/** 浏览器远程连接设置、首次引导和任务启动弹窗共用的连接表单。 */
import { useEffect, useState, useRef } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, Loader2, Settings2, Wifi, WifiOff, CheckCircle } from 'lucide-react';
import { getInterfaceLangKey } from '@/i18n';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { DisclosureChevron } from '@/components/ui/Disclosure';
import { useAppStore } from '@/stores/appStore';
import { resolveI18nText } from '@/services/contentResolver';
import type { ConnectionPanelProps } from '@/components/connection/ConnectionPanel';
import { remoteController, type RemoteState } from '../../../web-adapters/remote-io';
import { setBrowserConnection } from './host';
import { isPages } from './mode';
import { forgetConnection } from './connectionCredentials';
import { DialogFrame } from '@/components/ui/DialogFrame';
import {
  cancelCrossDeskPrompt, connectCrossDesk, loadCrossDeskForm, useCrossDeskForm,
} from './crossDeskConnection';

/**
 * 编辑本次连接的设备和密码，并按用户选择记住凭据。
 * @param {object} props 表单设置。
 * @param {React.RefObject<HTMLInputElement | null>} [props.initialFocusRef] 任务弹窗传入的初始焦点引用。
 * @returns {JSX.Element} 连接表单。
 */
function CrossDeskLogin({ initialFocusRef }: { initialFocusRef?: React.RefObject<HTMLInputElement | null> }) {
  const { t } = useTranslation();
  const { deviceId, password, remember, busy, ready, error } = useCrossDeskForm();
  const update = useCrossDeskForm.setState;
  const disabled = busy || !ready;
  const forTask = !!initialFocusRef;
  const focusPassword = useRef(!!deviceId.trim()).current;
  return (
    <form className="space-y-3" onSubmit={event => {
      event.preventDefault();
      void connectCrossDesk();
    }}>
      <label className="block text-body text-text-primary">
        设备 ID
        <input ref={focusPassword ? undefined : initialFocusRef} required name="username" autoComplete="username"
          className="mp-input mt-1 w-full" value={deviceId} disabled={disabled}
          onChange={event => update({ deviceId: event.target.value, error: '' })} />
      </label>
      <label className="block text-body text-text-primary">
        连接密码
        <input ref={focusPassword ? initialFocusRef : undefined} required name="password" type="password"
          autoComplete="current-password" className="mp-input mt-1 w-full" value={password}
          placeholder="请输入 6 位密码" disabled={disabled}
          onChange={event => update({ password: event.target.value, error: '' })} />
      </label>
      <label className="flex items-center gap-2 text-caption text-text-secondary">
        <input type="checkbox" checked={remember} disabled={disabled} onChange={event => {
          const checked = event.target.checked;
          update({ remember: checked });
          if (!checked) void forgetConnection().catch(() => update({ error: t('pages.clearFailed') }));
        }} />
        在此浏览器记住密码
      </label>
      {isPages && <p className="text-caption text-text-secondary">{t('pages.storageHint')}</p>}
      <button type="button" className="text-caption text-accent hover:underline disabled:opacity-50"
        disabled={disabled} onClick={async () => {
          update({ ready: false });
          try {
            await forgetConnection(true);
            update({ deviceId: '', password: '', remember: false, error: '' });
          } catch {
            update({ error: t('pages.clearFailed') });
          } finally {
            update({ ready: true });
          }
        }}>
        {t('pages.clearConnection')}
      </button>
      {error && <div role="alert" className="flex items-center gap-2 text-error text-body">
        <AlertCircle className="size-4 shrink-0" />{error}
      </div>}
      <div className="flex justify-end gap-2">
        {forTask && <button type="button" className="mp-btn mp-btn-ghost" onClick={cancelCrossDeskPrompt}>取消</button>}
        <button type="submit" className={clsx('mp-btn mp-btn-primary', !forTask && 'w-full')}
          disabled={disabled || !deviceId.trim() || !password}>
          {busy && <Loader2 className="size-4 animate-spin" />}
          {busy ? t('controller.connecting') : forTask ? '连接并启动任务' : '连接'}
        </button>
      </div>
    </form>
  );
}

/**
 * 仅在缺少凭据或自动连接失败时，询问用户是否继续本次任务。
 * @returns {JSX.Element} 任务连接弹窗。
 */
export function CrossDeskConnectionDialog() {
  const open = useCrossDeskForm(state => !!state.prompt);
  const initialFocusRef = useRef<HTMLInputElement>(null);
  return (
    <DialogFrame open={open} title="连接远程桌面" width={408} closeLabel="关闭"
      description="连接运行游戏的电脑后，任务将自动启动。"
      onClose={cancelCrossDeskPrompt} initialFocusRef={initialFocusRef} bodyClassName="pb-5">
      <CrossDeskLogin initialFocusRef={initialFocusRef} />
    </DialogFrame>
  );
}

/** 远端桌面模式由用户选择，实际接收的视频尺寸由发送端决定。 */
function DisplayResolution({ remote }: { remote: RemoteState }) {
  const { physicalDisplay: display, displayModes: modes = [], resolutionStatus } = remote;
  const [rejected, setRejected] = useState(false);
  const pending = resolutionStatus === 'pending';
  const current = modes.find(mode => mode.width === display?.width && mode.height === display.height);
  const failed = rejected || resolutionStatus === 'failed' || resolutionStatus === 'timeout';
  const size = remote.width && remote.height ? `${remote.width} × ${remote.height}` : '等待画面';
  return (
    <div className="space-y-2">
      <label className="block text-caption text-text-secondary">
        远端桌面分辨率
        <select className="mp-input mt-1 w-full text-text-primary" value={current?.width ?? ''}
          disabled={!remote.networkReady || pending || !modes.length}
          onChange={event => {
            const mode = modes.find(item => item.width === Number(event.target.value));
            if (display && mode) setRejected(!remoteController.requestResolution(display.key, mode));
          }}>
          {!current && <option value="" disabled>
            {display ? `${display.width} × ${display.height}（当前）` : '远端未提供分辨率选项'}
          </option>}
          {modes.map(mode => <option key={mode.width} value={mode.width}>{mode.width} × {mode.height}</option>)}
        </select>
      </label>
      <div className="flex items-center justify-between gap-2 text-caption text-text-secondary">
        <span>接收画面</span>
        <span className={remote.frameReady ? 'text-success' : 'text-text-secondary'}>{size}</span>
      </div>
      {pending && <p role="status" className="text-caption text-text-secondary">正在切换分辨率…</p>}
      {failed && <p role="alert" className="text-caption text-error">远端未确认切换，请重试。</p>}
      {!pending && !remote.frameReady && remote.networkReady && (
        <p className="text-caption text-text-secondary">等待 16:9、至少 1280 × 720 的画面</p>
      )}
    </div>
  );
}

/**
 * 在首次引导和连接设置中显示远程会话与原项目资源选项。
 * @param {ConnectionPanelProps} props 面板的挂载位置、展开状态和标识。
 * @returns {JSX.Element | null} 当前配置的连接面板。
 */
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
  const resources=(pi?.resource??[]).filter(r=>!r.controller?.length||r.controller.includes('petit_windows'));
  const resource=resources.find(r=>r.name===selected)??resources[0];
  useEffect(()=>{const unsubscribe=remoteController.subscribe(setRemote);return()=>{unsubscribe();};},[]);
  useEffect(() => { void loadCrossDeskForm(); }, []);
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
            {!remote.connected && <ol className="list-decimal pl-4 space-y-1 text-xs leading-5 text-text-secondary">
              <li>在运行游戏的电脑上安装并打开 CrossDesk，保持客户端在线。</li>
              <li>在此输入那台电脑显示的设备 ID 和连接密码，点击「连接」。如有控制请求，请在游戏电脑上允许。</li>
              <li>看到画面尺寸后，将游戏置于前台并保持画面无遮挡，再启动任务。</li>
            </ol>}
            {remote.connected ? (
              <div className="space-y-2">
                <DisplayResolution key={remote.physicalDisplay?.key} remote={remote} />
                <button type="button" className="mp-btn w-full" onClick={() => remoteController.disconnect()}>
                  {t('controller.disconnect')}
                </button>
              </div>
            ) : <CrossDeskLogin />}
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
