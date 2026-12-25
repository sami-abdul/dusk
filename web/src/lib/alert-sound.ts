/** The sound that comes with a new card: two soft tones, one a fifth above the other. It is made here, so no file is loaded for it. */

const TONES = [
  { hertz: 659.26, after: 0 },
  { hertz: 987.77, after: 0.13 },
];
/** What makes a tone round: its pitch, and higher ones over it that are gone first, as with a wooden bar that is struck. */
const PARTS = [
  { times: 1, loud: 1, lasts: 0.6 },
  { times: 2, loud: 0.16, lasts: 0.28 },
  { times: 4, loud: 0.05, lasts: 0.1 },
];
/** Of the loudest that a device plays. Both tones together reach 0.35, which is heard beside music and in a room with people. */
const LOUD = 0.3;
/** Nobody hears it any more, so a tone may end there. */
const GONE = 0.0002;
const RISES_IN = 0.006;
/** A device can stay silent for a moment after its audio runs: Firefox on a Mac lost 0.3 s of a sound after an hour without one. */
const AHEAD = 0.5;
/** From its start to the end of the last tone. */
export const SOUND_MS = Math.round(1000 * (AHEAD + Math.max(...TONES.map(({ after }) => after)) + Math.max(...PARTS.map(({ lasts }) => lasts))));
/** How long the browser has to say whether the page may play. It leaves one in which nobody pressed anything without an answer. */
const SAYS_IN_MS = 500;
/** How long it may take to start. Headphones that sleep need some seconds, and so does a tab that was in the background for long. */
const STARTS_IN_MS = 5_000;

/** Writes the sound into `context` from the time `at` on. Returns the part that ends last. */
export function writeSound(context: BaseAudioContext, at: number): AudioScheduledSourceNode {
  const parts = TONES.flatMap(({ hertz, after }) =>
    PARTS.map(({ times, loud, lasts }) => {
      const wave = context.createOscillator();
      const volume = context.createGain();
      const from = at + after;
      wave.frequency.value = hertz * times;
      volume.gain.setValueAtTime(0, from);
      volume.gain.linearRampToValueAtTime(LOUD * loud, from + RISES_IN);
      volume.gain.exponentialRampToValueAtTime(GONE, from + lasts);
      wave.connect(volume).connect(context.destination);
      wave.start(from);
      wave.stop(from + lasts);
      return { wave, ends: from + lasts };
    }));
  return parts.reduce((last, part) => (part.ends > last.ends ? part : last)).wave;
}

/** The one audio of this page. A browser that let it play once does so for as long as the page is open. */
let audio: AudioContext | null = null;
let allowed = false;
/** How many need the audio now. In between it rests: while it runs, the computer keeps its speakers ready and does not sleep. */
let needed = 0;
let resting: Promise<unknown> | null = null;
/** The sound is over at this time. */
let soundsUntil = 0;
const listeners = new Set<() => void>();

/** Whether the browser lets this page play sounds, as far as the page knows. */
export const soundAllowed = (): boolean => allowed;

export function onSoundAllowed(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** What comes of `work`, or nothing when that takes too long. */
function inTime(work: Promise<unknown>, ms: number): Promise<unknown> {
  let late: ReturnType<typeof setTimeout>;
  return Promise.race([work, new Promise((done) => { late = setTimeout(done, ms); })]).finally(() => clearTimeout(late));
}

function release(): void {
  needed -= 1;
  // Also one that never ran, or Firefox would start it with the next press anywhere in the page.
  if (needed === 0 && audio) resting = audio.suspend().catch(() => undefined).finally(() => { resting = null; });
}

/**
 * Starts the audio and says whether it runs, until `release`. Safari starts it only within a press, so the first time
 * nothing may be waited for before `resume`.
 */
async function starts(within: number): Promise<boolean> {
  needed += 1;
  try {
    // Safari calls one that is about to rest still running. For one that never ran it says only much later that it rests.
    if (resting && audio?.state === 'running') await inTime(resting, SAYS_IN_MS);
    audio ??= new AudioContext();
    if (audio.state !== 'running') await inTime(audio.resume(), within);
  } catch {
    // A browser without audio, or a computer without anything to play it on.
  }
  const runs = audio?.state === 'running';
  const isNew = runs && !allowed;
  // One that no longer starts has to be asked again, or the page would go on to say that it can ring.
  allowed = runs;
  if (isNew) for (const listener of listeners) listener();
  return runs;
}

/** Whether this page can play a sound now. As long as it could not, it asks the browser, without a sound. */
export async function soundReady(within = SAYS_IN_MS): Promise<boolean> {
  if (allowed) return true;
  const ready = await starts(within);
  release();
  return ready;
}

/** Plays the sound once, and says whether the browser let it. */
export async function playSound(): Promise<boolean> {
  if (!(await starts(STARTS_IN_MS)) || !audio) {
    release();
    return false;
  }
  // Two at once are one sound.
  if (performance.now() < soundsUntil) {
    release();
    return true;
  }
  soundsUntil = performance.now() + SOUND_MS;
  writeSound(audio, audio.currentTime + AHEAD).addEventListener('ended', release, { once: true });
  return true;
}

/** What counts as a press for one browser or another. */
const PRESSES = ['pointerdown', 'pointerup', 'keydown', 'click'] as const;

/** Has the first press anywhere in the page allow the sound, for the cards that come later. Returns how to stop. */
export function allowSoundWithAPress(): () => void {
  const allow = () => void soundReady(STARTS_IN_MS);
  for (const press of PRESSES) window.addEventListener(press, allow, { capture: true });
  return () => {
    for (const press of PRESSES) window.removeEventListener(press, allow, { capture: true });
  };
}
