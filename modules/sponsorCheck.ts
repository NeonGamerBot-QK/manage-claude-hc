/**
 * Pure helpers for the HQ-sponsor check DM: who gets it and what it says.
 * Kept free of Airtable/Slack calls so it can be unit tested.
 */
import { ADMIN_SLACK_ID } from "./config";

const HACK_CLUB_EMAIL_SUFFIX = "@hackclub.com";
const MIN_ACCOUNT_AGE_DAYS = 15;
const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;
// #hq-claude: members who lose their seat are removed from it too.
const HQ_CLAUDE_CHANNEL_ID = "C0AQ6K3SA6S";

/** The slice of a Claude Users row the sponsor check needs. */
export interface SponsorCheckCandidate {
    email: string;
    slackId: string | undefined;
    deactivated: boolean;
    /** Airtable record creation time (ISO string) — used as "when they were added". */
    createdTime: string;
}

/**
 * Whether this user should get the sponsor-check DM: active, has a Slack ID, email does NOT end
 * in @hackclub.com, and was added more than MIN_ACCOUNT_AGE_DAYS ago.
 * @param candidate - the user to check
 * @param now - current time (injectable for tests)
 */
export function shouldSendSponsorCheck(candidate: SponsorCheckCandidate, now: Date = new Date()): boolean {
    if (candidate.deactivated || !candidate.slackId) return false;
    if (candidate.email.trim().toLowerCase().endsWith(HACK_CLUB_EMAIL_SUFFIX)) return false;

    const addedAt = Date.parse(candidate.createdTime);
    if (Number.isNaN(addedAt)) return false; // can't prove they're old enough, so leave them alone
    return now.getTime() - addedAt > MIN_ACCOUNT_AGE_DAYS * MILLISECONDS_PER_DAY;
}

/** The DM text. Slack mrkdwn: *bold* is how the removal warning stands out. */
export function buildSponsorCheckMessage(): string {
    return [
        `Hey! Routine maintenance to make sure you can keep your Claude: please DM <@${ADMIN_SLACK_ID}> and tell them who your HQ sponsor is.`,
        "",
        `*If you no longer have an HQ sponsor, you will be removed from Claude and <#${HQ_CLAUDE_CHANNEL_ID}>, even if you have already paid for December Claude.*`,
    ].join("\n");
}
