import { NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { errorResponse } from "@/lib/api-error";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { getOrCreateLinkedSupabaseUser } from "@/lib/social-prototype/server-auth";
import { rowsByIds, usernamesOf, visibleProfiles } from "@/lib/social-prototype/server-read";

const MAX_NOTIFICATIONS = 80;

interface StatusRow {
  id: string;
  date: string;
  user_id: string;
}

interface CommentRow {
  id: string;
  status_id: string;
  user_id: string;
  content: string;
  created_at: string;
}

export async function GET() {
  try {
    const { userId } = await auth();
    if (!userId) {
      return NextResponse.json({ notifications: [], seenBefore: null });
    }

    const linkedUserId = await getOrCreateLinkedSupabaseUser();
    if (!linkedUserId) {
      return NextResponse.json({ notifications: [], seenBefore: null });
    }

    const supabaseAdmin = getSupabaseAdmin();

    // Fetch the user's seen-before timestamp for cross-device read state.
    const { data: profileRow } = await supabaseAdmin
      .from("user_profiles")
      .select("notifications_seen_before")
      .eq("id", linkedUserId)
      .maybeSingle();
    const seenBefore: string | null = (profileRow as { notifications_seen_before?: string | null } | null)?.notifications_seen_before ?? null;

    // --- Notifications for the user's own posts ---
    const { data: ownStatuses, error: statusError } = await supabaseAdmin
      .from("social_statuses")
      .select("id,date,user_id")
      .eq("user_id", linkedUserId)
      .is("deleted_at", null)
      .order("created_at", { ascending: false })
      .limit(300);

    if (statusError) throw statusError;

    const ownStatusRows = (ownStatuses || []) as StatusRow[];
    const ownStatusIds = ownStatusRows.map((row) => row.id);
    // --- Notifications for posts the user has commented on (but doesn't own) ---
    const { data: myCommentedStatuses } = await supabaseAdmin
      .from("social_comments")
      .select("status_id")
      .eq("user_id", linkedUserId)
      .is("deleted_at", null);

    const commentedStatusIds = Array.from(
      new Set(
        ((myCommentedStatuses || []) as { status_id: string }[])
          .map((r) => r.status_id)
          .filter((id) => !ownStatusIds.includes(id)),
      ),
    );

    // Not ones that have since been hidden, unpublished or made private.
    const commentedStatuses = await rowsByIds<StatusRow>(commentedStatusIds, (batch) =>
      supabaseAdmin
        .from("social_statuses")
        .select("id,date,user_id")
        .in("id", batch)
        .eq("published", true)
        .is("deleted_at", null),
    );
    const authors = await visibleProfiles(
      commentedStatuses.map((row) => row.user_id),
      { id: linkedUserId, signedIn: true },
    );

    // Collect comments from both buckets.
    const statusById = new Map(
      [...ownStatusRows, ...commentedStatuses.filter((row) => authors.has(row.user_id))].map((row) => [row.id, row]),
    );
    const comments = await rowsByIds<CommentRow>([...statusById.keys()], (batch) =>
      supabaseAdmin
        .from("social_comments")
        .select("id,status_id,user_id,content,created_at")
        .in("status_id", batch)
        .neq("user_id", linkedUserId)
        .is("deleted_at", null)
        .order("created_at", { ascending: false })
        .limit(MAX_NOTIFICATIONS),
    );
    const newest = comments
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
      .slice(0, MAX_NOTIFICATIONS);
    const usernames = await usernamesOf(newest.map((row) => row.user_id));

    const notifications = newest.map((row) => ({
      id: row.id,
      statusId: row.status_id,
      fromUserId: row.user_id,
      fromUsername: usernames.get(row.user_id) || "Unknown",
      content: row.content,
      createdAt: row.created_at,
      statusDate: statusById.get(row.status_id)?.date || null,
      // "on_my_post" = comment on a post the user owns
      // "on_commented_post" = comment on a post the user also commented on
      type: statusById.get(row.status_id)?.user_id === linkedUserId ? "on_my_post" : "on_commented_post",
    }));

    return NextResponse.json({ notifications, seenBefore });
  } catch (error) {
    return errorResponse("social/notifications", error);
  }
}

// Mark all current notifications as seen (updates a server-side timestamp so
// the read state syncs across all devices for this account).
export async function POST() {
  try {
    const { userId } = await auth();
    if (!userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const linkedUserId = await getOrCreateLinkedSupabaseUser();
    if (!linkedUserId) {
      return NextResponse.json({ error: "No linked user" }, { status: 401 });
    }

    const supabaseAdmin = getSupabaseAdmin();
    const now = new Date().toISOString();
    const { error } = await supabaseAdmin
      .from("user_profiles")
      .update({ notifications_seen_before: now })
      .eq("id", linkedUserId);

    if (error) throw error;
    return NextResponse.json({ seenBefore: now });
  } catch (error) {
    return errorResponse("social/notifications", error);
  }
}
