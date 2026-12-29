/*
 * Added to T3 Code's interface. It is no part of T3 Code. `scripts/lib/inside-t3-pieces.mjs` fills in the words
 * between two @.
 *
 * The frame with the companion's page: which address it has, what the two sides say to each other, and the
 * notices. All that comes from the page is a stranger's text. It is checked, cut and shown as plain text.
 */

export const COMPANION = "@NAME@";
/** The version of T3 Code that this interface was built from. */
export const BUILT_FOR = "@VERSION@";
const PARTS = "@PARTS@";
const USUAL_ADDRESS = "http://127.0.0.1:8470";
const KEPT_ADDRESS = "command-inbox:address";
const PAGE = "#/companion";
const DRAWS = ["places", "count", "notices", "look"];

/** How long the page may take to load, and to answer once it is loaded. */
const LOADING_MS = 15_000;
const ANSWER_MS = 3_000;
/** The pauses between two tries. The last one repeats. */
const PAUSES_MS = [5_000, 10_000, 20_000, 40_000, 60_000];
/** How long a notice stays in T3's window, counted while the window is in front. */
export const NOTICE_MS = 15_000;

export interface Place {
  readonly id: string;
  readonly name: string;
  readonly count: number;
  readonly here: boolean;
}

export interface Notice {
  readonly id: string;
  readonly title: string;
  readonly text: string;
}

export interface Now {
  /** The browser's own error page loads like any other, so only what the page says counts. */
  readonly page: "opening" | "here" | "silent";
  /** The page answers again, and waits until the person is done with the address field. */
  readonly held: boolean;
  /** A person asked for this try, and waits for it. */
  readonly trying: boolean;
  readonly address: string;
  /** Why the address that was typed is not in use. */
  readonly problem: string | null;
  readonly count: number;
  readonly places: ReadonlyArray<Place>;
}

/** Shows T3's own kind of notice. `open` is for its button, `gone` for when it left. Gives back what takes it away. */
type ShowNotice = (notice: Notice, open: () => void, gone: () => void) => () => void;

/** What this uses of T3's desktop app. */
interface Bridge {
  readonly getClientPlatform?: () => string;
  readonly revealWindow?: () => Promise<void>;
  readonly getUpdateState?: () => Promise<unknown>;
  readonly onUpdateState?: (listener: (state: unknown) => void) => unknown;
}
const bridge = () => (window as unknown as { desktopBridge?: Bridge }).desktopBridge;

// ---- The address ----

const HERE = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** The address as a browser writes it, or why it cannot be used. */
export function readAddress(typed: unknown): { address: string } | { problem: string } {
  const text = typeof typed === "string" ? typed.trim() : "";
  if (!text) return { problem: "Type an address." };
  const whole = /^[a-z][a-z\d+.-]*:\/\//i.test(text);
  const url = URL.parse(whole ? text : `https://${text}`);
  if (!url?.hostname) return { problem: "That is no web address." };
  if (!whole && HERE.has(url.hostname)) return { address: new URL(`http://${text}`).origin };
  if (url.protocol === "https:" || (url.protocol === "http:" && HERE.has(url.hostname))) return { address: url.origin };
  if (url.protocol === "http:") return { problem: "Another computer needs an address that starts with https." };
  return { problem: "The address has to start with https." };
}

const allowed = (given: unknown) => {
  const read = readAddress(given);
  return "address" in read ? read.address : null;
};

/** What lies beside the interface on this computer. A build for everybody has none. */
let beside: { address?: unknown; key?: unknown } = {};
async function readBeside() {
  try {
    const answer = await fetch("/companion.json", { cache: "no-store" });
    const read: unknown = answer.ok ? await answer.json() : null;
    beside = typeof read === "object" && read !== null ? read : {};
  } catch {
    beside = {};
  }
}
const foundAddress = () => allowed(beside.address) ?? USUAL_ADDRESS;

/** The typed address where the storage did not take it. */
let unstored: string | null = null;

function keptAddress() {
  try {
    return unstored ?? allowed(localStorage.getItem(KEPT_ADDRESS));
  } catch {
    return unstored;
  }
}

function keep(address: string) {
  // The one that is found anyway needs no keeping, and may change later.
  const typed = address === foundAddress() ? null : address;
  unstored = null;
  try {
    if (typed === null) localStorage.removeItem(KEPT_ADDRESS);
    else localStorage.setItem(KEPT_ADDRESS, typed);
  } catch {
    // Without storage it holds until T3 closes.
    unstored = typed;
  }
}

// ---- What the window shows ----

let now: Now = { page: "opening", held: false, trying: false, address: USUAL_ADDRESS, problem: null, count: 0, places: [] };
const readers = new Set<() => void>();
const change = (next: Partial<Now>) => {
  now = { ...now, ...next };
  // Below T3's own words the page could still be typed into.
  if (frame) {
    frame.style.display = now.page === "here" && !now.held ? "" : "none";
    if (!inSight()) takeKeyboard();
  }
  for (const reader of readers) reader();
};
export const current = () => now;
export const subscribe = (reader: () => void) => {
  readers.add(reader);
  return () => void readers.delete(reader);
};

// ---- The frame ----

/**
 * One frame for as long as this window lives. It waits out of sight while T3 shows another page, so what a
 * person typed, opened or scrolled to is there when they come back.
 */
let frame: HTMLIFrameElement | undefined;
let outOfSight: HTMLElement;
let shown = false;
/** Whether the page that was loaded last said that it is there. Until then nothing else it says counts. */
let answered = false;
let patience: number | undefined;
let nextTry: number | undefined;
let tries = 0;
/** The address in use before the one that a person typed and that has not answered yet. */
let before: string | null = null;
let toOpen: { card: string; question?: number } | null = null;
/** The address of the page that spoke last. */
let spokeAt: string | null = null;
/** Whether a person can see the companion's page in T3's window. */
const inSight = () => shown && now.page === "here" && !now.held;
const sayShown = () => say("shown", { shown: inSight() });

const say = (name: string, words: object = {}) =>
  frame?.contentWindow?.postMessage({ type: `command-inbox:${name}`, ...words }, now.address);

function waitForIt(ms: number) {
  window.clearTimeout(patience);
  patience = window.setTimeout(noAnswer, ms);
}

function noAnswer() {
  answered = false;
  // Nobody waits for this try any more.
  pressed = false;
  if (before !== null) {
    change({ address: before, problem: `${COMPANION} does not answer at ${now.address}.` });
    before = null;
  }
  change({ page: "silent", held: false, trying: false, count: 0, places: [] });
  window.clearTimeout(nextTry);
  nextTry = window.setTimeout(retry, PAUSES_MS[Math.min(tries++, PAUSES_MS.length - 1)]);
}

/** Loads the page. The window goes on saying that nothing answers until something does. */
function load() {
  answered = false;
  window.clearTimeout(nextTry);
  waitForIt(LOADING_MS);
  // A browser cannot read an address such as [::1] in this list.
  const to = now.address.includes("[") ? "*" : now.address;
  // The last one keeps the page from taking the keyboard by itself, in a browser that knows it.
  frame!.allow = `microphone ${to}; clipboard-write ${to}; fullscreen ${to}; focus-without-user-activation 'none'`;
  // Not by `src`: each try would become a step of its own for T3's Back button.
  frame!.contentWindow!.location.replace(now.address);
}

/** Also when what lies beside the interface names another address by now. */
async function retry() {
  await readBeside();
  if (answered || before !== null) return;
  change({ address: keptAddress() ?? foundAddress() });
  load();
}

export function tryAgain() {
  press();
  change({ trying: true, problem: null });
  void retry();
}

/** Tries another address, and keeps it once the companion answered there. */
export function tryAddress(typed: string) {
  const read = readAddress(typed);
  if ("problem" in read) return change({ problem: read.problem });
  pressed = true;
  before ??= now.address;
  change({ address: read.address, page: now.held ? "silent" : now.page, held: false, trying: true, problem: null });
  load();
}

export const isTyped = () => now.address !== foundAddress();

/** Leaves the address that a person typed for the one that is found without it. */
export function forgetAddress() {
  before = null;
  tries = 0;
  // A card of the companion that is left means nothing to the next one.
  toOpen = null;
  keep(foundAddress());
  clearNotices();
  change({ address: foundAddress(), page: "opening", held: false, problem: null, count: 0, places: [] });
  load();
}

async function start() {
  await readBeside();
  change({ address: keptAddress() ?? foundAddress() });
  outOfSight = document.body.appendChild(document.createElement("div"));
  outOfSight.hidden = true;
  frame = document.createElement("iframe");
  frame.title = COMPANION;
  frame.className = "min-h-0 w-full flex-1 border-0";
  frame.style.display = "none";
  outOfSight.append(frame);
  window.addEventListener("message", hear);
  window.addEventListener("focus", clearOnReturn);
  watchKeyboard(frame);
  frame.addEventListener("load", () => {
    // The page may have spoken already. Another one than before is in the frame now, so it has to say so again.
    answered = false;
    waitForIt(ANSWER_MS);
    sayThere();
  });
  new MutationObserver(sayLook).observe(document.documentElement, { attributeFilter: ["class"] });
  followVersions();
  load();
}

/** Moves the frame without loading it again. Not every TypeScript knows `moveBefore` yet. */
const moveInto = (place: HTMLElement) =>
  (place as HTMLElement & { moveBefore: (node: Node, child: Node | null) => void }).moveBefore(frame!, null);

let started: Promise<void> | undefined;
export const begin = () => (started ??= start());

/** Shows the frame in `place` for as long as a page of T3 has it. Moving it does not load it again. */
export function showIn(place: HTMLElement) {
  let left = false;
  void begin().then(() => {
    if (left) return;
    shown = true;
    moveInto(place);
    if (now.page === "silent") void retry();
    giveKeyboard();
    sayShown();
    clearNotices();
  });
  return () => {
    left = true;
    if (!shown) return;
    shown = false;
    change({ held: false });
    moveInto(outOfSight);
    over = false;
    sayShown();
  };
}

/** Opens the companion's page in T3. T3's address in the desktop app is the part after #. */
export function openCompanion() {
  press();
  if (window.location.hash !== PAGE) window.location.hash = PAGE;
}

// ---- The keyboard ----

/*
 * What a person types for T3 would act on cards in the companion's page. So its page has the keyboard only after a
 * press for it, a press in it or the Tab key, and T3's window takes it back in every other case.
 */

/** The person pressed for the companion's page, and did nothing else in T3 since. */
let pressed = false;
let given = false;
let over = false;
let touched = false;
let typedAt = -Infinity;
/** The person moved the mouse in T3 since the last key. */
let aimed = false;
let hadIt: HTMLElement | null = null;
/** T3's window lost the keyboard, to another window or to a page in it. */
let lost = false;

/** With its own `window.focus()` the page takes it while T3's document goes on naming the field that had it. */
const pageHasKeyboard = () =>
  !!frame && (document.activeElement === frame
    || (lost && document.hasFocus() && document.querySelectorAll("iframe, webview").length === 1));

const takesText = (one: Element | null) =>
  !!one?.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])") && !one.closest("[data-companion-form]");

function giveKeyboard() {
  if (!pressed || !inSight() || takesText(document.activeElement)) return;
  pressed = false;
  given = true;
  frame!.focus();
}

/** Back to where it was in T3, or to none of its fields. */
function takeKeyboard() {
  given = false;
  if (!pageHasKeyboard()) return;
  window.focus();
  if (hadIt?.isConnected) hadIt.focus({ preventScroll: true });
  if (document.activeElement === frame) frame!.blur();
}

/** Opens what is held back, too. */
export function press() {
  pressed = true;
  if (now.held) {
    change({ held: false });
    sayShown();
  }
  giveKeyboard();
}

function watchKeyboard(page: HTMLIFrameElement) {
  window.addEventListener("keydown", ({ key }) => {
    pressed = false;
    typedAt = performance.now();
    aimed = false;
    given = key === "Tab";
  }, true);
  window.addEventListener("pointerdown", ({ pointerType }) => {
    pressed = false;
    touched = pointerType === "touch";
  }, true);
  window.addEventListener("focusin", ({ target }) => {
    if (target === page) return;
    given = false;
    hadIt = target as HTMLElement;
  }, true);
  window.addEventListener("focusout", () => window.setTimeout(() => {
    if (document.activeElement !== document.body) return;
    hadIt = null;
    // The command palette has gone by now.
    giveKeyboard();
  }));
  // Something that appears under a mouse at rest also makes such an event, without a movement.
  window.addEventListener("pointermove", ({ movementX, movementY }) => {
    aimed ||= movementX !== 0 || movementY !== 0;
  }, true);
  page.addEventListener("pointerenter", () => void (over = true));
  page.addEventListener("pointerleave", () => void (over = false));
  const look = () => {
    if (!pageHasKeyboard()) return;
    // T3 hears of no press in the page. There is none in the middle of a word, nor behind a dialog.
    const behind = !!page.closest("[inert]") || (!!hadIt?.isConnected && !!hadIt.closest("[role=dialog], [role=alertdialog]"));
    given ||= inSight() && (over || touched) && (aimed || performance.now() - typedAt > 700) && !behind;
    if (!given || !inSight()) takeKeyboard();
  };
  window.addEventListener("focus", () => void (lost = false));
  window.addEventListener("blur", () => {
    lost = true;
    look();
    window.setTimeout(look);
  });
}

/** Whether the person is busy on the page that says that nothing answers. */
let busy = () => false;
export function holdWhile(isBusy: () => boolean) {
  busy = isBusy;
  return () => {
    if (busy === isBusy) busy = () => false;
  };
}

/** Opens the page that was held back, once the person is done with the field. */
export function letGo() {
  if (!now.held || busy()) return;
  change({ held: false });
  sayShown();
}

// ---- What is said to the page ----

let app: string | null = null;
let next: string | null = null;

const sayThere = () => say("there", {
  draws: DRAWS, app, next, interface: BUILT_FOR, parts: PARTS,
  // The key is for the companion that lies beside the interface, and for no other address that a person types.
  key: typeof beside.key === "string" && now.address === allowed(beside.address) ? beside.key : null,
  opened: Math.round(performance.now()),
});
const isDark = () => document.documentElement.classList.contains("dark");
let toldDark: boolean | undefined;
function sayLook() {
  if (!answered || toldDark === isDark()) return;
  toldDark = isDark();
  say("look", { dark: toldDark });
}

function followVersions() {
  const take = (state: unknown) => {
    const { currentVersion, downloadedVersion } = (state ?? {}) as Record<string, unknown>;
    const is = typeof currentVersion === "string" ? currentVersion : null;
    const will = typeof downloadedVersion === "string" ? downloadedVersion : null;
    if (is === app && will === next) return;
    [app, next] = [is, will];
    sayThere();
  };
  bridge()?.onUpdateState?.(take);
  bridge()?.getUpdateState?.().then(take, () => {});
}

export function goTo(place: string) {
  say("go", { place });
  press();
}

function openCard() {
  if (!answered || !toOpen) return;
  say("open", toOpen);
  toOpen = null;
}

// ---- What the page says ----

/** At most `length` letters, and null for what is no text. */
const text = (given: unknown, length: number) =>
  typeof given === "string" ? Array.from(given.slice(0, length * 4)).slice(0, length).join("") : null;
const name = (given: unknown) => (typeof given === "string" && given !== "" && given.length <= 300 ? given : null);
const number = (given: unknown) => (typeof given === "number" && Number.isSafeInteger(given) && given > 0 ? given : 0);

function readPlaces(given: unknown): Place[] {
  if (!Array.isArray(given)) return [];
  return given.slice(0, 8).flatMap((one) => {
    const [id, called] = [name(one?.id), text(one?.name, 24)?.trim()];
    return id && called ? [{ id, name: called, count: number(one.count), here: one.here === true }] : [];
  }).filter((one, i, all) => all.findIndex((other) => other.id === one.id) === i);
}

function hear({ data, origin, source }: MessageEvent) {
  if (!frame || source !== frame.contentWindow || origin !== now.address) return;
  const type = typeof data?.type === "string" && data.type.startsWith("command-inbox:") ? data.type.slice(14) : null;
  if (type === "here") return isHere(Array.isArray(data.can) ? data.can : []);
  if (!answered) return;
  if (type === "count") {
    change({ count: number(data.open) });
    // Nothing waits any more, also when a page that was loaded since never heard of a notice.
    if (!now.count) clearNotices();
  } else if (type === "places") change({ places: readPlaces(data.places) });
  else if (type === "notice") hearNotice(data);
  else if (type === "gone") notices.get(data.id)?.take();
  else if (type === "thread") {
    const { machine, thread } = data;
    if (inSight() && name(machine) && name(thread)) window.location.hash = `#/threads/${encodeURIComponent(machine)}/${encodeURIComponent(thread)}`;
  }
}

function isHere(can: ReadonlyArray<unknown>) {
  window.clearTimeout(patience);
  window.clearTimeout(nextTry);
  if (before !== null) keep(now.address);
  before = null;
  tries = 0;
  // A page that is loaded again takes its own notices away. Another companion's knows nothing of them.
  if (spokeAt !== null && spokeAt !== now.address) clearNotices();
  spokeAt = now.address;
  answered = true;
  change({
    page: "here", held: now.held || (now.page === "silent" && shown && !pressed && busy()), trying: false, problem: null,
    count: can.includes("count") ? now.count : 0, places: can.includes("places") ? now.places : [],
  });
  toldDark = undefined;
  sayLook();
  sayShown();
  giveKeyboard();
  openCard();
}

// ---- The notices ----

let showNotice: ShowNotice = () => () => {};
export const showNoticesWith = (show: ShowNotice) => void (showNotice = show);

interface Shown {
  take: () => void;
  system: boolean;
}
/** The notices that can still be taken away. */
const notices = new Map<unknown, Shown>();
const clearNotices = () => {
  for (const { take } of [...notices.values()]) take();
};
const forget = (id: string, one: Shown) => void (notices.get(id) === one && notices.delete(id));

/** A flood of them helps nobody. The number at the entry tells of the rest. */
const NOTICES_AT_MOST = 3;
let lately: { at: number; system: boolean }[] = [];
function hasRoom(system: boolean) {
  const at = performance.now();
  // For the system time alone counts: its list can keep one for hours without a word, and a later one must still show.
  lately = lately.filter((one) => at - one.at < (one.system ? 10_000 : 1_000));
  const standing = system ? 0 : [...notices.values()].filter((one) => !one.system).length;
  return Math.max(standing, lately.filter((one) => one.system === system).length) < NOTICES_AT_MOST;
}
let sequence = 0;
const isMac = () => bridge()?.getClientPlatform?.() === "darwin";
const isWindows = () => /^win/i.test(navigator.platform);
const inFront = () => document.visibilityState === "visible" && document.hasFocus();

/** On a Mac T3 can be in front before a notice of the system is delivered. Taken away then, it stays there empty. */
function clearOnReturn() {
  if (inSight() && !isMac()) clearNotices();
}

let looking: number | undefined;
/** The window hears of no focus while the frame in it has it, so this looks for as long as a notice is there. */
function lookForReturn() {
  window.clearTimeout(looking);
  if (notices.size === 0) return;
  if (inSight() && inFront()) clearNotices();
  else looking = window.setTimeout(lookForReturn, 1_000);
}

function hearNotice(data: Record<string, unknown>) {
  const [id, card, title] = [name(data.id), name(data.card), text(data.title, 120)?.trim()];
  if (!id || !card || !title || notices.has(id)) return;
  // The page cannot know whether T3's window is in front. This one is for the page to show.
  if (inSight() && inFront()) return say("yours", { id });
  const system = !inFront() && typeof Notification !== "undefined" && Notification.permission === "granted";
  if (!hasRoom(system)) return;
  const question = typeof data.question === "number" && Number.isSafeInteger(data.question) ? data.question : undefined;
  const open = () => {
    notices.get(id)?.take();
    // It can stand in a window that T3 gave a thread of its own.
    if (!inFront()) {
      window.focus();
      void bridge()?.revealWindow?.().catch(() => {});
    }
    toOpen = question === undefined ? { card } : { card, question };
    openCompanion();
    openCard();
  };
  const notice = { id, title, text: text(data.text, 240)?.trim() ?? "" };
  lately.push({ at: performance.now(), system });
  if (system && showOnSystem(notice, open)) return;
  const one: Shown = {
    system: false,
    take: () => {
      forget(id, one);
      close();
    },
  };
  const close = showNotice(notice, open, () => forget(id, one));
  notices.set(id, one);
  // Where the system allows none it can stand over the companion's open page when the person comes back.
  if (!inFront()) lookForReturn();
}

/** A notice of the system, or false where there is none after all. */
function showOnSystem({ id, title, text: body }: Notice, open: () => void): boolean {
  try {
    const notice = new Notification(title, {
      body,
      // Closing one must not take away the next with the same name.
      tag: `command-inbox:${id}-${(sequence += 1)}`,
      silent: true,
      // Windows drops the press on a notice that has moved into its list.
      requireInteraction: isWindows(),
    });
    const one: Shown = {
      system: true,
      take: () => {
        forget(id, one);
        notice.close();
      },
    };
    notices.set(id, one);
    // Windows can have it in its list still, where it has to go when the request is dealt with.
    if (!isWindows()) notice.addEventListener("close", () => forget(id, one));
    if (!isMac()) lookForReturn();
    notice.addEventListener("click", open);
    return true;
  } catch {
    return false;
  }
}
