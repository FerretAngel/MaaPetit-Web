// The ordinary Tauri and hosted WebUI builds keep their original transports.
export const isBrowserHost = () => import.meta.env.MODE === 'browser-local';
export const projectRoot = '/maapetit-project';

/** Only the original operating-system process actions are unsupported. */
export const isBrowserProcessTask = (name: string | undefined) => isBrowserHost() && (name === 'start_game' || name === 'close_game');
