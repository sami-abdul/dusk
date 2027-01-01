import { register } from 'tsx/esm/api';

// On early Node 24 releases, tsx/esm only registers itself on the main thread.
register();
await import('./worker.ts');
