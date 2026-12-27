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

export const difyTaskSchema = z.enum(["agenda", "facilitate", "summarize_agreements"]);

export const completeDifyJobInputSchema = z
  .object({
    answer: boundedText(20000),
    conversation_id: z.string().trim().min(1).max(128).optional(),
    message_id: z.string().trim().min(1).max(128).optional()
  })
  .strict();

export const enqueueDifyJobInputSchema = z
  .object({
    task: difyTaskSchema,
    query: boundedText(4000).optional(),
    month: monthQuerySchema.optional(),
    conversation_id: z.string().trim().min(1).max(128).optional()
  })
  .strict();

const cycleDateSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/);

export const cycleRecordInputSchema = z
  .object({
    start_date: cycleDateSchema,
    end_date: cycleDateSchema.nullish()
  })
  .strict();

export const meetingScheduleInputSchema = z
  .object({
    month: monthQuerySchema,
    date: cycleDateSchema,
    note: z.string().trim().min(1).max(200).nullish()
  })
  .strict();

export const topicSuggestionInputSchema = z
  .object({
    body: z.string().trim().min(1).max(1000)
  })
  .strict();

export const topicLifecycleSchema = z.enum(["undiscussed", "monitoring", "done", "dropped"]);

export const topicLifecycleInputSchema = z
  .object({
    lifecycle: topicLifecycleSchema
  })
  .strict();

export const topicProgressInputSchema = z
  .object({
    date: cycleDateSchema.optional(),
    conclusion: z.string().trim().min(1).max(1000)
  })
  .strict();

export const topicActionItemInputSchema = z
  .object({
    decision: z.string().trim().min(1).max(500),
    assignee_role: z.enum(["wife", "husband", "both"]),
    due_date: cycleDateSchema.nullish()
  })
  .strict();

export const failDifyJobInputSchema = z
  .object({
    error: boundedText(500)
  })
  .strict();

const dateSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/);
const optionalDateSchema = z.union([dateSchema, z.literal(""), z.null()]).optional();
const ownerSchema = z.preprocess((value) => {
  if (value === "夫") return "husband";
  if (value === "妻") return "wife";
  if (value === "双方" || value === "二人") return "both";
  return value;
}, z.enum(["wife", "husband", "both"]));

export const agreementSchema = z
  .object({
    topic: boundedText(160),
    decision: boundedText(1200),
    owner: ownerSchema,
    due: optionalDateSchema,
    check_next_month: z.boolean().default(true)
  })
  .strict();

export const meetingSummarySchema = z
  .object({
    agreements: z.array(agreementSchema).max(20),
    deferred: z
      .array(
        z
          .object({
            topic: boundedText(160),
            reason: boundedText(600)
          })
          .strict()
      )
      .max(20)
      .default([])
  })
  .strict();

export type MeetingSummary = z.infer<typeof meetingSummarySchema>;
