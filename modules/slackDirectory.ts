/**
 * Slack workspace directory for the dashboard's "find a Slack ID" picker: a cached member list
 * plus a small fuzzy matcher. The matcher is pure so it can be unit tested without Slack.
 */
import type { SlackUserMatch } from "../dashboard/types";
import { slackClient } from "./slackApp";

const DIRECTORY_TTL_MS = 10 * 60 * 1000; // workspaces change slowly; avoids hammering users.list
const USERS_PAGE_SIZE = 200;
const DEFAULT_RESULT_LIMIT = 8;

/** Lowercases and strips accents so "José" matches "jose". */
function normalize(text: string): string {
    return text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
}

/** True when every character of `needle` appears in `haystack` in order (e.g. "jsh" in "joaquin sh"). */
function isSubsequence(needle: string, haystack: string): boolean {
    let position = 0;
    for (const character of haystack) {
        if (character === needle[position]) position += 1;
        if (position === needle.length) return true;
    }
    return false;
}

/** Scores one query token against one field: higher is a closer match, 0 means no match. */
function scoreToken(token: string, field: string): number {
    if (!field) return 0;
    if (field === token) return 100;
    if (field.startsWith(token)) return 80;
    if (field.split(/[\s._-]+/).some((word) => word.startsWith(token))) return 70;
    if (field.includes(token)) return 50;
    // Subsequence matching is only trusted for longer tokens, otherwise "jo" matches half the workspace.
    if (token.length >= 3 && isSubsequence(token, field)) return 20;
    return 0;
}

/**
 * Ranks members against a free-text query. Every whitespace-separated token must match at least
 * one of the member's name fields; a member's score is the sum of each token's best field score.
 * Returns at most `limit` members, best first (ties broken alphabetically).
 */
export function fuzzyFilterSlackUsers(members: SlackUserMatch[], query: string, limit = DEFAULT_RESULT_LIMIT): SlackUserMatch[] {
    const tokens = normalize(query).split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return [];

    const scored: { member: SlackUserMatch; score: number }[] = [];
    for (const member of members) {
        const fields = [member.name, member.displayName, member.email?.split("@")[0] ?? "", member.email ?? "", member.id].map(normalize);
        let total = 0;
        for (const token of tokens) {
            const best = Math.max(...fields.map((field) => scoreToken(token, field)));
            if (best === 0) { total = 0; break; }
            total += best;
        }
        if (total > 0) scored.push({ member, score: total });
    }

    scored.sort((left, right) => right.score - left.score || left.member.name.localeCompare(right.member.name));
    return scored.slice(0, limit).map((entry) => entry.member);
}

let cachedMembers: { loadedAt: number; members: SlackUserMatch[] } | undefined;

/** Pages through users.list, skipping bots and deactivated accounts. Throws on Slack API failure. */
async function fetchSlackMembers(): Promise<SlackUserMatch[]> {
    const members: SlackUserMatch[] = [];
    let cursor: string | undefined;
    do {
        const page = await slackClient.users.list({ limit: USERS_PAGE_SIZE, cursor });
        for (const user of page.members ?? []) {
            if (!user.id || user.deleted || user.is_bot || user.id === "USLACKBOT") continue;
            members.push({
                id: user.id,
                name: user.real_name || user.name || user.id,
                displayName: user.profile?.display_name || user.name || "",
                email: user.profile?.email,
                avatarUrl: user.profile?.image_48,
            });
        }
        cursor = page.response_metadata?.next_cursor || undefined;
    } while (cursor);
    return members;
}

/**
 * Fuzzy-searches the Slack workspace by name, handle, or email. The member list is cached for
 * ten minutes. Needs the users:read scope (and users:read.email for email matching).
 */
export async function searchSlackUsers(query: string): Promise<SlackUserMatch[]> {
    if (!cachedMembers || Date.now() - cachedMembers.loadedAt > DIRECTORY_TTL_MS) {
        try {
            cachedMembers = { loadedAt: Date.now(), members: await fetchSlackMembers() };
        } catch (error) {
            const reason = (error as { data?: { error?: string } }).data?.error ?? (error instanceof Error ? error.message : String(error));
            throw new Error(`Couldn't list Slack users (${reason}). The bot needs the users:read scope.`);
        }
    }
    return fuzzyFilterSlackUsers(cachedMembers.members, query);
}
