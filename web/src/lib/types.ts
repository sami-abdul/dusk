// The API contracts live in the shared package. This path stays for existing imports.
export type * from '@dusk/shared/types';
export * from './pr11-types';

/** The browser never reads a workspace's routing rules, so it sees the summary. */
export type { WorkspaceSummary as WorkspaceDefinition } from '@dusk/shared/types';
