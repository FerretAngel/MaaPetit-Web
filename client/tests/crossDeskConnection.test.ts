/** 检查浏览器任务的连接复用、自动登录和手动重试。 */
import { beforeEach, expect, it, vi } from 'vitest';
import { remoteController } from '../../web-adapters/remote-io';
import {
  cancelCrossDeskPrompt, connectCrossDesk, ensureCrossDeskConnection, useCrossDeskForm,
} from '@/browser-host/crossDeskConnection';
import { readSavedConnection, saveConnection } from '@/browser-host/connectionCredentials';

vi.mock('@/browser-host/connectionCredentials', () => ({
  readSavedConnection: vi.fn().mockResolvedValue({ deviceId: 'saved', password: '123456', remember: true }),
  saveConnection: vi.fn(),
}));

beforeEach(() => {
  useCrossDeskForm.setState({ ...useCrossDeskForm.getInitialState(), ready: true });
  vi.clearAllMocks();
});

it('已连接时不读取或重发密码', async () => {
  vi.spyOn(remoteController, 'getState').mockReturnValue({ ...remoteController.getState(), connected: true });
  expect(await ensureCrossDeskConnection()).toBe(true);
  expect(readSavedConnection).not.toHaveBeenCalled();
});

it('复用本机保存的凭据，自动连接成功后直接继续', async () => {
  useCrossDeskForm.setState({ ready: false });
  const current = remoteController.getState();
  vi.spyOn(remoteController, 'getState').mockReturnValueOnce(current).mockReturnValue({ ...current, connected: true });
  const connect = vi.spyOn(remoteController, 'connect').mockResolvedValue();
  expect(await ensureCrossDeskConnection()).toBe(true);
  expect(connect).toHaveBeenCalledWith({ deviceId: 'saved', password: '123456' });
  expect(useCrossDeskForm.getState().prompt).toBeNull();
});

it('缺少密码时等待输入，取消后不启动任务', async () => {
  const connect = vi.spyOn(remoteController, 'connect');
  const pending = ensureCrossDeskConnection();
  await vi.waitFor(() => expect(useCrossDeskForm.getState().prompt).toBeTruthy());
  cancelCrossDeskPrompt();
  expect(await pending).toBe(false);
  expect(connect).not.toHaveBeenCalled();
});

it('自动连接失败后在原弹窗修正密码，重复提交只连接一次', async () => {
  useCrossDeskForm.setState({ deviceId: 'demo', password: '123455' });
  const current = remoteController.getState();
  vi.spyOn(remoteController, 'getState').mockReturnValueOnce(current).mockReturnValue({ ...current, connected: true });
  const connect = vi.spyOn(remoteController, 'connect')
    .mockRejectedValueOnce({ message: '远端拒绝连接' }).mockResolvedValue();
  const pending = ensureCrossDeskConnection();
  await vi.waitFor(() => expect(useCrossDeskForm.getState().error).toBe('远端拒绝连接'));
  useCrossDeskForm.setState({ password: '123456' });
  await Promise.all([connectCrossDesk(), connectCrossDesk()]);
  expect(await pending).toBe(true);
  expect(connect).toHaveBeenCalledTimes(2);
  expect(saveConnection).toHaveBeenCalledWith('demo', '123456', false);
  expect(useCrossDeskForm.getState().prompt).toBeNull();
});
