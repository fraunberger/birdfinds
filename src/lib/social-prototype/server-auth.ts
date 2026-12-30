import { auth, clerkClient } from "@clerk/nextjs/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";

interface ClerkLinkRow {
  clerk_user_id: string;
  supabase_user_id: string;
}

const SOCIAL_AUTH_DEBUG = process.env.SOCIAL_AUTH_DEBUG === "1";
const logAuthDebug = (message: string, meta?: Record<string, unknown>) => {
  if (!SOCIAL_AUTH_DEBUG) return;
  console.info("[server-auth]", { message, ...(meta || {}) });
};

const usernameFromEmail = (email?: string | null) => {
  if (!email) return null;
  const local = email.split("@")[0]?.trim();
  return local || null;
};

/** Their Clerk username, and an email address Clerk has verified is theirs. */
async function getClerkUserIdentity(clerkUserId: string) {
  const client = await clerkClient();
  const user = await client.users.getUser(clerkUserId);
  const verified = user.emailAddresses.filter((e) => e.verification?.status === "verified");
  const email = verified.find((e) => e.id === user.primaryEmailAddressId) ?? verified[0];
  return {
    username: user.username || null,
    email: email?.emailAddress ?? null,
  };
}

async function createSupabaseAuthUser(email: string) {
  const supabaseAdmin = getSupabaseAdmin();
  const { data, error } = await supabaseAdmin.auth.admin.createUser({
    email,
    email_confirm: true,
  });
  if (error || !data.user?.id) {
    throw error || new Error("Failed to create Supabase auth user");
  }
  return data.user.id;
}

async function buildUniqueUsername(base: string) {
  const supabaseAdmin = getSupabaseAdmin();
  const cleanBase = (base || "user").trim().toLowerCase().replace(/\s+/g, "_");
  let candidate = cleanBase;
  let suffix = 1;
  while (true) {
    const { data } = await supabaseAdmin
      .from("user_profiles")
      .select("id")
      .eq("username", candidate)
      .limit(1)
      .maybeSingle();
    if (!data) return candidate;
    candidate = `${cleanBase}_${suffix}`;
    suffix += 1;
  }
}

async function ensureProfileForUser(userId: string, username: string) {
  const supabaseAdmin = getSupabaseAdmin();
  const { data: existing } = await supabaseAdmin
    .from("user_profiles")
    .select("id")
    .eq("id", userId)
    .maybeSingle();
  if (existing?.id) return;

  const uniqueUsername = await buildUniqueUsername(username);
  const { error } = await supabaseAdmin
    .from("user_profiles")
    .upsert(
      { id: userId, username: uniqueUsername, categories: [], category_configs: {} },
      { onConflict: "id", ignoreDuplicates: true }
    );
  // If a concurrent request already created the profile, ignore the conflict
  if (error && error.code !== "23505") throw error;
}

async function findSupabaseAuthUserIdByEmail(email: string): Promise<string | null> {
  const supabaseAdmin = getSupabaseAdmin();
  const { data, error } = await supabaseAdmin.rpc(
    "find_auth_user_by_email",
    { target_email: email }
  );
  if (error) {
    console.warn("[server-auth] find_auth_user_by_email RPC failed:", error.message);
    return null;
  }
  return (data as string) || null;
}

async function findOrCreateSupabaseAuthUser(email: string) {
  const existing = await findSupabaseAuthUserIdByEmail(email);
  if (existing) return existing;
  try {
    return await createSupabaseAuthUser(email);
  } catch (error) {
    // Two first requests can arrive together; the slower one uses the user the other made.
    const message = error instanceof Error ? error.message.toLowerCase() : "";
    const madeMeanwhile = message.includes("already been registered")
      ? await findSupabaseAuthUserIdByEmail(email)
      : null;
    if (!madeMeanwhile) throw error;
    return madeMeanwhile;
  }
}

async function isLinkedToSomeoneElse(supabaseUserId: string, clerkUserId: string) {
  const { data, error } = await getSupabaseAdmin()
    .from("clerk_user_links")
    .select("clerk_user_id")
    .eq("supabase_user_id", supabaseUserId)
    .maybeSingle<Pick<ClerkLinkRow, "clerk_user_id">>();
  if (error) throw error;
  return Boolean(data && data.clerk_user_id !== clerkUserId);
}

const isSupabaseLinkUniqueConflict = (error: unknown) => {
  if (!error || typeof error !== "object") return false;
  const code = "code" in error ? String((error as { code?: unknown }).code || "") : "";
  const message = "message" in error ? String((error as { message?: unknown }).message || "") : "";
  return (
    code === "23505"
    && (message.includes("clerk_user_links_supabase_user_id_key") || message.includes("duplicate key value"))
  );
};

export async function getOrCreateLinkedSupabaseUser() {
  const startedAt = Date.now();
  const supabaseAdmin = getSupabaseAdmin();
  const { userId: clerkUserId } = await auth();
  if (!clerkUserId) return null;

  const { data: existingLink, error: lookupError } = await supabaseAdmin
    .from("clerk_user_links")
    .select("clerk_user_id, supabase_user_id")
    .eq("clerk_user_id", clerkUserId)
    .maybeSingle<ClerkLinkRow>();
  // A failed lookup isn't a new user: carrying on would start them an empty profile.
  if (lookupError) throw lookupError;

  if (existingLink?.supabase_user_id) {
    logAuthDebug("existing link found", {
      clerkUserId,
      supabaseUserId: existingLink.supabase_user_id,
      durationMs: Date.now() - startedAt,
    });
    return existingLink.supabase_user_id;
  }

  const { username: clerkUsername, email } = await getClerkUserIdentity(clerkUserId);
  logAuthDebug("no existing link; resolving identity", {
    clerkUserId,
    clerkUsername: clerkUsername || null,
    hasVerifiedEmail: Boolean(email),
  });

  // Someone with a profile from before Clerk gets it back by signing in with the same
  // email. Never match on usernames: anyone can sign up with any name that's free in Clerk.
  let supabaseUserId = email ? await findOrCreateSupabaseAuthUser(email) : null;
  if (!supabaseUserId || (await isLinkedToSomeoneElse(supabaseUserId, clerkUserId))) {
    // No verified email, or another account got there first: start them a new profile.
    supabaseUserId = await findOrCreateSupabaseAuthUser(`clerk_${clerkUserId}@users.birdfinds.local`);
  }
  logAuthDebug("resolved supabase auth user", { clerkUserId, supabaseUserId });

  const resolvedUsername = clerkUsername || usernameFromEmail(email) || `user-${clerkUserId.slice(0, 8)}`;
  await ensureProfileForUser(supabaseUserId, resolvedUsername);

  const { error: linkError } = await supabaseAdmin
    .from("clerk_user_links")
    .upsert(
      { clerk_user_id: clerkUserId, supabase_user_id: supabaseUserId },
      // Never repoint an existing link; it may be one the owner made by hand.
      { onConflict: "clerk_user_id", ignoreDuplicates: true }
    );
  if (linkError) {
    if (!isSupabaseLinkUniqueConflict(linkError)) throw linkError;

    // supabase_user_id unique constraint violated: another Clerk user already
    // claims this Supabase user. Check if it is actually our own link.
    const { data: existingBySupabase } = await supabaseAdmin
      .from("clerk_user_links")
      .select("clerk_user_id")
      .eq("supabase_user_id", supabaseUserId)
      .maybeSingle();

    if (existingBySupabase?.clerk_user_id === clerkUserId) {
      // Already correctly linked, nothing to do.
      logAuthDebug("link already present on supabase unique key check", {
        clerkUserId,
        supabaseUserId,
        durationMs: Date.now() - startedAt,
      });
      return supabaseUserId;
    }

    console.error(
      `[server-auth] clerk_user_links conflict: Clerk user ${clerkUserId} ` +
      `tried to claim Supabase user ${supabaseUserId}, but it belongs to ` +
      `Clerk user ${existingBySupabase?.clerk_user_id}`
    );
    throw new Error("User linking conflict: Supabase user already linked to another account");
  }

  logAuthDebug("created clerk->supabase link", {
    clerkUserId,
    supabaseUserId,
    durationMs: Date.now() - startedAt,
  });
  return supabaseUserId;
}
