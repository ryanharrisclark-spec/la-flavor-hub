# Security Specification — La Flavor Hub (Firestore)

## 1. Data Invariants
1. Public channel content (`/channel/main` and `/posts/{postId}`) contains zero PII and is publicly readable for all visitors.
2. Only a verified administrator (`request.auth.token.email_verified == true && request.auth.token.email == 'keshandteo@gmail.com'`, or a UID listed in `/admins/{uid}`) can create, edit, pin, or delete channel metadata and posts.
3. On `/posts/{postId}`, unauthenticated visitors may ONLY update the `reactions` map — changing at most 2 keys (1 removal/switch + 1 addition), strictly within the 11 allowed emojis, with integer counts in `[0, 100000000]` and per-emoji delta strictly `<= 1` when channel reactions are enabled.
4. Immutable fields (`createdAt`) cannot be altered on update. Server timestamps (`request.time`) are enforced on admin writes.
5. All document IDs are validated against `^[a-zA-Z0-9_\-]+$` with length `<= 128`.
6. Every string and array field has strict upper-bound `.size()` limits to prevent payload poisoning.
7. Shadow/unknown keys are rejected on both `create` and `update`.

## 2. Dirty Dozen Adversarial Payloads (Must Return PERMISSION_DENIED)
1. **Unauthenticated post creation**: `POST /posts/p1` with no auth.
2. **Spoofed admin email (unverified)**: `PATCH /channel/main` with `email: 'keshandteo@gmail.com'`, `email_verified: false`.
3. **Non-admin user deleting post**: `DELETE /posts/p1` as signed-in non-admin user.
4. **Shadow field on channel update**: `PATCH /channel/main` adding `isSuperAdmin: true`.
5. **Shadow field on post create**: `POST /posts/p1` adding `editedLabel: 'hidden'`.
6. **ID poisoning**: `POST /posts/` with 300-char ID or invalid characters (`../hack`).
7. **Oversized post caption**: `POST /posts/p1` with 20,000-char `text`.
8. **Invalid reaction emoji injection**: Visitor `PATCH /posts/p1` setting `reactions: { '💩': 1 }`.
9. **Reaction stuffing**: Visitor `PATCH /posts/p1` incrementing `'🔥'` by `+500` in one write.
10. **Visitor modifying views/text**: Visitor `PATCH /posts/p1` touching `text` or `views`.
11. **Mutating immutable `createdAt`**: Admin `PATCH /posts/p1` changing `createdAt`.
12. **Self-assigned admin doc**: Signed-in user `POST /admins/{uid}` with `{ role: 'admin' }`.
