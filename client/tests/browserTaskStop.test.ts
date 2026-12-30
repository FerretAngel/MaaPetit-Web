/** 验证浏览器队列区分用户停止和会话终止，连接诊断不刷屏。 */
import { expect, it, vi } from 'vitest';
import { browserHostFetch } from '@/browser-host/host';
import { subscribeHostEvents } from '@/browser-host/events';

const mock = vi.hoisted(() => ({
  remote: { connected: true, phase: 'connected', networkReady: true, width: 1280 },
  changed: () => {},
  run: vi.fn(async (_entry, _overrides, { signal }) => {
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    return { state: 'cancelled' };
  }),
  files: new Map<string, Uint8Array>(),
}));

vi.mock('../../web-adapters/remote-io', () => ({
  remoteController: {
    getState: () => mock.remote,
    subscribe: (handler: Function) => {
      mock.changed = () => handler(mock.remote);
      mock.changed();
    },
  },
}));
vi.mock('@/browser-host/mode', () => ({
  isPages: true, isBrowserHost: () => true, projectRoot: '', runtimeRoot: '/mock',
}));
vi.mock('/mock/runtime/index.mjs', () => ({
  createBrowserRuntimeHost: () => ({ setInference: vi.fn(), runTask: mock.run }),
}));
vi.mock('@/stores/appStore', () => ({ useAppStore: { getState: () => ({ globalOptionValues: {} }) } }));
vi.mock('@/services/configService', () => ({ sanitizeCredentialBackup: vi.fn() }));
vi.mock('@/browser-host/workspace', () => ({
  createWorkspace: () => ({
    update: async (key: string, change: Function) => mock.files.set(key, change(mock.files.get(key))),
  }),
}));

it.each(['manual', 'disconnected'])('浏览器停止原因 %s', async reason => {
  vi.stubGlobal('location', { href: 'http://localhost/' });
  const messages: string[] = [];
  const unsubscribe = subscribeHostEvents(event => {
    if (event.type === 'maa-callback') messages.push(event.payload.message);
    if (event.type === 'maa-agent-output') messages.push(event.payload.line);
  });
  try {
    const path = '/api/maa/instances/instance-1/tasks/';
    const tasks = ['one', 'two'].map(entry => ({ entry, selected_task_id: entry }));
    mock.run.mockClear();
    const response = await browserHostFetch(path + 'run', { method: 'POST', body: JSON.stringify({ tasks }) });
    expect(response.status).toBe(200);
    await vi.waitFor(() => expect(mock.run).toHaveBeenCalledOnce());
    const previous = mock.files.get('logs/browser-connection.json');
    mock.remote.width += 128;
    mock.changed();
    expect(mock.files.get('logs/browser-connection.json')).toBe(previous);
    mock.remote.networkReady = false;
    mock.changed();
    expect(messages).toEqual([]);
    if (reason === 'manual') await browserHostFetch(path + 'stop', { method: 'POST' });
    else {
      Object.assign(mock.remote, { connected: false, phase: 'disconnected' });
      mock.changed();
    }
    const stopped = reason === 'manual';
    await vi.waitFor(() => expect(messages).toEqual(Array(2).fill(stopped ? 'Tasker.Task.Stopped' : 'Tasker.Task.Failed')));
    const history = JSON.parse(new TextDecoder().decode(mock.files.get('logs/browser-run-history.json')));
    expect(history[0].outcome).toBe(stopped ? 'stopped' : 'failed');
    const state = await (await browserHostFetch('/api/maa/state')).json();
    const run = state.instances['instance-1'].task_run_state;
    expect(run.overall_status).toBe(stopped ? null : 'Failed');
    expect(Object.values(run.statuses)).toEqual(Array(2).fill(stopped ? 'idle' : 'failed'));
  } finally {
    unsubscribe();
    Object.assign(mock.remote, { connected: true, networkReady: true, phase: 'connected' });
    mock.changed();
    vi.unstubAllGlobals();
  }
});
