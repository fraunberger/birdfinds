import type {
  Category,
  ConsumableItem,
  HabitLogRow,
  HabitRow,
  SavedItem,
  Status,
  UserProfile,
} from "@/lib/social-prototype/store";

/** What each view of /api/social/read returns. */
export interface SocialViews {
  /** Recent posts, plus the viewer's own journal, full item history and saved items. */
  feed: {
    viewerId: string | null;
    statuses: Status[];
    profiles: UserProfile[];
    history: ConsumableItem[];
    savedItems: SavedItem[];
    mutedUsers: string[];
  };
  /** One profile, by id or username. Just its name and visibility if the viewer can't see it. */
  profile: { profile: UserProfile | null };
  /** `user`'s habits, or the viewer's own. */
  habits: { habits: HabitRow[]; logs: HabitLogRow[] };
  saved: { savedItems: SavedItem[] };
  follows: { following: string[] };
  suggestions: { profiles: UserProfile[] };
  search: {
    users: { id: string; username: string }[];
    items: { category: Category; title: string; subtitle: string | null }[];
  };
}

/**
 * The server knows who's asking by Clerk's session cookie, which lasts a minute. Clerk keeps
 * it fresh, except in a tab that has just woken up or been restored; asking for the token
 * renews it. Don't wait long: signed-out content is better than none.
 */
async function renewSessionCookie() {
  const { Clerk } = window as { Clerk?: { session?: { getToken(): Promise<string | null> } | null } };
  const token = Clerk?.session?.getToken().catch(() => null);
  if (token) await Promise.race([token, new Promise((resolve) => setTimeout(resolve, 2_000))]);
}

/** Reads through the site's own server, which only returns what this visitor may see. */
export async function socialRead<V extends keyof SocialViews>(
  view: V,
  params: Record<string, string> = {},
): Promise<SocialViews[V]> {
  await renewSessionCookie();
  const response = await fetch(`/api/social/read?${new URLSearchParams({ view, ...params })}`, {
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`Read failed (${view}): ${response.status}`);
  return response.json() as Promise<SocialViews[V]>;
}
