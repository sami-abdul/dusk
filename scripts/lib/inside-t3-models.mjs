/**
 * T3's device view has 3D models of iPhones and an iPad. Apple made them, and T3's own list of their sources,
 * `models/sources.json`, says that no license to hand them on is known. So no build has them. T3 then shows these
 * devices as every other one: flat, or in the plain shape that it draws itself.
 */
import fs from 'node:fs';
import path from 'node:path';

const WEB = 'apps/web';
const FOLDER = `${WEB}/src/components/device`;
/** The one file of T3's that names the models. */
export const MODELS_FILE = `${FOLDER}/deviceModels.ts`;
export const isModel = (name) => /\.(glb|gltf|usdz)$/i.test(name);

const IMPORT = /^import (\w+) from "\.\/models\/[\w.-]+\?url";$/gm;
const PICK = 'resolveDeviceModelId(platform, name)';

const modelsIn = (root) => ['src', 'public'].map((name) => path.join(root, WEB, name)).filter((folder) => fs.existsSync(folder))
  .flatMap((folder) => fs.readdirSync(folder, { recursive: true, withFileTypes: true })).filter((one) => !one.isDirectory() && isModel(one.name))
  .map((one) => path.join(one.parentPath, one.name));

/** How the models go out of T3's source: `why` they cannot, or `leave`, which takes them out. */
export function withoutModels(root) {
  const models = modelsIn(root);
  if (!models.length) return { leave() {} };
  const other = models.find((file) => path.dirname(file) !== path.join(root, FOLDER, 'models'));
  if (other) return { why: `T3 Code has a 3D model at ${path.relative(root, other)} now` };
  const file = path.join(root, MODELS_FILE);
  const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const text = before.replace(IMPORT, 'const $1 = "";').replaceAll(PICK, 'noModel()');
  if (!before.includes(PICK) || /\.(glb|gltf|usdz)\b/.test(text)) return { why: `${MODELS_FILE} no longer has the place where the 3D models are left out` };
  return {
    leave() {
      fs.writeFileSync(file, `${text}\n// The models are not in this build: nobody has a license to hand them on.\nfunction noModel(): DeviceModelSource["id"] | null {\n  return null;\n}\n`);
      for (const model of models) fs.rmSync(model);
    },
  };
}
