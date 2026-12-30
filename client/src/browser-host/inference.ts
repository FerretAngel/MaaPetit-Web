/** 将原有全局加速选项映射到浏览器引擎，保留最近一次会话的真实后端。 */
import { create } from 'zustand';
import type { OptionValue } from '@/types/interface';

/** 运行时报告的推理状态，不随用户偏好持久化。 */
interface Backend {
  /** 当前模型实际使用的执行器。 */
  provider: 'wasm' | 'webgpu';
  /** CPU 推理线程数。 */
  threads: number;
  /** 是否使用软件模拟的 WebGPU 设备。 */
  software: boolean;
  /** 请求 WebGPU 时回退的原因。 */
  reason?: string;
}

export const useInferenceBackend = create<Backend | null>(() => null);

/**
 * 读取原有开关。保持默认关闭，CPU 线程数由执行环境决定。
 * @param {OptionValue | undefined} option 全局 DirectMLAcceleration 选项。
 * @returns {{provider: 'wasm' | 'webgpu'}} 任务启动时的引擎参数。
 */
export function browserInference(option?: OptionValue) {
  return { provider: option?.type === 'switch' && option.value ? 'webgpu' as const : 'wasm' as const };
}

/**
 * 仅处理运行时实际建立会话后的通知，不根据开关或 GPU API 猜测后端。
 * @param {Record<string, unknown>} event 浏览器运行时事件。
 * @returns {void}
 */
export function updateInferenceBackend(event: Record<string, unknown>) {
  if (event.type !== 'backend' || (event.provider !== 'webgpu' && event.provider !== 'wasm')) return;
  const next: Backend = {
    provider: event.provider,
    threads: Number(event.threads) || 1,
    software: event.software === true,
    reason: typeof event.reason === 'string' ? event.reason : undefined,
  };
  const previous = useInferenceBackend.getState();
  if (previous && previous.provider === next.provider && previous.threads === next.threads &&
      previous.software === next.software && previous.reason === next.reason) return;
  useInferenceBackend.setState(next, true);
}
