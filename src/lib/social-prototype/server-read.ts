import { auth } from "@clerk/nextjs/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { getOrCreateLinkedSupabaseUser } from "@/lib/social-prototype/server-auth";
import { canViewProfile, type Viewer } from "@/lib/social-prototype/visibility";

type Query = PromiseLike<{ data: unknown; error: unknown }>;

export interface ProfileRow {
  id: string;
  username: string;
  avatar_url: string | null;
  categories: string[] | null;
  visibility: string | null;
  is_private: boolean | null;
  created_at: string;
}

/** What other people may be shown. Not `muted_users`: who you've muted is yours alone. */
export const PROFILE_COLUMNS = "id,username,avatar_url,categories,visibility,is_private,created_at";

const ID_BATCH = 100;

export async function rows<T>(query: Query): Promise<T[]> {
  const { data, error } = await query;
  if (error) throw error;
  return (data || []) as T[];
}

/** Rows for a list of ids, asked for in batches: ids go in the URL, which can't be much over 8 KB. */
export async function rowsByIds<T>(ids: string[], query: (batch: string[]) => Query): Promise<T[]> {
  const unique = [...new Set(ids)];
  const batches: Promise<T[]>[] = [];
  for (let i = 0; i < unique.length; i += ID_BATCH) {
    batches.push(rows<T>(query(unique.slice(i, i + ID_BATCH))));
  }
  return (await Promise.all(batches)).flat();
}

export async function getViewer(): Promise<Viewer> {
  const { userId } = await auth();
  if (!userId) return { id: null, signedIn: false };
  try {
    return { id: await getOrCreateLinkedSupabaseUser(), signedIn: true };
  } catch (error) {
    // Their own pile can't load, but they can still see everyone else's.
    console.error("[server-read] linking user failed:", error);
    return { id: null, signedIn: true };
  }
}

/** The profiles among `ids` that this viewer may see, by id. */
export async function visibleProfiles(ids: string[], viewer: Viewer): Promise<Map<string, ProfileRow>> {
  const profiles = await rowsByIds<ProfileRow>(ids, (batch) =>
    getSupabaseAdmin().from("user_profiles").select(PROFILE_COLUMNS).in("id", batch),
  );
  return new Map(profiles.filter((row) => canViewProfile(row, viewer)).map((row) => [row.id, row]));
}

export async function usernamesOf(ids: string[]): Promise<Map<string, string>> {
  const profiles = await rowsByIds<{ id: string; username: string }>(ids, (batch) =>
    getSupabaseAdmin().from("user_profiles").select("id,username").in("id", batch),
  );
  return new Map(profiles.map((row) => [row.id, row.username]));
}
