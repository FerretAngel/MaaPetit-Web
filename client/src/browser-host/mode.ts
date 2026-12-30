/** 浏览器构建模式与同一站点内的静态资源路径。 */
export const isBrowserHost = () => import.meta.env.MODE === 'browser-local';
export const browserRepository = 'https://github.com/FerretAngel/MaaPetit-Web';
export const isPages = import.meta.env.MAAPETIT_PAGES === true;
export const projectRoot = import.meta.env.BASE_URL + 'maapetit-project';
export const runtimeRoot = import.meta.env.BASE_URL + 'runtime-assets';

/** Only the original operating-system process actions are unsupported. */
export const isBrowserProcessTask = (name: string | undefined) => isBrowserHost() && (name === 'start_game' || name === 'close_game');
