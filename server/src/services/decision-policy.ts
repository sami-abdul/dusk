// Shared by the T3 collector, cached decision validation and the browser.
const REFERENCE_ONLY = /^(?:(?:use|take|follow|apply|do|go\s+with|pick|choose|select)\s+(?:the\s+)?(?:stated\s+|listed\s+|recommended\s+|proposed\s+)?(?:defaults?|both|all(?:\s+of\s+them)?|above|below|table\s+above|options?\s+above|(?:option|choice|plan|variant|approach|item)\s+[a-z0-9#]+(?:\s+(?:from|in|per)\s+(?:the\s+\w+\s+)?above|\s+above)?)(?:\s+above|\s+below)?|see\s+(?:the\s+)?(?:\w+\s+){0,3}(?:above|below)|as\s+(?:noted|stated|described|shown|listed|above|below)(?:\s+(?:above|below))?|same\s+as\s+above)\.?$/i;

/** Return only a concrete proposal. Preserve its original text for exact approval checks. */
export function proposedDefaultAction(raw: string | null | undefined): string {
  const text = raw?.trim() ?? '';
  const action = text.toLowerCase().replace(/\s+/g, ' ').replace(/’/g, "'")
    .replace(/^(?:(?:i|we)(?:'ll| will| shall)|(?:the )?agent will) (?:just )?/, '');
  if (
    /^(?:none|nothing|n\s*\/\s*a|not applicable|no[- ]?op|no (?:default|(?:further )?action)|take no action|do nothing)\b/.test(action) ||
    /^(?:wait(?:ing)?|await(?:ing)?|hold|pause|stop)\b/.test(action) ||
    /^(?:not|do not|don't|will not|(?:i |we )?won't) (?:proceed|act|continue|do anything|take (?:any )?action)\b/.test(action) ||
    REFERENCE_ONLY.test(text)
  ) return '';
  return text;
}

/** Approving a question cannot supply a missing value or pick between alternatives. */
export function requiresExplicitAnswer(ask: string): boolean {
  const text = ask.trim().replace(/^[\s>*#_`-]+/, '').replace(/\s+/g, ' ')
    .replace(/[,? ]+yes or no[?.!]*$/i, '');
  if (/^(?:please )?(?:(?:tell me|let me know|specify|confirm) )?(?:who|whom|whose|what|which|where|when|why|how)\b/i.test(text)) return true;
  if (/\sor\s(?!not\b)/i.test(text) || /\b(?:choose|pick|select|decide) between\b/i.test(text)) return true;
  return /^(?:please )?(?:choose|pick|select) (?:an? |one\b|your |which\b)/i.test(text);
}
