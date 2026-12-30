/** 验证静态部署不会向缺失的本地接口发送通知或请求图标，并限制隔离重载次数。 */
import { afterEach, expect, it, vi } from 'vitest';
import { browserInference, updateInferenceBackend, useInferenceBackend } from '@/browser-host/inference';
import { ensurePagesIsolation, preloadRuntimeAssets } from '@/browser-host/pagesIsolation';
import { hostFetch } from '@/browser-host/hostFetch';
import { apiPost } from '@/utils/backendApi';
import { resolveAggregatorItemIcons } from '@/components/aggregator/aggregatorIcons';
import { resolveHandbookIcon } from '@/utils/handbookIcons';

vi.mock('@/browser-host/mode', () => ({ isPages: true, isBrowserHost: () => true }));

afterEach(() => vi.unstubAllGlobals());

it('隔离已由服务器提供时，直接使用页面并清除首访标记', async () => {
  const removeItem = vi.fn();
  vi.stubGlobal('window', { crossOriginIsolated: true });
  vi.stubGlobal('sessionStorage', { removeItem });
  await ensurePagesIsolation();
  expect(removeItem).toHaveBeenCalledOnce();
});

it('自动刷新后隔离仍不可用时，不再注册或重载', async () => {
  const register = vi.fn();
  vi.stubGlobal('window', { isSecureContext: true });
  vi.stubGlobal('navigator', { serviceWorker: { register } });
  vi.stubGlobal('sessionStorage', { getItem: () => '1', removeItem: vi.fn() });
  await expect(ensurePagesIsolation()).rejects.toThrow('跨源隔离');
  expect(register).not.toHaveBeenCalled();
});

it('静态托管下拦截通知接口，保留原有的无图标展示逻辑', async () => {
  const location = new URL('https://example.org/MaaPetit-Web/');
  const request = vi.fn();
  vi.stubGlobal('location', location);
  vi.stubGlobal('window', { location });
  vi.stubGlobal('fetch', request);
  for (const path of ['/api/notifications/test', '/api/notifications/qq/start']) {
    const response = await hostFetch(path, { method: 'POST' });
    expect(response.status).toBe(503);
  }
  expect(request).not.toHaveBeenCalled();
  expect(resolveAggregatorItemIcons('shop', '草莓')).toEqual([]);
  expect(resolveHandbookIcon('草莓')).toBeNull();
});


it('服务器已提供隔离时仍可预取，优先通知正在安装的新版 Worker', async () => {
  const postMessage = vi.fn();
  const old = vi.fn();
  const register = vi.fn().mockResolvedValue({ active: { postMessage: old }, installing: { postMessage } });
  vi.stubGlobal('window', { isSecureContext: true, crossOriginIsolated: true });
  vi.stubGlobal('document', { querySelector: () => ({ content: 'new-digest' }) });
  vi.stubGlobal('navigator', { serviceWorker: { register } });
  await preloadRuntimeAssets();
  expect(register).toHaveBeenCalledWith('/pages-isolation.js?v=new-digest', { scope: '/', updateViaCache: 'none' });
  expect(postMessage).toHaveBeenCalledWith('preload-runtime');
  expect(old).not.toHaveBeenCalled();
});

it('浏览器推理偏好复用开关，实际后端以 Worker 通知为准，重复通知不触发重绘', () => {
  expect(browserInference().provider).toBe('wasm');
  expect(browserInference({ type: 'switch', value: false }).provider).toBe('wasm');
  expect(browserInference({ type: 'switch', value: true }).provider).toBe('webgpu');
  const backend = { type: 'backend', provider: 'wasm', threads: 3, reason: 'software-adapter' };
  const changed = vi.fn();
  const unsubscribe = useInferenceBackend.subscribe(changed);
  updateInferenceBackend(backend);
  updateInferenceBackend({ ...backend, model: 'other' });
  updateInferenceBackend({ type: 'completed' });
  expect(changed).toHaveBeenCalledOnce();
  expect(useInferenceBackend.getState()).toMatchObject({ provider: 'wasm', threads: 3, reason: 'software-adapter' });
  updateInferenceBackend({ type: 'backend', provider: 'webgpu', software: true });
  expect(useInferenceBackend.getState()).toMatchObject({ provider: 'webgpu', software: true, reason: undefined });
  unsubscribe();
  useInferenceBackend.setState(null, true);
});


it('站内资源加载失败直接显示静态文件路径，其他 API 保留状态码和响应', async () => {
  const location = new URL('https://example.org/MaaPetit-Web/');
  vi.stubGlobal('window', { location });
  vi.stubGlobal('location', location);
  const reason = '任务资源加载失败（HTTP 503） /MaaPetit-Web/runtime-assets/python.zip';
  vi.doMock('@/browser-host/host', () => ({
    browserHostFetch: () => Response.json({ error: reason }, { status: 400 }),
  }));
  try {
    await expect(apiPost('/maa/instances/test/resource/load')).rejects.toMatchObject({
      message: reason, status: 400,
    });
    await expect(apiPost('/maa/instances/test/connect')).rejects.toThrow(
      'API POST /maa/instances/test/connect failed (400)',
    );
  } finally {
    vi.doUnmock('@/browser-host/host');
  }
});
