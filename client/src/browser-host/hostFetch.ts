import { isBrowserHost } from './mode';

/** The original HTTP client keeps parsing its original response contract.
 * Only this explicitly selected browser target resolves the API in-process.
 */
export async function hostFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  if (!isBrowserHost()) return init === undefined ? fetch(input) : fetch(input, init);
  const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
  if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return fetch(input, init);
  if (url.pathname.startsWith('/api/notifications/qq/') || url.pathname === '/api/notifications/test') {
    return fetch(input, init);
  }
  const { browserHostFetch } = await import('./host');
  return browserHostFetch(input, init);
}
