"""AranyaScan dashboard WSGI app with Firebase Auth and Cloud Firestore storage."""

import base64
import binascii
from datetime import datetime, timezone
import hashlib
import json
import math
import mimetypes
import os
import sqlite3
import ssl
import threading
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

import firebase_admin
from firebase_admin import auth as firebase_auth

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "mobile/app/src/main/assets"
CONFIG_PATH = ROOT / "firebase-applet-config.json"
FIREBASERC_PATH = ROOT / ".firebaserc"
MAX_BODY = 2_000_000
PUBLIC_CONFIG_KEYS = (
    "apiKey",
    "authDomain",
    "projectId",
    "appId",
    "firestoreDatabaseId",
    "storageBucket",
    "messagingSenderId",
)
FIRESTORE_VISIT_KEYS = (
    "id",
    "patch",
    "ownerId",
    "researcherName",
    "at",
    "phase",
    "source",
    "identity",
    "identificationReason",
    "frames",
    "review",
    "model",
    "cover",
    "height",
    "lat",
    "lon",
    "accuracy",
    "heading",
    "hasCloseup",
)

_firebase_lock = threading.Lock()


def _build_ssl_context():
    """Use certifi CA bundle when available so urllib works on macOS python.org builds."""
    try:
        import certifi

        return ssl.create_default_context(cafile=certifi.where())
    except Exception:
        return ssl.create_default_context()


_SSL_CONTEXT = _build_ssl_context()


def _load_dotenv():
    env_path = ROOT / ".env"
    if not env_path.is_file():
        return
    try:
        for line in env_path.read_text(encoding="utf-8").splitlines():
            raw = line.strip()
            if not raw or raw.startswith("#") or "=" not in raw:
                continue
            k, v = raw.split("=", 1)
            k = k.strip()
            v = v.strip().strip('"').strip("'")
            if k and k not in os.environ:
                os.environ[k] = v
    except OSError:
        pass


_load_dotenv()


def canonical(value):
    return json.dumps(
        value, separators=(",", ":"), sort_keys=True, allow_nan=False
    ).encode()


def maps_client_config():
    return {
        "apiKey": (
            os.environ.get("GOOGLE_MAPS_CLIENT_KEY")
            or os.environ.get("VITE_GOOGLE_MAPS_API_KEY")
            or ""
        ).strip(),
        "mapId": (
            os.environ.get("GOOGLE_MAPS_MAP_ID")
            or os.environ.get("VITE_GOOGLE_MAPS_MAP_ID")
            or "DEMO_MAP_ID"
        ).strip()
        or "DEMO_MAP_ID",
        "hasServerGeolocation": bool(
            (os.environ.get("GOOGLE_MAPS_API_KEY") or "").strip()
        ),
    }


def forward_geolocate(payload):
    """Server-side proxy to Google Maps Platform Geolocation API (uses server key only)."""
    server_key = (os.environ.get("GOOGLE_MAPS_API_KEY") or "").strip()
    if not server_key:
        return 503, {
            "error": "Server geolocation proxy is not configured (missing GOOGLE_MAPS_API_KEY in .env)."
        }
    safe_body = {"considerIp": bool(payload.get("considerIp", True))}
    if isinstance(payload.get("radioType"), str) and payload["radioType"] in (
        "lte",
        "gsm",
        "cdma",
        "wcdma",
        "nr",
    ):
        safe_body["radioType"] = payload["radioType"]
    if isinstance(payload.get("carrier"), str) and len(payload["carrier"]) <= 64:
        safe_body["carrier"] = payload["carrier"]
    if isinstance(payload.get("wifiAccessPoints"), list):
        safe_body["wifiAccessPoints"] = payload["wifiAccessPoints"][:25]
    if isinstance(payload.get("cellTowers"), list):
        safe_body["cellTowers"] = payload["cellTowers"][:10]
    url = (
        "https://www.googleapis.com/geolocation/v1/geolocate?key="
        + urllib.parse.quote(server_key, safe="")
    )
    req = urllib.request.Request(
        url,
        data=canonical(safe_body),
        method="POST",
        headers={
            "Content-Type": "application/json",
            "X-Goog-Maps-Solution-ID": "gmp_git_agentskills_v1",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=10, context=_SSL_CONTEXT) as resp:
            data = json.loads(resp.read() or b"{}")
            return resp.status, data
    except urllib.error.HTTPError as err:
        raw = err.read()
        try:
            parsed = json.loads(raw) if raw else {}
        except Exception:
            parsed = {}
        msg = (
            parsed.get("error", {}).get("message")
            if isinstance(parsed.get("error"), dict)
            else None
        )
        return err.code, {"error": msg or f"Google Geolocation API error ({err.code})."}
    except Exception:
        return 502, {"error": "Failed to reach Google Geolocation API."}


def firebase_web_config():
    cfg = {}
    if CONFIG_PATH.is_file():
        raw = json.loads(CONFIG_PATH.read_text())
        for key in PUBLIC_CONFIG_KEYS:
            if raw.get(key):
                cfg[key] = raw[key]
    if not cfg.get("projectId") and FIREBASERC_PATH.is_file():
        rc = json.loads(FIREBASERC_PATH.read_text()).get("projects", {})
        project_id = rc.get("default") or rc.get("production")
        if project_id:
            cfg["projectId"] = project_id
    env_overrides = {
        "apiKey": os.environ.get("FIREBASE_API_KEY"),
        "authDomain": os.environ.get("FIREBASE_AUTH_DOMAIN"),
        "projectId": os.environ.get("FIREBASE_PROJECT_ID")
        or os.environ.get("GOOGLE_CLOUD_PROJECT"),
        "appId": os.environ.get("FIREBASE_APP_ID"),
        "firestoreDatabaseId": os.environ.get("FIRESTORE_DATABASE"),
        "storageBucket": os.environ.get("FIREBASE_STORAGE_BUCKET"),
        "messagingSenderId": os.environ.get("FIREBASE_MESSAGING_SENDER_ID"),
    }
    for key, val in env_overrides.items():
        if val:
            cfg[key] = val
    return cfg


def _ensure_firebase_app():
    with _firebase_lock:
        try:
            return firebase_admin.get_app()
        except ValueError:
            project_id = firebase_web_config().get("projectId")
            options = {"projectId": project_id} if project_id else None
            return firebase_admin.initialize_app(options=options)


def authenticate(env):
    header = env.get("HTTP_AUTHORIZATION", "")
    if not header.startswith("Bearer "):
        return None, None, "401 Unauthorized"
    token = header[len("Bearer ") :].strip()
    if not token:
        return None, None, "401 Unauthorized"
    try:
        app_instance = _ensure_firebase_app()
        decoded = firebase_auth.verify_id_token(token, app=app_instance)
    except Exception:
        return None, None, "401 Unauthorized"
    allowed_emails_raw = os.environ.get("ALLOWED_EMAILS", "").strip()
    allowed_phones_raw = os.environ.get("ALLOWED_PHONES", "").strip()
    if allowed_emails_raw or allowed_phones_raw:
        allowed_emails = {
            e.strip().lower() for e in allowed_emails_raw.split(",") if e.strip()
        }
        allowed_phones = {
            p.strip() for p in allowed_phones_raw.split(",") if p.strip()
        }
        email = (decoded.get("email") or "").strip().lower()
        phone = (decoded.get("phone_number") or "").strip()
        email_ok = bool(
            email and decoded.get("email_verified") and email in allowed_emails
        )
        phone_ok = bool(phone and phone in allowed_phones)
        if not (email_ok or phone_ok):
            return None, None, "403 Forbidden"
    return decoded, token, None


def validate(v, key):
    if not isinstance(v, dict) or str(uuid.UUID(v["id"])) != key:
        raise ValueError("visit id mismatch")
    if str(uuid.UUID(v["patch"])) != v["patch"] or v["phase"] not in (
        "Baseline",
        "After clearance",
        "Regrowth",
    ):
        raise ValueError("invalid patch or phase")
    if (
        v["source"] not in ("Imported image", "Camera sweep", "Physical map")
        or type(v["frames"]) is not int
        or v["frames"] < 1
        or type(v["review"]) is not bool
        or type(v["at"]) is not int
        or v["at"] < 0
        or not isinstance(v["model"], str)
        or len(v["model"]) > 128
    ):
        raise ValueError("invalid visit metadata")
    for name, lo, hi in [
        ("cover", 0, 100),
        ("lat", -90, 90),
        ("lon", -180, 180),
        ("accuracy", 0, 1e6),
        ("height", 0, 100),
        ("heading", 0, 360),
    ]:
        val = v.get(name)
        if val is None and name != "cover":
            continue
        if val is None and name == "cover" and (
            v.get("identity") in ("unidentified", "closeup_match")
            or v.get("source") == "Physical map"
        ):
            continue
        if (
            type(val) not in (float, int)
            or not math.isfinite(val)
            or not lo <= val <= hi
        ):
            raise ValueError(name)
    if ("lat" in v) != ("lon" in v) or ("lat" in v and "accuracy" not in v):
        raise ValueError("incomplete location")
    for name, signature in [("photo", b"\xff\xd8\xff"), ("mask", b"\x89PNG\r\n\x1a\n")]:
        if not base64.b64decode(v[name], validate=True).startswith(signature):
            raise ValueError(name)
    meta = {k: value for k, value in v.items() if k not in ("photo", "mask", "closeup")}
    if len(canonical(meta)) > 4096:
        raise ValueError("metadata too large")
    return meta


def _to_fs_val(val):
    if val is None:
        return {"nullValue": None}
    if isinstance(val, bool):
        return {"booleanValue": val}
    if isinstance(val, int):
        return {"integerValue": str(val)}
    if isinstance(val, float):
        return {"doubleValue": val}
    if isinstance(val, str):
        return {"stringValue": val}
    if isinstance(val, datetime):
        return {"timestampValue": val.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")}
    if isinstance(val, list):
        return {"arrayValue": {"values": [_to_fs_val(x) for x in val]}}
    if isinstance(val, dict):
        return {"mapValue": {"fields": {k: _to_fs_val(v) for k, v in val.items()}}}
    return {"stringValue": str(val)}


def _from_fs_val(raw):
    if "nullValue" in raw:
        return None
    if "booleanValue" in raw:
        return bool(raw["booleanValue"])
    if "integerValue" in raw:
        return int(raw["integerValue"])
    if "doubleValue" in raw:
        return float(raw["doubleValue"])
    if "stringValue" in raw:
        return raw["stringValue"]
    if "timestampValue" in raw:
        return raw["timestampValue"]
    if "arrayValue" in raw:
        return [_from_fs_val(x) for x in raw["arrayValue"].get("values", [])]
    if "mapValue" in raw:
        return {
            k: _from_fs_val(v)
            for k, v in raw["mapValue"].get("fields", {}).items()
        }
    return None


def _from_fs_doc(doc):
    return {k: _from_fs_val(v) for k, v in doc.get("fields", {}).items()}


def summarize_shared_patches(visits):
    """Aggregate non-PII ecological patch coordinates & summaries across all researchers."""
    by_patch = {}
    for v in visits:
        patch_id = v.get("patch") or v.get("id")
        if not patch_id:
            continue
        at = int(v.get("at") or 0)
        has_coords = v.get("lat") is not None and v.get("lon") is not None
        cur = by_patch.get(patch_id)
        if cur is None:
            by_patch[patch_id] = {
                "id": patch_id,
                "patch": patch_id,
                "ownerId": v.get("ownerId") or "",
                "latestPhase": v.get("phase") or "Baseline",
                "latestIdentity": v.get("identity") or "legacy",
                "latestCover": v.get("cover"),
                "latestHeight": v.get("height"),
                "lat": v.get("lat") if has_coords else None,
                "lon": v.get("lon") if has_coords else None,
                "accuracy": v.get("accuracy") if has_coords else None,
                "latestVisitId": v.get("id"),
                "visitCount": 1,
                "firstObservedAt": at,
                "updatedAt": at,
            }
        else:
            cur["visitCount"] += 1
            if at < cur["firstObservedAt"]:
                cur["firstObservedAt"] = at
            if at >= cur["updatedAt"]:
                cur["updatedAt"] = at
                cur["latestPhase"] = v.get("phase") or cur["latestPhase"]
                cur["latestIdentity"] = v.get("identity") or "legacy"
                cur["latestCover"] = v.get("cover")
                cur["latestHeight"] = v.get("height")
                cur["latestVisitId"] = v.get("id")
                if has_coords:
                    cur["lat"] = v.get("lat")
                    cur["lon"] = v.get("lon")
                    cur["accuracy"] = v.get("accuracy")
            elif cur["lat"] is None and has_coords:
                cur["lat"] = v.get("lat")
                cur["lon"] = v.get("lon")
                cur["accuracy"] = v.get("accuracy")
    return sorted(by_patch.values(), key=lambda p: p.get("updatedAt", 0), reverse=True)


class FirestoreRestStore:
    """Stores researcher profiles, shared Lantana patches, and visits in Cloud Firestore using user ID tokens."""

    def __init__(self, project_id, database_id, id_token, user):
        self.project_id = project_id
        self.database_id = database_id
        self.id_token = id_token
        self.user = user
        self.uid = user.get("uid", "")
        self.has_admin_claim = bool(user.get("admin") is True)
        self._profile_cache = None
        self.last_transient_error = False
        encoded_db = urllib.parse.quote(database_id, safe="")
        self.doc_root = f"projects/{project_id}/databases/{database_id}/documents"
        self.base = (
            f"https://firestore.googleapis.com/v1/projects/{project_id}"
            f"/databases/{encoded_db}/documents"
        )

    def is_admin_user(self, existing_profile=None):
        """Matches firestore.rules isAdmin(): custom claim admin==true OR /users/{uid}.role=='admin'."""
        if self.has_admin_claim:
            return True
        prof = existing_profile if existing_profile is not None else self.get_profile(self.uid)
        return prof.get("role") == "admin"

    def _req(self, method, rel_path, payload=None):
        url = self.base + rel_path
        data = canonical(payload) if payload is not None else None
        req = urllib.request.Request(
            url,
            data=data,
            method=method,
            headers={
                "Authorization": f"Bearer {self.id_token}",
                "Content-Type": "application/json",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=15, context=_SSL_CONTEXT) as resp:
                raw = resp.read()
                return resp.status, (json.loads(raw) if raw else {})
        except urllib.error.HTTPError as err:
            raw = err.read()
            try:
                parsed = json.loads(raw) if raw else {}
            except Exception:
                parsed = {}
            if err.code >= 400 and not (method == "GET" and err.code == 404):
                msg = (
                    parsed.get("error", {}).get("message")
                    if isinstance(parsed.get("error"), dict)
                    else str(parsed)[:200]
                )
                print(
                    f"[Firestore] {method} {rel_path} -> HTTP {err.code}: {msg}",
                    flush=True,
                )
            return err.code, parsed
        except urllib.error.URLError as err:
            print(
                f"[Firestore] {method} {rel_path} -> network/SSL error: {err.reason}",
                flush=True,
            )
            return 503, {"error": f"Firestore connection error: {err.reason}"}

    def get_profile(self, uid):
        if uid == self.uid and self._profile_cache is not None:
            return dict(self._profile_cache)
        code, doc = self._req("GET", f"/users/{urllib.parse.quote(uid, safe='')}")
        if code != 200:
            if uid == self.uid:
                self._profile_cache = {}
            return {}
        parsed = _from_fs_doc(doc)
        if uid == self.uid:
            self._profile_cache = dict(parsed)
        return parsed

    def save_profile(self, uid, profile):
        import re

        now = datetime.now(timezone.utc)
        code, existing_doc = self._req(
            "GET", f"/users/{urllib.parse.quote(uid, safe='')}"
        )
        existing = _from_fs_doc(existing_doc) if code == 200 else {}
        provider = profile.get("provider") or existing.get("provider") or (
            "phone" if self.user.get("phone_number") and not self.user.get("email") else "google"
        )
        role = existing.get("role") or ("admin" if self.has_admin_claim else "researcher")
        created_raw = existing.get("createdAt")
        raw_email = (profile.get("email") or "").strip()[:320]
        if raw_email and not re.match(
            r"^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$", raw_email
        ):
            raw_email = existing.get("email", "")
        fields = {
            "uid": _to_fs_val(uid),
            "name": _to_fs_val((profile.get("name") or "")[:120]),
            "email": _to_fs_val(raw_email),
            "phone": _to_fs_val((profile.get("phone") or "")[:24]),
            "provider": _to_fs_val(provider),
            "role": _to_fs_val(role),
            "createdAt": (
                {"timestampValue": created_raw}
                if isinstance(created_raw, str) and created_raw
                else _to_fs_val(now)
            ),
            "lastLoginAt": _to_fs_val(now),
        }
        p_code, _ = self._req(
            "PATCH",
            f"/users/{urllib.parse.quote(uid, safe='')}",
            {"fields": fields},
        )
        if uid == self.uid and p_code in (200, 201):
            self._profile_cache = _from_fs_doc({"fields": fields})

    def delete_profile(self, uid):
        code, _ = self._req("DELETE", f"/users/{urllib.parse.quote(uid, safe='')}")
        if uid == self.uid and code in (200, 204, 404):
            self._profile_cache = {}
        return code in (200, 204, 404)

    def _build_patch_doc(self, meta, key, existing=None):
        patch_id = meta["patch"]
        identity = meta.get("identity") or "legacy"
        visit_at = int(meta["at"])
        has_coords = meta.get("lat") is not None and meta.get("lon") is not None
        if existing is None:
            doc = {
                "id": patch_id,
                "ownerId": self.uid,
                "latestPhase": meta["phase"],
                "latestIdentity": identity,
                "latestCover": meta.get("cover"),
                "latestHeight": meta.get("height"),
                "lat": meta.get("lat") if has_coords else None,
                "lon": meta.get("lon") if has_coords else None,
                "accuracy": meta.get("accuracy") if has_coords else None,
                "latestVisitId": key,
                "lastAppliedVisitId": key,
                "visitCount": 1,
                "firstObservedAt": visit_at,
                "updatedAt": visit_at,
            }
            return doc

        cur_updated = int(existing.get("updatedAt", 0))
        if visit_at < cur_updated:
            # Older backfill visit: preserve existing newer summary fields verbatim and bump count only.
            doc = dict(existing)
            doc["visitCount"] = int(existing.get("visitCount", 1)) + 1
            doc["lastAppliedVisitId"] = key
            return doc

        return {
            "id": patch_id,
            "ownerId": existing["ownerId"],
            "latestPhase": meta["phase"],
            "latestIdentity": identity,
            "latestCover": meta.get("cover"),
            "latestHeight": meta.get("height"),
            "lat": meta.get("lat") if has_coords else existing.get("lat"),
            "lon": meta.get("lon") if has_coords else existing.get("lon"),
            "accuracy": meta.get("accuracy") if has_coords else existing.get("accuracy"),
            "latestVisitId": key,
            "lastAppliedVisitId": key,
            "visitCount": int(existing.get("visitCount", 1)) + 1,
            "firstObservedAt": int(existing.get("firstObservedAt", visit_at)),
            "updatedAt": visit_at,
        }

    def _check_existing_visit(self, key, meta):
        """Query caller's own visits via :runQuery (matching allow list with zero existence oracle)."""
        structured = {
            "from": [{"collectionId": "visits"}],
            "where": {
                "compositeFilter": {
                    "op": "AND",
                    "filters": [
                        {
                            "fieldFilter": {
                                "field": {"fieldPath": "ownerId"},
                                "op": "EQUAL",
                                "value": {"stringValue": self.uid},
                            }
                        },
                        {
                            "fieldFilter": {
                                "field": {"fieldPath": "id"},
                                "op": "EQUAL",
                                "value": {"stringValue": key},
                            }
                        },
                    ],
                }
            },
            "limit": 1,
        }
        rv_code, rows = self._req("POST", ":runQuery", {"structuredQuery": structured})
        if rv_code in (429, 500, 502, 503, 504):
            self.last_transient_error = True
            return "transient"
        if rv_code != 200 or not isinstance(rows, list):
            return "conflict"
        docs = [
            _from_fs_doc(item["document"])
            for item in rows
            if isinstance(item, dict) and "document" in item
        ]
        if not docs:
            return "missing"
        cur = docs[0]
        if (
            cur.get("ownerId") == self.uid
            and cur.get("patch") == meta.get("patch")
            and cur.get("at") == meta.get("at")
            and cur.get("cover") == meta.get("cover")
            and cur.get("phase") == meta.get("phase")
            and cur.get("source") == meta.get("source")
        ):
            return "match"
        return "conflict"

    def put(self, key, body, meta):
        """Atomically commit patch summary, visit metadata, and visit media via Firestore :commit.
        Uses optimistic concurrency (currentDocument.updateTime / exists:false) so retries are
        idempotent and concurrent follow-ups on the same patch never lose or double-count visits."""
        self.last_transient_error = False
        full = json.loads(body)
        patch_id = meta["patch"]
        qpatch = urllib.parse.quote(patch_id, safe="")

        prof = self.get_profile(self.uid)
        visit_doc = {"ownerId": self.uid}
        if prof.get("name"):
            visit_doc["researcherName"] = prof["name"][:120]
        optional_non_numeric = ("identity", "identificationReason", "hasCloseup")
        for k in FIRESTORE_VISIT_KEYS:
            if k in meta and k not in ("ownerId", "researcherName"):
                val = meta[k]
                if k in optional_non_numeric and val is None:
                    continue
                visit_doc[k] = val

        media_doc = {
            "id": key,
            "ownerId": self.uid,
            "photo": full["photo"],
            "mask": full["mask"],
        }
        if full.get("closeup"):
            media_doc["closeup"] = full["closeup"]

        visit_write = {
            "update": {
                "name": f"{self.doc_root}/visits/{key}",
                "fields": {k: _to_fs_val(v) for k, v in visit_doc.items()},
            },
            "currentDocument": {"exists": False},
        }
        media_write = {
            "update": {
                "name": f"{self.doc_root}/visit_media/{key}",
                "fields": {k: _to_fs_val(v) for k, v in media_doc.items()},
            },
            "currentDocument": {"exists": False},
        }

        prefetched_patch = None
        for _ in range(6):
            if prefetched_patch is not None:
                p_code, p_doc = prefetched_patch
                prefetched_patch = None
            else:
                p_code, p_doc = self._req("GET", f"/patches/{qpatch}")
            if p_code == 404:
                existing = None
                prev_update_time = None
                patch_precond = {"exists": False}
            elif p_code == 200:
                existing = _from_fs_doc(p_doc)
                if (
                    existing.get("ownerId") != self.uid
                    and not self.is_admin_user()
                ):
                    return False
                prev_update_time = p_doc.get("updateTime")
                patch_precond = (
                    {"updateTime": prev_update_time}
                    if prev_update_time
                    else {"exists": True}
                )
            elif p_code in (429, 500, 502, 503, 504):
                self.last_transient_error = True
                return False
            else:
                return False

            patch_doc = self._build_patch_doc(meta, key, existing)
            patch_write = {
                "update": {
                    "name": f"{self.doc_root}/patches/{patch_id}",
                    "fields": {k: _to_fs_val(v) for k, v in patch_doc.items()},
                },
                "currentDocument": patch_precond,
            }

            c_code, _ = self._req(
                "POST",
                ":commit",
                {"writes": [patch_write, visit_write, media_write]},
            )
            if c_code in (200, 201):
                return True
            if c_code in (400, 409):
                state = self._check_existing_visit(key, meta)
                if state == "match":
                    return True
                if state == "missing":
                    # Re-check the patch doc: only retry if a concurrent upload actually mutated it.
                    np_code, np_doc = self._req("GET", f"/patches/{qpatch}")
                    if np_code in (429, 500, 502, 503, 504):
                        self.last_transient_error = True
                        return False
                    patch_changed = (existing is None and np_code == 200) or (
                        existing is not None
                        and np_code == 200
                        and np_doc.get("updateTime") != prev_update_time
                    )
                    if patch_changed:
                        prefetched_patch = (np_code, np_doc)
                        continue
                    # Patch did not change -> visit/media ID already exists under another owner.
                    return False
                return False
            if c_code in (429, 500, 502, 503, 504):
                self.last_transient_error = True
                return False
            return False

        self.last_transient_error = True
        return False

    def get(self, key):
        qkey = urllib.parse.quote(key, safe="")
        v_code, v_doc = self._req("GET", f"/visits/{qkey}")
        if v_code != 200:
            return None
        visit = _from_fs_doc(v_doc)
        m_code, m_doc = self._req("GET", f"/visit_media/{qkey}")
        if m_code == 200:
            media = _from_fs_doc(m_doc)
            visit["photo"] = media.get("photo", "")
            visit["mask"] = media.get("mask", "")
            if media.get("closeup"):
                visit["closeup"] = media["closeup"]
        return canonical(visit)

    def list(self):
        structured = {"from": [{"collectionId": "visits"}], "limit": 200}
        if not self.is_admin_user():
            structured["where"] = {
                "fieldFilter": {
                    "field": {"fieldPath": "ownerId"},
                    "op": "EQUAL",
                    "value": {"stringValue": self.uid},
                }
            }
        code, rows = self._req(
            "POST", ":runQuery", {"structuredQuery": structured}
        )
        if code != 200 or not isinstance(rows, list):
            return []
        return [
            _from_fs_doc(item["document"])
            for item in rows
            if isinstance(item, dict) and "document" in item
        ]

    def list_patches(self):
        """Return shared non-PII patch locations across all authenticated researchers."""
        structured = {"from": [{"collectionId": "patches"}], "limit": 500}
        code, rows = self._req(
            "POST", ":runQuery", {"structuredQuery": structured}
        )
        if code != 200 or not isinstance(rows, list):
            return []
        patches = []
        for item in rows:
            if not (isinstance(item, dict) and "document" in item):
                continue
            doc = _from_fs_doc(item["document"])
            if doc.get("id") and not doc.get("patch"):
                doc["patch"] = doc["id"]
            patches.append(doc)
        patches.sort(key=lambda p: int(p.get("updatedAt") or 0), reverse=True)
        return patches


class LocalStore:
    def __init__(self, user=None):
        self.user = user or {}
        self.uid = self.user.get("uid", "")
        self.has_admin_claim = bool(self.user.get("admin") is True)
        self.last_transient_error = False
        self.path = os.environ.get("FIELD_DB", "fieldbook.sqlite")
        with sqlite3.connect(self.path) as db:
            db.execute(
                "CREATE TABLE IF NOT EXISTS visits(id TEXT PRIMARY KEY, body BLOB NOT NULL, meta BLOB NOT NULL)"
            )
            db.execute(
                "CREATE TABLE IF NOT EXISTS profiles(uid TEXT PRIMARY KEY, data BLOB NOT NULL)"
            )

    def _is_admin(self):
        if self.has_admin_claim:
            return True
        if not self.uid:
            return False
        return self.get_profile(self.uid).get("role") == "admin"

    def _can_read_visit(self, meta):
        if self._is_admin():
            return True
        owner_id = meta.get("ownerId") if isinstance(meta, dict) else None
        return bool(self.uid and owner_id and owner_id == self.uid)

    def put(self, key, body, meta):
        stored_meta = dict(meta)
        if self.uid:
            stored_meta["ownerId"] = self.uid
        with sqlite3.connect(self.path) as db:
            db.execute(
                "INSERT OR IGNORE INTO visits VALUES(?,?,?)",
                (key, body, canonical(stored_meta)),
            )
            row = db.execute(
                "SELECT body, meta FROM visits WHERE id=?", (key,)
            ).fetchone()
            if not row or row[0] != body:
                return False
            existing_meta = json.loads(row[1])
            existing_owner = existing_meta.get("ownerId")
            if self.uid and existing_owner and existing_owner != self.uid:
                return False
            return True

    def get(self, key):
        with sqlite3.connect(self.path) as db:
            row = db.execute(
                "SELECT body, meta FROM visits WHERE id=?", (key,)
            ).fetchone()
            if not row:
                return None
            meta = json.loads(row[1])
            if not self._can_read_visit(meta):
                return None
            return row[0]

    def list(self):
        with sqlite3.connect(self.path) as db:
            rows = [json.loads(r[0]) for r in db.execute("SELECT meta FROM visits")]
        return [m for m in rows if self._can_read_visit(m)]

    def list_patches(self):
        with sqlite3.connect(self.path) as db:
            rows = [json.loads(r[0]) for r in db.execute("SELECT meta FROM visits")]
        return summarize_shared_patches(rows)

    def save_profile(self, uid, profile):
        with sqlite3.connect(self.path) as db:
            db.execute(
                "INSERT OR REPLACE INTO profiles VALUES(?,?)",
                (uid, canonical(profile)),
            )

    def get_profile(self, uid):
        with sqlite3.connect(self.path) as db:
            row = db.execute(
                "SELECT data FROM profiles WHERE uid=?", (uid,)
            ).fetchone()
            return json.loads(row[0]) if row else {}

    def delete_profile(self, uid):
        with sqlite3.connect(self.path) as db:
            db.execute("DELETE FROM profiles WHERE uid=?", (uid,))
        return True


class CloudStore:
    def __init__(self, user=None):
        from google.cloud import storage

        self.user = user or {}
        self.uid = self.user.get("uid", "")
        self.has_admin_claim = bool(self.user.get("admin") is True)
        self.last_transient_error = False
        self.bucket = storage.Client().bucket(os.environ["FIELD_BUCKET"])

    def _is_admin(self):
        if self.has_admin_claim:
            return True
        if not self.uid:
            return False
        return self.get_profile(self.uid).get("role") == "admin"

    def _can_read_visit(self, meta):
        if self._is_admin():
            return True
        owner_id = meta.get("ownerId") if isinstance(meta, dict) else None
        return bool(self.uid and owner_id and owner_id == self.uid)

    def put(self, key, body, meta):
        from google.api_core.exceptions import PreconditionFailed

        stored_meta = dict(meta)
        if self.uid:
            stored_meta["ownerId"] = self.uid
        blob = self.bucket.blob("visits/" + key + ".json")
        digest = hashlib.sha256(body).hexdigest()
        blob.metadata = {"visit": canonical(stored_meta).decode(), "sha256": digest}
        try:
            blob.upload_from_string(
                body, content_type="application/json", if_generation_match=0
            )
            return True
        except PreconditionFailed:
            blob.reload()
            if not blob.metadata or blob.metadata.get("sha256") != digest:
                return False
            existing_meta = json.loads(blob.metadata.get("visit", "{}"))
            existing_owner = existing_meta.get("ownerId")
            if self.uid and existing_owner and existing_owner != self.uid:
                return False
            return True

    def get(self, key):
        from google.api_core.exceptions import NotFound

        blob = self.bucket.blob("visits/" + key + ".json")
        try:
            blob.reload()
            meta = (
                json.loads(blob.metadata["visit"])
                if blob.metadata and "visit" in blob.metadata
                else {}
            )
            if not self._can_read_visit(meta):
                return None
            return blob.download_as_bytes()
        except NotFound:
            return None

    def list(self):
        visits = [
            json.loads(b.metadata["visit"])
            for b in self.bucket.list_blobs(prefix="visits/")
            if b.metadata and "visit" in b.metadata
        ]
        return [m for m in visits if self._can_read_visit(m)]

    def list_patches(self):
        visits = [
            json.loads(b.metadata["visit"])
            for b in self.bucket.list_blobs(prefix="visits/")
            if b.metadata and "visit" in b.metadata
        ]
        return summarize_shared_patches(visits)

    def save_profile(self, uid, profile):
        blob = self.bucket.blob("profiles/" + uid + ".json")
        blob.upload_from_string(canonical(profile), content_type="application/json")

    def get_profile(self, uid):
        from google.api_core.exceptions import NotFound

        try:
            raw = self.bucket.blob("profiles/" + uid + ".json").download_as_bytes()
            return json.loads(raw)
        except NotFound:
            return {}

    def delete_profile(self, uid):
        from google.api_core.exceptions import NotFound

        try:
            self.bucket.blob("profiles/" + uid + ".json").delete()
        except NotFound:
            pass
        return True


def resolve_store(user, id_token):
    mode = os.environ.get("FIELD_STORE", "").strip().lower()
    if mode == "sqlite":
        return LocalStore(user)
    if os.environ.get("FIELD_BUCKET"):
        return CloudStore(user)
    cfg = firebase_web_config()
    if cfg.get("projectId") and cfg.get("firestoreDatabaseId"):
        return FirestoreRestStore(
            cfg["projectId"], cfg["firestoreDatabaseId"], id_token, user
        )
    return LocalStore(user)


def app(env, start):
    origin = env.get("HTTP_ORIGIN", "")
    cors_headers = (
        [
            ("Access-Control-Allow-Origin", origin),
            ("Access-Control-Allow-Headers", "Authorization, Content-Type"),
            ("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS"),
            ("Vary", "Origin"),
        ]
        if origin == "https://fieldbook.invalid"
        else []
    )

    def response(status, body=b"", mime="application/json"):
        start(
            status,
            [
                ("Content-Type", mime),
                ("Content-Length", str(len(body))),
                ("Cache-Control", "no-store"),
                ("X-Content-Type-Options", "nosniff"),
                *cors_headers,
            ],
        )
        return [body]

    path = env.get("PATH_INFO", "/")
    method = env["REQUEST_METHOD"]
    if method == "OPTIONS" and origin == "https://fieldbook.invalid":
        return response("204 No Content", b"", "text/plain")
    if method == "GET" and path in (
        "/",
        "/index.html",
        "/i18n.js",
        "/field.js",
        "/maps-bundle.js",
        "/field.css",
        "/shrub.jpg",
        "/vanarekha.png",
        "/google-sans.ttf",
        "/google-sans-license.txt",
    ):
        name = path[1:] or "index.html"
        return response(
            "200 OK", (ASSETS / name).read_bytes(), mimetypes.guess_type(name)[0]
        )
    if method == "GET" and path == "/firebase-config.json":
        return response("200 OK", canonical(firebase_web_config()))
    if method == "GET" and path == "/api/maps-config":
        return response("200 OK", canonical(maps_client_config()))

    user, id_token, err = authenticate(env)
    if err:
        return response(err, canonical({"error": err}))

    if method == "POST" and path == "/api/geolocate":
        try:
            size = int(env.get("CONTENT_LENGTH") or "0")
            if size > 16384:
                return response("413 Payload Too Large", canonical({"error": "Request too large."}))
            raw_body = env["wsgi.input"].read(size) if size > 0 else b"{}"
            payload = json.loads(raw_body or b"{}")
            if not isinstance(payload, dict):
                raise ValueError("invalid payload")
        except (ValueError, TypeError):
            return response("400 Bad Request", canonical({"error": "Invalid JSON body."}))
        code, data = forward_geolocate(payload)
        status_text = (
            "200 OK"
            if code == 200
            else "403 Forbidden"
            if code == 403
            else "404 Not Found"
            if code == 404
            else "503 Service Unavailable"
            if code == 503
            else f"{code} Error"
        )
        return response(status_text, canonical(data))

    store = resolve_store(user, id_token)
    uid = user.get("uid", "")

    if path == "/profile" and method == "POST":
        try:
            size = int(env.get("CONTENT_LENGTH") or "0")
            if not 0 < size <= 8192:
                return response("400 Bad Request")
            payload = json.loads(env["wsgi.input"].read(size))
            if not isinstance(payload, dict):
                raise ValueError("invalid profile")
            name = str(payload.get("name") or "").strip()
            email = str(payload.get("email") or "").strip()
            if len(name) > 120 or len(email) > 254:
                raise ValueError("profile field too long")
            if email and ("@" not in email or "." not in email.split("@")[-1]):
                raise ValueError("invalid email")
            existing = store.get_profile(uid)
            resolved_email = (
                email
                if "email" in payload
                else (existing.get("email") or user.get("email") or "")
            )
            if not resolved_email and user.get("email"):
                resolved_email = user.get("email")
            merged = {
                "name": name or existing.get("name") or user.get("name") or "",
                "email": resolved_email,
                "phone": user.get("phone_number") or existing.get("phone") or "",
                "provider": (
                    "phone"
                    if user.get("phone_number") and not user.get("email")
                    else "google"
                ),
            }
            store.save_profile(uid, merged)
            return response("200 OK", canonical({"uid": uid, **merged}))
        except (ValueError, KeyError, TypeError):
            return response("400 Bad Request")

    if path == "/account" and method == "DELETE":
        store.delete_profile(uid)
        auth_deleted = False
        try:
            firebase_auth.delete_user(uid, app=_ensure_firebase_app())
            auth_deleted = True
        except Exception:
            pass
        return response("200 OK", canonical({"deleted": True, "authDeleted": auth_deleted}))

    if method == "GET" and path == "/me":
        saved = store.get_profile(uid)
        is_adm = (
            store.is_admin_user(saved)
            if isinstance(store, FirestoreRestStore)
            else bool(user.get("admin") is True or saved.get("role") == "admin")
        )
        return response(
            "200 OK",
            canonical(
                {
                    "uid": uid,
                    "name": saved.get("name") or user.get("name") or "",
                    "email": user.get("email") or saved.get("email") or "",
                    "phone": user.get("phone_number") or saved.get("phone") or "",
                    "role": "admin" if is_adm else (saved.get("role") or "researcher"),
                }
            ),
        )

    if path == "/patches" and method == "GET":
        return response("200 OK", canonical(store.list_patches()))

    if path == "/visits" and method == "GET":
        return response(
            "200 OK",
            canonical(sorted(store.list(), key=lambda v: v["at"], reverse=True)),
        )
    if not path.startswith("/visits/"):
        return response("404 Not Found")
    try:
        key = str(uuid.UUID(path[len("/visits/") :]))
        if method == "GET":
            body = store.get(key)
            return response("200 OK", body) if body else response("404 Not Found")
        if method != "PUT":
            return response("405 Method Not Allowed")
        size = int(env.get("CONTENT_LENGTH") or "0")
        if not 0 < size <= MAX_BODY:
            return response("413 Payload Too Large")
        v = json.loads(env["wsgi.input"].read(size))
        accepted = store.put(key, canonical(v), validate(v, key))
        if not accepted:
            if getattr(store, "last_transient_error", False):
                print(
                    f"[PUT /visits/{key}] transient store failure -> 503 Service Unavailable",
                    flush=True,
                )
                return response("503 Service Unavailable")
            print(f"[PUT /visits/{key}] rejected by store.put -> 409 Conflict", flush=True)
            return response("409 Conflict")
        return response("204 No Content")
    except (
        ValueError,
        KeyError,
        TypeError,
        AttributeError,
        OverflowError,
        binascii.Error,
    ) as err:
        print(f"[PUT /visits/{key}] 400 Bad Request: {err}", flush=True)
        return response("400 Bad Request", canonical({"error": str(err)}))


if __name__ == "__main__":
    from wsgiref.simple_server import make_server

    cfg = firebase_web_config()
    if not cfg.get("projectId"):
        raise SystemExit(
            "Configure firebase-applet-config.json or FIREBASE_PROJECT_ID before starting the dashboard."
        )
    host = os.getenv("HOST", "127.0.0.1")
    port = int(os.getenv("PORT", "8080"))
    db_label = cfg.get("firestoreDatabaseId") or "sqlite"
    print(
        f"AranyaScan dashboard listening on http://localhost:{port} (Firebase project: {cfg['projectId']}, Firestore DB: {db_label})",
        flush=True,
    )
    make_server(host, port, app).serve_forever()
