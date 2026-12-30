import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { errorResponse } from "@/lib/api-error";
import { getClientIp, rateLimit } from "@/lib/rate-limit";
import {
  getViewer,
  PROFILE_COLUMNS,
  rows,
  rowsByIds,
  usernamesOf,
  visibleProfiles,
  type ProfileRow,
} from "@/lib/social-prototype/server-read";
import { canViewProfile, normalizeProfileVisibility, type Viewer } from "@/lib/social-prototype/visibility";
import type { SocialViews } from "@/lib/social-prototype/social-read";
import type { ConsumableItem, HabitLogRow, HabitRow, SavedItem, Status, UserProfile } from "@/lib/social-prototype/store";

/**
 * Everything the social site reads.
 *
 * GET ?view=feed | profile&user= | habits&user= | saved&user= | follows | suggestions | search&q=
 *
 * This runs with the service role, so nothing below it checks who is asking. A new
 * view must only return rows that belong to the viewer or to `visibleProfiles`, and
 * never someone else's unpublished or hidden posts.
 */

const FEED_SIZE = 30;
const JOURNAL_SIZE = 60;
const SEARCH_USERS = 20;
const SEARCH_ITEMS = 50; // matching on title, and again on subtitle
const RATE_LIMIT = 240; // per minute and address: an office can share one, and a page makes about six reads

const STATUS_COLUMNS = "id,content,date,user_id,published,created_at,bundled_dates,baby_bird_url,photo_url";
const ITEM_COLUMNS = "id,status_id,category,title,subtitle,rating,notes,image,created_at,consumed_dates";
const COMMENT_COLUMNS = "id,status_id,user_id,content,created_at";
const SAVED_COLUMNS = "id,user_id,item_id,category,title,subtitle,image,notes,rating,source_user_id,created_at";

interface StatusRow {
  id: string;
  content: string;
  date: string;
  user_id: string;
  published: boolean | null;
  created_at: string;
  bundled_dates: string[] | null;
  baby_bird_url: string | null;
  photo_url: string | null;
}

interface ItemRow {
  id: string;
  status_id: string;
  category: string;
  title: string;
  subtitle: string | null;
  rating: number | null;
  notes: string | null;
  image: string | null;
  created_at: string;
  consumed_dates: string[] | null;
}

interface CommentRow {
  id: string;
  status_id: string;
  user_id: string;
  content: string;
  created_at: string;
}

interface SavedRow extends Omit<ItemRow, "status_id" | "consumed_dates"> {
  user_id: string;
  item_id: string;
  source_user_id: string;
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** For ilike: matches what someone typed, not a pattern. `*` can't be escaped, so it's any one character. */
const literal = (text: string) => text.replace(/[\\%_]/g, "\\$&").replace(/\*/g, "_");

const ms = (timestamp: string) => new Date(timestamp).getTime();

function groupBy<T>(list: T[], key: (entry: T) => string) {
  const groups = new Map<string, T[]>();
  for (const entry of list) {
    const group = groups.get(key(entry));
    if (group) group.push(entry);
    else groups.set(key(entry), [entry]);
  }
  return groups;
}

const toProfile = (row: ProfileRow): UserProfile => {
  const visibility = normalizeProfileVisibility(row);
  return {
    id: row.id,
    username: row.username,
    avatarUrl: row.avatar_url || undefined,
    categories: row.categories || [],
    visibility,
    isPrivate: visibility === "private",
    createdAt: row.created_at,
  };
};

const toItem = (row: ItemRow, statusDate?: string): ConsumableItem => ({
  id: row.id,
  category: row.category,
  title: row.title,
  subtitle: row.subtitle || undefined,
  rating: row.rating ?? undefined,
  notes: row.notes || undefined,
  image: row.image || undefined,
  createdAt: ms(row.created_at),
  statusDate,
  consumedDates: row.consumed_dates?.map(ms),
});

const toStatus = (
  row: StatusRow,
  items: ItemRow[] = [],
  comments: CommentRow[] = [],
  usernames: Map<string, string>,
): Status => {
  // Stored as "url" or "url\nlabel"
  const [babyBirdUrl, babyBirdLinkLabel] = (row.baby_bird_url || "").split("\n");
  return {
    id: row.id,
    content: row.content,
    date: row.date,
    userId: row.user_id,
    published: row.published ?? false,
    createdAt: ms(row.created_at),
    bundledDates: Array.isArray(row.bundled_dates) ? row.bundled_dates : undefined,
    babyBirdUrl: babyBirdUrl || undefined,
    babyBirdLinkLabel,
    photoUrl: row.photo_url || undefined,
    items: items.map((item) => toItem(item, row.date)),
    comments: comments
      .map((comment) => ({
        id: comment.id,
        statusId: comment.status_id,
        userId: comment.user_id,
        username: usernames.get(comment.user_id) || "Unknown",
        content: comment.content,
        createdAt: ms(comment.created_at),
      }))
      .sort((a, b) => a.createdAt - b.createdAt),
  };
};

/** Comments and saved items are extras: if they can't be read, the posts still show. */
const orNone = <T,>(what: string, read: Promise<T[]>): Promise<T[]> =>
  read.catch((error) => {
    console.error(`[social/read] couldn't read ${what}:`, error);
    return [];
  });

async function savedItemsOf(userId: string, viewer: Viewer): Promise<SavedItem[]> {
  const saved = await rows<SavedRow>(
    getSupabaseAdmin()
      .from("saved_items")
      .select(SAVED_COLUMNS)
      .eq("user_id", userId)
      .order("created_at", { ascending: false }),
  );
  // The notes and rating were copied from someone else's post. If that person
  // has gone private since, only the item itself is still the saver's to show.
  const sources = await visibleProfiles(saved.map((row) => row.source_user_id), viewer);
  return saved.map((row) => ({
    id: row.id,
    userId: row.user_id,
    itemId: row.item_id,
    category: row.category,
    title: row.title,
    subtitle: row.subtitle || undefined,
    image: row.image || undefined,
    notes: (sources.has(row.source_user_id) && row.notes) || undefined,
    rating: (sources.has(row.source_user_id) ? row.rating : null) ?? undefined,
    sourceUserId: row.source_user_id,
    createdAt: ms(row.created_at),
  }));
}

async function feed(viewer: Viewer): Promise<SocialViews["feed"]> {
  const db = getSupabaseAdmin();
  const { id: viewerId } = viewer;
  const newestStatuses = (columns: string) =>
    db.from("social_statuses").select(columns).is("deleted_at", null).order("created_at", { ascending: false });

  const [recent, journal, own, savedItems, [viewerRow]] = await Promise.all([
    rows<StatusRow>(newestStatuses(STATUS_COLUMNS).eq("published", true).limit(FEED_SIZE)),
    viewerId ? rows<StatusRow>(newestStatuses(STATUS_COLUMNS).eq("user_id", viewerId).limit(JOURNAL_SIZE)) : [],
    viewerId ? rows<{ id: string }>(newestStatuses("id").eq("user_id", viewerId)) : [],
    viewerId ? orNone("saved items", savedItemsOf(viewerId, viewer)) : [],
    viewerId
      ? rows<{ muted_users: string[] | null }>(db.from("user_profiles").select("muted_users").eq("id", viewerId))
      : [],
  ]);

  const mutedUsers = viewerRow?.muted_users || [];
  const authors = await visibleProfiles([...recent, ...journal].map((row) => row.user_id), viewer);
  const statuses = [
    ...journal,
    ...recent.filter(
      ({ user_id }) => user_id !== viewerId && authors.has(user_id) && !mutedUsers.includes(user_id),
    ),
  ];
  const statusIds = statuses.map((row) => row.id);
  const ownIds = own.map((row) => row.id);

  const [items, comments] = await Promise.all([
    rowsByIds<ItemRow>([...statusIds, ...ownIds], (batch) =>
      db.from("social_items").select(ITEM_COLUMNS).in("status_id", batch),
    ),
    orNone(
      "comments",
      rowsByIds<CommentRow>(statusIds, (batch) =>
        db.from("social_comments").select(COMMENT_COLUMNS).is("deleted_at", null).in("status_id", batch),
      ),
    ),
  ]);
  const usernames = await usernamesOf(comments.map((row) => row.user_id));

  const itemsByStatus = groupBy(items, (row) => row.status_id);
  const commentsByStatus = groupBy(comments, (row) => row.status_id);
  return {
    viewerId,
    statuses: statuses
      .map((row) => toStatus(row, itemsByStatus.get(row.id), commentsByStatus.get(row.id), usernames))
      .sort((a, b) => b.createdAt - a.createdAt),
    profiles: [...authors.values()].map(toProfile),
    history: ownIds.flatMap((id) => itemsByStatus.get(id) || []).map((row) => toItem(row)),
    savedItems,
    mutedUsers,
  };
}

async function findProfile(user: string): Promise<ProfileRow | undefined> {
  const query = getSupabaseAdmin().from("user_profiles").select(PROFILE_COLUMNS);
  if (UUID.test(user)) return (await rows<ProfileRow>(query.eq("id", user)))[0];
  const matches = (await rows<ProfileRow>(query.ilike("username", literal(user)))).filter(
    (row) => row.username.toLowerCase() === user.toLowerCase(),
  );
  return matches.find((row) => row.username === user) ?? matches[0];
}

async function profile(viewer: Viewer, params: URLSearchParams): Promise<SocialViews["profile"]> {
  const user = params.get("user");
  const row = user ? await findProfile(user) : undefined;
  if (!row) return { profile: null };
  if (canViewProfile(row, viewer)) return { profile: toProfile(row) };
  const visibility = normalizeProfileVisibility(row);
  return {
    profile: {
      id: row.id,
      username: row.username,
      categories: [],
      visibility,
      isPrivate: visibility === "private",
    },
  };
}

/** The user a view is about (`?user=`, or else the viewer), or null if the viewer can't see them. */
async function visibleUser(viewer: Viewer, params: URLSearchParams): Promise<string | null> {
  const user = params.get("user") || viewer.id;
  if (!user || !UUID.test(user)) return null;
  return (await visibleProfiles([user], viewer)).has(user) ? user : null;
}

async function habits(viewer: Viewer, params: URLSearchParams): Promise<SocialViews["habits"]> {
  const userId = await visibleUser(viewer, params);
  if (!userId) return { habits: [], logs: [] };
  const db = getSupabaseAdmin();
  const [userHabits, logs] = await Promise.all([
    rows<HabitRow>(
      db.from("user_habits").select("id,user_id,name,icon,sort_order").eq("user_id", userId).order("sort_order"),
    ),
    rows<HabitLogRow>(db.from("habit_logs").select("habit_id,date,completed,notes").eq("user_id", userId)),
  ]);
  return { habits: userHabits, logs };
}

async function saved(viewer: Viewer, params: URLSearchParams): Promise<SocialViews["saved"]> {
  const userId = await visibleUser(viewer, params);
  return { savedItems: userId ? await savedItemsOf(userId, viewer) : [] };
}

async function follows(viewer: Viewer): Promise<SocialViews["follows"]> {
  if (!viewer.id) return { following: [] };
  const followed = await rows<{ following_id: string }>(
    getSupabaseAdmin().from("follows").select("following_id").eq("follower_id", viewer.id),
  );
  return { following: followed.map((row) => row.following_id) };
}

async function suggestions(viewer: Viewer): Promise<SocialViews["suggestions"]> {
  const [candidates, { following }] = await Promise.all([
    rows<ProfileRow>(getSupabaseAdmin().from("user_profiles").select(PROFILE_COLUMNS).limit(12)),
    follows(viewer),
  ]);
  return {
    profiles: candidates
      .filter((row) => row.id !== viewer.id && !following.includes(row.id) && canViewProfile(row, viewer))
      .slice(0, 4)
      .map(toProfile),
  };
}

async function search(viewer: Viewer, params: URLSearchParams): Promise<SocialViews["search"]> {
  const query = (params.get("q") || "").trim().slice(0, 100);
  if (query.length < 2) return { users: [], items: [] };
  const db = getSupabaseAdmin();
  const pattern = `%${literal(query)}%`;
  const itemsWhere = (column: "title" | "subtitle") =>
    rows<Pick<ItemRow, "id" | "status_id" | "category" | "title" | "subtitle">>(
      db.from("social_items").select("id,status_id,category,title,subtitle").ilike(column, pattern).limit(SEARCH_ITEMS),
    );
  const [users, byTitle, bySubtitle] = await Promise.all([
    rows<{ id: string; username: string }>(
      db.from("user_profiles").select("id,username").ilike("username", pattern).limit(SEARCH_USERS),
    ),
    itemsWhere("title"),
    itemsWhere("subtitle"),
  ]);

  const items = [...new Map([...byTitle, ...bySubtitle].map((row) => [row.id, row])).values()];
  const statuses = await rowsByIds<{ id: string; user_id: string }>(items.map((row) => row.status_id), (batch) =>
    db.from("social_statuses").select("id,user_id").in("id", batch).eq("published", true).is("deleted_at", null),
  );
  const authors = await visibleProfiles(statuses.map((row) => row.user_id), viewer);
  const visibleStatuses = new Set(statuses.filter((row) => authors.has(row.user_id)).map((row) => row.id));
  return {
    users,
    items: items
      .filter((row) => visibleStatuses.has(row.status_id))
      .map(({ category, title, subtitle }) => ({ category, title, subtitle })),
  };
}

const VIEWS: {
  [V in keyof SocialViews]: (viewer: Viewer, params: URLSearchParams) => Promise<SocialViews[V]>;
} = { feed, profile, habits, saved, follows, suggestions, search };

export async function GET(req: NextRequest) {
  const limit = rateLimit(`read:${getClientIp(req)}`, RATE_LIMIT, 60_000);
  if (!limit.success) {
    return NextResponse.json(
      { error: "Too many requests, please slow down" },
      { status: 429, headers: { "Retry-After": String(Math.ceil(limit.resetMs / 1000)) } },
    );
  }

  const params = new URL(req.url).searchParams;
  const view = params.get("view") || "";
  if (!Object.hasOwn(VIEWS, view)) {
    return NextResponse.json({ error: "Unknown view" }, { status: 400 });
  }
  try {
    const result = await VIEWS[view as keyof SocialViews](await getViewer(), params);
    return NextResponse.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return errorResponse(`social/read ${view}`, error);
  }
}
