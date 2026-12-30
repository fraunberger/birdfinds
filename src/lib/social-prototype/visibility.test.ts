import assert from "node:assert/strict";
import { test } from "node:test";
import { canViewProfile, normalizeProfileVisibility } from "./visibility";

const signedOut = { id: null, signedIn: false };
const bob = { id: "bob", signedIn: true };
const alice = { id: "alice", signedIn: true };
const aliceWith = (fields: object) => ({ id: "alice", ...fields });

test("a public profile is open to everyone", () => {
  for (const viewer of [signedOut, bob, alice]) {
    assert.equal(canViewProfile(aliceWith({ visibility: "public" }), viewer), true);
  }
});

test("an accounts-only profile needs a sign-in", () => {
  const profile = aliceWith({ visibility: "accounts" });
  assert.equal(canViewProfile(profile, signedOut), false);
  assert.equal(canViewProfile(profile, bob), true);
  // Signed in, but their own profile couldn't be loaded.
  assert.equal(canViewProfile(profile, { id: null, signedIn: true }), true);
});

test("a private profile is only for its owner", () => {
  for (const profile of [aliceWith({ visibility: "private" }), aliceWith({ visibility: "public", is_private: true })]) {
    assert.equal(canViewProfile(profile, signedOut), false);
    assert.equal(canViewProfile(profile, bob), false);
    assert.equal(canViewProfile(profile, alice), true);
  }
});

test("a missing profile is not visible to anyone", () => {
  assert.equal(canViewProfile(null, alice), false);
  assert.equal(canViewProfile(undefined, signedOut), false);
});

test("profiles from before the visibility setting keep their old meaning", () => {
  assert.equal(normalizeProfileVisibility({ visibility: null, is_private: false }), "public");
  assert.equal(normalizeProfileVisibility({ visibility: null, is_private: true }), "private");
  assert.equal(normalizeProfileVisibility({ is_private: null }), "public");
});
