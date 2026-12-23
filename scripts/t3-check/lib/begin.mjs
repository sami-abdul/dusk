/** The points a part begins with: both machines connected, with all their threads and cards. */
import { APP } from '../../lib/product.mjs';

export const CONNECTED = 'Both machines are connected';
export const COMPLETE = `${APP} shows every thread and card of both machines`;

export async function begin({ report, scene }) {
  if (!(await report.point(CONNECTED, () => scene.bothConnected()))) return false;
  await report.point(COMPLETE, () => scene.everything());
  return true;
}
