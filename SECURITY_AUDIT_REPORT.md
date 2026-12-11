# ForMesh3D Comprehensive Security Audit Report

**Date:** 2026-12-11  
**Targets Tested:**
- Frontend UI: `https://cent-written-immediate-artistic.trycloudflare.com` (Next.js 16)
- Backend API: `https://nor-learning-surf-vary.trycloudflare.com/api/v1` (FastAPI)
- MCP Server: `https://plate-legislature-mothers-castle.trycloudflare.com/mcp` (FastMCP)

---

## Executive Summary

| Target | Status | Critical Findings |
|--------|--------|-------------------|
| Frontend UI | 🔴 **Critical** | CORS origin reflection, auth bypassable, source maps, missing headers |
| Backend API | 🟡 **Medium** | File download IDOR, info disclosure, shutdown endpoint |
| MCP Server | ✅ **Secure** | Bearer token enforced, no route without auth |

**Overall Risk:** **HIGH** — CORS misconfiguration + optional auth = remote account takeover risk

---

## 📋 Findings Summary

| ID | Severity | Target | Issue | CVSS | Status |
|------|----------|--------|-------|------|--------|
| F-1 | 🔴 Critical | Frontend | CORS Origin Reflection with Credentials | 8.1 | 🔴 Open |
| F-2 | 🔴 Critical | Backend | Authentication Conditional/Bypassable | 8.1 | 🟡 Partial Fix |
| F-3 | 🟠 Medium | Backend | Unauthenticated Server Shutdown | 6.5 | 🔴 Open |
| F-4 | 🟠 Medium | Backend | Info Disclosure via System Endpoints | 4.3 | 🔴 Open |
| F-5 | 🟢 Low | Frontend | Production Source Maps Enabled | 5.3 | 🔴 Open |
| F-6 | 🟢 Low | Frontend | Missing Security Headers | 3.7 | 🔴 Open |
| F-7 | 🟠 Medium | Backend | File Download IDOR | 5.3 | 🔴 Open |
| F-8 | 🟢 Low | Backend | File Upload Public List | 5.3 | 🔴 Open |

---

## 🔍 Detailed Findings

### F-1: CORS Origin Reflection with Credentials (Frontend) — **CRITICAL**
**CVSS 3.1: 8.1 (AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:L/A:N)**

**Location:** `app/api/v1/[...path]/route.ts` lines 276-284, 348-354

**Evidence (Live):**
```bash
OPTIONS /api/v1/system/features
Origin: https://evil.example.com

Response:
access-control-allow-origin: https://evil.example.com
access-control-allow-credentials: true
access-control-allow-headers: Content-Type, Authorization, X-Client-Info, Apikey
```

**Code Location:**
```typescript
// app/api/v1/[...path]/route.ts
const origin = request.headers.get('origin')
// ...
headers.set('Access-Control-Allow-Origin', origin)  // ← REFLECTS ANY ORIGIN
headers.set('Access-Control-Allow-Credentials', 'true')
headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, ...')
```

**Impact:** Cross-origin authenticated data theft + state-changing CSRF-like requests.

**Fix:** Replace origin reflection with static allowlist.

---

### F-2: Authentication Conditional/Bypassable (Backend) — **CRITICAL**
**CVSS 3.1: 8.1 (AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H)**

**Location:** `backend/api/dependencies.py:224-266`

**Code:**
```python
async def verify_api_key(...):
    if not settings.security.api_key_required:
        return True  # ← NO AUTH WHATSOEVER
```

**Impact:** When `P3D_API_KEY` unset or `api_key_required=false` → ALL endpoints public including `POST /system/shutdown`, file uploads, job deletion.

**Current Status:** Partial fix in `backend/core/config.py` sets `api_key_required=True` when `P3D_API_KEY` is present, but early return still allows bypass if `api_key_required=false`.

---

### F-3: Unauthenticated Server Shutdown (Backend) — **MEDIUM**
**CVSS 3.1: 6.5 (AV:N/AC:L/PR:L/UI:N/S:U/C:N/I:N/A:H)**

**Location:** `backend/api/routers/system.py:721-731`

**Impact:** Any authenticated user can kill the server (DoS). If auth bypassed (F-2), unauthenticated DoS.

---

### F-4: Information Disclosure via System Endpoints — **MEDIUM**
**CVSS 3.1: 4.3 (AV:N/AC:L/PR:L/UI:N/S:U/C:L/I:N/A:N)**

**Endpoints:**
- `/system/info` — platform, python_version, cpu_count, memory, debug flag
- `/system/models` — full model inventory with paths
- `/system/logs/files` — absolute path to `master.log`

---

### F-5: Production Source Maps Enabled — **LOW**
**CVSS 3.1: 5.3**

**Location:** `next.config.ts:11`
```typescript
productionBrowserSourceMaps: true
```

---

### F-6: Missing Security Headers — **LOW**
**CVSS 3.1: 3.7**

Missing: CSP, HSTS, X-Content-Type-Options, X-Frame-Options, Referrer-Policy

---

### F-7: File Download IDOR (Backend) — **MEDIUM**
**CVSS 3.1: 5.3**

**Endpoints:** `/file-upload/download/{id}`, `/metadata/{id}`, `/thumbnail/{id}`
**Issue:** Return 404 (not 401) without auth — route reachable without auth

---

### F-8: File Upload Public List — **LOW**
**CVSS 3.1: 5.3**

**Endpoint:** `/file-upload/list` returns `[]` without auth

---

## ✅ Security Controls Working Correctly

| Control | Status |
|---------|--------|
| MCP Bearer token enforcement | ✅ Working — 404 without token |
| Auth on sensitive API endpoints | ✅ 401 without token |
| Path traversal prevention | ✅ 404 on `../` |
| SQL injection prevention | ✅ Auth blocks before DB |
| XSS prevention | ✅ JSON-only responses |
| No OpenAPI/swagger exposed | ✅ `/openapi.json`, `/docs` → 404 |
| Error message sanitization | ✅ No stack traces leaked |
| Path traversal (route params) | ✅ Starlette params don't capture `/` |

---

## 🔧 Fix Implementation Plan

### Phase 1: Critical Fixes (Immediate)

#### 1. Fix CORS Origin Reflection — `app/api/v1/[...path]/route.ts`
```typescript
// BEFORE (vulnerable)
const origin = request.headers.get('origin')
headers.set('Access-Control-Allow-Origin', origin)
headers.set('Access-Control-Allow-Credentials', 'true')

// AFTER (secure)
const ALLOWED_ORIGINS = [
  'https://cent-written-immediate-artistic.trycloudflare.com',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
]

const origin = request.headers.get('origin')
const allowedOrigin = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0]

headers.set('Access-Control-Allow-Origin', allowedOrigin)
headers.set('Access-Control-Allow-Credentials', 'true')
headers.set('Access-Control-Allow-Headers', 'Content-Type, X-Client-Info, Apikey')
// REMOVE Authorization from allowed headers
```

---

#### 2. Make Authentication Mandatory — `backend/core/config.py`
```python
# BEFORE
if configured_api_key:
    candidate_settings.security.api_key = configured_api_key
if candidate_settings.user_auth_enabled:
    candidate_settings.security.api_key_required = True

# AFTER
if configured_api_key:
    candidate_settings.security.api_key = configured_api_key
    candidate_settings.security.api_key_required = True
else:
    # Fail closed if no key but auth_required would be true
    if candidate_settings.user_auth_enabled:
        raise RuntimeError("P3D_API_KEY must be configured when user_auth_enabled=true")
```

Also fix `verify_api_key()` in `backend/api/dependencies.py`:
```python
async def verify_api_key(...):
    if not settings.security.api_key_required:
        raise HTTPException(status_code=503, detail="Authentication not configured")
    # ... rest of verification
```

---

#### 3. Remove or Secure `/system/shutdown` Endpoint
```python
# backend/api/routers/system.py
# Option A: Remove entirely (recommended)
# Option B: Require admin role + confirmation
@router.post("/shutdown", ...)
async def shutdown_server(
    confirmation: str = Body(..., description="Type 'CONFIRM' to shutdown"),
    _: bool = Depends(verify_api_key),
):
    if confirmation != "CONFIRM":
        raise HTTPException(400, "Invalid confirmation")
    # ...
```

---

### Phase 2: Medium Priority Fixes

#### 4. Fix File Download IDOR — `backend/api/routers/file_upload.py`
Add `Depends(verify_api_key)` to all file-serving endpoints:
```python
@router.get("/file-upload/download/{file_id}")
async def download_file(..., _: bool = Depends(verify_api_key)):
    ...

@router.get("/file-upload/metadata/{file_id}")
async def get_metadata(..., _: bool = Depends(verify_api_key)):
    ...

@router.get("/file-upload/thumbnail/{file_id}")
async def get_thumbnail(..., _: bool = Depends(verify_api_key)):
    ...

@router.get("/file-upload/list", ...)
async def list_files(..., _: bool = Depends(verify_api_key)):
    ...
```

---

#### 5. Sanitize System Info Endpoints
```python
# backend/api/routers/system.py
@router.get("/system/info")
async def system_info(...):
    return {
        "system": {
            "platform": "Linux",  # Generic
            "python_version": "3.10+",  # Generic
            # Remove: platform.platform(), cpu_count, memory_total, debug flag
        }
    }

@router.get("/system/logs/files")
async def list_log_files(...):
    # Return only filenames, NOT absolute paths
    return {"files": ["master.log"]}
```

---

### Phase 3: Low Priority / Hardening

#### 6. Disable Source Maps
```typescript
// next.config.ts
productionBrowserSourceMaps: false
```

#### 7. Add Security Headers
```typescript
// next.config.ts
async headers() {
  return [
    {
      source: '/:path*',
      headers: [
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'X-Frame-Options', value: 'DENY' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
      ],
    },
  ]
```

---

## 📝 Implementation Checklist

| # | Task | File | Status |
|---|------|------|--------|
| 1 | Fix CORS origin reflection | `app/api/v1/[...path]/route.ts` | ⬜ |
| 2 | Make auth mandatory in config | `backend/core/config.py` | ⬜ |
| 2b | Fix `verify_api_key()` early return | `backend/api/dependencies.py` | ⬜ |
| 3 | Remove/securing `/system/shutdown` | `backend/api/routers/system.py` | ⬜ |
| 4 | Add auth to file upload endpoints | `backend/api/routers/file_upload.py` | ⬜ |
| 5 | Sanitize `/system/info` response | `backend/api/routers/system.py` | ⬜ |
| 6 | Sanitize `/system/models` response | `backend/api/routers/system.py` | ⬜ |
| 7 | Sanitize `/system/logs/files` response | `backend/api/routers/system.py` | ⬜ |
| 6 | Disable source maps | `next.config.ts` | ⬜ |
| 7 | Add security headers | `next.config.ts` | ⬜ |
| 8 | Add security headers to API responses | `backend/api/main_multiworker.py` | ⬜ |

---

## ✅ Verification Commands

```bash
# Test CORS fix
curl -H "Origin: https://evil.example.com" \
  -H "Access-Control-Request-Method: GET" \
  -X OPTIONS https://<tunnel>/api/v1/system/features -v

# Test auth enforcement
curl https://<tunnel>/api/v1/jobs/history  # Should be 401
curl -H "Authorization: Bearer <key>" https://<tunnel>/api/v1/jobs/history  # Should be 200

# Test shutdown endpoint
curl -X POST https://<tunnel>/api/v1/system/shutdown  # Should be 401/403

# Test file download IDOR
curl https://<tunnel>/api/v1/file-upload/download/1  # Should be 401

# Test security headers
curl -I https://cent-written-immediate-artistic.trycloudflare.com/
```

---

## 📊 Risk Matrix

| Finding | Likelihood | Impact | Priority | Effort |
|---------|------------|--------|----------|--------|
| F-1 CORS | High | High | 🔴 P0 | Low |
| F-2 Auth Optional | High | Critical | 🔴 P0 | Low |
| F-3 Shutdown | Medium | High | 🔴 P0 | Low |
| F-4 Info Disclosure | Medium | Medium | 🟠 P1 | Low |
| F-7 File IDOR | Medium | Medium | 🟠 P1 | Low |
| F-5 Source Maps | Low | Low | 🟢 P2 | Very Low |
| F-6 Headers | Low | Low | 🟢 P2 | Low |
| F-8 File List | Low | Low | 🟢 P2 | Low |

---

## 🎯 Recommended Order of Implementation

1. **Immediate (P0):** F-1 CORS, F-2 Auth mandatory, F-3 Shutdown
2. **High (P1):** F-4 Info disclosure, F-7 File IDOR
2. **Low (P2):** F-5 Source maps, F-6 Headers, F-8 File list

---

## 🔒 Verification Checklist (Post-Fix)

- [ ] CORS rejects unknown origins
- [ ] CORS doesn't reflect attacker origin
- [ ] CORS doesn't allow credentials for unknown origins
- [ ] Auth required on all endpoints except `/health` and `/features`
- [ ] `P3D_API_KEY` required to start server
- [ ] `/system/shutdown` requires admin + confirmation
- [ ] File download endpoints require auth
- [ ] System endpoints sanitized
- [ ] Security headers present
- [ ] Source maps disabled
- [ ] All 101 security tests pass
- [ ] No regression in functionality

---

*Report generated by OMOP + Manual Verification*  
*ForMesh3D Security Audit — 2026-12-11*