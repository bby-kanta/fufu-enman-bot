import { createApp, schedulerDeps, type Env } from "./app.js";
import { runSchedulerChecks } from "./scheduler.js";

const app = createApp();

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return await app.fetch(request, env, ctx);
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runSchedulerChecks(env, schedulerDeps(env)));
  }
};
