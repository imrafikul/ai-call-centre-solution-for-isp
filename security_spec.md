# Security Specification (Firestore Rules)

## Data Invariants
1. **Default Deny**: All paths not explicitly matched are denied read/write.
2. **Verified Identity**: All mutations require `request.auth != null && request.auth.token.email_verified == true`.
3. **Zero Privilege Escalation**: Users cannot assign themselves `role: 'admin'`, extend their own `trialEndsAt` / `licenseExpiresAt`, or enable `allowPersonalApi` without an admin write or an atomic license key redemption.
4. **Atomic License Redemption**: Redeeming a license key requires an atomic batch updating both `/licenses/{licenseKey}` (`active` -> `redeemed`) and `/users/{uid}` (`plan` -> `'licensed'`, `activeLicenseKey == licenseKey`) verified with `getAfter()`.
5. **PII Isolation**: User documents containing `email` are readable only by the document owner or a verified admin; `licenses` list queries are restricted to admins only.

## Dirty Dozen Test Payloads (Expected: PERMISSION_DENIED)
1. Unauthenticated read of `/users/uid1`.
2. Non-owner read of `/users/otherUid` (`email` PII leak).
3. User creating `/users/uid1` with `role: 'admin'` or `allowPersonalApi: true`.
4. User creating `/users/uid1` with `trialEndsAt` > 31 days from `request.time`.
5. User updating `/users/uid1` with `allowPersonalApi: true` when `existing().allowPersonalApi == false`.
6. User updating `/users/uid1` with `plan: 'licensed'` without redeeming an active license key in the same batch.
7. User updating `/users/uid1` with a shadow field `isSuperUser: true`.
8. Non-admin listing `/licenses` collection to scrape unused license keys.
9. Non-admin creating `/licenses/FAKE-KEY-1234`.
10. User redeeming an already `redeemed` or `revoked` license key.
11. User redeeming a license key while setting `redeemedByUid` to someone else's UID.
12. Unverified email (`email_verified == false`) attempting to spoof admin email.
