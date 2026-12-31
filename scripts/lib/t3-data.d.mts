export function expandHome(value: string, homeDir: string): string;
export function defaultT3Home(env?: NodeJS.ProcessEnv, homeDir?: string): string;
export function hasT3Marker(dir: string): boolean;
export function resolveT3DataDir(homeDir: string, configured: string | undefined, env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform): string;
export function usesFrontend(t3DataDir: string | undefined, folder: string): boolean | null;
export function unusedFrontendFolder(named: readonly string[] | null, folder: string): boolean;
