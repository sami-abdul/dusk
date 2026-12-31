/** The server and the removal command must agree about which interface T3 uses. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Files T3 writes into its data folder. A folder that holds one of them is T3's. */
const T3_MARKERS = ['environment-id', 'server-runtime.json', 'statev2.sqlite'];

/** `~` and `~/...` as T3 itself reads them. Any other path is used as it is. */
export function expandHome(value, homeDir) {
  if (value === '~') return homeDir;
  return value.startsWith('~/') ? path.join(homeDir, value.slice(2)) : value;
}

/**
 * The folder T3 and its tools use when no folder is named to them: `$T3CODE_HOME`, else `~/.t3`.
 * Its `userdata` holds T3's runtime state.
 */
export function defaultT3Home(env = process.env, homeDir = os.homedir()) {
  const t3Home = env.T3CODE_HOME?.trim();
  return t3Home ? expandHome(t3Home, homeDir) : path.join(homeDir, '.t3');
}

export function hasT3Marker(dir) {
  return T3_MARKERS.some((name) => {
    try {
      return fs.statSync(path.join(dir, name)).isFile();
    } catch {
      return false;
    }
  });
}

/**
 * T3's data folder. `T3_DATA_DIR` or the settings file name it outright, and `T3CODE_HOME` moves it
 * the way T3 does. Otherwise it is the first of T3's default folder and, on macOS, the T3 Code
 * application folders that holds one of T3's own files. These are fixed paths, never a search, and
 * with no match T3's default is kept, so T3 can create it later.
 */
export function resolveT3DataDir(
  homeDir,
  configured,
  env = process.env,
  platform = process.platform
) {
  // The settings file is written by hand and read without a schema.
  const explicit = env.T3_DATA_DIR?.trim() || (typeof configured === 'string' ? configured.trim() : '');
  if (explicit) return expandHome(explicit, homeDir);
  if (env.T3CODE_HOME?.trim()) return path.join(defaultT3Home(env, homeDir), 'userdata');
  const fallback = path.join(homeDir, '.t3', 'userdata');
  const candidates = [
    fallback,
    ...(platform === 'darwin'
      ? // `t3code` and `t3code-v2` there are T3's Electron profiles, not its data folder.
        ['T3 Code', 't3-code'].map((name) => path.join(homeDir, 'Library', 'Application Support', name, 'userdata'))
      : []),
  ];
  return candidates.find(hasT3Marker) ?? fallback;
}

/**
 * Whether T3's desktop app is set to the interface in `folder`, from the settings file that it writes when a person
 * chooses one or goes back to its own. Its stable and its nightly app share that file. Null when T3 does not say.
 */
export function usesFrontend(t3DataDir, folder) {
  if (!t3DataDir) return null;
  try {
    const settings = JSON.parse(fs.readFileSync(path.join(t3DataDir, 'desktop-settings.json'), 'utf8'));
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return null;
    if (settings.customFrontend == null) return false;
    const chosen = settings.customFrontend.directory;
    if (typeof chosen !== 'string' || !path.isAbsolute(chosen)) return null;
    // T3 keeps the path with every link in it resolved.
    return path.resolve(chosen) === (fs.existsSync(folder) ? fs.realpathSync(folder) : path.resolve(folder));
  } catch {
    return null;
  }
}
