// Who counts as waiting, and who is one person, are shared rules: the server and the page have to agree.
export {
  countCommsPeople, findCommsPerson, groupCommsPeople, isPendingDraft, isWaitingOnOperator,
  normalizeChannelGroup, type CommsChannelGroup,
} from '@dusk/shared';
