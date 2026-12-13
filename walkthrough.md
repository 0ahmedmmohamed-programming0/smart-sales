# Smart Sales Security & Architecture Walkthrough

## Phase 8.1 — Security Hardening Summary

1. **Server-Authoritative Agent Governance & Permission Enforcement**
   - Moved L3/L4 autonomous policy evaluation, Emergency Stop state, approval registration/authorization/revocation, and security audit logging to the trusted backend router (`src/server/agentGovernance.ts`) mounted at `/api/agents/*` in `server.ts`.
   - Browser `localStorage` is restricted to a non-authoritative L1/L2 cache (`client_clamped_safe_mode`); when the backend governance service is unreachable or durable schema approval is pending, autonomous writes fail closed.

2. **Firebase Token, Workspace Membership & Lead Ownership Verification**
   - `verifyFirebaseBearerToken` enforces `RS256` signature verification against Google public keys, matching `aud`/`iss`/`sub`, valid `exp`/`iat`, and `email_verified === true`.
   - `resolveCallerMembershipFromFirestore` and `verifyLeadAccessFromFirestore` verify company membership, role permissions, target assignee membership, and sales representative lead ownership before authorizing writes or Gemini synthesis.

3. **Human Approval Integrity, Expiration, Replay & Revocation Controls**
   - Bound every approval to a canonical SHA-256 `payloadHash`, 24-hour `expiresAt` timestamp, server registration record, atomic single-use CAS transition, and single-use HMAC execution grant.

4. **Emergency Stop Race Protection & Storage Hardening**
   - Added pre-write Emergency Stop rechecks immediately before CRM write handlers, concurrency locks, `committedWritesCount` tracking, and schema v2 browser storage hardening.

5. **Gemini Proxy Hardening & Prompt-Injection Defense**
   - Per-user rate limiting, strict request schema validation, 12-second timeout, PII minimization (email/phone omitted from synthesis prompts), sanitized 502 error messages, and `promptGuard.ts` sanitization across untrusted fields.

---

## Phase 8.2 — Firebase Schema Compatibility Report (**PROPOSED — NOT YET APPLIED**)

> **Preservation Guarantee:** Zero changes were made to `/firestore.rules`, `/firebase-blueprint.json`, `/firebase-applet-config.json`, or any live Firestore documents/collections. `ENABLE_FIRESTORE_AGENT_GOVERNANCE` remains disabled (`false`) by default, and autonomous L3/L4 writes remain fail-closed (`412 SCHEMA_APPROVAL_REQUIRED`) until explicit approval is granted.

### 1. Firebase Project Configuration Notice
- Active workspace file `/firebase-applet-config.json` currently targets **`ultra-calculus-01w5c`** (`authDomain: "ultra-calculus-01w5c.firebaseapp.com"`, `(default)` Firestore database).
- The Phase 8.2 specification referenced **`smart-6caa7`**.
- **Action Required:** Confirm whether Phase 8.2 collections and rules should be deployed to **`ultra-calculus-01w5c`** (matching `firebase-applet-config.json`) or if configuration will be pointed to **`smart-6caa7`**.

### 2. Compatibility Audit of Existing Firestore Collections (`firebase-blueprint.json` & `firestore.rules`)

| Existing Path | Current `firestore.rules` Constraint | Why Incompatible with Agent Governance |
| --- | --- | --- |
| `/superAdmins/{userId}` | Read-only platform registry; writes denied (`false`) | Global admin lookup only |
| `/userDirectory/{userId}` | Strict `hasOnly(['uid','companyId','role','email','createdAt'])`, `update: false` | UID-to-company mapping only |
| `/companies/{companyId}` | Strict `hasOnly(['id','name','domain','ownerId','createdAt','updatedAt'])` | Tenant root metadata only |
| `/companies/{companyId}/users/{userId}` | Strict member profile `hasOnly(...)` schema | Team member profiles & quotas |
| `/companies/{companyId}/leads/{leadId}` | Strict CRM lead `hasOnly(...)` schema | Core CRM lead entity |
| `/companies/{companyId}/activities/{activityId}` | Immutable CRM activity log (`type in ['call','meeting','note','status_change','follow_up']`), requires existing lead | Lead timeline events only |
| `/companies/{companyId}/followUps/{followUpId}` | Strict scheduled follow-up `hasOnly(...)` schema tied to `leadId` | Sales rep tasks only |
| `/companies/{companyId}/settings/{settingId}` | Strict `settingId == 'general'` on create + strict workspace settings `hasOnly(...)` keys | Workspace currency/assignment preferences only |
| `/companies/{companyId}/invites/{inviteId}` | Strict `inviteId == emailKey(email)` + strict invite `hasOnly(...)` keys | Onboarding invitations only |
| `match /{document=**}` | Global safety net `allow read, write: if false;` | All new subcollections are **denied by default** until explicitly added to `firestore.rules` |

**Conclusion:** Zero existing CRM collections or documents can store Phase 8.2 agent governance, policies, approvals, audit trails, or task histories without violating preservation constraints. Dedicated multi-tenant subcollections under `/companies/{companyId}/...` are required.

### 3. Proposed Multi-Tenant Firestore Subcollections

All paths live cleanly inside `/companies/{companyId}/` alongside existing CRM subcollections:

1. **Mandatory (`MUST HAVE`):** `/companies/{companyId}/agentGovernance/{docId}` (Document ID: `emergencyStop`)
   - Purpose: Authoritative Emergency Stop state across backend restarts.
   - Fields: `id` (`"emergencyStop"`), `companyId`, `emergencyStop` (bool), `reason` (string), `updatedByUid`, `updatedByName`, `updatedAt` (ISO timestamp), `stateVersion` (int).
2. **Mandatory (`MUST HAVE`):** `/companies/{companyId}/agentPolicies/{agentId}` (Document ID: one of 7 allowed agent IDs)
   - Purpose: Server-authoritative agent status, autonomy level (`1..4`), enabled tools, `autoExecuteInternalTools`, `allowPreAuthorizedAssignment`, `policyVersion` (int), `updatedByUid`, `updatedByName`, `updatedAt`.
3. **Mandatory (`MUST HAVE`):** `/companies/{companyId}/agentApprovals/{approvalId}`
   - Purpose: Single-use approval state machine (`pending -> consumed | rejected | revoked | expired`) with Firestore REST `updateTime` / `currentDocument.exists` optimistic concurrency CAS preventing concurrent double execution.
   - Fields: `id`, `companyId`, `taskId`, `agentId`, `agentName`, `actionKind`, `leadId`, `targetAssigneeUid`, `payloadJson`, `payloadHash` (64-char hex), `status`, `requestedByUid`, `requestedByName`, `createdAtMs`, `expiresAtMs`, `executionAttempts`, `committedWriteId`, `reviewedByUid`, `reviewedByName`, `reviewedAt`, `revokedByUid`, `revokedAt`, `executionResult`, `error`, `updatedAt`.
4. **Mandatory (`MUST HAVE`):** `/companies/{companyId}/agentSecurityAudit/{auditId}`
   - Purpose: Append-only immutable governance & security audit trail (`task_started`, `task_completed`, `task_failed`, `task_cancelled`, `task_interrupted`, `action_auto_executed`, `approval_*`, `config_updated`, `emergency_stop_*`, `permission_denied`, `cross_tenant_denied`, `security_blocked`, `persistence_failed`) with `correlationId`.
5. **Recommended (`SHOULD HAVE`):** `/companies/{companyId}/agentTasks/{taskId}`
   - Purpose: Cross-session durable task history, interrupted-task restart recovery, and paginated filtering.
   - Fields: `id`, `companyId`, `workflowType`, `assignedAgentId`, `objective`, `targetLeadId`, `targetLeadName`, `priority`, `status` (`pending | running | waiting_for_approval | completed | failed | cancelled | interrupted`), `engineModeRequested`, `engineModeExecuted`, `autonomyLevelApplied`, `idempotencyKey`, `createdByUid`, `createdByName`, `createdByRole`, `createdAt`, `startedAt`, `completedAt`, `durationMs`, `progressPercent`, `retryCount`, `maxDepthReached`, `handoffs`, `toolCalls`, `findings`, `resultSummary`, `aiSynthesis`, `aiSynthesisError`, `limitations`, `promptInjectionDetected`, `promptInjectionDetails`, `approvalIds`, `autoExecutedSummaries`, `committedWritesCount`, `interruptedReason`, `requiresRecoveryReview`, `updatedAt`, `failureReason`.
6. **Optional Governance History:** `/companies/{companyId}/agentPolicyHistory/{changeId}`
   - Purpose: Immutable append-only audit snapshots of each `policyVersion` bump (`policyVersion`, `previousVersion`, `agentId`, `changedByUid`, `changedByName`, `changedAt`, `correlationId`, `summary`).

### 4. Proposed Firestore Composite Indexes

```json
{
  "indexes": [
    {
      "collectionGroup": "agentTasks",
      "queryScope": "COLLECTION",
      "fields": [
        { "fieldPath": "createdByUid", "order": "ASCENDING" },
        { "fieldPath": "createdAt", "order": "DESCENDING" }
      ]
    },
    {
      "collectionGroup": "agentTasks",
      "queryScope": "COLLECTION",
      "fields": [
        { "fieldPath": "assignedAgentId", "order": "ASCENDING" },
        { "fieldPath": "createdAt", "order": "DESCENDING" }
      ]
    },
    {
      "collectionGroup": "agentTasks",
      "queryScope": "COLLECTION",
      "fields": [
        { "fieldPath": "status", "order": "ASCENDING" },
        { "fieldPath": "createdAt", "order": "DESCENDING" }
      ]
    },
    {
      "collectionGroup": "agentTasks",
      "queryScope": "COLLECTION",
      "fields": [
        { "fieldPath": "createdByUid", "order": "ASCENDING" },
        { "fieldPath": "status", "order": "ASCENDING" },
        { "fieldPath": "createdAt", "order": "DESCENDING" }
      ]
    },
    {
      "collectionGroup": "agentSecurityAudit",
      "queryScope": "COLLECTION",
      "fields": [
        { "fieldPath": "actorUid", "order": "ASCENDING" },
        { "fieldPath": "createdAt", "order": "DESCENDING" }
      ]
    }
  ]
}
```

### 5. Draft `firestore.rules` Options (**PROPOSED ONLY — NOT DEPLOYED**)

#### Option A (Recommended — Admin SDK Backend Credential Model)
Provision `firebase-admin` / ADC (`GOOGLE_APPLICATION_CREDENTIALS`) for the Express backend so it writes directly using privileged Admin credentials (bypassing client rules) while blocking all client writes to security governance collections:

```firestore
// Inside match /companies/{companyId} { ... }
match /agentGovernance/{docId} {
  allow read: if isValidId(companyId) && isCompanyMember(companyId);
  allow write: if false; // Backend Admin SDK only
}
match /agentPolicies/{agentId} {
  allow read: if isValidId(companyId) && isCompanyMember(companyId);
  allow write: if false; // Backend Admin SDK only
}
match /agentPolicyHistory/{changeId} {
  allow read: if isValidId(companyId) && isSalesManager(companyId);
  allow write: if false; // Backend Admin SDK only (immutable)
}
match /agentApprovals/{approvalId} {
  allow get, list: if isValidId(companyId) && isCompanyMember(companyId) &&
    (isSalesManager(companyId) || existing().requestedByUid == request.auth.uid);
  allow write: if false; // Backend Admin SDK only
}
match /agentSecurityAudit/{auditId} {
  allow get, list: if isValidId(companyId) && isCompanyMember(companyId) &&
    (isSalesManager(companyId) || existing().actorUid == request.auth.uid);
  allow write: if false; // Backend Admin SDK only (immutable)
}
match /agentTasks/{taskId} {
  allow get, list: if isValidId(companyId) && isCompanyMember(companyId) &&
    (isSalesManager(companyId) || existing().createdByUid == request.auth.uid);
  allow write: if false; // Backend Admin SDK only
}
```

#### Option B (Compatible with Existing Caller-Bearer-Token REST Architecture — No Service Account Required)
If continuing without server `firebase-admin` credentials, the backend calls Firestore REST with the user's verified Firebase ID token. **Trade-off disclosure:** Because the user holds their own Bearer token, an authorized user calling Firestore REST directly outside Express is constrained by Firestore Rules rather than server-only isolation:

```firestore
// Inside match /companies/{companyId} { ... }
match /agentGovernance/{docId} {
  allow get, list: if isValidId(companyId) && isCompanyMember(companyId);
  allow create, update: if isValidId(companyId) && docId == 'emergencyStop' &&
    isSalesManager(companyId) &&
    incoming().companyId == companyId &&
    incoming().emergencyStop is bool;
  allow delete: if false;
}

match /agentPolicies/{agentId} {
  allow get, list: if isValidId(companyId) && isCompanyMember(companyId);
  allow create, update: if isValidId(companyId) &&
    agentId in ['lead_research','lead_qualification','pipeline_management','follow_up','communication_draft','sales_coaching','sales_manager'] &&
    isSalesManager(companyId) &&
    incoming().companyId == companyId &&
    incoming().agentId == agentId &&
    incoming().autonomyLevel is int && incoming().autonomyLevel >= 1 && incoming().autonomyLevel <= 4;
  allow delete: if false;
}

match /agentPolicyHistory/{changeId} {
  allow get, list: if isValidId(companyId) && isSalesManager(companyId);
  allow create: if isValidId(companyId) && isSalesManager(companyId) &&
    incoming().companyId == companyId &&
    incoming().changedByUid == request.auth.uid;
  allow update, delete: if false;
}

match /agentApprovals/{approvalId} {
  allow get, list: if isValidId(companyId) && isCompanyMember(companyId) &&
    (isSalesManager(companyId) || existing().requestedByUid == request.auth.uid);
  allow create: if isValidId(companyId) && isCompanyMember(companyId) &&
    incoming().companyId == companyId &&
    incoming().status == 'pending' &&
    incoming().requestedByUid == request.auth.uid;
  allow update: if isValidId(companyId) && isCompanyMember(companyId) &&
    incoming().companyId == existing().companyId &&
    incoming().payloadHash == existing().payloadHash &&
    (
      (existing().status == 'pending' && incoming().status in ['consumed','rejected','revoked','expired']) ||
      (existing().status == 'consumed' && incoming().status == 'consumed')
    ) &&
    (
      isSalesManager(companyId) ||
      (incoming().actionKind != 'recommend_lead_assignment' && existing().requestedByUid == request.auth.uid)
    );
  allow delete: if false;
}

match /agentSecurityAudit/{auditId} {
  allow get, list: if isValidId(companyId) && isCompanyMember(companyId) &&
    (isSalesManager(companyId) || existing().actorUid == request.auth.uid);
  allow create: if isValidId(companyId) && isCompanyMember(companyId) &&
    incoming().companyId == companyId;
  allow update, delete: if false;
}

match /agentTasks/{taskId} {
  allow get, list: if isValidId(companyId) && isCompanyMember(companyId) &&
    (isSalesManager(companyId) || existing().createdByUid == request.auth.uid);
  allow create: if isValidId(companyId) && isCompanyMember(companyId) &&
    incoming().companyId == companyId &&
    incoming().createdByUid == request.auth.uid;
  allow update: if isValidId(companyId) && isCompanyMember(companyId) &&
    incoming().companyId == existing().companyId &&
    incoming().createdByUid == existing().createdByUid &&
    (isSalesManager(companyId) || existing().createdByUid == request.auth.uid);
  allow delete: if false;
}
```
