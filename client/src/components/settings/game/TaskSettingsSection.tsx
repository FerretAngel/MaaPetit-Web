/** 在设置页呈现项目清单中的全局选项，按宿主选择可用的推理设备。 */
import { useTranslation } from 'react-i18next';
import { browserInference, useInferenceBackend } from '@/browser-host/inference';
import { isBrowserHost } from '@/browser-host/mode';
import { SwitchButton } from '@/components/FormControls';
import { GameLanguageNotice } from '@/components/ui/GameLanguageNotice';
import { useSettingMatch } from '@/components/settings/settingFilter';
import { DisclosureSummary } from '@/components/ui/Disclosure';
import { useAppStore } from '@/stores/appStore';
import { isWindowsOS } from '@/utils/paths';
import { getInterfaceLangKey } from '@/i18n';
import { OptionEditor } from '../../OptionEditor';
import { HelpTip } from '@/components/ui/HelpTip';

function resolveSettingsText(
  text: string | undefined,
  fallback: string | undefined,
  translations: Record<string, string>,
): string {
  if (!text) return fallback || '';
  if (!text.startsWith('$')) return text;
  const key = text.slice(1);
  return translations[key] || key;
}

const defaultPickupFilters = new Set([
  'AssistPickupAllowPick', 'AssistPickupAllowHarvest', 'AssistPickupAllowSnowball', 'AssistPickupAllowOpen',
]);

/**
 * 复用全局开关，网页中不显示 Windows 显卡选择器。
 * @returns {JSX.Element} 下次启动的偏好与最近实际推理后端。
 */
function BrowserInferenceSetting() {
  const { t } = useTranslation();
  const option = useAppStore(state => state.globalOptionValues.DirectMLAcceleration);
  const setOption = useAppStore(state => state.setGlobalOptionValue);
  const backend = useInferenceBackend();
  const enabled = browserInference(option).provider === 'webgpu';
  const label = t('pages.gpu');
  const device = backend?.provider === 'wasm'
    ? t('pages.cpu', { threads: backend.threads })
    : backend?.software ? t('pages.softwareGpu') : 'WebGPU';

  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0 space-y-1">
        <div className="text-sm text-text-primary">{label}</div>
        <p className="text-xs leading-5 text-text-secondary">{t('pages.gpuHint')}</p>
        <p role="status" className="text-xs leading-5 text-text-secondary">
          {backend ? t('pages.lastBackend', { device }) : t('pages.pendingBackend')}
          {backend?.reason && ' · ' + t('pages.gpuReason.' + backend.reason)}
        </p>
      </div>
      <SwitchButton
        ariaLabel={label}
        value={enabled}
        onChange={value => setOption('DirectMLAcceleration', { type: 'switch', value })}
      />
    </div>
  );
}

function TaskOptionCard({ optionKey, instanceId }: { optionKey: string; instanceId?: string }) {
  return (
    <div className="px-4 py-3 border-t border-border first:border-t-0">
      {isBrowserHost() && optionKey === 'DirectMLAcceleration'
        ? <BrowserInferenceSetting />
        : <OptionEditor instanceId={instanceId} optionKey={optionKey} globalScope />}
      {defaultPickupFilters.has(optionKey) && <GameLanguageNotice evidence="chinese-text" />}
    </div>
  );
}

interface TaskSettingsProps {
  sectionNames: readonly string[];
  includeOption?: (key: string) => boolean;
  embedded?: boolean;
  /** The search key of the card these rows sit in: a search that finds the card shows its rows too. */
  cardKey?: string;
  /** Optional card heading override when a single interface section is split across pages. */
  titleOverride?: string;
}
export function TaskSettingsSection({ sectionNames, includeOption, embedded, cardKey, titleOverride }: TaskSettingsProps) {
  const show = useSettingMatch();
  const project = useAppStore((state) => state.projectInterface);
  const backendOS = useAppStore((state) => state.backendOS);
  const translations =
    useAppStore((state) => state.interfaceTranslations[getInterfaceLangKey(state.language)]) ?? {};
  const instanceId = useAppStore((state) => state.activeInstanceId);
  const controller =
    useAppStore(
      (state) => state.instances.find((i) => i.id === state.activeInstanceId)?.controllerName,
    ) ?? project?.controller[0]?.name;
  return (
    <>
      {project?.setting?.map((section) => {
        if (!sectionNames.includes(section.name)) return null;
        if (section.name === 'macos_host' && controller !== 'petit_macos') return null;
        const keys = (section.option ?? []).filter(
          (key) =>
            project.option?.[key] &&
            (show(key) || (cardKey !== undefined && show(cardKey))) &&
            (!includeOption || includeOption(key)) &&
            (isWindowsOS(backendOS) || (key !== 'TaskKeepAwake' && key !== 'TaskUidMask')),
        );
        if (!keys.length) return null;
        const rows = keys.map((key) => (
          <TaskOptionCard key={key} optionKey={key} instanceId={instanceId ?? undefined} />
        ));
        if (embedded) {
          return <div key={section.name} className="border-b border-border last:border-b-0">{rows}</div>;
        }
        const description = resolveSettingsText(section.description, undefined, translations);
        return (
          <details key={section.name} open={!show() || (section.default_expand ?? true)} className="mp-card">
            <DisclosureSummary className="px-4 py-3 text-sm font-semibold text-text-primary">
              {titleOverride ?? resolveSettingsText(section.label, section.name, translations)}{' '}
              {section.name === 'rhythm_assist' && <GameLanguageNotice evidence="required" />}
              {description && <HelpTip alwaysVisible content={description} />}
            </DisclosureSummary>
            <div className="border-t border-border">{rows}</div>
          </details>
        );
      })}
    </>
  );
}
