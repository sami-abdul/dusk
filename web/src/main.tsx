import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import { StrictMode, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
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

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
    <BootComplete />
  </StrictMode>
);
