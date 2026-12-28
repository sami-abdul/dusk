import type { VaultAdapter } from '../../adapters/types.js';
import type { LinkedAccountsProvider } from '../../linked-accounts/index.js';
import type { WhatsAppIntake } from '../../whatsapp/intake.js';
import type { PlacesFor } from '../places.js';
import { missivePlaces } from './missive.js';
import { notePlaces } from './notes.js';
import { outlookPlaces } from './outlook.js';
import { slackPlaces } from './slack.js';
import { whatsappPlaces } from './whatsapp.js';
import type { WhoseIs } from './whose.js';
import { zohoPlaces } from './zoho.js';

export { whoseIs } from './whose.js';

export interface ChatSources {
  whatsapp: Pick<WhatsAppIntake, 'isChosen' | 'find' | 'around'>;
  /** Read each time, since accounts come and go. */
  reading: LinkedAccountsProvider['reading'];
  vault: Pick<VaultAdapter, 'talks' | 'isAvailable'>;
}

/** The chats, mails and notes that a look can search. Each of them is there only while this computer has it. */
export const chatPlaces = ({ whatsapp, reading, vault }: ChatSources, whose: WhoseIs): PlacesFor[] => [
  whatsappPlaces(whatsapp, whose), slackPlaces(() => reading('slack'), whose), missivePlaces(() => reading('missive'), whose),
  outlookPlaces(() => reading('outlook-zoho'), whose), zohoPlaces(() => reading('zoho-mail'), whose), notePlaces(vault, whose),
];
