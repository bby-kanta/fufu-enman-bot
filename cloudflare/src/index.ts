import { createApp, insertAudit, notifyActiveLineGroup, type Env } from "./app.js";
import { runMeetingNagCheck } from "./scheduler.js";

const app = createApp();

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return await app.fetch(request, env, ctx);
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      runMeetingNagCheck(env, {
        push: (input) => notifyActiveLineGroup(env, input),
        audit: async (action, metadata) => {
          await insertAudit(env.DB, {
            actorType: "system",
            actorId: "scheduler",
            action,
            targetId: "meeting_nag",
            targetType: "scheduler",
            metadata
          });
        }
      }).then(() => undefined)
    );
  }
};
