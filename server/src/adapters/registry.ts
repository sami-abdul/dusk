import type { HostCapabilities } from '@dusk/shared/types';
import type { VoiceService } from '../services/voice.js';
import type { RuntimeConfig } from '../types.js';
import { createLanesAdapter } from './lanes.js';
import { createQuotaAdapter } from './quota.js';
import type {
  HostAdapter, LanesAdapter, QuotaAdapter, VaultAdapter, VoiceTranscriptionAdapter, WatchAdapter,
} from './types.js';
import { createVaultAdapter } from './vault.js';
import { createVoiceAdapter } from './voice.js';
import { createWatchAdapter } from './watch.js';

/** The adapters a sync reads. Dictation is used only on request, and lanes only for the page and in an answer. */
export interface SourceAdapters {
  quota: QuotaAdapter;
  watch: WatchAdapter;
  vault: VaultAdapter;
}

export interface HostAdapterSet extends SourceAdapters {
  voice: VoiceTranscriptionAdapter;
  lanes: LanesAdapter;
}

/** Every optional integration of this host, and which of them it really has. */
export class HostAdapterRegistry implements HostAdapterSet {
  readonly quota: QuotaAdapter;
  readonly watch: WatchAdapter;
  readonly vault: VaultAdapter;
  readonly voice: VoiceTranscriptionAdapter;
  readonly lanes: LanesAdapter;

  constructor(adapters: HostAdapterSet) {
    this.quota = adapters.quota;
    this.watch = adapters.watch;
    this.vault = adapters.vault;
    this.voice = adapters.voice;
    this.lanes = adapters.lanes;
  }

  /**
   * Checked on every call, so a tool installed later shows up without a restart. Booleans only:
   * `/api/health` returns this without a sign-in.
   */
  capabilities(): HostCapabilities {
    return {
      quota: isPresent(this.quota),
      watch: isPresent(this.watch),
      vault: isPresent(this.vault),
      voice: isPresent(this.voice),
      lanes: isPresent(this.lanes),
    };
  }
}

function isPresent(adapter: HostAdapter): boolean {
  try {
    return adapter.isAvailable();
  } catch {
    return false;
  }
}

export function createSourceAdapters(config: RuntimeConfig): SourceAdapters {
  return {
    quota: createQuotaAdapter(config),
    watch: createWatchAdapter(config),
    vault: createVaultAdapter(config),
  };
}

export function createHostAdapters(config: RuntimeConfig, voice: VoiceService): HostAdapterRegistry {
  return new HostAdapterRegistry({
    ...createSourceAdapters(config), voice: createVoiceAdapter(voice), lanes: createLanesAdapter(config),
  });
}
