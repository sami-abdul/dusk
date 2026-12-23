import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { withReplyContext } from '@dusk/shared';
import { FILES_ONLY_MESSAGE, matchesDelivery, replyNeedle } from './reply-matching';
import {
  decisionContextCard,
  draftStorageKey,
  hasMultipleDecisionAsksInPlay,
  isDraftEmpty,
  parseStoredDraft,
  previewReply,
  reconcileDecisionDraftAfterConflict,
  remainingAfter,
  rowDefaultAction,
  rowDraftStaleReason,
} from '@/components/decision/logic';
import type { DecisionDraftState } from '@/components/decision/useDecisionDraft';
import type { DraftLaterActivity } from '@dusk/shared';
import { api, ApiError, type DecisionSelection, type ExpectedReplyItem } from '@/lib/api';
import { cardToast, cardToastRef } from '@/lib/cardToast';
import {
  fileKey,
  getNativeUserInputQuestionsHash,
  getStagedCardAttachments,
  readCardDraft,
  remainingReminders,
  setStagedCardAttachments,
  subscribeStagedCards,
  updateStagedUpload,
  writeCardDraft,
  type UploadState,
} from '@/lib/draft-store';
import type { DashboardSnapshot, InboxCard } from '@/lib/types';
import { unlinkedCardNote } from '@/lib/card-kinds';
import {
  clearStaleOutboxForAsk,
  resolveUnconfirmedOutboxItems,
  type MessageQueueState,
  type QueueDispatchPayload,
} from './useMessageQueue';
export { FILES_ONLY_MESSAGE, matchesOutgoingMessage, replyNeedle } from './reply-matching';

/** What the uploads endpoint takes, in the form the composer's file picker and drop zone read. */
export const COMPOSER_ACCEPT =
  'image/png,image/jpeg,image/webp,image/gif,application/pdf,.csv,.tsv,.txt,.md,.html';
export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
export const MAX_UPLOAD_FILES = 8;
export const MAX_REPLY_CHARS = 8_000;
const ACCEPTED_EXTENSIONS = /\.(png|jpe?g|webp|gif|pdf|csv|tsv|txt|md|html)$/i;
const FOLLOWUP_QUESTION_RE =
  /\b(clarify|fresh link|new link|renew link|expired link|without approval|question|hold off|before approving|explain|can you|could you|please check|please send)\b/i;

const NEGATIVE_OR_UNRESOLVED_AUTH_RE =
  /\b(?:(?:not|never|nobody|no\s+one|don['’]?t|doesn['’]?t|isn['’]?t|wasn['’]?t|aren['’]?t|weren['’]?t|haven['’]?t|hasn['’]?t|didn['’]?t|won['’]?t|cannot|can['’]?t|couldn['’]?t)\b[^.!?;]{0,35}\b(?:signed|logged|done|approved|granted|renewed|completed|finished|did|re-?auth(?:ed|enticated)?|added|updated|rotated|set|saved|working|ready|able)|(?:will|shall|['’]ll)\s+(?:be\s+)?(?:all\s+)?(?:signed|logged|done|approved|granted|renewed|completed|finished|re-?auth(?:ed|enticated)?|ready|set|add|update|rotate|save|sign|log|approve|grant|renew|do|tell|let|ping|reply|confirm|look|check|handle|try|continue\s+(?:after|once|when)\b)|not\s+(?:yet|now|done)|never\s+(?:signed|logged|done|approved|granted|renewed|completed|finished|did)|nobody\b|no\s+one\b|don['’]?t\b|doesn['’]?t\b|isn['’]?t\b|wasn['’]?t\b|aren['’]?t\b|weren['’]?t\b|haven['’]?t|hasn['’]?t|didn['’]?t|won['’]?t|cannot|can['’]?t|couldn['’]?t|unable\s+to|still\s+(?:cannot|can['’]?t|not|broken|failing|blocked|stuck|unable|waiting|need|wants?|asks?|asking|prompt(?:s|ing)?|shows?|showing|says?|saying|redirects?|redirecting|loads?|loading)|(?:wants?|asks?\s+for|asking\s+for|prompt(?:s|ing)?\s+for)\s+(?:a\s+|my\s+)?(?:password|login|sign-?in|code|otp|mfa|2fa|token|passkey)|(?:logged|signed|kicked)\s+(?:me|us|you)\s+out\b|(?:got|been|was|am|were|are)\s+(?:logged|signed|kicked)\s+out\b|who\s+(?:approved|signed|logged|granted|renewed|did)\b|you\s+said\b|it\s+said\b|wrong\s+(?:account|tenant|workspace|profile|email|org|user|role|project|env(?:ironment)?|subscription|region)|instead\s+of\b|except\b|done\s+for\s+(?:today|the\s+day|now)\b|(?:tell|ping|notify|let|get\s+back\s+to|back\s+to)\s+(?:me|you)\s+(?:know\s+)?(?:when|once)\b|(?:after|until|till|once|when)\s+(?:(?:i|we|you|it|they)(?:['’]?(?:m|re|s|ve)|\s+(?:am|are|is|have|has))?\s+)?(?:been\s+)?(?:done|signed(?:\s+in)?|logged(?:\s+in)?|ready|renewed|granted|approved|re-?auth(?:ed|enticated)?)\b|wait\s+(?:until|till)\b|going\s+to\b|about\s+to\b|do\s+(?:this|it)\s+later|later\b|tomorrow\b|blank\b|white\s+screen|empty\s+page|spinning|hangs?|hanging|freez(?:e|ing)|froze|says?\s+['"“‘]|but\s+(?:the\s+)?(?:page|screen|site|app|login|it|nothing)\b|failed|error|broken|blocked|stuck|nope|no\s+(?:luck|access|good|longer)|wait(?:ing)?\s+for|hold(?:\s+on)?\s+(?:this|that|it|off)\b|before\s+(?:approving|signing|logging|granting|renewing))\b/i;

const REPORTED_SPEECH_RE =
  /\b(?:you|it|agent|assistant|they|he|she)\s+(?:(?:previously|earlier|already|just|originally)\s+)?(?:said|wrote|suggested|recommended|proposed|mentioned|asked|quoted)\s*[:,-]?\s*(?:“[^”]*”|"[^"]*"|‘[^’]*’|'[^']*')/gi;

function stripReportedSpeech(text: string): string {
  return text.replace(REPORTED_SPEECH_RE, ' ');
}

const CONCRETE_DECISION_ACTION_RE =
  /\b(?:(?:go|went)\s+with|use\s+(?!this\s+to\s+explain\b)\w+|(?:pick|picked)\s+\w+|(?:choose|chose)\s+\w+|(?:select|selected)\s+\w+|decided\s+on\s+\w+|(?:merge|deploy|approv(?:e|ed)|ship)\b|keep\s+the\b|option\s+[a-z0-9])\b|(?:^|[.!?\n]\s*(?:(?:yes|ok(?:ay)?|sure|alright|please|just)\s*,?\s*)*)(?:send\s+(?:it|this|that|them|now|the\s+(?!options?\b|alternatives?\b|risks?\b|trade-?offs?\b|details?\b|context\b|info(?:rmation)?\b|status\b|updates?\b|progress\b|eta\b|summary\b)\w+)|go\s+ahead|proceed|publish\s+(?:it|this|that|them)|run\s+(?:it|this|that)|do\s+(?:it|this|that)|execute\s+(?:it|this|that)|launch\s+(?:it|this|that)|release\s+(?:it|this|that)|apply\s+(?:it|this|that)|enable\s+(?:it|this|that)|disable\s+(?:it|this|that)|submit\s+(?:it|this|that)|push\s+(?:it|this|that)|post\s+(?:it|this|that)|cancel\s+(?:it|this|that)|skip\s+(?:it|this|that))\b|\b(?:decision|item|question)\s*[a-z0-9]+\s*:\s*(?!\d\d\b)[*_`'"“‘(\[]*[a-z0-9]\w*|(?:^|[.!?\n]\s*)\d+\s*:\s*(?!\d\d\b)[*_`'"“‘(\[]*[a-z0-9]\w*/i;

const STATUS_OR_PROGRESS_REQUEST_RE =
  /\b(?:any\s+updates?|status\s+(?:update|check|report)|progress\s+(?:update|check|report)|(?:give|send|share|provide|drop)\s+(?:me|us)\s+(?:a\s+|an\s+|the\s+|your\s+)?(?:quick\s+|brief\s+|short\s+|current\s+|latest\s+)?(?:status(?:\s+update)?|progress(?:\s+update|\s+report|\s+summary)?|updates?|eta|timeline|summary|rundown|recap)|(?:update|brief)\s+(?:me|us)|(?:tell|let)\s+(?:me|us)\s+(?:know\s+)?(?:how\s+(?:long|much\s+longer|far|close|much|things|it)|where\s+(?:things|we|you|this|it)\s+(?:stand|are|is)|when\s+(?:this|it|you)\s+(?:will|might|should)|what(?:['’]?s|\s+is|\s+you(?:['’]?ve|\s+have)?)\s+(?:left|remaining|done|happening|going\s+on|the\s+(?:status|eta|progress))|(?:the\s+)?(?:current\s+|latest\s+)?(?:status|progress|eta))|(?:want|need|would\s+like)\s+to\s+know\s+(?:if|whether|how\s+(?:long|much\s+longer|far)|when|where\s+(?:things|we)\s+stand)\b|(?:are\s+we|if\s+we(?:['’]re|\s+are)|whether\s+we(?:['’]re|\s+are))\s+(?:still\s+)?on\s+track\b|(?:please\s+|just\s+)?(?:summarize|summarise|recap|outline|report)\s+(?:what\s+(?:you(?:['’]?ve|\s+have)?|has\s+been)\s+(?:done|completed|built|changed|finished)|(?:your|the|current)?\s*(?:progress|status|work)(?:\s+so\s+far)?)|how\s+(?:long|much\s+longer)\s+(?:this|it)\s+will\s+take|what\s+you(?:['’]?ve|\s+have)\s+done\s+so\s+far)\b/i;

const DEFERRED_CLAUSE_RE =
  /\b(?:hold\s+off(?:\s+on)?|hold\s+(?:this|that|it|on(?:\s+(?:this|that|it))?)\b|hold\s+(?:(?![.!?;])[\w-]+\s+){0,3}(?:until|till|for\s+now)\b|(?:leave|keep)\s+(?:(?![.!?;])[\w-]+\s+){0,4}(?:pending|open|on\s+hold)\b|defer(?:\s+(?:the|this|that|it))?|park(?:\s+(?:the|this|that|it))?|not\s+(?:yet|now|right\s+now|sure|ready(?:\s+to)?)|no\s+(?:decision|choice|answer|verdict|preference)\s+yet\b|wait\s+(?:until|till|for\b)|on\s+(?:my|our|the)\s+way\b|(?:(?:i|we)(?:['’]?ll|\s+will)|\bwill)\s+(?:do|handle|check|review|look\s+at|get\s+to|reply|respond)\s+(?:it|this|that)\b|before\s+(?:you|we|i|approving|merging|deploying|shipping|picking|choosing|using)|(?:if|when|whether)\s+(?:(?:we|you|i)\s+(?:should|can)|to)|do(?:n['’]?t|\s+not)|never\s+[a-z]+)\b(?:(?!\b(?:but|then)\b)[^,.;!])*/gi;

const DEFERRAL_CORE_PATTERN =
  String.raw`(?:not\s+(?:yet|now|right\s+now|sure(?:\s+yet)?|decided(?:\s+yet)?|chosen(?:\s+yet)?|ready\b)|no\s+(?:decision|choice|answer|verdict|preference)\s+yet|(?:have|has)\s+not\s+(?:yet\s+)?(?:decided|chosen|picked|selected|made\s+(?:a\s+(?:choice|decision)|up\s+(?:my|our)\s+mind))\b|(?:haven['’]?t|hasn['’]?t|didn['’]?t)\s+(?:yet\s+)?(?:decided|chosen|picked|selected|decide|choose|pick|select|made\s+(?:a\s+(?:choice|decision)|up\s+(?:my|our)\s+mind)|make\s+(?:a\s+(?:choice|decision)|up\s+(?:my|our)\s+mind))\b|(?:do\s+not|don['’]?t)\s+[a-z]+\b[^.!?;]{0,45}\byet\b|hold\s+(?:off|this|that|it|on\s+(?:this|that|it))\b|(?:^|(?<=[.!?;,]\s+)|(?<=\b(?:and|but|actually|please|just|let['’]?s|let\s+us|we\s+should|i['’]?ll|we['’]?ll|will)\s+))hold(?:ing)?(?=[.!,\s]*$|\s+\S)|hold\s+(?:(?![.!?;])[^.!?;]{1,35}\s+)?(?:until|till|for\s+now)\b|(?:leave|keep)\s+(?:(?![.!?;])[^.!?;]{1,40}\s+)?(?:pending|open|on\s+hold)\b|(?:please\s+)?wait(?=[.!,\s]*$|\s+(?:a\s+(?:bit|sec(?:ond)?|min(?:ute)?|moment)|for\s+(?:now|me|us|(?:my|our|your|their|the)\s+(?:decision|approval|confirmation|reply|response|review|input|recommendation|go[- ]ahead|sign[- ]off|answer|team)\b)|until\b|till\b))|on\s+(?:my|our|the)\s+way\b|away\s+from\s+(?:my\s+|the\s+)?(?:laptop|computer|desk|keyboard)\b|be\s+(?:right\s+)?back\s+in\b|(?:(?:i|we)(?:['’]?ll|\s+(?:will|can|am\s+going\s+to|are\s+going\s+to))|\bwill)\s+(?:do|handle|check|review|look\s+at|get\s+to|reply|respond|decide\s+on)\s+(?:it|this|that)\s+(?:in\s+(?:a\s+|an\s+|\d+|one|two|three|four|five|ten|fifteen|twenty|thirty|a\s+few|a\s+couple(?:\s+of)?)\s*(?:min(?:ute)?s?|hrs?|hours?|secs?|seconds?|moment|bit)|shortly|soon|later|tomorrow|tonight|when\s+i\b|once\s+i\b)|(?:i|we)(?:['’]?ll|\s+(?:will|need\s+to|want\s+to|should|have\s+to))\s+(?:decide(?=[.!,\s]*$|\s+(?:(?:on|about)\s+[^.!?;]{1,40}\s+)?(?:later|tomorrow|tonight|soon|next\s+week|after\b|once\b|when\b|on\s+(?:mon|tue|wed|thu|fri|sat|sun)\b))|think\s+about\s+(?:it|this)\b|consider(?:\s+(?:this|that|it|the\s+\w+))?\b|let\s+you\s+know\b|check\s+with\s+(?:my|our|the)\s+\w+|wait\s+for\b|(?:think(?:\s+about\s+(?:it|this))?|review|check|look|revisit|get\s+back\s+to\s+you)\s+(?:later|tomorrow|tonight|next\s+week|on\s+(?:mon|tue|wed|thu|fri|sat|sun)|after\b)|get\s+back\s+to\s+you\b)|before\s+(?:i|we)\s+(?:decide|choose|pick|approve)\b|(?:just\s+|please\s+)?(?:explain|show|list|compare)\b[^.!?;]{0,60}\b(?:first|tradeoffs?|risks?|options?|pros\s+and\s+cons)\b|let\s+me\s+(?:think(?:\s+about\s+(?:it|this))?|sleep\s+on\s+(?:it|this)|decide\s+(?:later|tomorrow)|check\s+first|get\s+back\s+to\s+you|(?:see|review|check|read|look\s+at)\b[^.!?;]{0,50}\bfirst\b)|(?:show|send|share|give)\s+me\b[^.!?;]{0,50}\bfirst\b|give\s+me\s+(?:a\s+(?:day|moment|minute|sec(?:ond)?|hour|bit)|some\s+time)|(?:ask|ping|remind|check\s+with)\s+me\s+(?:again\s+)?(?:later|tomorrow|tonight|next\s+week|on\s+(?:mon|tue|wed|thu|fri|sat|sun)|in\s+\d)|(?:check|circle)\s+back\s+(?:later|tomorrow|next\s+week|on\s+(?:mon|tue|wed|thu|fri|sat|sun))|revisit\s+(?:this\s+)?(?:later|tomorrow|next\s+week)|decide\s+(?:later|tomorrow)|park\s+(?:this|that|it)\s+for\s+now|need\s+(?:more\s+)?(?:time(?:\s+to\s+decide)?|(?:info|information|context|details?|background|clarity|clarification)(?=[.!?,;\s]*$|\s+(?:first|before\b|to\s+decide|please|on\b|about\b)))|still\s+(?:thinking|deciding)|(?:please\s+)?defer(?=[.!,\s]*$|\s+(?:this|that|it|the\s+\w+|for\s+now|until\b|till\b)))`;

const DECISION_DEFERRAL_RE = new RegExp(
  String.raw`^(?:not\s+(?:yet|now|right\s+now|sure(?:\s+yet)?|decided(?:\s+yet)?)|no\s+(?:decision|choice|answer|verdict|preference)(?:\s+yet)?|hold\s+(?:off|on|this|that|it)(?:\s+one)?|(?:please\s+)?defer|(?:please\s+)?wait(?:\s+(?:a\s+(?:bit|sec|moment)|for\s+now))?|later(?:\s+today)?|tomorrow|tbd|undecided|decide\s+(?:later|tomorrow))[.!,\s]*$|(?:^|[.!?\n]\s*)(?:more\s+(?:info|information|context|details?|background)(?:[,\s]+please)?|(?:info|information|context|details?|background)[,\s]+please)(?=[.!?,;\s]*$|\s+(?:first|before\b|on\b|about\b))|\b${DEFERRAL_CORE_PATTERN}\b`,
  'i'
);

const DEFERRAL_PHRASE_CLAUSE_RE = new RegExp(
  String.raw`(?:^|[.!?\n]\s*)(?:more\s+(?:info|information|context|details?|background)(?:[,\s]+please)?|(?:info|information|context|details?|background)[,\s]+please)(?=[.!?,;\s]*$|\s+(?:first|before\b|on\b|about\b))(?:(?!\b(?:but|then)\b)[^,.;!])*|\b${DEFERRAL_CORE_PATTERN}\b(?:(?!\b(?:but|then)\b)[^,.;!])*`,
  'gi'
);

const LEADING_QUESTION_RE =
  /^(?:how|when|where|which|what|why|who|is|are|does|did|(?:can|could|would|will|should)\s+(?:you|we|i|they|it)|do\s+(?:you|we|i|they))\b/i;

const READ_ONLY_NON_ANSWER_RE =
  /\bread[- ]?only\s+(?:question|check|query|inquiry|clarification|status|follow[- ]?up)\b|^\s*read[- ]?only(?=[.,!:;—–\s]*$|[.,!:;—–](?:\s|$)|\s+[-—–]\s|\s+(?:please|for\s+now)\b)/i;

const NON_ANSWER_LEAD_IN_RE =
  /^(?:hi|hey|hello|thanks|thank\s+you|ty|thx|sorry|excuse\s+me|pardon|fyi|btw|by\s+the\s+way|note|update|updates|status|progress|eta|ok(?:ay)?|k|got\s+it|understood|noted|cool|sure|alright|roger|ack|makes\s+sense|fair\s+enough|good\s+point|good\s+question|interesting|sounds\s+good|never\s+mind|(?:quick|one|just\s+a|small|short|follow[- ]?up|clarifying|side|unrelated|another)\s+(?:question|thing|note|check|thought|clarification|detail|point)|question|clarification|context|background|details?|info(?:rmation)?|more\s+(?:info|information|context|details?|background|time|clarity|clarification)|read[- ]?only(?=[.,!:;—–\s]*$|[.,!:;—–](?:\s|$)|\s+[-—–]\s|\s+(?:question|check|query|inquiry|clarification|status|follow[- ]?up|please|for\s+now)\b)|just\s+checking|checking\s+in|one\s+thing|one\s+(?:sec(?:ond)?|moment|minute)|hang\s+on|hmm+|hm+|um+|uh+|well|so|actually|wait|hold|pause|maybe|perhaps|unsure|undecided|unclear|uncertain|not\s+(?:yet|now|sure|decided|chosen|ready|clear)|no\s+(?:decision|choice|answer|verdict|preference|call|idea|rush|worries|hurry|clue)|nothing\s+yet|none\s+yet|need\s+(?:more\s+)?(?:info|information|context|details?|background|time|clarity|clarification)|let\s+me\s+\w+|give\s+me\s+\w+|before\s+(?:i|we|deciding|choosing|picking|approving)\b|still\s+\w+|thinking|considering|pending|on\s+hold|tbd|deferred|later|soon|please\b|just\b|(?:i|we)(?:['’]?(?:m|re|ve|ll|d)|\s+(?:am|are|have|had|need|want|don['’]?t|do\s+not|can['’]?t|cannot|will|would|might|was|were|just|still))\b|(?:it|this|that|there)(?:['’]?s|\s+(?:is|are|was|were|looks|seems|says|failed|broke|keeps|won['’]?t|doesn['’]?t))\b)|.*\byet$/i;

/** Vague objections or evaluative reactions before a question (e.g. "Too expensive. What else is there?"). */
const VAGUE_OBJECTION_LEAD_IN_RE =
  /^(?:(?:way|far|much|a\s+bit|a\s+little|slightly|pretty|very|really|quite|rather|somewhat|kind\s+of|sort\s+of|still|probably)\s+)?(?:too\s+\w+|(?:looks?|seems?|sounds?|feels?|appears?)\s+(?:(?:a\s+(?:bit|little)|too|pretty|very|really|quite|kind\s+of|sort\s+of|somewhat)\s+)?(?:risky|expensive|costly|pricey|slow|sluggish|off|wrong|weird|odd|strange|sketchy|fragile|brittle|unsafe|dangerous|unclear|confusing|ambiguous|incomplete|broken|buggy|bad|worse|poor|weak|heavy|noisy|messy|bloated|complex|complicated|hard|difficult|tricky|questionable|doubtful|suspicious|concerning|worrying|worrisome|problematic|unnecessary|excessive|redundant|overkill|premature|outdated|stale|rough|tight|high|low|unrealistic|unconvincing|unreasonable|unacceptable|not\s+\w+)|(?:expensive|costly|pricey|risky|unsafe|dangerous|slow|sluggish|complex|complicated|confusing|overkill|premature|questionable|concerning|worrying|worrisome|problematic|sketchy|fragile|brittle|messy|bloated|wrong|off|bad|poor|weak|unconvincing|unreasonable|unacceptable|weird|odd|strange|skeptical|concerned|worried|hesitant|reluctant|doubtful|meh|ouch|yikes)\b|not\s+(?:good|great|ideal|worth|enough|convinced|sold|happy|comfortable|loving|thrilled|feeling|working|quite|really|a\s+fan)\b|(?:hard\s+)?pass\b|no\s+thanks\b|nah\b)/i;

/** Follow-up questions explicitly soliciting other options or alternatives rather than moving to a next step. */
const ALTERNATIVES_FOLLOWUP_QUESTION_RE =
  /\b(?:what\s+else\s+(?:is\s+there|do\s+we\s+have|can\s+we\s+(?:do|use|try))|(?:any|what)\s+(?:are\s+(?:the\s+)?)?(?:other|alternative)\s+(?:options?|choices?|approaches?|paths?|ways?|ideas?)|alternatives?\b|anything\s+else\s+(?:we\s+can\s+(?:do|use|try)|cheaper|faster|simpler|safer|better)|instead\s*[?？])/i;

const TRAILING_HARD_BLOCK_OR_REVERSAL_RE =
  /\b(?:actually|never\s*mind|on\s+second\s+thought|scratch\s+that|hold\b|on\s+hold\b|wait(?:ing)?\b|paus(?:e|ing)\b|defer(?:ring)?\b|park(?:ing)?\b|not\s+(?:yet|now|sure|ready|decided|chosen)\b|haven['’]?t\s+(?:decided|chosen|picked)\b|have\s+not\s+(?:decided|chosen|picked)\b|no\s+(?:decision|choice|answer)\b|(?:do\s+not|don['’]?t)\s+(?:act|proceed|send|merge|deploy|ship|do|start|run)\b|(?:keep|leave)\b[^.!?;]{0,30}\b(?:open|pending|on\s+hold|paused)\b|let\s+me\s+(?:check|review|think|see|verify|confirm|decide)\b|(?:i|we)(?:['’]?ll|\s+(?:will|need\s+to|want\s+to|should|going\s+to))\s+(?:decide|choose|pick|select|approve)\b)/i;

const EXPLICIT_YES_NO_OR_ACTION_OPENER_RE =
  /^(?:(?:please\s+)?(?:yes|yep|yeah|no(?=$|[.,!]\s*(?:$|(?:don['’]?t|do\s+not|skip|cancel|drop|reject|keep|leave|stop)\b))|approved?|go\s+ahead(?!\s+and\s+(?:wait|hold|pause|defer|skip|stop)\b)|proceed|done|confirmed?|agreed|lgtm|do\s+(?:it|this|that)|ship\s+(?:it|this|that)|send\s+(?:it|this|that)|merge\s+(?:it|this|that)|deploy\s+(?:it|this|that)|cancel\s+(?:it|this|that)|skip\s+(?:it|this|that))(?:[,.\s!]+(?:please\s+)?(?:do\s+(?:it|this|that)|go\s+ahead|proceed|send\s+(?:it|this|that)|merge\s+(?:it|this|that)|deploy\s+(?:it|this|that)|ship\s+(?:it|this|that)|cancel\s+(?:it|this|that)|thanks|thank\s+you))*|(?:yes|yep|yeah),\s+(?:please\s+)?(?:do|go|use|pick|choose|select|merge|deploy|send|approve|proceed|ship|publish|release|run|enable|disable|keep|cancel|skip|drop|delete)\b|(?:no|nope),\s+(?:please\s+)?(?:don['’]?t|do\s+not|skip|cancel|drop|reject|keep|leave|stop)\b)$/i;

const EXPLICIT_CONCRETE_OPTION_PICK_RE =
  /^(?:the\s+)?(?:(?:option|choice|plan|variant|path|route|branch|item|tier|approach)\s+[a-z0-9#_-]+|(?:first|second|third|fourth|1st|2nd|3rd|left|right|top|bottom|last|default)(?:\s+(?:one|option|choice|plan|branch))?|[a-d]|[1-9]|#[1-9]\d*|blue|red|green|amber|yellow|orange|purple|black|white|gr[ae]y|dark|light|staging|prod|production|dev|local|main|master|postgres(?:ql)?|mysql|sqlite|redis|slack|email|whatsapp|copper|paper|pearl|(?:[$€£¥]\s*)?\d[\d,]*(?:\.\d+)?(?:\s*(?:k|m|b|%|usd|eur|gbp|pkr|ms|s|secs?|mins?|hrs?|h|d|days?|weeks?|months?|gb|mb|kb|tb|px|rem|em|x|\/[a-z]+))?|(?=[a-z0-9_./#$%-]*[\d/_#$%-])[a-z0-9][a-z0-9_./#$%-]{1,40})$/i;

function isExplicitConcreteDecisionClause(clause: string): boolean {
  if (/[?？]/.test(clause)) return false;
  if (LEADING_QUESTION_RE.test(clause)) return false;
  if (READ_ONLY_NON_ANSWER_RE.test(clause)) return false;
  if (DECISION_DEFERRAL_RE.test(clause)) return false;
  const effective = clause
    .replace(DEFERRED_CLAUSE_RE, ' ')
    .replace(DEFERRAL_PHRASE_CLAUSE_RE, ' ');
  if (CONCRETE_DECISION_ACTION_RE.test(effective)) return true;
  const cleaned = effective
    .replace(/^[\s.,;:!?*_`'"“‘()\[\]-]+|[\s.,;:!?*_`'"“‘()\[\]-]+$/g, '')
    .trim();
  if (!cleaned || !/[a-z0-9]/i.test(cleaned)) return false;
  if (
    NON_ANSWER_LEAD_IN_RE.test(cleaned) ||
    VAGUE_OBJECTION_LEAD_IN_RE.test(cleaned) ||
    FOLLOWUP_QUESTION_RE.test(cleaned) ||
    STATUS_OR_PROGRESS_REQUEST_RE.test(cleaned) ||
    /^read[- ]?only$/i.test(cleaned)
  ) {
    return false;
  }
  const cleanedChoice = cleaned.replace(/\s+(?:for\s+now|to\s+start|for\s+today)$/i, '').trim();
  return (
    EXPLICIT_YES_NO_OR_ACTION_OPENER_RE.test(cleaned) ||
    EXPLICIT_CONCRETE_OPTION_PICK_RE.test(cleaned) ||
    (cleanedChoice.length > 0 && EXPLICIT_CONCRETE_OPTION_PICK_RE.test(cleanedChoice))
  );
}

function isDecisionDeferral(text: string): boolean {
  const unquoted = stripReportedSpeech(text);
  if (!DECISION_DEFERRAL_RE.test(unquoted)) return false;
  const sentences = unquoted
    .split(/(?<=[.!?;]["'”’)\]]*)\s+|\r?\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (sentences.length >= 2) {
    const [firstSentence, ...restSentences] = sentences;
    const restJoined = restSentences.join(' ');
    if (
      isExplicitConcreteDecisionClause(firstSentence) &&
      !TRAILING_HARD_BLOCK_OR_REVERSAL_RE.test(restJoined)
    ) {
      return false;
    }
    if (/^(?:actually|never\s*mind|on\s+second\s+thought|scratch\s+that)\b/i.test(restJoined)) {
      return true;
    }
  }
  const clauseMatch = unquoted.match(/^([^,;—–]+?)\s*(?:[,;—–]|\s+-\s+)\s*(.+)$/);
  if (clauseMatch) {
    const firstClause = clauseMatch[1].trim();
    const restClause = clauseMatch[2].trim();
    if (
      firstClause &&
      restClause &&
      isExplicitConcreteDecisionClause(firstClause) &&
      !TRAILING_HARD_BLOCK_OR_REVERSAL_RE.test(restClause)
    ) {
      return false;
    }
    if (/^(?:actually|never\s*mind|on\s+second\s+thought|scratch\s+that)\b/i.test(restClause)) {
      return true;
    }
  }
  return !CONCRETE_DECISION_ACTION_RE.test(
    unquoted.replace(DEFERRED_CLAUSE_RE, ' ').replace(DEFERRAL_PHRASE_CLAUSE_RE, ' ')
  );
}

function hasDeclarativeConcreteDecision(text: string): boolean {
  const unquoted = stripReportedSpeech(text);
  const sentences = unquoted
    .split(/(?<=[.!?;]["'”’)\]]*)\s+|\r?\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return sentences.some((sentence, index) => {
    if (/[?？]/.test(sentence)) return false;
    if (LEADING_QUESTION_RE.test(sentence)) return false;
    if (isDecisionDeferral(sentence)) return false;
    const effective = sentence
      .replace(DEFERRED_CLAUSE_RE, ' ')
      .replace(DEFERRAL_PHRASE_CLAUSE_RE, ' ');
    if (CONCRETE_DECISION_ACTION_RE.test(effective)) return true;
    // Allow a concise concrete answer leading into a follow-up question (e.g. "Blue. Which font comes next?").
    if (index === 0 && sentences.length > 1) {
      const normalizedSentence = sentence.replace(/\s+/g, ' ').trim();
      const normalizedEffective = effective.replace(/\s+/g, ' ').trim();
      if (normalizedEffective !== normalizedSentence) return false;
      const cleaned = normalizedEffective
        .replace(/^[*_`'"“‘([\s]+|[*_`'"”’)\].!,\s]+$/g, '')
        .trim();
      if (
        !cleaned ||
        NON_ANSWER_LEAD_IN_RE.test(cleaned) ||
        VAGUE_OBJECTION_LEAD_IN_RE.test(cleaned) ||
        FOLLOWUP_QUESTION_RE.test(cleaned) ||
        STATUS_OR_PROGRESS_REQUEST_RE.test(cleaned)
      ) {
        return false;
      }
      const rest = sentences.slice(1).join(' ');
      if (ALTERNATIVES_FOLLOWUP_QUESTION_RE.test(rest)) {
        return false;
      }
      const words = cleaned.split(/\s+/);
      return words.length >= 1 && words.length <= 4 && /^[a-z0-9]/i.test(cleaned);
    }
    return false;
  });
}

function isDecisionFollowUp(text: string): boolean {
  const compact = text.trim().replace(/\s+/g, ' ');
  if (/^(?:status|updates?|progress|eta)[.!]*$/i.test(compact)) return true;
  if (
    /\b(?:clarif(?:y|ication)|without approval|still broken|(?:do not|don['’]?t) mark|read[- ]?only\s+(?:question|check|query|inquiry|clarification|status|follow[- ]?up))\b/i.test(
      compact
    )
  ) {
    return true;
  }
  if (isDecisionDeferral(compact)) return true;
  const hasQuestionOrStatusRequest =
    /[?？]/.test(compact) ||
    LEADING_QUESTION_RE.test(compact) ||
    FOLLOWUP_QUESTION_RE.test(compact) ||
    READ_ONLY_NON_ANSWER_RE.test(compact) ||
    STATUS_OR_PROGRESS_REQUEST_RE.test(compact);
  if (hasQuestionOrStatusRequest) {
    return !hasDeclarativeConcreteDecision(compact);
  }
  return false;
}

const EXPLICIT_COMPLETION_RE =
  /^(?:(?:ok(?:ay)?|yes|yep|yeah|alright|sure)[.,!\s]+)?(?:all\s+done(?:\s+(?:now|here|thanks|thank\s+you|with\s+(?:the\s+|that\s+)?(?:grant|login|sign[ -]?in|auth))|\s*[,.\-—–]+\s*(?:thanks|thank\s+you|(?:please\s+)?(?:try\s+(?:now|again)|continue|proceed|go\s+ahead|carry\s+on)))?|done(?:\s+(?:now|here|thanks|thank\s+you|with\s+(?:the\s+|that\s+)?(?:grant|login|sign[ -]?in|auth)))?|(?:done|granted|approved|renewed)\s*[,.\-—–]+\s*(?:thanks|thank\s+you|(?:please\s+)?(?:try\s+(?:now|again)|continue|proceed|go\s+ahead|carry\s+on))|approved(?:\s+it)?|granted(?:\s+it)?|completed(?:\s+it)?|renewed(?:\s+it)?|all\s+set|signed\s+in|logged\s+in|re-?authenticated|re-?authed|carry\s+on|continue|proceed|go\s+ahead|resolved|fixed|try\s+(?:now|again))[.!\s]*$|^(?:all\s+done|done|granted|approved|renewed)[.,!\s\-—–]+(?:please\s+)?(?:try\s+(?:now|again)|continue|proceed|go\s+ahead|carry\s+on|thanks|thank\s+you)\b|^(?:ok(?:ay)?)[.,!\s\-—–]+(?:please\s+)?(?:try\s+(?:now|again)|(?:all\s+)?done)\b|\b(?:signed\s+in|logged\s+in|re-?authenticated|re-?authed|carry\s+on|(?:i\s+)?(?:approved|granted|completed|finished|renewed|did)\s+(?:it|that|this|(?:the\s+|that\s+|this\s+|my\s+)?(?:aws|sso|oauth|grant|login|sign[ -]?in|auth(?:entication)?|access))|(?:added|updated|set|rotated|saved)\s+(?:the\s+)?(?:api\s+)?(?:key|token|secret|credentials?)|(?:aws|sso|oauth|grant|login|sign[ -]?in|account|session|auth(?:entication)?|access)\s+(?:is\s+)?(?:done|completed?|approved|granted|renewed|active|working|ready|fixed|resolved)|(?:it(?:['’]?s|s|\s+is)|that(?:['’]?s|s|\s+is)|i(?:['’]?m|\s+am))\s+(?:all\s+)?(?:done|signed\s+in|logged\s+in|all\s+set|re-?authenticated))\b/i;

/**
 * Keeps unresolved sign-ins (unless explicitly and affirmatively completed), outbound drafts,
 * multi-decision cards, and clarification questions open when the operator sends a plain chat message.
 */
export function shouldKeepCardOpenOnReply(
  card: Pick<InboxCard, 'kind' | 'items'>,
  pendingDecisionCount: number,
  text: string
): boolean {
  if (card.kind === 'outbound_draft') return true;
  if (pendingDecisionCount >= 2) return true;
  const trimmed = text.trim();
  if (card.kind === 'auth_grant') {
    // File-only sends (empty text), questions, negations, wrong-account reports, and prospective
    // statements must keep a pending sign-in open until an explicit affirmative completion.
    if (!trimmed || /^see the attached files\.?$/i.test(trimmed)) return true;
    if (trimmed.includes('?') || FOLLOWUP_QUESTION_RE.test(trimmed) || NEGATIVE_OR_UNRESOLVED_AUTH_RE.test(trimmed)) {
      return true;
    }
    return !EXPLICIT_COMPLETION_RE.test(trimmed);
  }
  if (!trimmed) return false;
  return isDecisionFollowUp(trimmed);
}

/**
 * True when a card has no linked T3 thread and cannot dispatch replies to an agent.
 */
export function hasUnavailableReplyDestination(
  card: Pick<InboxCard, 'kind' | 'threadId'>,
  _text?: string
): boolean {
  return !card.threadId;
}

export { fileKey, type UploadState } from '@/lib/draft-store';

export function isAcceptedFile(file: File): boolean {
  return ACCEPTED_EXTENSIONS.test(file.name);
}

export function buildExpectedReplyItems(
  card: Pick<InboxCard, 'items'>
): ExpectedReplyItem[] | undefined {
  if (!Array.isArray(card.items) || card.items.length === 0) return undefined;
  const items = card.items
    .filter((it): it is NonNullable<typeof it> => Boolean(it && typeof it.ask === 'string'))
    .map((it) => ({
      ask: it.ask,
      context: it.context ?? null,
      defaultAction: it.defaultAction ?? '',
      deadlinePkt: it.deadlinePkt ?? null,
    }));
  return items.length > 0 ? items : undefined;
}

/**
 * What to do with a failed reply or decision. `ask`: the server asked about something that came
 * after a draft, and nothing was sent; the text stays and the card shows the question.
 */
export function cardReplyFailureAction(f: {
  status: number;
  message: string;
  laterActivity: boolean;
  uncertainDelivery: boolean;
  hasThread: boolean;
  hasOriginal: boolean;
}): 'ask' | 'replayed' | 'uncertain' | 'conflict' | 'failed' {
  if (f.status === 409 && f.laterActivity) return 'ask';
  if (f.status === 409 && /already dispatched/i.test(f.message) && f.hasOriginal) return 'replayed';
  if (f.uncertainDelivery && f.hasThread) return 'uncertain';
  if (f.status === 409) return 'conflict';
  return 'failed';
}

interface PendingSend {
  selections: DecisionSelection[];
  note: string;
  lane: 'min' | 'max' | null;
  attachments: string[];
  /** Ask version bound when the operator originally submitted this payload. */
  expectedAskMessageId: string | null;
  /** Native T3 `user_input_request` `questionsHash` captured when submitting a plain `/reply`. */
  expectedQuestionsHash?: string | null;
  /** Decision item asks & proposed defaults captured when submitting a plain `/reply`. */
  expectedItems?: ExpectedReplyItem[];
  /** Stable idempotency token reused across retries of the same send. */
  clientRequestId?: string;
}

/** A send T3 did not confirm in time. It may or may not have reached the thread. */
export interface UnconfirmedSend extends PendingSend {
  messageId?: string | null;
  startedAt: number;
  /** Exact outgoing message built for the original send. */
  outgoing: string;
  /** A distinctive line of the message, used to look for it in the thread. */
  needle: string;
  /** Thread message IDs already present BEFORE this send was dispatched, so older identical replies never false-match Verify. */
  preSendMessageIds: string[];
  /** True only when the thread timeline was loaded before send; without a baseline, Verify rejects pre-send timestamps strictly. */
  hasPreSendBaseline?: boolean;
  /** `missing` once a check of the thread did not find it. */
  checked: 'not_yet' | 'missing';
  /** Set when the person pressed Go back on the question a retry of this reply got. */
  wentBack?: true;
}

const sentHistoryByScope = new Map<string, string[]>();

export function sentHistoryScopeKey(card: Pick<InboxCard, 'workspace' | 'threadId' | 'id'>): string {
  return `${card.workspace}::${card.threadId ?? card.id}`;
}

export function getScopedSentHistory(scopeKey: string): string[] {
  return (sentHistoryByScope.get(scopeKey) ?? []).slice();
}

export function rememberSentForScope(scopeKey: string, text: string): void {
  const value = text.trim();
  if (!value) return;
  const list = sentHistoryByScope.get(scopeKey) ?? [];
  const at = list.indexOf(value);
  if (at !== -1) list.splice(at, 1);
  list.push(value);
  if (list.length > 30) list.shift();
  sentHistoryByScope.set(scopeKey, list);
}

const UNCONFIRMED_KEY = (cardId: string) => `ci.unconfirmed.${cardId}`;
const unconfirmedMemory = new Map<string, UnconfirmedSend>();
const inFlightCardSends = new Set<string>();
const unconfirmedListeners = new Set<(cardId: string, value: UnconfirmedSend | null) => void>();
/**
 * An unconfirmed reply whose record was dropped, at a change of ask or question, a card switch or
 * a page load. Its request ID no longer guards it, so it is stored apart until the thread has been
 * read: then a reply kept by Go back goes back into an empty composer, and a reply whose text is
 * still in the composer leaves it there only if its first attempt did not land. An unmount or a
 * reload in between loses nothing.
 */
const KEPT_REPLY_KEY = (cardId: string) => `ci.keptReply.${cardId}`;

function noteDroppedReply(cardId: string, record: UnconfirmedSend): void {
  if (!record.note.trim()) return;
  try {
    window.sessionStorage.setItem(KEPT_REPLY_KEY(cardId), JSON.stringify(record));
  } catch {
    // ignore storage restrictions
  }
}

function readKeptReply(cardId: string): UnconfirmedSend | null {
  try {
    const raw = window.sessionStorage.getItem(KEPT_REPLY_KEY(cardId));
    const parsed = raw ? (JSON.parse(raw) as UnconfirmedSend) : null;
    return parsed && typeof parsed.note === 'string' && typeof parsed.outgoing === 'string' ? parsed : null;
  } catch {
    return null;
  }
}

function clearKeptReply(cardId: string): void {
  try {
    window.sessionStorage.removeItem(KEPT_REPLY_KEY(cardId));
  } catch {
    // ignore storage restrictions
  }
}

const sentNoteListeners = new Set<(cardId: string, sent: string) => void>();

/**
 * Takes a sent reply's text out of the card's stored draft, for a send the open composer did not
 * clear, and out of the composer of any newer copy of the card that is open now.
 */
function clearSentNoteFromStoredDraft(cardId: string, sent: string): void {
  for (const fn of sentNoteListeners) fn(cardId, sent);
  try {
    const raw = readCardDraft(draftStorageKey(cardId));
    if (!raw) return;
    const parsed = JSON.parse(raw) as { askMessageId?: string | null } | null;
    const draft = parseStoredDraft(raw, parsed?.askMessageId ?? null);
    if (!sent.trim() || draft.note.trim() !== sent.trim()) return;
    const next = { ...draft, note: '' };
    delete next.askChanged;
    delete next.baseQuestionsHash;
    writeCardDraft(draftStorageKey(cardId), isDraftEmpty(next) ? null : JSON.stringify(next));
  } catch {
    // ignore storage restrictions
  }
}

function notifyUnconfirmed(cardId: string, value: UnconfirmedSend | null): void {
  for (const fn of unconfirmedListeners) {
    try {
      fn(cardId, value);
    } catch {
      // ignore listener errors
    }
  }
}

export function clearAllSentHistory(): void {
  sentHistoryByScope.clear();
  for (const cardId of Array.from(unconfirmedMemory.keys())) {
    unconfirmedMemory.delete(cardId);
    notifyUnconfirmed(cardId, null);
  }
  try {
    for (let i = window.sessionStorage.length - 1; i >= 0; i--) {
      const k = window.sessionStorage.key(i);
      if (k && (k.startsWith('ci.unconfirmed.') || k.startsWith('ci.keptReply.'))) window.sessionStorage.removeItem(k);
    }
  } catch {
    // ignore storage restrictions
  }
}

/**
 * The stored unconfirmed reply for this ask; one for another ask is dropped. `onOpen` is set only
 * where the card is shown with its current ask, at a mount or a card switch, so a reply kept by Go
 * back that is dropped there can put its text back.
 */
function readUnconfirmed(cardId: string, askMessageId: string | null, onOpen = false): UnconfirmedSend | null {
  const mem = unconfirmedMemory.get(cardId);
  if (mem) {
    if ((mem.expectedAskMessageId ?? null) === (askMessageId ?? null)) return mem;
    if (onOpen) noteDroppedReply(cardId, mem);
    unconfirmedMemory.delete(cardId);
  }
  try {
    const raw = window.sessionStorage.getItem(UNCONFIRMED_KEY(cardId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as UnconfirmedSend;
    if (!parsed || typeof parsed !== 'object' || typeof parsed.outgoing !== 'string') return null;
    if ((parsed.expectedAskMessageId ?? null) !== (askMessageId ?? null)) {
      if (onOpen) noteDroppedReply(cardId, parsed);
      window.sessionStorage.removeItem(UNCONFIRMED_KEY(cardId));
      return null;
    }
    unconfirmedMemory.set(cardId, parsed);
    return parsed;
  } catch {
    return null;
  }
}

function writeUnconfirmed(cardId: string, value: UnconfirmedSend | null): void {
  if (value === null) {
    unconfirmedMemory.delete(cardId);
    try {
      window.sessionStorage.removeItem(UNCONFIRMED_KEY(cardId));
    } catch {
      // ignore storage restrictions
    }
    notifyUnconfirmed(cardId, null);
    return;
  }
  unconfirmedMemory.set(cardId, value);
  try {
    window.sessionStorage.setItem(UNCONFIRMED_KEY(cardId), JSON.stringify(value));
  } catch {
    // ignore storage restrictions
  }
  notifyUnconfirmed(cardId, value);
}

interface UseCardReplyArgs {
  card: InboxCard;
  decision: DecisionDraftState;
  onSnapshot: (snapshot: DashboardSnapshot) => void;
  /** Called after a reply went out, so the thread view can load it. */
  onSent?: () => void;
  /** Known thread message IDs loaded before dispatch, used as a pre-send cursor for 504 Verify. */
  knownMessageIds?: string[];
  /** True when the thread timeline successfully loaded before send. */
  timelineReady?: boolean;
  includeAskContext?: boolean;
  /** Open sibling card summaries/asks in the same thread for disambiguating `[Re: ...]` headers. */
  siblingAskSummaries?: readonly string[];
  /** Optional optimistic chat queue. When supplied, `submit` enqueues immediately and dispatches FIFO. */
  queue?: MessageQueueState;
  /** Optional explicit keep-open override for ongoing live conversation. */
  keepOpen?: boolean;
}

/**
 * Everything that leaves the detail pane goes through here: one `submit` shared by the decision
 * panel's Send button, Enter in the composer and Cmd+Enter from anywhere. Answers go to the
 * decide endpoint, a reply with no answers to the reply endpoint, and both carry the ask the
 * operator was looking at, so the server refuses a reply to an ask that has since changed.
 */
export function useCardReply({
  card,
  decision,
  onSnapshot,
  onSent,
  knownMessageIds = [],
  timelineReady = false,
  includeAskContext = false,
  siblingAskSummaries = [],
  queue,
  keepOpen = false,
}: UseCardReplyArgs) {
  const askId = card.askMessageId ?? null;
  const currentQuestionsHash = getNativeUserInputQuestionsHash(card);
  const nativeQuestionChanged = decision.nativeQuestionStale;
  const acknowledgeNativeQuestionChange = decision.acknowledgeNativeQuestion;
  const readStaged = useCallback(() => getStagedCardAttachments(card.id, askId), [card.id, askId]);
  // Uploads can finish while another card is open or after this one has remounted.
  const staged = useSyncExternalStore(subscribeStagedCards, readStaged, readStaged);
  const { files = [], uploads = {}, lane = null, missing = [] } = staged ?? {};
  const [sending, setSending] = useState(false);
  /** A question the server asked before a reply on a draft card went to T3. Nothing was sent. */
  const [laterAskState, setLaterAsk] = useState<{
    cardId: string;
    askMessageId: string | null;
    payload: PendingSend;
    activity: DraftLaterActivity;
    confirmNotDelivered: boolean;
  } | null>(null);
  const [unconfirmed, setUnconfirmedState] = useState<UnconfirmedSend | null>(() =>
    readUnconfirmed(card.id, card.askMessageId ?? null, true)
  );
  const historyScopeKey = sentHistoryScopeKey(card);
  const [checking, setChecking] = useState(false);
  const [history, setHistory] = useState<string[]>(() => getScopedSentHistory(historyScopeKey));
  const toastLink = useMemo(() => cardToastRef(card), [card]);

  const setUnconfirmed = useCallback(
    (next: UnconfirmedSend | null | ((prev: UnconfirmedSend | null) => UnconfirmedSend | null)) => {
      setUnconfirmedState((prev) => {
        const resolved = typeof next === 'function' ? next(prev) : next;
        writeUnconfirmed(card.id, resolved);
        return resolved;
      });
    },
    [card.id]
  );

  const inFlight = useRef(false);
  const noteRef = useRef<string>(decision.draft.note);
  noteRef.current = decision.draft.note;
  const knownMessageIdsRef = useRef<string[]>(knownMessageIds);
  knownMessageIdsRef.current = knownMessageIds;
  const timelineReadyRef = useRef<boolean>(timelineReady);
  timelineReadyRef.current = timelineReady;
  const controllers = useRef(new Map<string, AbortController>());
  const mounted = useRef(true);

  const setLane = useCallback(
    (next: 'min' | 'max' | null) => {
      setStagedCardAttachments(card.id, { files: [], uploads: {}, ...readStaged(), askMessageId: askId, lane: next });
    },
    [card.id, askId, readStaged]
  );

  const dismissMissingFiles = useCallback(() => {
    const current = readStaged();
    if (current) setStagedCardAttachments(card.id, { ...current, missing: [] });
  }, [card.id, readStaged]);

  useEffect(() => {
    mounted.current = true;
    const onUnconfirmed = (changedCardId: string, value: UnconfirmedSend | null) => {
      if (changedCardId !== boundAskRef.current.cardId) return;
      if (value && (value.expectedAskMessageId ?? null) !== (boundAskRef.current.askMessageId ?? null)) {
        return;
      }
      setUnconfirmedState(value);
    };
    unconfirmedListeners.add(onUnconfirmed);
    return () => {
      mounted.current = false;
      unconfirmedListeners.delete(onUnconfirmed);
      // Do NOT abort in-flight uploads on card switch; let them resolve into the staged store so returning preserves them.
    };
  }, []);

  const upload = useCallback(
    (file: File) => {
      const key = fileKey(file);
      const snapCardId = boundAskRef.current.cardId;
      const snapAskId = boundAskRef.current.askMessageId;
      const controller = new AbortController();
      controllers.current.get(key)?.abort();
      controllers.current.set(key, controller);
      const update = (state: UploadState) => {
        if (!controller.signal.aborted) updateStagedUpload(snapCardId, snapAskId, file, state);
      };
      update({ status: 'uploading' });
      api.uploadFile(file, controller.signal)
        .then((res) => update({ status: 'ready', path: res.path }))
        .catch((err: unknown) => {
          const message = err instanceof Error && err.message ? err.message : 'Upload failed';
          update({ status: 'error', message });
        })
        .finally(() => {
          if (controllers.current.get(key) === controller) controllers.current.delete(key);
        });
    },
    []
  );

  /** The composer's file list changed: start what is new, drop what was removed, notify on any omission. */
  const setFiles = useCallback(
    (next: File[]) => {
      const accepted: File[] = [];
      const unsupported: string[] = [];
      const tooLarge: string[] = [];
      let overflowCount = 0;

      for (const file of next) {
        if (!isAcceptedFile(file)) {
          unsupported.push(file.name);
        } else if (file.size > MAX_UPLOAD_BYTES) {
          tooLarge.push(file.name);
        } else if (accepted.length >= MAX_UPLOAD_FILES) {
          overflowCount += 1;
        } else {
          accepted.push(file);
        }
      }

      const warnings: string[] = [];
      if (unsupported.length > 0) {
        warnings.push(
          unsupported.length === 1
            ? `${unsupported[0]} is not a supported file type.`
            : `${unsupported.length} unsupported files skipped (${unsupported.slice(0, 2).join(', ')}).`
        );
      }
      if (tooLarge.length > 0) {
        warnings.push(
          tooLarge.length === 1
            ? `${tooLarge[0]} is over 15 MB.`
            : `${tooLarge.length} files are over 15 MB.`
        );
      }
      if (overflowCount > 0) {
        warnings.push(
          `Up to ${MAX_UPLOAD_FILES} files can be attached at once (${overflowCount} omitted).`
        );
      }
      if (warnings.length > 0) {
        cardToast.warning('Some files were not attached', {
          ...toastLink,
          description: warnings.join(' '),
        });
      }

      const previous = readStaged();
      const current = previous?.files ?? [];
      const before = new Set(current.map(fileKey));
      const after = new Set(accepted.map(fileKey));
      for (const file of current) {
        const key = fileKey(file);
        if (after.has(key)) continue;
        controllers.current.get(key)?.abort();
        controllers.current.delete(key);
      }
      const keptUploads: Record<string, UploadState> = {};
      for (const key of after) {
        if (previous?.uploads[key]) keptUploads[key] = previous.uploads[key];
      }
      const added = accepted.filter((file) => !before.has(fileKey(file)));
      setStagedCardAttachments(card.id, {
        askMessageId: askId,
        files: accepted,
        uploads: keptUploads,
        lane: previous?.lane ?? null,
        missing: remainingReminders(previous?.missing ?? [], added),
      });
      for (const file of accepted) {
        if (!keptUploads[fileKey(file)]) upload(file);
      }
    },
    [upload, readStaged, card.id, askId, toastLink]
  );

  const clearDraftAfterEnqueue = useCallback(() => {
    for (const controller of controllers.current.values()) controller.abort();
    controllers.current.clear();
    setStagedCardAttachments(card.id, null);
  }, [card.id]);

  // Bind pending timeouts, staged attachments, and lane switches strictly to the ask they were
  // created against. When a newer ask arrives on the same card, clear stale state so a retry can
  // never answer ask B with ask A's reply. Switching to another card restores that card's staged files.
  const unconfirmedRef = useRef<UnconfirmedSend | null>(unconfirmed);
  unconfirmedRef.current = unconfirmed;
  const boundAskRef = useRef<{
    cardId: string;
    askMessageId: string | null;
    questionsHash: string | null;
  }>({
    cardId: card.id,
    askMessageId: card.askMessageId ?? null,
    questionsHash: currentQuestionsHash,
  });
  /**
   * Puts a kept reply's text in an empty composer, marked as written for an earlier ask. It is not
   * sent. Its request ID no longer guards it, so the thread is read first: a first attempt that
   * landed late is not put back. A failed read, a composer with text in it, or a card closed during
   * the read leaves it stored for the next time.
   */
  const keptReplyRead = useRef(false);
  /** Set where the card opens or its ask or question changes, the moments a kept reply is looked at. */
  const keptReplyDue = useRef(true);
  const restoreKeptReply = () => {
    const cardId = card.id;
    const threadId = card.threadId;
    const askNow = card.askMessageId ?? null;
    const kept = readKeptReply(cardId);
    if (!kept || keptReplyRead.current) return;
    const same = (note: string) => note.trim() === kept.note.trim();
    // Newer text in the composer is left alone; the reply waits for the next open.
    if (noteRef.current.trim() && !same(noteRef.current)) return;
    keptReplyRead.current = true;
    void (async () => {
      try {
        let landed = false;
        if (threadId) {
          try {
            const res = await api.getThreadMessages(threadId, 30);
            landed = res.messages.some((message) => matchesDelivery(message, cardId, kept));
          } catch {
            return;
          }
        }
        if (!mounted.current || boundAskRef.current.cardId !== cardId) return;
        clearKeptReply(cardId);
        if (landed) {
          // It reached the thread: the same text in the composer would send it twice.
          if (same(noteRef.current)) decision.setNote('');
          return;
        }
        if (!noteRef.current.trim() && kept.wentBack) {
          decision.setNote(kept.note, { askChanged: (kept.expectedAskMessageId ?? null) !== askNow });
        }
      } finally {
        keptReplyRead.current = false;
      }
    })();
  };
  useEffect(() => {
    const onSent = (cardId: string, sent: string) => {
      if (cardId === card.id && sent.trim() && noteRef.current.trim() === sent.trim()) decision.setNote('');
    };
    sentNoteListeners.add(onSent);
    return () => {
      sentNoteListeners.delete(onSent);
    };
  });
  useEffect(() => {
    const nextAsk = card.askMessageId ?? null;
    // Always prune stale ask-A timed-out/failed bubbles on mount, card switch, or ask/question change
    // so ask B is never blocked by an un-verifiable persisted bubble from an earlier ask or question.
    clearStaleOutboxForAsk(card.id, nextAsk, currentQuestionsHash);
    if (boundAskRef.current.cardId === card.id && boundAskRef.current.askMessageId !== nextAsk) {
      boundAskRef.current = {
        cardId: card.id,
        askMessageId: nextAsk,
        questionsHash: currentQuestionsHash,
      };
      clearDraftAfterEnqueue();
      // A reply kept by Go back is cleared with the old ask like any other; its text goes back below.
      if (unconfirmedRef.current) noteDroppedReply(card.id, unconfirmedRef.current);
      keptReplyDue.current = true;
      setUnconfirmed((prev) => {
        if (prev) {
          cardToast.warning('This card updated with a newer ask', {
            ...toastLink,
            description: 'Cleared the previous unconfirmed reply. Review the new ask before responding.',
          });
        }
        return null;
      });
    } else if (
      boundAskRef.current.cardId === card.id &&
      boundAskRef.current.questionsHash &&
      currentQuestionsHash &&
      boundAskRef.current.questionsHash !== currentQuestionsHash
    ) {
      boundAskRef.current = {
        cardId: card.id,
        askMessageId: nextAsk,
        questionsHash: currentQuestionsHash,
      };
      if (unconfirmedRef.current) noteDroppedReply(card.id, unconfirmedRef.current);
      keptReplyDue.current = true;
      setUnconfirmed((prev) => {
        if (prev) {
          cardToast.warning('The pending T3 question changed', {
            ...toastLink,
            description: 'Cleared the previous unconfirmed reply. Review the updated question before responding.',
          });
        }
        return null;
      });
    } else if (boundAskRef.current.cardId !== card.id) {
      boundAskRef.current = {
        cardId: card.id,
        askMessageId: nextAsk,
        questionsHash: currentQuestionsHash,
      };
      setUnconfirmedState(readUnconfirmed(card.id, nextAsk, true));
      keptReplyDue.current = true;
      setHistory(getScopedSentHistory(historyScopeKey));
    } else {
      boundAskRef.current.questionsHash = currentQuestionsHash;
    }
    // An unconfirmed reply dropped here or while the card was closed.
    if (keptReplyDue.current) {
      keptReplyDue.current = false;
      restoreKeptReply();
    }
  }, [
    card.id,
    card.askMessageId,
    currentQuestionsHash,
    clearDraftAfterEnqueue,
    setUnconfirmed,
    historyScopeKey,
    toastLink,
  ]);

  const addFiles = useCallback(
    (incoming: File[]) => {
      if (incoming.length === 0) return;
      const current = readStaged()?.files ?? [];
      const have = new Set(current.map(fileKey));
      const fresh = incoming.filter((file) => !have.has(fileKey(file)));
      if (fresh.length > 0) setFiles([...current, ...fresh]);
    },
    [readStaged, setFiles]
  );

  const retryUpload = useCallback(
    (file: File) => {
      upload(file);
    },
    [upload]
  );

  const uploadingCount = files.filter((file) => uploads[fileKey(file)]?.status !== 'ready' && uploads[fileKey(file)]?.status !== 'error').length;
  const failedFiles = files.filter((file) => uploads[fileKey(file)]?.status === 'error');
  const readyPaths = useMemo(
    () =>
      files
        .map((file) => uploads[fileKey(file)])
        .filter((state): state is { status: 'ready'; path: string } => state?.status === 'ready')
        .map((state) => state.path),
    [files, uploads]
  );

  const note = decision.draft.note;
  const hasNote = note.trim().length > 0;
  const open = card.status === 'open';

  const siblingSummariesFor = useCallback(
    (selections: readonly DecisionSelection[]) => {
      const primaryIdx =
        selections.length > 0 ? Math.min(...selections.map((s) => s.index)) : -1;
      const ownOtherItems = (card.items ?? [])
        .filter((_, idx) => idx !== primaryIdx)
        .map((it) => it.ask);
      return [...siblingAskSummaries, ...ownOtherItems];
    },
    [card.items, siblingAskSummaries]
  );

  /** The message the agent receives if the operator sends now, for the live preview. */
  const previewText = useMemo(
    () =>
      withReplyContext(
        decision.selections.length > 0
          ? decisionContextCard(card, decision.rows, decision.selections)
          : card,
        previewReply(decision.rows, decision.selections, {
          note,
          lane,
          attachments: files.map((file) => {
            const state = uploads[fileKey(file)];
            return state?.status === 'ready' ? state.path : file.name;
          }),
        }),
        includeAskContext,
        siblingSummariesFor(decision.selections)
      ),
    [card, decision.rows, decision.selections, note, lane, files, uploads, includeAskContext, siblingSummariesFor]
  );

  const refresh = useCallback(async () => {
    try {
      onSnapshot(await api.getSnapshot());
    } catch {
      // The regular poll will catch up.
    }
  }, [onSnapshot]);

  const recordDeliveredFromQueue = useCallback(
    (payload: QueueDispatchPayload) => {
      if (payload.text.trim()) {
        rememberSentForScope(historyScopeKey, payload.text);
        if (mounted.current) setHistory(getScopedSentHistory(historyScopeKey));
      }
      const pending = unconfirmedMemory.get(card.id);
      if (pending && pending.expectedAskMessageId === payload.expectedAskMessageId &&
          pending.clientRequestId === payload.clientRequestId) {
        writeUnconfirmed(card.id, null);
      }
    },
    [card.id, historyScopeKey]
  );

  const recordUnconfirmedFromQueue = useCallback(
    (payload: QueueDispatchPayload, startedAt: number) => {
      // Preserve an existing stored record (with its original preSendMessageIds) on reload hydration.
      const existing = readUnconfirmed(card.id, payload.expectedAskMessageId);
      if (existing && existing.clientRequestId === payload.clientRequestId && existing.outgoing === payload.outgoingText) {
        if (mounted.current) setUnconfirmedState(existing);
        return;
      }
      const record: UnconfirmedSend = {
        selections: payload.decisions ?? [],
        note: payload.text,
        lane: payload.lane,
        attachments: payload.attachments.map((a) => a.path),
        expectedAskMessageId: payload.expectedAskMessageId,
        expectedQuestionsHash: payload.expectedQuestionsHash,
        expectedItems: payload.expectedItems,
        clientRequestId: payload.clientRequestId,
        messageId: payload.messageId,
        startedAt,
        outgoing: payload.outgoingText,
        needle: replyNeedle(payload.outgoingText),
        preSendMessageIds: payload.preSendMessageIds ?? knownMessageIdsRef.current.slice(-60),
        hasPreSendBaseline: payload.hasPreSendBaseline ?? timelineReadyRef.current,
        checked: 'not_yet',
      };
      writeUnconfirmed(card.id, record);
      if (
        mounted.current &&
        boundAskRef.current.cardId === card.id &&
        boundAskRef.current.askMessageId === payload.expectedAskMessageId
      ) {
        setUnconfirmedState(record);
      }
    },
    [card.id]
  );

  const dispatch = useCallback(
    async (payload: PendingSend, opts?: { confirmNotDelivered?: boolean; sendAnyway?: string }): Promise<boolean> => {
      if (inFlight.current || inFlightCardSends.has(card.id)) return false;
      inFlight.current = true;
      inFlightCardSends.add(card.id);
      setSending(true);
      const startedAt = Date.now();
      const preSendMessageIds = knownMessageIdsRef.current.slice(-60);
      const hasPreSendBaseline = timelineReadyRef.current;
      const expectedAskMessageId = payload.expectedAskMessageId;
      const attachments = payload.attachments.map((path) => ({ path }));
      const clientRequestId =
        payload.clientRequestId ??
        `req-${startedAt.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const markDoneOnReply =
        !keepOpen && !shouldKeepCardOpenOnReply(card, decision.pending.length, payload.note);
      const effectiveIncludeAskContext =
        includeAskContext ||
        (Boolean(card.threadId) && hasMultipleDecisionAsksInPlay(decision.rows, payload.selections));
      const outgoing = withReplyContext(
        payload.selections.length > 0
          ? decisionContextCard(card, decision.rows, payload.selections)
          : card,
        payload.selections.length > 0
          ? previewReply(decision.rows, payload.selections, payload)
          : [
              payload.lane ? `${payload.lane} lane` : '',
              payload.note || FILES_ONLY_MESSAGE,
              payload.attachments.length > 0
                ? `Attached files:\n${payload.attachments.map((p) => `- ${p}`).join('\n')}`
                : '',
            ]
              .filter(Boolean)
              .join('\n\n'),
        effectiveIncludeAskContext,
        siblingSummariesFor(payload.selections)
      );
      try {
        if (payload.selections.length > 0) {
          const result = await api.decideCard(card.id, {
            decisions: payload.selections,
            expectedAskMessageId,
            note: payload.note || undefined,
            lane: payload.lane,
            attachments,
            ...(opts?.confirmNotDelivered ? { confirmNotDelivered: true } : {}),
            clientRequestId,
          });
          onSnapshot(result.snapshot);
          const count = payload.selections.length;
          if (result.allResolved) {
            cardToast.success(count === 1 ? 'Answer sent' : `${count} answers sent`, {
              ...toastLink,
              description: 'Card closed.',
            });
          } else {
            const left = remainingAfter(decision.rows, payload.selections);
            cardToast.success(count === 1 ? 'Answer sent' : `${count} answers sent`, {
              ...toastLink,
              description: left > 0 ? `${left} ${left === 1 ? 'item is' : 'items are'} still open on this card.` : undefined,
            });
          }
          if (result.askSuperseded) {
            cardToast.warning('The agent asked again while you answered', {
              ...toastLink,
              description: 'Your reply went through. The card stays open with the newer ask.',
            });
          }
        } else {
          const result = await api.replyCard(card.id, payload.note || FILES_ONLY_MESSAGE, {
            expectedAskMessageId,
            expectedQuestionsHash: payload.expectedQuestionsHash,
            expectedItems: payload.expectedItems,
            markDone: markDoneOnReply,
            lane: payload.lane,
            attachments,
            ...(opts?.confirmNotDelivered ? { confirmNotDelivered: true } : {}),
            ...(opts?.sendAnyway ? { sendAnyway: opts.sendAnyway } : {}),
            clientRequestId,
          });
          onSnapshot(result.snapshot);
          cardToast.success(
            card.threadId
              ? result.keptOpen
                ? 'Message sent to thread'
                : 'Reply sent to T3 thread'
              : 'Reply recorded',
            toastLink
          );
          if (result.askSuperseded) {
            cardToast.warning('The agent asked again while you replied', {
              ...toastLink,
              description: 'Your reply went through. The card stays open with the newer ask.',
            });
          }
        }
        rememberSentForScope(historyScopeKey, payload.note);
        if (boundAskRef.current.cardId !== card.id || boundAskRef.current.askMessageId !== expectedAskMessageId) {
          // The composer keeps its text across a newer ask, so clear what was just sent, not
          // anything typed after it.
          if (mounted.current && boundAskRef.current.cardId === card.id) {
            if (noteRef.current.trim() === payload.note.trim()) decision.setNote('');
          } else {
            clearSentNoteFromStoredDraft(card.id, payload.note);
          }
          return true;
        }
        writeUnconfirmed(card.id, null);
        if (!mounted.current) clearSentNoteFromStoredDraft(card.id, payload.note);
        if (mounted.current) {
          setHistory(getScopedSentHistory(historyScopeKey));
          // Preserve any NEW text typed by the operator while the request was in flight!
          const liveNote = noteRef.current;
          const typedWhileInFlight = liveNote.trim() && liveNote.trim() !== payload.note.trim() ? liveNote : '';
          decision.clear();
          if (typedWhileInFlight) decision.setNote(typedWhileInFlight);
          clearDraftAfterEnqueue();
          setUnconfirmedState(null);
        }
        onSent?.();
        return true;
      } catch (err) {
        const isApiErr = err instanceof ApiError;
        const status = isApiErr ? err.status : 0;
        const message = err instanceof Error && err.message ? err.message : 'Request failed';
        const isUncertainDelivery =
          status === 504 ||
          status === 0 ||
          !isApiErr ||
          !err.isServerJsonError ||
          (status >= 500 && !err.dispatchFailedBeforeDelivery);
        if (boundAskRef.current.cardId !== card.id || boundAskRef.current.askMessageId !== expectedAskMessageId) {
          void refresh();
          return false;
        }
        const stored = readUnconfirmed(card.id, expectedAskMessageId);
        const original = stored?.clientRequestId === clientRequestId ? stored : null;
        // A concurrent timeline refresh may already have verified this retry.
        if (payload.clientRequestId && !original) return false;
        const action = cardReplyFailureAction({
          status,
          message,
          laterActivity: Boolean(isApiErr && err.laterActivity),
          uncertainDelivery: isUncertainDelivery,
          hasThread: Boolean(card.threadId),
          hasOriginal: Boolean(original),
        });
        if (action === 'ask' && isApiErr && err.laterActivity) {
          // Nothing was sent. Keep the text and any unconfirmed record, and let the card ask.
          if (mounted.current) {
            setLaterAsk({
              cardId: card.id,
              askMessageId: expectedAskMessageId,
              payload: { ...payload, clientRequestId },
              activity: err.laterActivity,
              confirmNotDelivered: Boolean(opts?.confirmNotDelivered),
            });
          }
        } else if (action === 'replayed' && original) {
          // Idempotency refused a replay. Keep the first attempt's original baseline.
          writeUnconfirmed(card.id, { ...original, checked: 'not_yet' });
          onSent?.();
        } else if (action === 'uncertain') {
          const record: UnconfirmedSend = {
            ...payload,
            clientRequestId,
            messageId: (isApiErr && err.messageId) || original?.messageId,
            startedAt: original?.startedAt ?? startedAt,
            outgoing,
            needle: replyNeedle(outgoing),
            preSendMessageIds: original?.preSendMessageIds ?? preSendMessageIds,
            hasPreSendBaseline,
            checked: 'not_yet',
          };
          writeUnconfirmed(card.id, record);
          if (mounted.current && boundAskRef.current.cardId === card.id && boundAskRef.current.askMessageId === expectedAskMessageId) {
            setUnconfirmedState(record);
          } else {
            cardToast.warning('Delivery could not be confirmed on another card', {
              ...toastLink,
              description: 'Return to that card to verify before sending again.',
            });
          }
        } else if (action === 'conflict') {
          resolveUnconfirmedOutboxItems(card.id, clientRequestId);
          writeUnconfirmed(card.id, null);
          if (mounted.current) setUnconfirmedState(null);
          if (isApiErr && err.retryable === false) {
            cardToast.warning('Check original thread in T3', {
              ...toastLink,
              description: message,
            });
          } else if (payload.selections.length > 0) {
            cardToast.warning('Decision conflict — nothing was sent', {
              ...toastLink,
              description:
                message && !/^HTTP 409$/i.test(message)
                  ? `${message} Loaded the latest answers and kept your remaining draft.`
                  : 'Another tab or sync already answered or updated one or more items. Nothing was sent.',
            });
            void api
              .getSnapshot()
              .then((fresh) => {
                onSnapshot(fresh);
                const freshCard = fresh.cards.find((c) => c.id === card.id);
                if (!freshCard) return;
                const reconciled = reconcileDecisionDraftAfterConflict({
                  currentDraft: decision.draft,
                  previousDraft: decision.draft,
                  submittedDecisions: payload.selections,
                  submittedNote: payload.note,
                  refreshedCard: freshCard,
                });
                if (mounted.current && boundAskRef.current.cardId === card.id) {
                  decision.replaceDraft(reconciled);
                } else {
                  writeCardDraft(
                    draftStorageKey(card.id),
                    isDraftEmpty(reconciled) ? null : JSON.stringify(reconciled)
                  );
                }
              })
              .catch(() => undefined);
          } else {
            cardToast.error('This card changed', { ...toastLink, description: message });
            void refresh();
          }
        } else {
          if (original && original.checked !== 'not_yet') {
            const resetRecord: UnconfirmedSend = { ...original, checked: 'not_yet' };
            writeUnconfirmed(card.id, resetRecord);
            if (
              mounted.current &&
              boundAskRef.current.cardId === card.id &&
              boundAskRef.current.askMessageId === expectedAskMessageId
            ) {
              setUnconfirmedState(resetRecord);
            }
          }
          cardToast.error('Reply not sent', { ...toastLink, description: message });
        }
        return false;
      } finally {
        inFlight.current = false;
        inFlightCardSends.delete(card.id);
        if (mounted.current) setSending(false);
      }
    },
    [card, decision, keepOpen, includeAskContext, onSnapshot, onSent, refresh, clearDraftAfterEnqueue, historyScopeKey, toastLink]
  );

  const noThreadLinked = !card.threadId && (card.kind === 'auth_grant' || card.kind === 'connector_alert');

  /**
   * Send what the operator has prepared. With `only`, send exactly those answers (the "Take all
   * defaults" button) together with the note and files. Returns whether it went out.
   */
  const submit = useCallback(
    async (only?: DecisionSelection[]): Promise<boolean> => {
      if (inFlight.current || inFlightCardSends.has(card.id) || !open) return false;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        cardToast.warning('You are offline', {
          ...toastLink,
          description: 'Your draft is preserved in the composer. Reconnect before sending.',
        });
        return false;
      }
      const selections = only ?? decision.selections;
      const text = note.trim();
      if (selections.length === 0 && hasUnavailableReplyDestination(card, text)) {
        cardToast.error('No T3 thread is linked to this card', {
          ...toastLink,
          description: unlinkedCardNote(card),
        });
        return false;
      }
      const liveUnconfirmed = unconfirmed ?? readUnconfirmed(card.id, card.askMessageId ?? null);
      if (liveUnconfirmed !== null) {
        if (!unconfirmed) setUnconfirmedState(liveUnconfirmed);
        cardToast.warning('Previous reply was not confirmed in time', {
          ...toastLink,
          description: 'Click Verify, Retry, or Dismiss in the banner before sending again.',
        });
        return false;
      }
      if (nativeQuestionChanged) {
        cardToast.warning('The pending T3 question changed', {
          ...toastLink,
          description: 'Review your draft before sending.',
        });
        return false;
      }
      if (decision.staleRows.length > 0) {
        const reasons = decision.staleRows.map((row) =>
          rowDraftStaleReason(
            row,
            decision.draft.rows[String(row.index)],
            decision.draft.reopened.includes(row.index)
          )
        );
        const allDefaultChanged = reasons.every((r) => r === 'default_changed');
        const allAskChanged = reasons.every((r) => r === 'ask_changed');
        cardToast.warning(
          allDefaultChanged
            ? 'Proposed default changed'
            : allAskChanged
              ? 'Question changed before sending'
              : 'An item changed in another tab',
          {
            ...toastLink,
            description: allDefaultChanged
              ? 'Review the latest proposal on the highlighted item before sending.'
              : allAskChanged
                ? 'Review the latest question on the highlighted item before sending.'
                : 'Review the latest answer on the highlighted item before sending.',
          }
        );
        return false;
      }
      if (!only && decision.problems.length > 0) {
        cardToast.warning(decision.problems[0].message, toastLink);
        return false;
      }
      if (missing.length > 0) {
        cardToast.warning('Reattach or remove the missing files before sending.', toastLink);
        return false;
      }
      if (uploadingCount > 0) {
        cardToast.warning('Files are still uploading', { ...toastLink, description: 'Send again in a moment.' });
        return false;
      }
      if (failedFiles.length > 0) {
        cardToast.warning('A file did not upload', {
          ...toastLink,
          description: 'Remove it or attach it again before sending.',
        });
        return false;
      }
      if (text.length > MAX_REPLY_CHARS) {
        cardToast.warning('Message is too long', {
          ...toastLink,
          description: `Shorten your message to ${MAX_REPLY_CHARS.toLocaleString()} characters or fewer (currently ${text.length.toLocaleString()}).`,
        });
        return false;
      }
      if (selections.length === 0 && !text && readyPaths.length === 0) return false;

      const expectedQuestionsHash = currentQuestionsHash;
      const expectedItems = selections.length === 0 ? buildExpectedReplyItems(card) : undefined;
      const decisionBaseDefaults =
        selections.length > 0
          ? Object.fromEntries(
              selections
                .filter((sel) => sel.choice === 'approve' || sel.choice === 'default')
                .map((sel) => {
                  const row = decision.rows.find((r) => r.index === sel.index);
                  const entry = decision.draft.rows[String(sel.index)];
                  const baseDefault =
                    entry?.baseDefaultAction !== undefined
                      ? entry.baseDefaultAction
                      : !sel.awaitOperator && sel.expectedDefaultAction !== undefined
                        ? sel.expectedDefaultAction
                        : row
                          ? rowDefaultAction(row)
                          : '';
                  return [String(sel.index), baseDefault] as const;
                })
            )
          : undefined;

      if (queue) {
        const attachments = readyPaths.map((path) => ({ path }));
        const outgoingText =
          selections.length > 0
            ? previewReply(decision.rows, selections, { note: text, lane, attachments: readyPaths })
            : [
                lane ? `${lane} lane` : '',
                text || FILES_ONLY_MESSAGE,
                readyPaths.length > 0
                  ? `Attached files:\n${readyPaths.map((p) => `- ${p}`).join('\n')}`
                  : '',
              ]
                .filter(Boolean)
                .join('\n\n');
        const markDoneOnReply =
          selections.length === 0 &&
          !keepOpen &&
          !shouldKeepCardOpenOnReply(card, decision.pending.length, text);
        const effectiveIncludeAskContext =
          includeAskContext ||
          (Boolean(card.threadId) && hasMultipleDecisionAsksInPlay(decision.rows, selections));
        queue.enqueue({
          kind: selections.length > 0 ? 'decide' : 'reply',
          text,
          outgoingText: withReplyContext(
            selections.length > 0
              ? decisionContextCard(card, decision.rows, selections)
              : card,
            outgoingText,
            effectiveIncludeAskContext,
            siblingSummariesFor(selections)
          ),
          expectedAskMessageId: card.askMessageId ?? null,
          ...(expectedQuestionsHash ? { expectedQuestionsHash } : {}),
          ...(expectedItems ? { expectedItems } : {}),
          ...(decisionBaseDefaults && Object.keys(decisionBaseDefaults).length > 0
            ? { decisionBaseDefaults }
            : {}),
          markDone: selections.length > 0 ? !keepOpen : markDoneOnReply,
          lane,
          attachments,
          decisions: selections.length > 0 ? selections : undefined,
          remainingAfterDecide:
            selections.length > 0 ? remainingAfter(decision.rows, selections) : undefined,
          preSendMessageIds: knownMessageIdsRef.current.slice(-60),
          hasPreSendBaseline: timelineReadyRef.current,
          files: files.slice(),
        });
        return true;
      }

      return dispatch({
        selections,
        note: text,
        lane,
        attachments: readyPaths,
        expectedAskMessageId: card.askMessageId ?? null,
        ...(expectedQuestionsHash ? { expectedQuestionsHash } : {}),
        ...(expectedItems ? { expectedItems } : {}),
      });
    },
    [
      card,
      open,
      unconfirmed,
      currentQuestionsHash,
      nativeQuestionChanged,
      decision.problems,
      decision.staleRows,
      decision.draft.rows,
      decision.draft.reopened,
      decision.selections,
      decision.rows,
      decision.pending.length,
      uploadingCount,
      failedFiles.length,
      missing.length,
      files,
      note,
      readyPaths,
      lane,
      queue,
      keepOpen,
      includeAskContext,
      dispatch,
      toastLink,
    ]
  );

  /** After a timeout: look in the thread before offering to send again. */
  const checkUnconfirmed = useCallback(async () => {
    const pending = unconfirmed;
    if (!pending || !card.threadId || checking || pending.expectedAskMessageId !== (card.askMessageId ?? null)) return;
    const snapCardId = card.id;
    const snapAsk = card.askMessageId ?? null;
    setChecking(true);
    try {
      const res = await api.getThreadMessages(card.threadId, 30);
      if (
        !mounted.current ||
        boundAskRef.current.cardId !== snapCardId ||
        boundAskRef.current.askMessageId !== snapAsk
      ) {
        return;
      }
      const current = readUnconfirmed(snapCardId, snapAsk);
      if (!current || current.clientRequestId !== pending.clientRequestId) return;
      const landed = res.messages.some((message) => matchesDelivery(message, snapCardId, pending));
      if (landed) {
        rememberSentForScope(historyScopeKey, pending.note);
        setHistory(getScopedSentHistory(historyScopeKey));
        // Preserve any newer draft text the operator typed into the composer after the timed-out send.
        const liveNote = noteRef.current;
        const typedAfterTimeout =
          liveNote.trim() && liveNote.trim() !== pending.note.trim() ? liveNote : '';
        if (!queue) {
          decision.clear();
          if (typedAfterTimeout) decision.setNote(typedAfterTimeout);
          clearDraftAfterEnqueue();
        }
        resolveUnconfirmedOutboxItems(card.id, pending.clientRequestId);
        setUnconfirmed(null);
        cardToast.success('The reply reached the thread', {
          ...toastLink,
          description: 'Nothing was sent twice.',
        });
        try {
          onSnapshot(await api.syncNow());
        } catch {
          void refresh();
        }
        onSent?.();
      } else {
        const missingRecord: UnconfirmedSend = { ...current, checked: 'missing' };
        writeUnconfirmed(snapCardId, missingRecord);
        if (
          mounted.current &&
          boundAskRef.current.cardId === snapCardId &&
          boundAskRef.current.askMessageId === snapAsk
        ) {
          setUnconfirmedState(missingRecord);
        }
        return 'missing';
      }
    } catch (err) {
      const current = readUnconfirmed(snapCardId, snapAsk);
      if (current && current.clientRequestId === pending.clientRequestId && current.checked !== 'not_yet') {
        const resetRecord: UnconfirmedSend = { ...current, checked: 'not_yet' };
        writeUnconfirmed(snapCardId, resetRecord);
        if (
          mounted.current &&
          boundAskRef.current.cardId === snapCardId &&
          boundAskRef.current.askMessageId === snapAsk
        ) {
          setUnconfirmedState(resetRecord);
        }
      }
      cardToast.error('Could not read the thread', {
        ...toastLink,
        description: err instanceof Error ? err.message : 'Try again in a moment.',
      });
    } finally {
      if (mounted.current) setChecking(false);
    }
  }, [
    unconfirmed,
    card.id,
    card.threadId,
    card.askMessageId,
    checking,
    queue,
    decision,
    onSnapshot,
    onSent,
    refresh,
    clearDraftAfterEnqueue,
    setUnconfirmed,
    historyScopeKey,
    toastLink,
  ]);

  const retryUnconfirmed = useCallback(async () => {
    const pending = unconfirmed;
    if (!pending) return;
    const questionsChanged = Boolean(
      pending.expectedQuestionsHash &&
        currentQuestionsHash &&
        pending.expectedQuestionsHash !== currentQuestionsHash
    );
    if ((card.askMessageId ?? null) !== pending.expectedAskMessageId || questionsChanged) {
      resolveUnconfirmedOutboxItems(card.id, pending.clientRequestId);
      noteDroppedReply(card.id, pending);
      setUnconfirmed(null);
      restoreKeptReply();
      cardToast.error('This card changed', {
        ...toastLink,
        description: questionsChanged
          ? 'The pending T3 question changed before retrying. Review the card before sending.'
          : 'A newer ask arrived before retrying. Review the card before sending.',
      });
      void refresh();
      return;
    }
    // A delayed echo can arrive between Verify and Retry. Never replay if the
    // final read fails, finds the send, or belongs to an obsolete attempt.
    if (await checkUnconfirmed() !== 'missing') return;
    const current = readUnconfirmed(card.id, pending.expectedAskMessageId);
    if (!current || current.clientRequestId !== pending.clientRequestId) return;
    const ok = await dispatch(pending, { confirmNotDelivered: true });
    if (ok) resolveUnconfirmedOutboxItems(card.id, pending.clientRequestId);
  }, [
    unconfirmed,
    card.id,
    card.askMessageId,
    currentQuestionsHash,
    checkUnconfirmed,
    dispatch,
    refresh,
    setUnconfirmed,
    toastLink,
  ]);

  const laterAsk =
    laterAskState && laterAskState.cardId === card.id && laterAskState.askMessageId === (card.askMessageId ?? null)
      ? laterAskState
      : null;

  /** Ask for the change anyway: the same reply again, naming the newest later message the person saw. */
  const answerLaterAsk = useCallback(async () => {
    const ask = laterAsk;
    if (!ask) return;
    setLaterAsk(null);
    const ok = await dispatch(ask.payload, {
      confirmNotDelivered: ask.confirmNotDelivered,
      sendAnyway: ask.activity.messageId,
    });
    if (ok) resolveUnconfirmedOutboxItems(card.id, ask.payload.clientRequestId);
  }, [laterAsk, dispatch, card.id]);

  /**
   * Go back: back to where the person was before Retry. The unconfirmed record and its request ID
   * stay, so a first attempt that lands late is still recognised and its text is not sent twice.
   */
  const dismissLaterAsk = useCallback(() => {
    const ask = laterAsk;
    if (!ask) return;
    setLaterAsk(null);
    const requestId = ask.payload.clientRequestId;
    setUnconfirmed((prev) => (prev && requestId && prev.clientRequestId === requestId ? { ...prev, wentBack: true } : prev));
  }, [laterAsk, setUnconfirmed]);

  const dismissUnconfirmed = useCallback(() => {
    resolveUnconfirmedOutboxItems(card.id, unconfirmed?.clientRequestId);
    setUnconfirmed(null);
  }, [card.id, setUnconfirmed, unconfirmed]);

  const effectiveSending = sending || Boolean(queue?.sending);
  const canSendText =
    open &&
    !effectiveSending &&
    unconfirmed === null &&
    missing.length === 0 &&
    note.length <= MAX_REPLY_CHARS &&
    decision.staleRows.length === 0 &&
    !nativeQuestionChanged &&
    (hasNote || files.length > 0 || decision.selections.length > 0);

  return {
    note,
    setNote: decision.setNote,
    hasNote,
    /** The composer's text was written for an earlier ask and kept when a newer one arrived. */
    textFromEarlierAsk: Boolean(decision.draft.askChanged && hasNote),
    nativeQuestionChanged,
    acknowledgeNativeQuestionChange,
    files,
    setFiles,
    addFiles,
    clearDraftAfterEnqueue,
    recordDeliveredFromQueue,
    recordUnconfirmedFromQueue,
    uploads,
    retryUpload,
    uploadingCount,
    failedFiles,
    missingFiles: missing,
    dismissMissingFiles,
    lane,
    setLane,
    sending: effectiveSending,
    open,
    destinationUnavailable: noThreadLinked,
    canSendText,
    previewText,
    history,
    submit,
    unconfirmed,
    checking,
    checkUnconfirmed,
    retryUnconfirmed,
    dismissUnconfirmed,
    laterAsk,
    answerLaterAsk,
    dismissLaterAsk,
    /** Typed text, files or a staged lane that would be lost by leaving. */
    dirty: hasNote || files.length > 0 || missing.length > 0 || lane !== null,
  };
}

export type CardReplyState = ReturnType<typeof useCardReply>;
