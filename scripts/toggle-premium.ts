/**
 * Toggles the "premium" (staff) checkbox on a Claude Users record — premium users are
 * exempt from billing (unpaid-june.ts skips them; dm-unpaid-june.ts charges them $40
 * instead of $8/mo).
 */
import { search, confirm } from "@inquirer/prompts";
import { getRecords, updateRecords } from "../modules/airtable";

const CLAUDE_USERS_TABLE = process.env.AIRTABLE_CLAUDE_USERS_TABLE ?? "Claude Users";

interface UserChoice {
    id: string;
    email: string;
    premium: boolean;
}

function describeUser(user: UserChoice): string {
    return `${user.email} — ${user.premium ? "premium ✓" : "not premium"}`;
}

async function promptForUser(): Promise<UserChoice> {
    console.log("Fetching Claude Users…");
    const records = await getRecords(CLAUDE_USERS_TABLE, { fields: ["Email", "premium"] });
    const users: UserChoice[] = records
        .map((r) => ({
            id: r.id,
            email: (r.fields["Email"] as string) ?? r.id,
            premium: Boolean(r.fields["premium"]),
        }))
        .sort((a, b) => a.email.localeCompare(b.email));

    return search<UserChoice>({
        message: "Find a Claude User by email:",
        source: (term) => {
            const matches = term ? users.filter((u) => u.email.toLowerCase().includes(term.toLowerCase())) : users;
            return matches.slice(0, 20).map((u) => ({ name: describeUser(u), value: u }));
        },
    });
}

async function togglePremium(): Promise<void> {
    const user = await promptForUser();
    const next = !user.premium;

    const proceed = await confirm({
        message: `${user.email} is currently ${user.premium ? "premium" : "not premium"} — set premium to ${next}?`,
        default: true,
    });
    if (!proceed) {
        console.log("Aborted — no changes made.");
        return;
    }

    await updateRecords(CLAUDE_USERS_TABLE, [{ id: user.id, fields: { premium: next } }]);
    console.log(`Set premium=${next} for ${user.email}.`);
}

await togglePremium();
