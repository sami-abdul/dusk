// These two run before the rest: a code leaves the address, and what a signed-out page left behind goes.
import { useLinkCode } from './lib/sign-in-link';
import './lib/forget';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import { StrictMode, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { LinkPage } from './components/access/LinkPage';
import { installChunkPreloadRecovery } from './lib/chunk-recovery';
import { trackFocusSource } from './lib/focus-source';
import { speakToT3 } from './lib/inside-t3';
import { followT3Window } from './lib/inside-t3-window';
import './index.css';
import './touch.css';

installChunkPreloadRecovery();
speakToT3();
trackFocusSource();

// Keeps the page that says that the program does not answer: see web/shell/sw.js.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => void navigator.serviceWorker.register('/sw.js').catch(() => undefined));
}

function BootComplete() {
  useLayoutEffect(() => {
    window.dispatchEvent(new Event('ci:mounted'));
  }, []);
  return null;
}

function Root() {
  const code = useLinkCode();
  return code ? <LinkPage key={code} code={code} /> : <App />;
}

followT3Window();

const start = () => createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
    <BootComplete />
  </StrictMode>
);

// The build puts the stylesheet behind the mark in the body, and not every browser makes the program wait for it there.
const looks = document.querySelector<HTMLLinkElement & { lost?: boolean }>('body > link[rel="stylesheet"]');
if (looks && !looks.sheet) looks.addEventListener('load', start, { once: true });
// Without its looks the app does not start: `index.html` says that it could not load.
else if (!looks?.lost) start();
