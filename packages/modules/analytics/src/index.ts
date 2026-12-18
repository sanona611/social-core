import type { ActorContext, DatabaseAdapter, SocialModule } from "@social-core/core-foundation";

export interface AnalyticsOverview {
  readonly users: number;
  readonly activeUsers: number;
  readonly friendships: number;
  readonly messages: number;
  readonly notifications: number;
  readonly activityEvents: number;
}
export interface AnalyticsDailyPoint {
  readonly day: string;
  readonly activeUsers: number;
  readonly messages: number;
  readonly activityEvents: number;
}
export interface AnalyticsServices {
  overview(actor: ActorContext, options?: { readonly since?: Date }): Promise<AnalyticsOverview>;
  dailyActivity(actor: ActorContext, options?: { readonly days?: number }): Promise<readonly AnalyticsDailyPoint[]>;
}
export class AnalyticsError extends Error {
  constructor(readonly code: "INVALID_INPUT" | "FORBIDDEN", message: string) {
    super(message); this.name = "AnalyticsError";
  }
}
interface Row extends Record<string, unknown> {}
const number = (value: unknown): number => {
  const result = Number(value ?? 0);
  return Number.isSafeInteger(result) && result >= 0 ? result : 0;
};
const validDate = (value: unknown): value is Date => value instanceof Date && Number.isFinite(value.getTime());

export function createAnalyticsModule(options: {
  readonly database: DatabaseAdapter;
  readonly authorize: (actor: ActorContext) => Promise<boolean>;
}): SocialModule<AnalyticsServices> {
  if (typeof options.authorize !== "function") throw new TypeError("Analytics requires an explicit authorization function.");
  return {
    name: "analytics",
    dependencies: ["profiles", "friendships", "messaging", "notifications", "activity-feed"],
    register(context) {
      const appId = context.app.id;
      const assertActor = async (actor: ActorContext) => {
        context.assertActor(actor);
        if (actor.appId !== appId) throw new AnalyticsError("INVALID_INPUT", "Actor belongs to another application.");
        if (!await options.authorize(actor)) throw new AnalyticsError("FORBIDDEN", "Analytics permission is required.");
      };
      return {
        async overview(actor, input = {}) {
          await assertActor(actor);
          const since = input.since ?? new Date(Date.now() - 30 * 86400000);
          if (!validDate(since)) throw new AnalyticsError("INVALID_INPUT", "since must be a valid Date.");
          return options.database.transaction(appId, async tx => {
            const result = await tx.query<Row>({
              text: `SELECT
                (SELECT count(*) FROM public.social_profiles WHERE app_id=$1) AS users,
                (SELECT count(DISTINCT actor_user_id) FROM public.social_activity_events WHERE app_id=$1 AND created_at >= $2) AS active_users,
                (SELECT count(*) FROM public.social_friendships WHERE app_id=$1 AND status='accepted') AS friendships,
                (SELECT count(*) FROM public.social_messages WHERE app_id=$1 AND created_at >= $2) AS messages,
                (SELECT count(*) FROM public.social_notifications WHERE app_id=$1 AND created_at >= $2) AS notifications,
                (SELECT count(*) FROM public.social_activity_events WHERE app_id=$1 AND created_at >= $2) AS activity_events`,
              values: [tx.appId, since],
            });
            const row = result.rows[0] ?? {};
            return Object.freeze({
              users: number(row.users), activeUsers: number(row.active_users),
              friendships: number(row.friendships), messages: number(row.messages),
              notifications: number(row.notifications), activityEvents: number(row.activity_events),
            });
          }, { readOnly: true });
        },
        async dailyActivity(actor, input = {}) {
          await assertActor(actor);
          const days = input.days ?? 30;
          if (!Number.isInteger(days) || days < 1 || days > 90) throw new AnalyticsError("INVALID_INPUT", "days must be between 1 and 90.");
          return options.database.transaction(appId, async tx => {
            const result = await tx.query<Row>({
              text: `WITH calendar AS (
                SELECT generate_series(current_date - ($2::int - 1), current_date, interval '1 day')::date AS day
              ), activity AS (
                SELECT created_at::date AS day, count(DISTINCT actor_user_id) AS active_users, count(*) AS events
                FROM public.social_activity_events WHERE app_id=$1 AND created_at >= current_date - ($2::int - 1)
                GROUP BY created_at::date
              ), messages AS (
                SELECT created_at::date AS day, count(*) AS total
                FROM public.social_messages WHERE app_id=$1 AND created_at >= current_date - ($2::int - 1)
                GROUP BY created_at::date
              )
              SELECT calendar.day::text AS day, coalesce(activity.active_users,0) AS active_users,
                coalesce(messages.total,0) AS messages, coalesce(activity.events,0) AS activity_events
              FROM calendar LEFT JOIN activity USING(day) LEFT JOIN messages USING(day) ORDER BY calendar.day`,
              values: [tx.appId, days],
            });
            return Object.freeze(result.rows.map(row => Object.freeze({
              day: String(row.day), activeUsers: number(row.active_users),
              messages: number(row.messages), activityEvents: number(row.activity_events),
            })));
          }, { readOnly: true });
        },
      };
    },
  };
}
