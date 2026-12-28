/** Which words answer a question so plainly that nobody has to read them. Every machine that reads a thread decides by this. */

/** Another number begins further on in the line, as in "1. yes 2. no". The day in "Move to Dec 31." does not. */
const ANOTHER = /(?:^|\s)\d{1,3}[.):](?=\s+\S|[a-z])/i;
/** More than this in one line is no plain answer. */
export const LONGEST_PLAIN = 200;

const anyOf = (...words: string[]) => new RegExp(`(?<![\\w'])(?:${words.join('|')})(?![\\w'])`, 'i');
/** What a person writes who puts it off, has not decided, wants to know or do something first, or points at something else. */
const DOUBT = anyOf(
  "later|tomorrow|tonight|soon|yet|still|wait(?:ing)?|hold|paused?|defer(?:red)?|postponed?|pending|open|tbd|todo|skip|park|snooze|remind|for now|in a (?:bit|moment|minute|while)|not (?:now|today|sure|done|ready|decided|working|possible)",
  "unsure|maybe|perhaps|probably|might|depends?|idk|know|think|thinking|unclear|either|whatever|hmm+|noted|interesting|no (?:idea|clue)|good (?:question|point)|n/a",
  "i'?ll|we'?ll|(?:i|we) (?:will|need|want|have to|would|should|might)|i'?m|i am|we are|let me|going to|gonna|will do|ask|tell|show|explain|check|look(?:ing)?|send me|needs?|questions?|which|what|why|how|who|where",
  "if|when|once|until|till|unless|after|before|first|but|except|same|ditto|above|below|see|like",
  "haven'?t|hasn'?t|isn'?t|didn'?t|can'?t|cannot|could not|couldn'?t|won'?t|wasn'?t|doesn'?t|broken|fail(?:s|ed|ing)?|errors?|wrong|problems?|issues?",
  'morgen|nachher|spaeter|warte[nt]?|vielleicht|weiss|domani|dopo|forse|demain|plus tard|peut|luego|espera|depois|talvez|baad|kal|pata',
);
/** No question, nothing left out by dots, and only letters that the words above are written with. */
const UNCLEAR = /[?\u061f\u2026]|\.\.|(?![a-z])\p{L}/iu;
/** Whether an answer in these words could mean something else, or more than one thing. */
export const mayMeanMore = (words: string): boolean =>
  words.length > LONGEST_PLAIN || ANOTHER.test(words) || UNCLEAR.test(words) || DOUBT.test(words.replace(/[\u2018\u2019]/g, "'"));
