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

function usualDataDirs(homeDir, platform) {
  const fallback = path.join(homeDir, '.t3', 'userdata');
  return [
    fallback,
    ...(platform === 'darwin'
      ? // `t3code` and `t3code-v2` there are T3's Electron profiles, not its data folder.
        ['T3 Code', 't3-code'].map((name) => path.join(homeDir, 'Library', 'Application Support', name, 'userdata'))
      : []),
  ];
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
  const candidates = usualDataDirs(homeDir, platform);
  return candidates.find(hasT3Marker) ?? candidates[0];
}

/** T3's choice: a folder, false for the bundled interface or a server, null for an unknown choice. */
function frontendIn(data) {
  const settings = JSON.parse(fs.readFileSync(path.join(data, 'desktop-settings.json'), 'utf8'));
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return null;
  const chosen = settings.customFrontend;
  if (chosen == null) return false;
  if (typeof chosen.directory === 'string' && path.isAbsolute(chosen.directory)) return chosen.directory;
  return chosen.directory === undefined && typeof chosen.server === 'string' && chosen.server.trim() ? false : null;
}

/** Whether this T3 shows exactly the current build. T3 records the resolved path. */
export function usesFrontend(t3DataDir, folder) {
  if (!t3DataDir) return null;
  try {
    const chosen = frontendIn(t3DataDir);
    if (typeof chosen !== 'string') return chosen;
    return path.resolve(chosen) === (fs.existsSync(folder) ? fs.realpathSync(folder) : path.resolve(folder));
  } catch {
    return null;
  }
}

/** Removal needs a definite answer from every known T3, for the whole tree rather than just the current build. */
export function unusedFrontendFolder(named, folder) {
  if (!named) return false;
  try {
    const root = fs.realpathSync(folder);
    const inside = (dir) => dir === root || dir.startsWith(root + path.sep);
    let found = false;
    for (const data of new Set([...named, ...usualDataDirs(os.homedir(), process.platform)])) {
      if (!fs.lstatSync(path.join(data, 'desktop-settings.json'), { throwIfNoEntry: false })) {
        // T3 writes the file when a person chooses a frontend. Without it a known profile uses the bundled one.
        if (hasT3Marker(data)) found = true;
        else if (named.includes(data)) return false;
        continue;
      }
      found = true;
      const chosen = frontendIn(data);
      if (chosen === null) return false;
      if (chosen === false) continue;
      if (inside(path.resolve(chosen)) || inside(fs.realpathSync(chosen))) return false;
    }
    return found;
  } catch {
    // An unreadable settings file or a path that cannot be resolved is no permission to delete.
    return false;
  }
}
