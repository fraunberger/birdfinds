/**
 * Who may see a profile and everything in it. The server applies this to every
 * read; the feed applies it again so posts go away the moment someone signs out.
 */

export type ProfileVisibility = "public" | "accounts" | "private";

/** Whoever is looking. `id` is their own profile's id, once they have one. */
export interface Viewer {
  id: string | null;
  signedIn: boolean;
}

interface VisibilityFields {
  visibility?: string | null;
  is_private?: boolean | null;
}

export function normalizeProfileVisibility(profile?: VisibilityFields | null): ProfileVisibility {
  if (profile?.is_private) return "private";
  if (profile?.visibility === "accounts") return "accounts";
  if (profile?.visibility === "private") return "private";
  return "public";
}

export function canViewProfile(
  profile: ({ id: string } & VisibilityFields) | null | undefined,
  viewer: Viewer,
): boolean {
  if (!profile) return false;
  if (profile.id === viewer.id) return true;
  const visibility = normalizeProfileVisibility(profile);
  return visibility === "public" || (visibility === "accounts" && viewer.signedIn);
}
