// Shared by the T3 collector, cached decision validation and the browser.
const REFERENCE_ONLY = /^(?:(?:use|take|follow|apply|do|go\s+with|pick|choose|select)\s+(?:the\s+)?(?:stated\s+|listed\s+|recommended\s+|proposed\s+)?(?:defaults?|both|all(?:\s+of\s+them)?|above|below|table\s+above|options?\s+above|(?:option|choice|plan|variant|approach|item)\s+[a-z0-9#]+(?:\s+(?:from|in|per)\s+(?:the\s+\w+\s+)?above|\s+above)?)(?:\s+above|\s+below)?|see\s+(?:the\s+)?(?:\w+\s+){0,3}(?:above|below)|as\s+(?:noted|stated|described|shown|listed|above|below)(?:\s+(?:above|below))?|same\s+as\s+above)\.?$/i;

/** Return only a concrete proposal. Preserve its original text for exact approval checks. */
export function proposedDefaultAction(raw: string | null | undefined): string {
  const text = raw?.trim() ?? '';
  if (!text) return '';
  const action = text.toLowerCase().replace(/\s+/g, ' ').replace(/’/g, "'")
    .replace(/^(?:(?:please|kindly)\s+)+/, '')
    .replace(/^(?:(?:(?:i|we)(?:'ll|'m|'re| will| shall| am| are)|(?:the )?agent(?:'s| is| will)|will|shall)\s+)(?:just\s+|simply\s+|only\s+)?/, '')
    .replace(/^(?:(?:please|kindly)\s+)+/, '');
  if (
    /^(?:none(?!\s+(?:but|except|other\s+than)\b)|nothing(?!\s+(?:but|except|other\s+than)\b)|n\s*\/\s*a|not applicable|no[- ]?op|tbd|to\s+be\s+(?:decided|determined)|undecided|no (?:default|(?:further |additional |more )?(?:actions?|changes?))|take no (?:further |additional |other )?action|make no (?:further |additional |other )?changes?|do nothing)\b/.test(action) ||
    /^(?:(?:i|we)\s+)?(?:wait(?:ing)?|await(?:ing)?|hold(?:ing)?|paus(?:e|ing)|stop(?:ping)?)\b/.test(action) ||
    /^(?:keep|stay|remain)\s+(?:waiting|awaiting|paused|on\s+hold|pending|idle)\b/.test(action) ||
    /^(?:leave|keep)\s+(?:(?:this|that|it|the\s+(?:ask|card|item|decision|issue|question|request|thread|task))\s+)?(?:open|pending|waiting|on\s+hold|paused|unanswered|unresolved)\b/.test(action) ||
    /^(?:not|do not|don't|will not|(?:i |we )?won't)\s+(?:proceed|act|continue|do anything|change anything|make (?:any )?(?:further )?changes?|take (?:any )?(?:further )?action|touch anything)\b/.test(action) ||
    REFERENCE_ONLY.test(text)
  ) return '';
  return text;
}

const SUBORDINATE_CONDITION_PREFIX =
  /^(?:(?:when|if|once|after|before|while|as\s+soon\s+as|provided(?:\s+that)?|assuming(?:\s+that)?)\s+[^,?;!]+,\s*)+/i;

const POLITE_REQUEST_PREFIX =
  /^(?:(?:please|kindly)\s+)*(?:(?:(?:can|could|would|will)\s+you\s+|(?:i|we)\s+(?:still\s+|also\s+)?(?:need|want)\s+you\s+to\s+)(?:(?:please|kindly)\s+)*)?/i;

const WH_WORDS = '(?:who|whom|whose|what|which|where|when|why|how)';

const PREP_WH_PREFIX_RE = new RegExp(
  `^(?:in|on|at|to|from|for|by|with|of|under|into|onto|about|after|before)\\s+${WH_WORDS}\\b`,
  'i'
);

const VALUE_SLOT_NOUN =
  '(?:region|regions|branch|branches|repo|repos|repository|repositories|workspace|workspaces|project(?:\\s+id)?|id|ids|name|names|owner|assignee|reviewer|contact|person|email|handle|account|profile|tenant|org|organization|environment|env|cluster|namespace|host|hostname|domain|url|endpoint|port|path|file|folder|directory|bucket|table|database|db|schema|column|key|token|secret|value|values|limit|limits|budget|cap|threshold|quota|rate|count|number|size|tier|plan|price|cost|version|tag|label|color|colour|theme|option|options|choice|choices|variant|channel|provider|model|slot|lane|target|destination|source|schedule|window|date|time|timezone|deadline|priority|scope|format|language|locale|mode|strategy|policy|rule|parameter|setting|config|configuration)';

const SLOT_MODIFIER =
  '(?:target|deployment|deploy|release|build|test|testing|staging|prod|production|spending|spend|budget|retry|default|preferred|desired|next|new|right|best|correct|final|primary|fallback|active|exact|full|specific|required|expected|needed|missing|on-?call|cutover|backup|destination|source|output|input|base|head|feature|working|current|selected|chosen|workspace|project|service|app|api)';

const WH_LEAD_IN_RE = new RegExp(
  `^(?:(?:tell\\s+(?:me|us)|let\\s+(?:me|us)\\s+know|say|specify|confirm|clarify|share|provide|supply|indicate|advise(?:\\s+(?:me|us))?|explain|name|state|choose|pick|select|decide(?:\\s+on)?|know|do\\s+you\\s+know)\\s+)?${WH_WORDS}\\b`,
  'i'
);

const SUPPLY_VERB_RE =
  /^(?:provide|supply|specify|share|enter|paste|fill\s+in|name|state|indicate|list|give\s+(?:me|us)|send\s+(?:me|us)|advise(?:\s+(?:me|us))?|(?:tell\s+(?:me|us)|let\s+(?:me|us)\s+know)(?!\s+(?:if|whether)\b))\b/i;

const NEED_VALUE_RE =
  /^(?:(?:i|we)\s+)?(?:still\s+|also\s+)?need\s+(?:to\s+know\b|(?:the|a|an|your)\s+(?!(?:approval|confirmation|go-?ahead|permission|green\s*light|sign-?off|ok(?:ay)?)(?:\s+(?:to|for|on)\b|[?.!]*$)))/i;

const SELECTION_VERB_RE = new RegExp(
  `^(?:choose|pick|select|decide(?:\\s+on)?)\\s+(?:an?\\s+|one\\b|your\\b|${WH_WORDS}\\b|the\\s+(?:(?:${SLOT_MODIFIER}\\s+)*${VALUE_SLOT_NOUN}\\b|(?:\\S+\\s+){1,3}(?:to\\s+[a-z]|for\\s+|from\\s+|of\\s+)))`,
  'i'
);

const CONFIRM_VALUE_RE = new RegExp(
  `^confirm\\s+(?:the\\s+|your\\s+|a\\s+|an\\s+)?(?:(?:${SLOT_MODIFIER}\\s+)*${VALUE_SLOT_NOUN})(?:\\s+(?:for|of|to|on|in|during)\\b|[?.!]*$)`,
  'i'
);

const BARE_SLOT_QUESTION_RE = new RegExp(
  `^(?:the\\s+|your\\s+)?(?:${SLOT_MODIFIER}\\s+)*${VALUE_SLOT_NOUN}\\s*\\?$`,
  'i'
);

const YES_NO_OR_ACTION_ALLOWLIST_RE =
  /^(?:(?:may|can|could|should|shall|might)\s+(?:i|we)\b|(?:is\s+it|are\s+(?:we|you))\s+(?:ok(?:ay)?|alright|good|fine|safe|ready)\b|(?:ok(?:ay)?|alright|good|safe|ready|permission)\s+to\b|(?:do\s+you|would\s+you|will\s+you)\s+(?:approve|allow|authorize|agree|want\s+(?:me|us)\s+to|like\s+(?:me|us)\s+to|confirm\b)|(?:want|like)\s+(?:me|us)\s+to\b|does\s+(?:this|that|it)\s+look\s+(?:ok(?:ay)?|good|right|fine)\b|(?:can|could|would|will)\s+you\s+(?:please\s+)?(?:approve|allow|authorize|merge|review|sign\s*off|confirm\b)|(?:(?:please|kindly)\s+)*(?:approve|allow|authorize|confirm|proceed|continue|merge|deploy|release|ship|publish|push|rebase|run|execute|start|enable|disable|delete|drop|remove|rotate|revoke|grant|sign[ -]?in(?:to)?|log[ -]?in(?:to)?|re-?auth(?:enticate)?|send|post|review|apply|migrate|restart|rollback|cancel|close|reopen|keep|use|go\s+with|choose|pick|select)\b)/i;

function isExplicitValueSeeking(clause: string): boolean {
  if (!clause) return false;
  if (/\sor\s(?!not\b)/i.test(clause) || /\b(?:choose|pick|select|decide)\s+between\b/i.test(clause)) return true;
  if (NEED_VALUE_RE.test(clause)) return true;
  if (BARE_SLOT_QUESTION_RE.test(clause)) return true;
  if (PREP_WH_PREFIX_RE.test(clause)) return true;
  const body = clause.replace(POLITE_REQUEST_PREFIX, '').trim();
  if (!body) return false;
  return (
    WH_LEAD_IN_RE.test(body) ||
    PREP_WH_PREFIX_RE.test(body) ||
    SUPPLY_VERB_RE.test(body) ||
    SELECTION_VERB_RE.test(body) ||
    CONFIRM_VALUE_RE.test(body)
  );
}

/** Approving a question cannot supply a missing value or pick between alternatives. */
export function requiresExplicitAnswer(ask: string): boolean {
  const normalized = ask.trim().replace(/^[\s>*#_`-]+/, '').replace(/\s+/g, ' ');
  if (!normalized) return false;
  const hasExplicitYesNo = /[,? ]+yes or no[?.!]*$/i.test(normalized);
  const withoutYesNo = normalized.replace(/[,? ]+yes or no[?.!]*$/i, '').trim();

  const sentences = withoutYesNo.split(/(?<=[.!?;])\s+/).filter(Boolean);
  const mainClauses = sentences.map((s) => {
    const trimmed = s.trim();
    const afterCondition = trimmed.replace(SUBORDINATE_CONDITION_PREFIX, '').trim();
    return afterCondition || trimmed;
  });

  if (mainClauses.some((clause) => isExplicitValueSeeking(clause))) return true;
  if (hasExplicitYesNo) return false;

  // Allow bare Approve only when the ask reads as a yes/no permission or concrete authorization.
  return !mainClauses.some((clause) => YES_NO_OR_ACTION_ALLOWLIST_RE.test(clause));
}
