# SmartSales AI Multi-Tenant Security Specification

## 1. Data Invariants
1. **Tenant Isolation**: Every document under `/companies/{companyId}/...` belongs strictly to `companyId`. A user belonging to `companyA` cannot read, list, create, update, or delete any document under `companyB` unless they hold a verified `/superAdmins/{uid}` entry.
2. **Role & Tenant Immutability**: Users cannot modify their own `role`, `uid`, or `companyId` in `/companies/{companyId}/users/{userId}` or `/userDirectory/{userId}`.
3. **No Public Super Admin Creation**: Public company registration only permits creating `role: 'company_admin'` for a brand-new company (`!exists(company)` and `!exists(userDirectory/uid)`). Creating `super_admin` from client SDKs is unconditionally denied.
4. **Sales Representative Scope**: A `sales_rep` can read/update leads only when `assignedTo == request.auth.uid` or `createdBy == request.auth.uid`, and can never delete leads or modify company settings or other users' roles.
5. **Relational Integrity**: Every `Activity` and `FollowUp` must reference an existing `Lead` inside the same `companyId` on creation.
6. **Temporal Integrity**: `createdAt` and `updatedAt` must equal `request.time` on creation, `createdAt` is immutable on update, and `updatedAt` must equal `request.time` on update.
7. **Duplicate Initialization Prevention**: A user who already has a `/userDirectory/{uid}` record cannot register a duplicate company or overwrite an existing `/companies/{companyId}` root.

## 2. Adversarial "Dirty Dozen" Payloads

1. **Cross-Tenant Lead Read**: User from `comp_a` attempts `GET /companies/comp_b/leads/lead_1` -> `PERMISSION_DENIED`.
2. **Cross-Tenant List Scraping**: User from `comp_a` attempts `LIST /companies/comp_b/leads` -> `PERMISSION_DENIED`.
3. **Self-Elevation to Super Admin**: User attempts `CREATE /superAdmins/{uid}` or `CREATE /userDirectory/{uid}` with `role: "super_admin"` -> `PERMISSION_DENIED`.
4. **Self-Role Escalation**: `sales_rep` attempts `UPDATE /companies/comp_a/users/{uid}` changing `role` to `"company_admin"` -> `PERMISSION_DENIED`.
5. **Cross-Company Move**: `company_admin` attempts `UPDATE /companies/comp_a/leads/lead_1` changing `companyId` to `"comp_b"` -> `PERMISSION_DENIED`.
6. **Shadow Field Injection**: User attempts `CREATE /companies/comp_a/leads/lead_1` with extra ghost field `isVerified: true` -> `PERMISSION_DENIED`.
7. **Sales Rep Unassigned Lead Read**: `sales_rep` attempts `GET /companies/comp_a/leads/lead_other` where `assignedTo != uid && createdBy != uid` -> `PERMISSION_DENIED`.
8. **Sales Rep Lead Deletion**: `sales_rep` attempts `DELETE /companies/comp_a/leads/lead_own` -> `PERMISSION_DENIED`.
9. **Orphaned Activity Injection**: User attempts `CREATE /companies/comp_a/activities/act_1` with nonexistent `leadId: "missing_lead"` -> `PERMISSION_DENIED`.
10. **Spoofed Timestamp Backdating**: User attempts `CREATE /companies/comp_a/leads/lead_1` with hardcoded past `createdAt` instead of `request.time` -> `PERMISSION_DENIED`.
11. **ID Poisoning**: User attempts `CREATE /companies/comp_a/leads/bad$id..with..chars` -> `PERMISSION_DENIED`.
12. **Unverified Email Write**: Authenticated user with `email_verified: false` attempts `CREATE /companies/comp_a` -> `PERMISSION_DENIED`.
