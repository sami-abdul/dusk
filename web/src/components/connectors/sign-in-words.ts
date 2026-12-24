import { BRAND } from '@dusk/shared';

export interface SignInWords {
  /** Whose page opens. Jira's is Atlassian's. */
  company: string;
  /** What to know before the press, one idea to a line. */
  before: string[];
}

/** What a person reads about signing in to a tool on the company's own page. */
export function signInWords(id: string, name: string): SignInWords {
  const reads = (what: string) => `${BRAND.name} only reads your ${what}.`;
  switch (id) {
    case 'jira':
      return { company: 'Atlassian', before: ['Pick your Jira site on the page that opens.', reads('issues')] };
    case 'plane':
      return { company: name, before: [reads('issues'), 'Plane on your own server needs a key.'] };
    case 'gitlab':
      return {
        company: name,
        before: [`GitLab has one kind of access for this, and it also allows changes. ${reads('to-dos')}`, 'GitLab on your own server needs a key.'],
      };
    default:
      return { company: name, before: [reads('issues')] };
  }
}

/** For a browser on another device than the one the company can send it back to. */
export const pasteSteps = (company: string): string[] => [
  `Sign in on ${company}'s page and agree.`,
  'The page after that does not open here. That is expected.',
  'Copy its address and paste it here.',
];
