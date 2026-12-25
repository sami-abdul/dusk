/**
 * What a sync reads besides the tools under test: T3, its requests and the vault. All of it is empty
 * here. A test file mocks each collector with its part, such as:
 * `vi.mock('../collectors/t3.js', async (real) => ({ ...(await real<object>()), ...(await import('./quiet-collectors.js')).quietT3 }))`
 */
export const quietT3 = {
  collectFromT3: async () => ({
    coverage: { scannedThreads: 0, totalThreads: 0, complete: true, incomplete: false, truncated: false, t3Error: null },
    pullRequestsByThread: new Map(), cards: [], workstreams: [], projects: [], projectsOk: true, draftComms: [],
    providerRuns24h: new Map(), activeRunsByThread: new Map(), threadVersions: new Map(),
    latestHumanReplyByThread: new Map(), latestHumanMessageByThread: new Map(), latestAuthConfirmByThread: new Map(),
    latestProgressAfterReplyByThread: new Map(), latestDoneAtByThread: new Map(), t3Error: null,
  }),
  findInactiveThreadIds: async () => ({ settled: new Set(), nonUser: new Set(), agents: new Set() }),
  findDeletedThreadIds: async () => ({ deleted: new Set(), missing: new Set(), complete: true }),
  getT3DbChangeSignature: () => null,
};
export const quietRequests = {
  collectT3RuntimeRequests: async () => ({ cards: [], activeRuntimeRequestIds: new Set(), error: null }),
  resolveFinishedRuntimeRequests: async () => {},
};
export const quietComms = { collectVaultComms: () => ({ items: [], supersededFiles: [], scannedOk: true }) };
