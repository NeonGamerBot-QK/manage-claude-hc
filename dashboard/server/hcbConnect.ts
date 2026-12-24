/**
 * "Connect your HCB" for members: /hcb/connect sends the signed-in member to HCB to approve
 * access, /hcb/callback receives the code and stores their own tokens (encrypted) for auto-pay.
 * Same shape as the Hack Club Auth flow in auth.ts: a random state in an HttpOnly cookie,
 * checked on the way back.
 */
import type { AutopayManager } from "../../modules/autopay";
import type { DashboardStore } from "../types";
import {
  buildCookie,
  page,
  parseCookies,
  randomToken,
  safeEqual,
  type SessionUser,
} from "./auth";

const STATE_COOKIE = "dash_hcb_state";
const STATE_TTL_SECONDS = 600;
const BACK_TO_AUTOPAY = "/#/autopay";

export class HcbConnector {
  constructor(
    private readonly manager: AutopayManager,
    private readonly store: DashboardStore,
    private readonly getUser:
      | ((request: Request) => SessionUser | undefined)
      | undefined,
    private readonly secure: boolean,
  ) {}

  /** The member's Claude user id, or a ready-made error page when they can't connect. */
  private async resolveUserId(
    request: Request,
  ): Promise<{ userId: string } | { error: Response }> {
    const user = this.getUser?.(request);
    if (!user)
      return { error: page("Sign in first, then connect your HCB.", 401) };
    const userId = await this.store.findUserId({
      email: user.email,
      slackId: user.slackId,
    });
    if (!userId)
      return {
        error: page(
          "No Claude account is linked to your login, so there's nothing to auto-pay yet. Ask neon to add you.",
          403,
          BACK_TO_AUTOPAY,
          "Back",
        ),
      };
    return { userId };
  }

  connect = async (request: Request): Promise<Response> => {
    const resolved = await this.resolveUserId(request);
    if ("error" in resolved) return resolved.error;
    const state = randomToken();
    return new Response(null, {
      status: 302,
      headers: {
        Location: this.manager.buildConnectUrl(state),
        "Set-Cookie": buildCookie(
          STATE_COOKIE,
          state,
          STATE_TTL_SECONDS,
          this.secure,
        ),
      },
    });
  };

  callback = async (request: Request): Promise<Response> => {
    const params = new URL(request.url).searchParams;
    const expectedState = parseCookies(request.headers.get("cookie"))[
      STATE_COOKIE
    ];
    const state = params.get("state");
    if (!expectedState || !state || !safeEqual(state, expectedState))
      return page(
        "The HCB connection expired or was tampered with.",
        400,
        BACK_TO_AUTOPAY,
        "Back to auto-pay",
      );
    if (params.get("error"))
      return page(
        "HCB declined the connection.",
        400,
        BACK_TO_AUTOPAY,
        "Back to auto-pay",
      );
    const code = params.get("code");
    if (!code)
      return page(
        "Missing authorization code from HCB.",
        400,
        BACK_TO_AUTOPAY,
        "Back to auto-pay",
      );

    const resolved = await this.resolveUserId(request);
    if ("error" in resolved) return resolved.error;
    try {
      await this.manager.completeConnect(resolved.userId, code);
    } catch (error) {
      console.error(
        "[dashboard] HCB connect failed:",
        error instanceof Error ? error.message : error,
      );
      return page(
        "Couldn't finish connecting to HCB.",
        502,
        BACK_TO_AUTOPAY,
        "Back to auto-pay",
      );
    }
    const headers = new Headers({ Location: BACK_TO_AUTOPAY });
    headers.append("Set-Cookie", buildCookie(STATE_COOKIE, "", 0, this.secure));
    return new Response(null, { status: 302, headers });
  };
}
