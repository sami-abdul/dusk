// Turns pictures into webp. One that cannot be turned stays as it is.
import fs from 'node:fs';
import { createRequire } from 'node:module';

const pictures = fs.readFileSync(0, 'utf8').split('\0').filter(Boolean);
const sharp = pictures.length > 0 && createRequire(`${process.argv[2]}/package.json`)('sharp');
await Promise.all([1, 2, 3, 4].map(async () => {
  for (let png = pictures.pop(); png; png = pictures.pop()) {
    const webp = png.replace(/png$/i, 'webp');
    if (fs.existsSync(webp)) continue;
    try {
      await sharp(png).webp({ quality: 85, smartSubsample: true }).toFile(webp);
      fs.rmSync(png);
    } catch (error) {
      console.error(png, String(error));
      fs.rmSync(webp, { force: true });
    }
  }
}));
