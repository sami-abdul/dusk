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
import './index.css';

installChunkPreloadRecovery();
trackFocusSource();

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

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
    <BootComplete />
  </StrictMode>
);
