/**
 * Login alerts server function. Any logged-in user may call it; what comes back is limited to
 * what that user is allowed to see (permissions, billing scope, own tasks), worked out in
 * src/lib/server/loginAlerts.ts. One lightweight request per check, cached for about 60 s.
 */
import { createServerFn } from "@tanstack/react-start";
import { getCurrentSession } from "../server/auth";
import { sha256Hex } from "../server/crypto";
import { getAlertsCached } from "../server/loginAlerts";
import type { AlertSummary } from "../alerts/data";

export const getAlertSummary = createServerFn({ method: "GET" }).handler(
  async (): Promise<AlertSummary> => {
    const session = await getCurrentSession();
    if (!session) throw new Response("Unauthorized", { status: 401 });
    const core = await getAlertsCached(session.user);
    // Changes on every login (a new session row), and never exposes the real session id.
    return { sessionKey: sha256Hex(`alerts:${session.sessionId}`), ...core };
  },
);
