/**
 * Security headers sent with every response (wired up in next.config.ts).
 *
 * The Content-Security-Policy names every outside host the browser may talk to.
 * Adding a third-party script, API or embed means adding its host here, or
 * browsers will block it.
 */

type Env = Record<string, string | undefined>;

const originOf = (url?: string): string | null => {
  try {
    return url ? new URL(url).origin : null;
  } catch {
    return null;
  }
};

/**
 * Where the browser loads Clerk from and sends sign-in requests to. The host is
 * inside the publishable key: `pk_live_` or `pk_test_` + base64("<host>$").
 */
export function clerkOrigin(publishableKey?: string): string | null {
  const encoded = publishableKey?.match(/^pk_(?:live|test)_(.+)$/)?.[1];
  if (!encoded) return null;
  const host = Buffer.from(encoded, "base64").toString("utf8").replace(/\$$/, "");
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(host) ? `https://${host}` : null;
}

export function contentSecurityPolicy(env: Env = process.env): string {
  const dev = env.NODE_ENV === "development";
  const clerk = clerkOrigin(env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY);
  const supabase = originOf(env.NEXT_PUBLIC_SUPABASE_URL);
  // Clerk's bot check on the sign-in form.
  const botCheck = ["https://challenges.cloudflare.com", "https://*.protect.clerk.com"];

  const directives: Record<string, (string | null | false)[]> = {
    "default-src": ["'self'"],
    // Next.js boots its prerendered pages from inline scripts, so 'unsafe-inline'
    // has to stay unless every page is rendered per request with a nonce.
    "script-src": ["'self'", "'unsafe-inline'", dev && "'unsafe-eval'", clerk, ...botCheck],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:", "blob:", "https:"],
    // Clerk's bot check uses ports other than 443, hence the `:*`.
    "connect-src": [
      "'self'",
      dev && "ws:",
      clerk,
      "https://img.clerk.com",
      "https://*.protect.clerk.com:*",
      supabase,
    ],
    "worker-src": ["'self'", "blob:"],
    "frame-src": ["'self'", ...botCheck],
    "frame-ancestors": ["'self'"],
    "form-action": ["'self'"],
    "base-uri": ["'self'"],
    "object-src": ["'none'"],
  };

  const policy = Object.entries(directives).map(
    ([name, sources]) => `${name} ${sources.filter(Boolean).join(" ")}`
  );
  // Only on Vercel, which is always https: Safari applies this to localhost too.
  if (env.VERCEL) policy.push("upgrade-insecure-requests");
  return policy.join("; ");
}

/** Strict-Transport-Security isn't here because Vercel already sends it. */
export function securityHeaders(env: Env = process.env) {
  return [
    { key: "Content-Security-Policy", value: contentSecurityPolicy(env) },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "X-Frame-Options", value: "SAMEORIGIN" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  ];
}
