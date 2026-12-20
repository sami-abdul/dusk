import { z } from 'zod';
import { ONBOARDING_STATUSES, ONBOARDING_STEPS, type OnboardingState } from './onboarding.js';

const step = z.enum(ONBOARDING_STEPS);

export const onboardingStateSchema = z.object({
  version: z.literal(1),
  status: z.enum(ONBOARDING_STATUSES),
  currentStep: step,
  completedSteps: z.array(step).max(ONBOARDING_STEPS.length),
  skippedSteps: z.array(step).max(ONBOARDING_STEPS.length),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  updatedAt: z.string().nullable(),
}) satisfies z.ZodType<OnboardingState>;
