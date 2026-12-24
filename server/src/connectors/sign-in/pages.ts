import crypto from 'node:crypto';
import { BRAND } from '@dusk/shared/brand';
import { OAUTH_COMPLETE_CHANNEL, OAUTH_COMPLETE_MESSAGE_TYPE, type OAuthCompleteMessage } from '@dusk/shared/types';
import type { OpenAnswer, ReturnAnswer } from './attempts.js';
import type { SignInServiceId } from './services.js';
import { companyName, problemWords, toolName, type SignInProblem } from './words.js';

/**
 * The pages a person sees in the tab that a sign-in opens. Each says what happened and what to do
 * next. They load nothing, hold no code or token, and run only the few lines below.
 */

export interface SignInPage {
  status: number;
  title: string;
  lines: string[];
  steps?: string[];
  /** The one thing to press, when there is one. */
  action?: { label: string; href: string };
  /** Offers this page's own address to copy, for a sign-in that is finished elsewhere. */
  copy?: boolean;
  /** Asks again by itself until there is an end to show. */
  waiting?: boolean;
  /** Takes the used code out of the address bar. */
  scrub?: boolean;
  /** Tells a Dusk that is open in this browser at once. */
  message?: OAuthCompleteMessage;
}

const closeLine = `You can close this tab and go back to ${BRAND.name}.`;
/** Said wherever a page asks for the address of the last one, which holds a code that signs in once. */
const forDuskAlone = `That address is for ${BRAND.name} alone. Give it to nobody else.`;
const button = (id: SignInServiceId) => `“Sign in with ${toolName(id)}”`;

const connected = (id: SignInServiceId, account: string | null): SignInPage => ({
  status: 200, title: `${toolName(id)} is connected`, lines: [...(account ? [`You are signed in as ${account}.`] : []), closeLine],
});

const finishing = (id: SignInServiceId): SignInPage => ({
  status: 200, title: 'Almost done', lines: [`${BRAND.name} is reading your ${toolName(id)} items.`, closeLine], waiting: true,
});

const failed = (id: SignInServiceId, problem: SignInProblem, again: string): SignInPage => ({
  status: 200, title: `${toolName(id)} is not connected`,
  // A signing out ended the link too.
  ...(problem === 'signed_out'
    ? { lines: [problemWords(id, problem), `Go back to ${BRAND.name} and press ${button(id)} again.`] }
    : { lines: [problemWords(id, problem)], action: { label: 'Try again', href: again } }),
});

/** The page for an opened link. `again` is that link. */
export function openPage(id: SignInServiceId, answer: OpenAnswer, again: string): SignInPage {
  switch (answer.show) {
    case 'company':
      return {
        status: 200, title: 'One more step on this device', lines: [],
        steps: [
          `Sign in on ${companyName(id)}'s page and agree.`,
          'The page after that does not open here. That is expected.',
          `Copy its address and paste it into ${BRAND.name}, under ${toolName(id)}. ${forDuskAlone}`,
        ],
        action: { label: `Go to ${companyName(id)}`, href: answer.address },
      };
    case 'connected': return connected(id, answer.account);
    // Opened a second time. Asking again from here would start another sign-in.
    case 'finishing': return { ...finishing(id), waiting: false };
    case 'failed': return failed(id, answer.problem, again);
    case 'too_old':
      return { status: 410, title: 'This link is too old', lines: [`Go back to ${BRAND.name} and press ${button(id)} again.`] };
  }
}

/** The page a browser sees when the company sends it back. */
export function returnPage(id: SignInServiceId, answer: ReturnAnswer, openPath: (ticket: string) => string): SignInPage {
  switch (answer.show) {
    case 'connected':
      return {
        ...connected(id, answer.account), scrub: true,
        message: { type: OAUTH_COMPLETE_MESSAGE_TYPE, connectorId: id, status: 'connected', nonce: answer.done },
      };
    case 'finishing': return finishing(id);
    case 'failed': return { ...failed(id, answer.problem, openPath(answer.again)), scrub: true };
    case 'other_browser':
      return {
        status: 409, title: 'One more step', copy: true,
        lines: [
          `Copy the address of this page and paste it into ${BRAND.name}, under ${toolName(id)}.`,
          `Do that where you pressed ${button(id)}.`,
          forDuskAlone,
        ],
      };
    case 'unknown':
      return {
        status: 410, title: 'This sign-in cannot be finished here', copy: true,
        lines: [
          `Go back to ${BRAND.name} and press ${button(id)} again.`,
          `If you pressed it on another device, copy the address of this page and paste it into ${BRAND.name} there. ${forDuskAlone}`,
        ],
      };
    case 'nothing':
      return { status: 400, title: 'Nothing to finish here', lines: [`Go back to ${BRAND.name} and press ${button(id)}.`] };
  }
}

/** When Dusk itself fails. Nothing about why is shown, as it could name an address. */
export const brokenPage = (id: SignInServiceId): SignInPage => ({
  status: 500, title: `${toolName(id)} is not connected`,
  lines: [`Something went wrong in ${BRAND.name}. Go back to it and press ${button(id)} again.`],
});

function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

/** JSON inside a script: `<` is written so that no value can close the script. */
const scriptJson = (value: unknown) =>
  JSON.stringify(value).replaceAll('<', '\\u003c').replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');

const { light, dark } = BRAND.theme;
const { startDeg, stops, opening } = BRAND.logo;
const LOGO_PX = 28;
/** The logo's off-centre opening, cut out of the disc. */
const cut = `radial-gradient(circle at ${opening.cx * 100}% ${opening.cy * 100}%,transparent ${opening.r * LOGO_PX}px,#000 ${opening.r * LOGO_PX + 0.5}px)`;
const STYLE = `
:root{color-scheme:light dark;--canvas:${light.canvas};--surface:${light.surface};--ink:${light.ink};--soft:#4A5266;--line:rgba(18,24,42,.12);--focus:${light.brand}}
@media (prefers-color-scheme:dark){:root{--canvas:${dark.canvas};--surface:${dark.surface};--ink:${dark.ink};--soft:#A9AEB8;--line:rgba(237,238,240,.14);--focus:${dark.brand}}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:24px;background:var(--canvas);color:var(--ink);font:15px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{width:100%;max-width:420px;padding:28px;background:var(--surface);border:1px solid var(--line);border-radius:16px}
i{display:block;width:${LOGO_PX}px;height:${LOGO_PX}px;margin-bottom:18px;border-radius:50%;background:conic-gradient(from ${startDeg}deg,${stops.join(',')});-webkit-mask:${cut};mask:${cut}}
h1{margin:0 0 10px;font-size:20px;line-height:1.3;font-weight:600;overflow-wrap:anywhere}
p,ol{margin:0 0 8px;color:var(--soft);overflow-wrap:anywhere}
ol{padding-left:20px}
li{margin-bottom:6px}
a,button{display:inline-flex;align-items:center;min-height:44px;margin-top:14px;padding:0 18px;border:0;border-radius:10px;background:var(--ink);color:var(--surface);font:inherit;font-weight:550;text-decoration:none;cursor:pointer}
a:focus-visible,button:focus-visible{outline:2px solid var(--focus);outline-offset:3px}
[hidden]{display:none}
`;

/** Without the clipboard, as on a plain `http` address, the words above still say what to copy. */
const COPY_SCRIPT = `var b=document.querySelector("button");
if(navigator.clipboard){b.hidden=false;b.onclick=function(){navigator.clipboard.writeText(location.href).then(function(){b.textContent="Copied"},function(){b.hidden=true})}}`;

/** The page as HTML, with the headers that keep it from loading, sending or being framed. */
export function renderPage(page: SignInPage): { html: string; headers: Record<string, string> } {
  const nonce = crypto.randomBytes(16).toString('base64');
  const script = [
    page.message &&
      `try{var c=new BroadcastChannel(${scriptJson(OAUTH_COMPLETE_CHANNEL)});c.postMessage(${scriptJson(page.message)});c.close()}catch(e){}`,
    page.scrub && 'try{history.replaceState(null,"",location.pathname)}catch(e){}',
    page.copy && COPY_SCRIPT,
  ].filter(Boolean).join('\n');
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
${page.waiting ? '<meta http-equiv="refresh" content="3">' : ''}
<title>${escapeHtml(page.title)} · ${escapeHtml(BRAND.name)}</title>
<style nonce="${nonce}">${STYLE}</style>
</head>
<body>
<main>
<i aria-hidden="true"></i>
<h1>${escapeHtml(page.title)}</h1>
${page.lines.map((line) => `<p>${escapeHtml(line)}</p>`).join('\n')}
${page.steps ? `<ol>${page.steps.map((step) => `<li>${escapeHtml(step)}</li>`).join('')}</ol>` : ''}
${page.action ? `<a href="${escapeHtml(page.action.href)}" rel="noreferrer">${escapeHtml(page.action.label)}</a>` : ''}
${page.copy ? '<button type="button" hidden>Copy the address</button>' : ''}
</main>
${script ? `<script nonce="${nonce}">${script}</script>` : ''}
</body>
</html>`;
  return {
    html,
    headers: {
      ...PAGE_HEADERS,
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy':
        `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    },
  };
}

/** Also on the way to the company, so no address of Dusk's goes along. */
export const PAGE_HEADERS: Readonly<Record<string, string>> = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
};
