// CLAUDE THANKS FOR MAKING JSON ENDPOINTS PLEASE DONT TOUCH ME
// I PROMISE IM TOUCHING YOU APPROPERLTY

import { sendSlackDm } from "./slack";

// Real demotion API call is on hold (cuid was never wired up to the actual member id) —
// DM neon instead so a human demotes manually until this is fixed for real.
const DEMOTION_REVIEW_SLACK_ID = "U07L45W79E1";

/**
 * Demotes a user to no-claude access.
 * Requires manual override by neon or sofia to restore.
 * noop — wire up real access control here when ready.
 */
export async function demoteToNoClaude(userId: string): Promise<void> {
    await sendSlackDm(
        DEMOTION_REVIEW_SLACK_ID,
        `[claude] ${userId} needs to be demoted to no-claude access — handle manually, real demotion is disabled.`
    );

    // const cuid = ""
    // fetch('https://claude.ai/api/organizations/ece0612f-fd50-4a39-a514-eb62dce7d217/members/' + cuid, {
    //     method: 'PUT',
    //     headers: {
    //         'accept': '*/*',
    //         'accept-language': 'en-US,en;q=0.9',
    //         'anthropic-client-build': '1784840981',
    //         'anthropic-client-platform': 'web_claude_ai',
    //         'anthropic-client-sha': '226ec16da71f1734c34cb7772c1844054191b24a',
    //         'anthropic-client-version': '1.0.0',
    //         'anthropic-device-id': '413fe27a-8e89-4683-be37-0c76b0f18647',
    //         'content-type': 'application/json',
    //         'origin': 'https://claude.ai',
    //         'priority': 'u=1, i',
    //         'referer': 'https://claude.ai/admin-settings/members',
    //         'sec-ch-ua': '"Not-A.Brand";v="24", "Chromium";v="146"',
    //         'sec-ch-ua-arch': '"x86"',
    //         'sec-ch-ua-bitness': '"64"',
    //         'sec-ch-ua-full-version': '"146.0.7680.80"',
    //         'sec-ch-ua-full-version-list': '"Not-A.Brand";v="24.0.0.0", "Chromium";v="146.0.7680.80"',
    //         'sec-ch-ua-mobile': '?0',
    //         'sec-ch-ua-model': '""',
    //         'sec-ch-ua-platform': '"Linux"',
    //         'sec-ch-ua-platform-version': '""',
    //         'sec-fetch-dest': 'empty',
    //         'sec-fetch-mode': 'cors',
    //         'sec-fetch-site': 'same-origin',
    //         'tracestate': 'dd=s:1;o:rum',
    //         'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36',
    //         'cookie': process.env.CLAUDE_COOKIE!
    //     },
    //     body: JSON.stringify({
    //         'seat_tier': 'unassigned'
    //     })
    // });
}

/**
 * Restores claude access for a user after manual review.
 * noop — wire up real access control here when ready.
 */
export async function restoreClaudeAccess(userId: string): Promise<void> {
    console.debug(`womp womp`)
    console.log(`[claude] noop: restoreClaudeAccess(${userId})`);
}
