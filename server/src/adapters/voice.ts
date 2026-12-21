import type { VoiceService } from '../services/voice.js';
import type { VoiceTranscriptionAdapter } from './types.js';

/** Local dictation through the bundled `faster-whisper` worker, when it is installed. */
export function createVoiceAdapter(service: VoiceService): VoiceTranscriptionAdapter {
  return {
    capability: 'voice',
    isAvailable: () => service.getStatus().available,
    getStatus: () => service.getStatus(),
    transcribe: (audio, extension) => service.transcribeBuffer(audio, extension),
  };
}
