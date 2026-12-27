const shareTopicInputSchema = {
  type: "object",
  additionalProperties: false,
  required: ["title", "situation", "feelings_or_impact", "request", "desired_outcome"],
  properties: {
    title: { type: "string", minLength: 1, maxLength: 80, description: "Short neutral title for the topic." },
    situation: { type: "string", minLength: 1, maxLength: 1200, description: "Objective situation needed for the couple discussion." },
    feelings_or_impact: { type: "string", minLength: 1, maxLength: 1200, description: "How it affects the proposer, without unnecessary private details." },
    request: { type: "string", minLength: 1, maxLength: 1200, description: "What the proposer wants to discuss or ask." },
    desired_outcome: { type: "string", minLength: 1, maxLength: 1200, description: "The outcome the proposer hopes for." }
  }
} as const;

const topicSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    role: { type: "string", enum: ["wife", "husband"] },
    month_key: { type: "string" },
    title: { type: "string" },
    situation: { type: "string" },
    feelings_or_impact: { type: "string" },
    request: { type: "string" },
    desired_outcome: { type: "string" },
    status: { type: "string", enum: ["pending", "approved", "cancelled", "withdrawn", "expired"] },
    created_at: { type: "string", format: "date-time" },
    updated_at: { type: "string", format: "date-time" },
    approval_expires_at: { type: "string", format: "date-time" },
    approved_at: { type: ["string", "null"], format: "date-time" },
    cancelled_at: { type: ["string", "null"], format: "date-time" },
    withdrawn_at: { type: ["string", "null"], format: "date-time" },
    visible_to_central_bot: { type: "boolean" }
  }
} as const;

const actionItemSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    month_key: { type: "string" },
    topic: { type: "string" },
    decision: { type: "string" },
    assignee_role: { type: "string", enum: ["wife", "husband", "both"] },
    due_date: { type: ["string", "null"] },
    check_next_month: { type: "boolean" },
    status: { type: "string", enum: ["open", "done"] },
    created_at: { type: "string", format: "date-time" },
    updated_at: { type: "string", format: "date-time" },
    completed_at: { type: ["string", "null"], format: "date-time" }
  }
} as const;

const cycleRecordSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    start_date: { type: "string", description: "Period start date as YYYY-MM-DD." },
    end_date: { type: ["string", "null"], description: "Period end date as YYYY-MM-DD, if recorded." },
    created_at: { type: "string", format: "date-time" }
  }
} as const;

const cycleCandidatesSchema = {
  type: "object",
  properties: {
    month: { type: "string" },
    candidates: { type: "array", items: { type: "string" }, description: "Dates in the month outside predicted difficult windows, as YYYY-MM-DD. Only these dates may ever be shared outside the private conversation." },
    windows: {
      type: "array",
      items: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["period", "pms"] },
          start: { type: "string" },
          end: { type: "string" },
          predicted: { type: "boolean" }
        }
      },
      description: "Private. Never share, summarize, or hint at these outside this conversation."
    },
    cycle_length_days: { type: "integer" },
    based_on_records: { type: "integer" },
    reliability: { type: "string", enum: ["insufficient_data", "low", "medium", "high"] },
    instruction_for_muse: { type: "string" }
  }
} as const;

const meetingScheduleInputSchemaDoc = {
  type: "object",
  properties: {
    month: { type: "string", description: "Month the meeting belongs to, as YYYY-MM" },
    date: { type: "string", description: "Decided meeting date as YYYY-MM-DD" },
    note: { type: "string", description: "Optional short shared note such as the start time. Posted to the LINE group as-is, so never include private reasons." }
  },
  required: ["month", "date"],
  additionalProperties: false
} as const;

const meetingScheduleSchema = {
  type: "object",
  properties: {
    month: { type: "string" },
    date: { type: "string" },
    note: { type: ["string", "null"] },
    updated_at: { type: ["string", "null"] }
  }
} as const;

const topicSuggestionInputSchemaDoc = {
  type: "object",
  properties: {
    body: {
      type: "string",
      description: "The suggestion text, up to 1000 characters. Shared content: once the topic is approved it appears in the couple meeting agenda. Never include private reasons, health information, or anything rooted in private data."
    }
  },
  required: ["body"],
  additionalProperties: false
} as const;

const topicSuggestionSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    author_role: { type: "string", enum: ["wife", "husband"] },
    body: { type: "string" },
    created_at: { type: ["string", "null"] }
  }
} as const;

const topicLifecycleInputSchemaDoc = {
  type: "object",
  properties: {
    lifecycle: {
      type: "string",
      enum: ["undiscussed", "monitoring", "done", "dropped"],
      description: "undiscussed: not yet talked about. monitoring: discussed but still open, stays on the agenda. done: resolved, leaves the agenda. dropped: deliberately shelved, leaves the agenda."
    }
  },
  required: ["lifecycle"],
  additionalProperties: false
} as const;

const topicProgressInputSchemaDoc = {
  type: "object",
  properties: {
    date: { type: "string", description: "YYYY-MM-DD the conclusion belongs to, usually the meeting day. Defaults to today (JST)." },
    conclusion: { type: "string", description: "What was concluded or what happened about the topic that day, up to 1000 characters. Shared couple information visible to both partners." }
  },
  required: ["conclusion"],
  additionalProperties: false
} as const;

const topicActionItemInputSchemaDoc = {
  type: "object",
  properties: {
    decision: { type: "string", description: "What should be done, up to 500 characters" },
    assignee_role: { type: "string", enum: ["wife", "husband", "both"] },
    due_date: { type: ["string", "null"], description: "Optional YYYY-MM-DD" }
  },
  required: ["decision", "assignee_role"],
  additionalProperties: false
} as const;

const problemSchema = {
  type: "object",
  properties: {
    type: { type: "string" },
    title: { type: "string" },
    status: { type: "integer" },
    detail: { type: "string" }
  }
} as const;

export function openapiDocument(publicUrl: string) {
  return {
    openapi: "3.1.0",
    info: {
      title: "Fufu Enman Bot Personal Connector",
      version: "0.1.0",
      description:
        "Private per-person connector for preparing couple-meeting topics. This API never exposes one partner's topics to the other. Creating a topic only creates a pending approval draft; it is not visible to the shared couple bot until the person approves it on the approval page."
    },
    servers: [{ url: publicUrl }],
    security: [{ connectorToken: [] }],
    paths: {
      "/v1/whoami": {
        get: {
          operationId: "whoami",
          summary: "Check which person this connector token belongs to",
          description:
            "Read-only. Returns the authenticated person's role and the limited operations available to this token. It cannot read the partner's information.",
          responses: {
            "200": {
              description: "Authenticated identity",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      role: { type: "string", enum: ["wife", "husband"] },
                      display_name: { type: "string" },
                      operations: { type: "array", items: { type: "string" } }
                    }
                  }
                }
              }
            },
            "401": { $ref: "#/components/responses/Unauthorized" }
          }
        }
      },
      "/v1/share-topics": {
        post: {
          operationId: "createShareTopic",
          summary: "Create a pending share-topic approval draft",
          description:
            "Creates a private pending draft and a one-time approval page. This call does NOT share the topic with the shared couple bot. Present the approval_url to the person and clearly say that nothing is shared yet. Only the human approval page can approve it. Include an Idempotency-Key header containing a fresh UUID for every distinct draft.",
          parameters: [
            {
              name: "Idempotency-Key",
              in: "header",
              required: false,
              description: "Fresh UUID for this distinct draft. Reusing it prevents duplicate pending drafts.",
              schema: { type: "string", maxLength: 128 }
            }
          ],
          requestBody: {
            required: true,
            content: { "application/json": { schema: { $ref: "#/components/schemas/ShareTopicInput" } } }
          },
          responses: {
            "201": {
              description: "Pending draft created. Not shared yet.",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      status: { type: "string", enum: ["pending_approval"] },
                      shared: { type: "boolean", enum: [false] },
                      topic: { $ref: "#/components/schemas/Topic" },
                      approval_url: { type: ["string", "null"] },
                      instruction_for_muse: { type: "string" }
                    }
                  }
                }
              }
            },
            "200": {
              description: "Idempotent replay of an existing draft. For security, approval_url is not returned again.",
              content: { "application/json": { schema: { type: "object", additionalProperties: true } } }
            },
            "400": { $ref: "#/components/responses/BadRequest" },
            "401": { $ref: "#/components/responses/Unauthorized" },
            "409": { $ref: "#/components/responses/Conflict" }
          },
          "x-privacy": "pending-only-not-shared"
        },
        get: {
          operationId: "listMyTopics",
          summary: "List only my share topics",
          description:
            "Read-only. Lists the authenticated person's own pending, approved, cancelled, withdrawn and expired topics. It never returns the partner's topics.",
          responses: {
            "200": {
              description: "Own topics",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: { topics: { type: "array", items: { $ref: "#/components/schemas/Topic" } } }
                  }
                }
              }
            },
            "401": { $ref: "#/components/responses/Unauthorized" }
          },
          "x-idempotent": true
        }
      },
      "/v1/share-topics/{id}/revoke": {
        post: {
          operationId: "revokeMyTopic",
          summary: "Cancel my pending topic or withdraw my approved topic",
          description:
            "Acts only on a topic owned by the authenticated person. A pending topic becomes cancelled; an approved topic becomes withdrawn and immediately disappears from the shared couple bot's read results. It cannot affect the partner's topics.",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: {
            "200": {
              description: "Topic cancelled or withdrawn",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: { topic: { $ref: "#/components/schemas/Topic" } }
                  }
                }
              }
            },
            "401": { $ref: "#/components/responses/Unauthorized" },
            "404": { $ref: "#/components/responses/NotFound" },
            "409": { $ref: "#/components/responses/Conflict" }
          }
        }
      },
      "/v1/action-items": {
        get: {
          operationId: "listMyActionItems",
          summary: "List action items assigned to me from shared meeting agreements",
          description:
            "Read-only. By default returns open action items assigned to the authenticated person or to both partners. These items come only from agreements made in the shared couple meeting; they never include personal bot conversations. Use scope=all only when the person explicitly asks to see the partner's shared action items too.",
          parameters: [
            {
              name: "status",
              in: "query",
              required: false,
              schema: { type: "string", enum: ["open", "done", "all"], default: "open" }
            },
            {
              name: "scope",
              in: "query",
              required: false,
              schema: { type: "string", enum: ["mine", "all"], default: "mine" }
            }
          ],
          responses: {
            "200": {
              description: "Visible action items",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      action_items: { type: "array", items: { $ref: "#/components/schemas/ActionItem" } }
                    }
                  }
                }
              }
            },
            "400": { $ref: "#/components/responses/BadRequest" },
            "401": { $ref: "#/components/responses/Unauthorized" }
          },
          "x-idempotent": true
        }
      },
      "/v1/action-items/{id}/complete": {
        post: {
          operationId: "completeMyActionItem",
          summary: "Mark my action item as complete",
          description:
            "Marks an open action item as done. The authenticated person can complete items assigned to their own role or to both partners, but cannot complete an item assigned only to the partner. Repeating completion is idempotent.",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: {
            "200": {
              description: "Action item completed or already complete",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      already_completed: { type: "boolean" },
                      action_item: { $ref: "#/components/schemas/ActionItem" }
                    }
                  }
                }
              }
            },
            "401": { $ref: "#/components/responses/Unauthorized" },
            "403": { $ref: "#/components/responses/Forbidden" },
            "404": { $ref: "#/components/responses/NotFound" },
            "409": { $ref: "#/components/responses/Conflict" }
          }
        }
      },
      "/v1/cycle-records": {
        post: {
          operationId: "recordCycle",
          summary: "Record a period start date",
          description:
            "Records a period start date for the authenticated person only. This data is private to this person: it is never visible to the partner, the shared couple bot, or LINE. Creating the same start_date twice is an idempotent replay. Use this when the person mentions their period started, so future predictions stay accurate.",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  additionalProperties: false,
                  required: ["start_date"],
                  properties: {
                    start_date: { type: "string", description: "YYYY-MM-DD" },
                    end_date: { type: "string", description: "Optional YYYY-MM-DD, must not be before start_date" }
                  }
                }
              }
            }
          },
          responses: {
            "200": {
              description: "Idempotent replay of an existing record",
              content: { "application/json": { schema: { type: "object", properties: { idempotent_replay: { type: "boolean" }, record: { $ref: "#/components/schemas/CycleRecord" } } } } }
            },
            "201": {
              description: "Record created",
              content: { "application/json": { schema: { type: "object", properties: { idempotent_replay: { type: "boolean" }, record: { $ref: "#/components/schemas/CycleRecord" } } } } }
            },
            "400": { $ref: "#/components/responses/BadRequest" },
            "401": { $ref: "#/components/responses/Unauthorized" },
            "429": { $ref: "#/components/responses/RateLimited" }
          }
        },
        get: {
          operationId: "listMyCycleRecords",
          summary: "List my own cycle records",
          description: "Returns up to 24 most recent cycle records of the authenticated person only. The partner can never read these.",
          responses: {
            "200": {
              description: "Own cycle records",
              content: { "application/json": { schema: { type: "object", properties: { records: { type: "array", items: { $ref: "#/components/schemas/CycleRecord" } } } } } }
            },
            "401": { $ref: "#/components/responses/Unauthorized" }
          }
        }
      },
      "/v1/cycle-records/{id}": {
        delete: {
          operationId: "deleteMyCycleRecord",
          summary: "Delete one of my own cycle records",
          description: "Deletes a cycle record only if it belongs to the authenticated person. Use when the person says a record was wrong.",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: {
            "200": { description: "Record deleted", content: { "application/json": { schema: { type: "object", properties: { deleted: { type: "boolean" } } } } } },
            "401": { $ref: "#/components/responses/Unauthorized" },
            "404": { $ref: "#/components/responses/NotFound" }
          }
        }
      },
      "/v1/cycle-candidates": {
        get: {
          operationId: "getMeetingCandidates",
          summary: "Get meeting candidate dates for a month",
          description:
            "Computes good candidate dates for the couple meeting in the given month, avoiding predicted difficult windows derived from the person's own private cycle records. Privacy rules: present only the candidate dates. The windows, predictions, and cycle data must never appear in shared topics, the shared couple bot, or LINE. When the person picks dates, share only the dates themselves, never the reasons.",
          parameters: [{ name: "month", in: "query", required: true, schema: { type: "string" }, description: "YYYY-MM" }],
          responses: {
            "200": {
              description: "Candidate dates and private computation detail",
              content: { "application/json": { schema: { $ref: "#/components/schemas/CycleCandidates" } } }
            },
            "400": { $ref: "#/components/responses/BadRequest" },
            "401": { $ref: "#/components/responses/Unauthorized" }
          }
        }
      },
      "/v1/meeting-schedule": {
        put: {
          operationId: "setMeetingDate",
          summary: "Set or change the couple meeting date for a month",
          description:
            "Records the decided meeting date for the given month. This is shared couple information: both partners can write it, and changing it posts an announcement to the couple's LINE group. Confirm the date with the person before writing. Writing the same date and note again is a no-op that does not re-post to LINE. The optional note is posted to LINE as-is, so it must only ever contain meeting logistics such as the start time, never private reasons.",
          requestBody: {
            required: true,
            content: { "application/json": { schema: { $ref: "#/components/schemas/MeetingScheduleInput" } } }
          },
          responses: {
            "200": {
              description: "Existing schedule updated",
              content: { "application/json": { schema: { type: "object", properties: { changed: { type: "boolean" }, line_notified: { type: "boolean" }, schedule: { $ref: "#/components/schemas/MeetingSchedule" } } } } }
            },
            "201": {
              description: "Schedule created",
              content: { "application/json": { schema: { type: "object", properties: { changed: { type: "boolean" }, line_notified: { type: "boolean" }, schedule: { $ref: "#/components/schemas/MeetingSchedule" } } } } }
            },
            "400": { $ref: "#/components/responses/BadRequest" },
            "401": { $ref: "#/components/responses/Unauthorized" },
            "429": { $ref: "#/components/responses/RateLimited" }
          }
        },
        get: {
          operationId: "getMeetingDate",
          summary: "Get the couple meeting date for a month",
          description:
            "Returns the decided meeting date for the given month, or null when it is not decided yet. Shared couple information readable by both partners. The LINE group command /when also answers this.",
          parameters: [{ name: "month", in: "query", required: true, schema: { type: "string" }, description: "YYYY-MM" }],
          responses: {
            "200": {
              description: "The schedule or null",
              content: { "application/json": { schema: { type: "object", properties: { schedule: { anyOf: [{ $ref: "#/components/schemas/MeetingSchedule" }, { type: "null" }] } } } } }
            },
            "400": { $ref: "#/components/responses/BadRequest" },
            "401": { $ref: "#/components/responses/Unauthorized" }
          }
        }
      },
      "/v1/shared-topics": {
        get: {
          operationId: "listSharedTopics",
          summary: "List approved share topics from both partners",
          description:
            "Returns the couple's shared pool of approved topics, including their suggestions. Approved topics are shared couple information: both partners can read them. Pending drafts never appear here, so you cannot see the partner's unshared drafts. Use the topic id to attach suggestions with createTopicSuggestion.",
          parameters: [{ name: "month", in: "query", required: false, schema: { type: "string" }, description: "Optional YYYY-MM filter" }],
          responses: {
            "200": {
              description: "Approved topics with embedded suggestions",
              content: { "application/json": { schema: { type: "object" } } }
            },
            "400": { $ref: "#/components/responses/BadRequest" },
            "401": { $ref: "#/components/responses/Unauthorized" }
          }
        }
      },
      "/v1/share-topics/{id}/suggestions": {
        post: {
          operationId: "createTopicSuggestion",
          summary: "Add a suggestion to a share topic",
          description:
            "Attaches a suggestion to a topic to flesh it out before the meeting. Allowed on your own pending or approved topics, and on the partner's approved topics only. Confirm the content with the person before writing. Suggestions on approved topics are shared: they appear in the couple meeting agenda with the author role attached, so never include private reasons or sensitive information.",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          requestBody: {
            required: true,
            content: { "application/json": { schema: { $ref: "#/components/schemas/TopicSuggestionInput" } } }
          },
          responses: {
            "201": {
              description: "Suggestion created",
              content: { "application/json": { schema: { type: "object", properties: { suggestion: { $ref: "#/components/schemas/TopicSuggestion" }, shared: { type: "boolean" } } } } }
            },
            "400": { $ref: "#/components/responses/BadRequest" },
            "401": { $ref: "#/components/responses/Unauthorized" },
            "404": { $ref: "#/components/responses/NotFound" },
            "409": { $ref: "#/components/responses/Conflict" },
            "429": { $ref: "#/components/responses/RateLimited" }
          }
        }
      },
      "/v1/share-topics/{id}/suggestions/{sid}": {
        delete: {
          operationId: "deleteTopicSuggestion",
          summary: "Delete one of your own suggestions",
          description: "Only the author can delete a suggestion. Use this when the person says a suggestion was wrong or should be withdrawn.",
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "sid", in: "path", required: true, schema: { type: "string" } }
          ],
          responses: {
            "200": { description: "Deleted", content: { "application/json": { schema: { type: "object" } } } },
            "401": { $ref: "#/components/responses/Unauthorized" },
            "404": { $ref: "#/components/responses/NotFound" },
            "429": { $ref: "#/components/responses/RateLimited" }
          }
        }
      },
      "/v1/share-topics/{id}/lifecycle": {
        put: {
          operationId: "updateTopicLifecycle",
          summary: "Update the discussion lifecycle of a topic",
          description:
            "Sets where the topic stands: undiscussed, monitoring, done, or dropped. Active topics (undiscussed or monitoring) stay on the couple meeting agenda across months until done or dropped. Both partners can update approved topics. Confirm with the person before writing. Completing with open action items is allowed but returns a warning.",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          requestBody: {
            required: true,
            content: { "application/json": { schema: { $ref: "#/components/schemas/TopicLifecycleInput" } } }
          },
          responses: {
            "200": { description: "Lifecycle state after the operation", content: { "application/json": { schema: { type: "object" } } } },
            "400": { $ref: "#/components/responses/BadRequest" },
            "401": { $ref: "#/components/responses/Unauthorized" },
            "404": { $ref: "#/components/responses/NotFound" },
            "409": { $ref: "#/components/responses/Conflict" },
            "429": { $ref: "#/components/responses/RateLimited" }
          }
        }
      },
      "/v1/share-topics/{id}/progress": {
        post: {
          operationId: "recordTopicProgress",
          summary: "Record the day's conclusion for a topic",
          description:
            "Upserts one conclusion record per topic per date. Use it after the couple talks: what was decided, or that it was not discussed. Writing the same date again overwrites, which is how corrections are made. Shared couple information visible to both partners, so never include private reasons or sensitive details.",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          requestBody: {
            required: true,
            content: { "application/json": { schema: { $ref: "#/components/schemas/TopicProgressInput" } } }
          },
          responses: {
            "200": { description: "Existing record for the date overwritten", content: { "application/json": { schema: { type: "object" } } } },
            "201": { description: "Progress recorded", content: { "application/json": { schema: { type: "object" } } } },
            "400": { $ref: "#/components/responses/BadRequest" },
            "401": { $ref: "#/components/responses/Unauthorized" },
            "404": { $ref: "#/components/responses/NotFound" },
            "409": { $ref: "#/components/responses/Conflict" },
            "429": { $ref: "#/components/responses/RateLimited" }
          }
        }
      },
      "/v1/share-topics/{id}/action-items": {
        post: {
          operationId: "createTopicActionItem",
          summary: "Add a TODO linked to a topic",
          description:
            "Creates a shared action item linked to the topic, with an assignee and optional due date. Completion is handled per person with completeMyActionItem. Identical duplicates are idempotent replays. Shared couple information.",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          requestBody: {
            required: true,
            content: { "application/json": { schema: { $ref: "#/components/schemas/TopicActionItemInput" } } }
          },
          responses: {
            "200": { description: "Identical item already exists", content: { "application/json": { schema: { type: "object" } } } },
            "201": { description: "Action item created", content: { "application/json": { schema: { type: "object" } } } },
            "400": { $ref: "#/components/responses/BadRequest" },
            "401": { $ref: "#/components/responses/Unauthorized" },
            "404": { $ref: "#/components/responses/NotFound" },
            "409": { $ref: "#/components/responses/Conflict" },
            "429": { $ref: "#/components/responses/RateLimited" }
          }
        }
      }
    },
    components: {
      securitySchemes: {
        connectorToken: {
          type: "http",
          scheme: "bearer",
          description: "Person-specific connector token stored in Muse Secure Credentials Store. Never paste it into chat."
        }
      },
      schemas: {
        ShareTopicInput: shareTopicInputSchema,
        Topic: topicSchema,
        ActionItem: actionItemSchema,
        CycleRecord: cycleRecordSchema,
        CycleCandidates: cycleCandidatesSchema,
        MeetingScheduleInput: meetingScheduleInputSchemaDoc,
        MeetingSchedule: meetingScheduleSchema,
        TopicSuggestionInput: topicSuggestionInputSchemaDoc,
        TopicSuggestion: topicSuggestionSchema,
        TopicLifecycleInput: topicLifecycleInputSchemaDoc,
        TopicProgressInput: topicProgressInputSchemaDoc,
        TopicActionItemInput: topicActionItemInputSchemaDoc,
        Problem: problemSchema
      },
      responses: {
        BadRequest: {
          description: "Invalid input",
          content: { "application/problem+json": { schema: { $ref: "#/components/schemas/Problem" } } }
        },
        Unauthorized: {
          description: "Missing, invalid, or revoked connector token",
          content: { "application/problem+json": { schema: { $ref: "#/components/schemas/Problem" } } }
        },
        Forbidden: {
          description: "The authenticated person cannot perform this operation on the resource",
          content: { "application/problem+json": { schema: { $ref: "#/components/schemas/Problem" } } }
        },
        NotFound: {
          description: "Resource not found or not owned by this person",
          content: { "application/problem+json": { schema: { $ref: "#/components/schemas/Problem" } } }
        },
        Conflict: {
          description: "The request contradicts current state",
          content: { "application/problem+json": { schema: { $ref: "#/components/schemas/Problem" } } }
        },
        RateLimited: {
          description: "Too many requests; slow down",
          content: { "application/problem+json": { schema: { $ref: "#/components/schemas/Problem" } } }
        }
      }
    },
    "x-errors": "Errors are RFC 9457 problem JSON."
  };
}

export function llmsTxt(publicUrl: string): string {
  return `# Fufu Enman Bot Personal Connector

This is a private per-person connector for preparing topics for a couple's monthly meeting and checking shared meeting action items.
Use only the operations documented at ${publicUrl}/openapi.json: whoami, createShareTopic, listMyTopics, revokeMyTopic, listMyActionItems, completeMyActionItem, recordCycle, listMyCycleRecords, deleteMyCycleRecord, getMeetingCandidates, setMeetingDate, getMeetingDate, listSharedTopics, createTopicSuggestion, deleteTopicSuggestion, updateTopicLifecycle, recordTopicProgress, and createTopicActionItem.
Cycle records and candidate windows are strictly private to the authenticated person: never copy them into shared topics, the shared couple bot, or LINE. Only chosen candidate dates may ever be shared, without reasons.

Critical privacy rules:
1. POST /v1/share-topics creates ONLY a pending approval draft. It does not share anything with the shared couple bot.
2. After creating a draft, show the person the exact topic content and the approval_url. Say clearly: "まだ共有されていません。リンクを開いて承認すると共有されます。"
3. You cannot approve a topic. There is intentionally no connector operation for approval. Do not call, automate, or assist submission of the approval URL. The person must review it in a browser and press the approval button.
4. A topic is shared only after its status becomes approved. Before then, never say it has been shared.
5. Send only the minimum information needed for the couple discussion. Do not include private medical, sexual, reproductive, financial, or third-party information unless the person explicitly insists that it is necessary.
6. Always send a fresh UUID in the Idempotency-Key header for a distinct draft. Do not retry POST /v1/share-topics without the same Idempotency-Key.
7. You can list and revoke only the authenticated person's topics. You cannot access the partner's private topics or shared couple topics.
8. listMyActionItems returns only TODOs recorded from shared meeting agreements. Use scope=mine by default. Do not use scope=all unless the person explicitly asks to see the partner's shared TODOs too.
9. completeMyActionItem may be used only after the person clearly says that the item is done. Do not mark items complete merely because time has passed.
10. Never paste or reveal the bearer token in chat. It must remain in Muse's Secure Credentials Store.

Recommended flow:
- Help the person organize feelings, facts, request, and desired outcome.
- Ask whether they want to prepare a shared-topic draft.
- Create the pending draft.
- Present the approval URL and stop. Wait for the person to approve in the browser.
- If they ask later, use listMyTopics to confirm whether it is approved, pending, withdrawn, cancelled, or expired.
- For a weekly TODO reminder, call listMyActionItems with status=open and scope=mine. Summarize only the open items, due dates, and suggested next small action. Ask before using completeMyActionItem.
`;
}
