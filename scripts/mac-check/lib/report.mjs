/**
 * The points of one part of the check. Every point is tried and reported on its own: one that fails
 * stops nothing, and a point that needs a failed one is "not reached", never "ok".
 */
import fs from 'node:fs';
import path from 'node:path';

/** Thrown by a point that cannot be tried on this machine, or not yet. It is not a fault. */
export class Skip extends Error {}

export function check(truth, message) {
  if (!truth) throw new Error(message);
}

let trying = '';
let closed = null;
/** The point that is tried at this moment, so that a fault a page meets can name it. */
export const pointNow = () => trying;
/** Said before the check closes the T3 of a machine, or without one Dusk or this whole Mac. */
export const closes = (machine = 'all') => {
  closed = machine;
};
/** Said when all of it is back. Every point begins that way. */
export const allBack = () => {
  closed = null;
};
/** Whether the check itself keeps this machine from answering now. */
export const isClosed = (machine) => closed === 'all' || closed === machine;

export class Report {
  constructor(part, out) {
    this.part = part;
    this.out = out;
    this.points = [];
    this.finished = false;
    fs.mkdirSync(out, { recursive: true });
  }

  /** What a part has reported to this folder. One that was stopped is not `finished`, and can be gone on with. */
  static goOn(out) {
    let before = {};
    try {
      before = JSON.parse(fs.readFileSync(path.join(out, 'result.json'), 'utf8'));
    } catch {
      // It was stopped before its first point, or while it wrote.
    }
    const report = new Report(before.part ?? path.basename(out), out);
    return Object.assign(report, { points: before.points ?? [], finished: before.finished ?? false });
  }

  /**
   * Tries one point. `work` returns what was seen, as text, or throws with what was wrong. `needs`
   * names points that must have passed first.
   */
  async point(title, work, { needs = [] } = {}) {
    trying = title;
    allBack();
    const started = Date.now();
    const point = { title, state: 'ok', saw: '' };
    const missing = [needs].flat().filter((name) => this.points.find((p) => p.title === name)?.state !== 'ok');
    if (missing.length > 0) {
      point.state = 'not reached';
      point.saw = `needs: ${missing.join(', ')}`;
    } else {
      try {
        point.saw = String((await work()) ?? '');
      } catch (err) {
        point.state = err instanceof Skip ? 'skipped' : 'failed';
        point.saw = err instanceof Error ? err.message : String(err);
      }
    }
    point.seconds = Math.round((Date.now() - started) / 100) / 10;
    this.points.push(point);
    const mark = { ok: 'ok      ', failed: 'FAILED  ', skipped: 'skipped ', 'not reached': 'not reached ' }[point.state];
    console.log(`${mark}${title} (${point.seconds} s)`);
    if (point.saw) console.log(point.saw.split('\n').map((line) => `          ${line}`).join('\n'));
    this.save();
    return point.state === 'ok';
  }

  /** Says that the part came to its end. Until then its file holds only a beginning. */
  finish() {
    this.finished = true;
    this.save();
  }

  save() {
    const { part, finished, points } = this;
    const attempt = process.env.GITHUB_RUN_ATTEMPT;
    fs.writeFileSync(path.join(this.out, 'result.json'), `${JSON.stringify({ part, attempt, finished, points }, null, 2)}\n`);
  }

  get failed() {
    return this.points.filter((point) => point.state === 'failed');
  }
}
