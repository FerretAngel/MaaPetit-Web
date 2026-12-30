/** 在浏览器页面上复用 CrossDesk 的实时画面，不接管键鼠和音频。 */
import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronUp, GripHorizontal, Maximize, Minimize, Monitor } from 'lucide-react';
import clsx from 'clsx';
import { remoteController } from '../../../web-adapters/remote-io';

/**
 * 在连接期间显示预览。仅在流或连接改变时刷新，解码由 video 元素负责。
 * @returns {JSX.Element | null} 悬浮窗，断开时卸载。
 */
export function CrossDeskPreview() {
  const [stream, setStream] = useState<HTMLMediaElement['srcObject']>(null);
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    const unsubscribe = remoteController.subscribe(state => {
      setConnected(state.connected);
      setStream(state.connected ? remoteController.getVideo()?.srcObject ?? null : null);
    });
    return () => { unsubscribe(); };
  }, []);

  return connected ? createPortal(<PreviewWindow stream={stream} />, document.body) : null;
}

/**
 * 处理拖动、收起及全屏切换，原始视频轨道的生命周期由远程控制器管理。
 * @param {object} props 预览参数。
 * @param {HTMLMediaElement['srcObject']} props.stream 远程视频源，首帧到达前可能为空。
 * @returns {JSX.Element} 可移动的静音预览。
 */
function PreviewWindow({ stream }: { stream: HTMLMediaElement['srcObject'] }) {
  const panel = useRef<HTMLElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const [position, setPosition] = useState({ right: 16, bottom: 16 });
  const [collapsed, setCollapsed] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    const element = video.current;
    if (!element) return;
    setPlaying(false);
    element.srcObject = stream;
    return () => { element.srcObject = null; };
  }, [stream]);

  useEffect(() => {
    // 原生全屏可通过 Esc 或浏览器控件退出，受限浏览器使用页面全屏。
    const sync = () => setFullscreen(document.fullscreenElement === panel.current);
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.fullscreenElement) setFullscreen(false);
    };
    document.addEventListener('fullscreenchange', sync);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('fullscreenchange', sync);
      document.removeEventListener('keydown', escape);
    };
  }, []);

  /**
   * 在当前窗口与全屏预览间切换。
   * @returns {Promise<void>} 浏览器拒绝进入原生全屏时改用页面全屏。
   */
  async function toggleFullscreen() {
    if (fullscreen) {
      if (document.fullscreenElement === panel.current) await document.exitFullscreen();
      else setFullscreen(false);
      return;
    }
    setCollapsed(false);
    try {
      await panel.current?.requestFullscreen();
    } catch {
      setFullscreen(true);
    }
  }

  /**
   * 从标题栏开始拖动，记录指针到窗口右下角的偏移。
   * @param {PointerEvent<HTMLDivElement>} event 标题栏按下事件。
   * @returns {void}
   */
  function startDrag(event: PointerEvent<HTMLDivElement>) {
    if (!panel.current || fullscreen || !event.isPrimary || event.button !== 0) return;
    const rect = panel.current.getBoundingClientRect();
    drag.current = { id: event.pointerId, x: rect.right - event.clientX, y: rect.bottom - event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  /**
   * 限制拖动范围，避免窗口移出可视区域。
   * @param {PointerEvent<HTMLDivElement>} event 指针移动事件。
   * @returns {void}
   */
  function move(event: PointerEvent<HTMLDivElement>) {
    if (!panel.current || drag.current?.id !== event.pointerId) return;
    const { offsetWidth, offsetHeight } = panel.current;
    setPosition({
      right: Math.max(8, Math.min(innerWidth - offsetWidth - 8, innerWidth - event.clientX - drag.current.x)),
      bottom: Math.max(8, Math.min(innerHeight - offsetHeight - 8, innerHeight - event.clientY - drag.current.y)),
    });
  }

  // 展开和窗口缩放后仍保留可拖动的标题栏。
  const width = collapsed ? 'min(208px, 100vw - 16px)' : 'min(360px, 62dvh, 100vw - 16px)';
  const height = collapsed ? '40px' : `(40px + ${width} * 9 / 16)`;
  const expandLabel = fullscreen ? '退出全屏' : '全屏预览';
  const foldLabel = collapsed ? '展开预览' : '收起预览';
  return (
    <aside ref={panel} aria-label="远程桌面预览"
      className={clsx('fixed flex flex-col overflow-hidden bg-bg-elevated text-text-primary',
        fullscreen ? 'inset-0 z-[160]' : 'z-[110] rounded-lg shadow-xl')}
      style={fullscreen ? undefined : {
        width,
        right: `clamp(8px, ${position.right}px, 100vw - ${width} - 8px)`,
        bottom: `clamp(8px, ${position.bottom}px, 100dvh - ${height} - 8px)`,
      }}>
      <div className="flex items-center gap-1 px-2 h-10 shrink-0">
        <div className={clsx('flex h-full flex-1 min-w-0 items-center gap-2 pl-1 select-none',
          !fullscreen && 'cursor-grab active:cursor-grabbing touch-none')}
          onPointerDown={startDrag} onPointerMove={move} onLostPointerCapture={() => { drag.current = null; }}>
          <Monitor className="size-4 text-text-secondary" />
          <span className="text-body font-medium truncate">CrossDesk</span>
          {!fullscreen && !collapsed && <GripHorizontal aria-hidden className="absolute left-1/2 -translate-x-1/2 size-4 text-text-muted" />}
        </div>
        {!fullscreen && <button type="button" className="mp-icon-btn" aria-label={foldLabel} title={foldLabel}
          aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}>
          {collapsed ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
        </button>}
        <button type="button" className="mp-icon-btn" aria-label={expandLabel} title={expandLabel}
          onClick={() => void toggleFullscreen()}>
          {fullscreen ? <Minimize className="size-4" /> : <Maximize className="size-4" />}
        </button>
      </div>
      <div className={clsx('relative bg-black min-h-0', collapsed && 'hidden', fullscreen ? 'flex-1' : 'aspect-video')}
        onDoubleClick={() => void toggleFullscreen()}>
        <video ref={video} autoPlay muted playsInline className="absolute inset-0 size-full object-contain"
          onPlaying={() => setPlaying(true)} onWaiting={() => setPlaying(false)} />
        {!playing && <span role="status" className="absolute inset-0 grid place-items-center text-body text-white">等待远程画面…</span>}
      </div>
    </aside>
  );
}
