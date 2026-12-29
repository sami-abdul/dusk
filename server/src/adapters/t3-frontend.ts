import fs from 'node:fs';
import path from 'node:path';

/**
 * Whether T3's desktop app is set to the interface in `folder`, from the settings file that it writes when a person
 * chooses one or goes back to its own. Its stable and its nightly app share that file. Null when T3 does not say.
 */
export function usesFrontend(t3DataDir: string | undefined, folder: string): boolean | null {
  if (!t3DataDir) return null;
  try {
    const { customFrontend } = JSON.parse(fs.readFileSync(path.join(t3DataDir, 'desktop-settings.json'), 'utf8')) as { customFrontend?: { directory?: unknown } | null };
    const chosen = customFrontend?.directory;
    // T3 keeps the path with every link in it resolved.
    return typeof chosen === 'string' && path.resolve(chosen) === (fs.existsSync(folder) ? fs.realpathSync(folder) : path.resolve(folder));
  } catch {
    return null;
  }
}
