import type { ResolvedSession } from '../auth/sessions.js';

/** Hono environment shared by the app's routers. */
export interface AppEnv {
  Variables: {
    /**
     * The authenticated session, or `null` for anonymous requests. Resolved from the session
     * cookie today; a future `Authorization: Bearer <PAT>` scheme plugs in at the same place.
     */
    session: ResolvedSession | null;
  };
}
