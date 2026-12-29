/**
 * Photo and avatar URLs come back from the browser, so before one is shown to
 * other people, or deleted with the service role, check it's the user's own upload.
 *
 * @param bucketUrl The bucket's public URL, e.g. `getPublicUrl("").data.publicUrl`
 * @returns The file's path in the bucket (`<user id>/<file>`), or null if it's
 *          anything other than a file in this user's folder.
 */
export function ownUploadPath(url: string, bucketUrl: string, userId: string): string | null {
  const folder = `${bucketUrl.replace(/\/+$/, "")}/${userId}/`;
  if (!userId || !url.startsWith(folder)) return null;
  const file = url.slice(folder.length);
  return /^[\w-]+\.\w+$/.test(file) ? `${userId}/${file}` : null;
}
