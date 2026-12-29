import { test } from "node:test";
import assert from "node:assert/strict";

import { clerkOrigin, contentSecurityPolicy, securityHeaders } from "./security-headers";
import { ownUploadPath } from "./social-prototype/uploads";

const key = (host: string, kind = "live") => `pk_${kind}_${Buffer.from(`${host}$`).toString("base64")}`;

const PRODUCTION = {
    NODE_ENV: "production",
    VERCEL: "1",
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: key("clerk.example.com"),
    NEXT_PUBLIC_SUPABASE_URL: "https://project.supabase.co/",
};

const directive = (policy: string, name: string) =>
    policy.split("; ").find((d) => d.startsWith(`${name} `))?.split(" ").slice(1) ?? [];

test("Clerk's host is read from the publishable key", () => {
    assert.equal(clerkOrigin(key("clerk.example.com")), "https://clerk.example.com");
    assert.equal(clerkOrigin(key("some-name-12.clerk.accounts.dev", "test")), "https://some-name-12.clerk.accounts.dev");
});

test("a missing or malformed Clerk key adds nothing to the policy", () => {
    for (const bad of [undefined, "", "YOUR_PUBLISHABLE_KEY", "pk_live_", "pk_live_!!!", key("a.com; script-src *"), key("localhost")]) {
        assert.equal(clerkOrigin(bad), null, String(bad));
    }
});

test("the production policy allows the services the site uses, and no eval", () => {
    const policy = contentSecurityPolicy(PRODUCTION);
    assert.ok(directive(policy, "script-src").includes("https://clerk.example.com"));
    assert.ok(directive(policy, "connect-src").includes("https://clerk.example.com"));
    assert.ok(directive(policy, "connect-src").includes("https://project.supabase.co"));
    assert.ok(!policy.includes("unsafe-eval"));
    assert.ok(!directive(policy, "connect-src").includes("ws:"));
    assert.ok(policy.endsWith("; upgrade-insecure-requests"));
    // Scripts may only come from named hosts, never a whole scheme.
    for (const source of directive(policy, "script-src")) assert.ok(!["*", "https:", "http:", "data:"].includes(source), source);
});

test("the policy still holds together with nothing configured", () => {
    const policy = contentSecurityPolicy({ NODE_ENV: "production" });
    assert.doesNotMatch(policy, /null|undefined|false| {2}/);
    assert.deepEqual(directive(policy, "object-src"), ["'none'"]);
    assert.ok(!policy.includes("upgrade-insecure-requests"));
});

test("development allows what the dev server needs", () => {
    const policy = contentSecurityPolicy({ ...PRODUCTION, NODE_ENV: "development" });
    assert.ok(directive(policy, "script-src").includes("'unsafe-eval'"));
    assert.ok(directive(policy, "connect-src").includes("ws:"));
});

test("every header a site scanner looks for is present", () => {
    const names = securityHeaders(PRODUCTION).map((h) => h.key);
    for (const name of ["Content-Security-Policy", "X-Content-Type-Options", "X-Frame-Options", "Referrer-Policy", "Permissions-Policy"]) {
        assert.ok(names.includes(name), name);
    }
});

test("only a file in the user's own folder counts as their upload", () => {
    const bucket = "https://project.supabase.co/storage/v1/object/public/photos/";
    assert.equal(ownUploadPath(`${bucket}me/photo-1.jpg`, bucket, "me"), "me/photo-1.jpg");
    for (const url of [
        `${bucket}someone-else/photo-1.jpg`,
        `${bucket}me/../someone-else/photo-1.jpg`,
        `${bucket}me/..%2Fsomeone-else%2Fphoto-1.jpg`,
        `${bucket}me/photo-1.jpg?x=1`,
        `${bucket}me/`,
        "https://evil.example/photos/someone-else/photo-1.jpg",
        "https://project.supabase.co.evil.example/storage/v1/object/public/photos/me/photo-1.jpg",
        "javascript:alert(1)",
        "",
    ]) {
        assert.equal(ownUploadPath(url, bucket, "me"), null, url);
    }
    assert.equal(ownUploadPath(`${bucket}/photo-1.jpg`, bucket, ""), null);
});
