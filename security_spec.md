# Firestore Security Specification

## 1. Data Invariants
1. **Owner-Only PII Isolation**: Documents in `/users/{userId}` and `/users/{userId}/loginActivity/{activityId}` contain PII (`email`, `phoneNumber`, `identifier`). Only the authenticated owner (`request.auth.uid == userId`) may read (`get`) or write their own profile and read (`get`/`list`) their own login activity. Cross-user reads and collection-wide `users` listings are unconditionally denied.
2. **Verified Identity Enforcement**: Every profile creation/update and login audit write requires an authenticated user with either a verified email (`request.auth.token.email_verified == true`) or a verified SMS phone number (`request.auth.token.firebase.sign_in_provider == 'phone'`).
3. **No Client-Spoofed Verification Flags or Timestamps**: `emailVerified` and `phoneVerified` fields must exactly match the Firebase Auth token claims, and `createdAt`, `lastLoginAt`, and `signedInAt` must equal `request.time`.
4. **Immutable Ownership & Creation Metadata**: `uid` and `createdAt` on `/users/{userId}` cannot change after creation. `loginActivity` entries are strictly append-only (no client `update` or `delete`).
5. **Strict Schema & Bounds Enforcement**: All document IDs must match `^[a-zA-Z0-9_\-]+$` (`<= 128` chars), all strings have bounded `.size()` checks, and shadow/ghost keys are blocked via `hasAll` + `hasOnly` on create and `affectedKeys().hasOnly(...)` on update.

## 2. Adversarial Test Payloads ("Dirty Dozen")
1. Unauthenticated read on `/users/uid123` -> **PERMISSION_DENIED**
2. Cross-user read on `/users/otherUid` while signed in as `uid123` -> **PERMISSION_DENIED**
3. Collection-wide list query on `/users` -> **PERMISSION_DENIED**
4. Unverified email/password user (`email_verified: false`) creating `/users/uid123` -> **PERMISSION_DENIED**
5. Spoofed `uid` mismatch (`uid: "otherUid"`) inside `/users/uid123` -> **PERMISSION_DENIED**
6. Shadow/ghost field injection (`role: "admin"`, `isAdmin: true`) during profile create -> **PERMISSION_DENIED**
7. Shadow field injection during profile update via `affectedKeys` bypass -> **PERMISSION_DENIED**
8. Forged `emailVerified: true` when auth token has `email_verified: false` -> **PERMISSION_DENIED**
9. Client-backdated `createdAt` or `lastLoginAt` not equal to `request.time` -> **PERMISSION_DENIED**
10. Overlong `displayName` (> 100 chars) or invalid ID path variable (`../bad`) -> **PERMISSION_DENIED**
11. Orphaned `/users/uid123/loginActivity/act1` create without existing/batched parent `/users/uid123` -> **PERMISSION_DENIED**
12. Mutating or deleting an existing `/users/uid123/loginActivity/act1` audit record -> **PERMISSION_DENIED**
