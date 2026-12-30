/** 统一管理浏览器会话内的 CrossDesk 表单、连接请求和待启动任务。 */
import { create } from 'zustand';
import { toast } from 'sonner';
import { remoteController } from '../../../web-adapters/remote-io';
import { readSavedConnection, saveConnection } from './connectionCredentials';

/** 当前标签页的临时连接状态。只有主动勾选记住密码时才加密保存密码。 */
interface ConnectionForm {
  /** 远端设备编号。 */
  deviceId: string;
  /** 当前填写的密码。 */
  password: string;
  /** 是否在此浏览器保存密码。 */
  remember: boolean;
  /** 已尝试读取本地凭据。 */
  ready: boolean;
  /** 正在与远端协商连接。 */
  busy: boolean;
  /** 最近一次连接失败的原因。 */
  error: string;
  /** 弹窗关闭时通知发起任务的调用方。 */
  prompt: ((connected: boolean) => void) | null;
}

export const useCrossDeskForm = create<ConnectionForm>(() => ({
  deviceId: '', password: '', remember: false, ready: false, busy: false, error: '', prompt: null,
}));

let loading: Promise<void> | undefined;
let connecting: Promise<boolean> | undefined;

/**
 * 首次打开引导、连接面板或启动任务时共享同一次凭据读取。
 * @returns {Promise<void>} 本地凭据不可用时仍可手动输入。
 */
export function loadCrossDeskForm(): Promise<void> {
  if (useCrossDeskForm.getState().ready) return Promise.resolve();
  return loading ??= readSavedConnection()
    .then(saved => useCrossDeskForm.setState(saved))
    .catch(() => useCrossDeskForm.setState({ error: '无法读取已保存的连接信息，请重新输入。' }))
    .finally(() => {
      loading = undefined;
      useCrossDeskForm.setState({ ready: true });
    });
}

/**
 * 手动连接和自动连接共用一个请求，避免重复创建远程会话。
 * @returns {Promise<boolean>} 是否已建立可用的远程连接。
 */
export function connectCrossDesk(): Promise<boolean> {
  if (connecting) return connecting;
  const { deviceId, password, remember } = useCrossDeskForm.getState();
  const id = deviceId.trim();
  if (!id || !password) return Promise.resolve(false);

  useCrossDeskForm.setState({ busy: true, error: '' });
  connecting = remoteController.connect({ deviceId: id, password }).then(async () => {
    // 保存失败不应中断已经建立的远程会话。
    try {
      await saveConnection(id, password, remember);
    } catch {
      toast.warning('已连接，但无法保存连接信息。');
    }
    if (!remoteController.getState().connected) throw new Error('远程桌面已断开，请重新连接。');
    const { prompt } = useCrossDeskForm.getState();
    useCrossDeskForm.setState({ prompt: null });
    prompt?.(true);
    return true;
  }).catch(error => {
    // CrossDesk iframe 与当前页面使用不同的 Error 构造器。
    useCrossDeskForm.setState({ error: typeof error?.message === 'string' ? error.message : '连接失败，请重试。' });
    return false;
  }).finally(() => {
    connecting = undefined;
    useCrossDeskForm.setState({ busy: false });
  });
  return connecting;
}

/**
 * 在占用运行实例前检查真实连接，自动连接失败时等待用户修正凭据。
 * @returns {Promise<boolean>} 连接成功后继续启动，取消或已有任务等待时返回 false。
 */
export async function ensureCrossDeskConnection(): Promise<boolean> {
  if (useCrossDeskForm.getState().prompt) return false;
  if (!connecting && remoteController.getState().connected) return true;
  await loadCrossDeskForm();
  if (await connectCrossDesk()) return true;
  if (useCrossDeskForm.getState().prompt) return false;
  return new Promise<boolean>(prompt => useCrossDeskForm.setState({ prompt }));
}

/**
 * 取消等待中的启动请求，并中止弹窗发起的连接。
 * @returns {void}
 */
export function cancelCrossDeskPrompt(): void {
  const { prompt, busy } = useCrossDeskForm.getState();
  if (!prompt) return;
  useCrossDeskForm.setState({ prompt: null });
  if (busy && !remoteController.getState().connected) remoteController.disconnect();
  prompt(false);
}
