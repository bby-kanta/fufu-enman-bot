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
        "Private per-person connector for preparing couple-meeting topics. This API never exposes one partner's topics to the other. Creating a topic only creates a pending approval draft; it is not visible to the central couple bot until the person approves it on the approval page."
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
            "Creates a private pending draft and a one-time approval page. This call does NOT share the topic with the central couple bot. Present the approval_url to the person and clearly say that nothing is shared yet. Only the human approval page can approve it. Include an Idempotency-Key header containing a fresh UUID for every distinct draft.",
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
            "Acts only on a topic owned by the authenticated person. A pending topic becomes cancelled; an approved topic becomes withdrawn and immediately disappears from the central couple bot's read results. It cannot affect the partner's topics.",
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
        NotFound: {
          description: "Resource not found or not owned by this person",
          content: { "application/problem+json": { schema: { $ref: "#/components/schemas/Problem" } } }
        },
        Conflict: {
          description: "The request contradicts current state",
          content: { "application/problem+json": { schema: { $ref: "#/components/schemas/Problem" } } }
        }
      }
    },
    "x-errors": "Errors are RFC 9457 problem JSON."
  };
}

export function llmsTxt(publicUrl: string): string {
  return `# Fufu Enman Bot Personal Connector

This is a private per-person connector for preparing topics for a couple's monthly meeting.
Use only the four operations documented at ${publicUrl}/openapi.json: whoami, createShareTopic, listMyTopics, and revokeMyTopic.

Critical privacy rules:
1. POST /v1/share-topics creates ONLY a pending approval draft. It does not share anything with the central couple bot.
2. After creating a draft, show the person the exact topic content and the approval_url. Say clearly: "まだ共有されていません。リンクを開いて承認すると共有されます。"
3. You cannot approve a topic. There is intentionally no connector operation for approval. Do not call, automate, or assist submission of the approval URL. The person must review it in a browser and press the approval button.
4. A topic is shared only after its status becomes approved. Before then, never say it has been shared.
5. Send only the minimum information needed for the couple discussion. Do not include private medical, sexual, reproductive, financial, or third-party information unless the person explicitly insists that it is necessary.
6. Always send a fresh UUID in the Idempotency-Key header for a distinct draft. Do not retry POST /v1/share-topics without the same Idempotency-Key.
7. You can list and revoke only the authenticated person's topics. You cannot access the partner's topics or central shared topics.
8. Never paste or reveal the bearer token in chat. It must remain in Muse's Secure Credentials Store.

Recommended flow:
- Help the person organize feelings, facts, request, and desired outcome.
- Ask whether they want to prepare a shared-topic draft.
- Create the pending draft.
- Present the approval URL and stop. Wait for the person to approve in the browser.
- If they ask later, use listMyTopics to confirm whether it is approved, pending, withdrawn, cancelled, or expired.
`;
}
