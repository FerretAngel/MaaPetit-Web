import type { WsMessage } from '@/services/wsService';
const listeners = new Set<(message: WsMessage) => void>();
export function subscribeHostEvents(listener: (message: WsMessage) => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function emitHostEvent(message: WsMessage): void {
  for (const listener of [...listeners]) listener(message);
}
