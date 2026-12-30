/** 验证静态部署不会向缺失的本地接口发送通知或请求图标，并限制隔离重载次数。 */
import { afterEach, expect, it, vi } from 'vitest';
import { ensurePagesIsolation } from '@/browser-host/pagesIsolation';
import { hostFetch } from '@/browser-host/hostFetch';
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
