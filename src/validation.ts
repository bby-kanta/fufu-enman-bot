import { z } from "zod";

const boundedText = (max: number) => z.string().trim().min(1).max(max);

export const shareTopicInputSchema = z
  .object({
    title: boundedText(80),
    situation: boundedText(1200),
    feelings_or_impact: boundedText(1200),
    request: boundedText(1200),
    desired_outcome: boundedText(1200)
  })
  .strict();

export type ShareTopicInput = z.infer<typeof shareTopicInputSchema>;

export const monthQuerySchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
