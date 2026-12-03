"""Exercise the Android upload contract, Firebase Auth, shared patches, atomic Firestore commits, and packaging."""

import base64
import io
import json
import os
import sqlite3
import tempfile
import threading
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

from backend.server import (
    ASSETS,
    ROOT,
    CloudStore,
    FirestoreRestStore,
    LocalStore,
    _from_fs_doc,
    app,
    canonical,
    validate,
)


class FakeFirestore:
    """Thread-safe in-memory Firestore REST simulator supporting atomic :commit with preconditions."""

    def __init__(self, doc_root):
        self.doc_root = doc_root
        self.lock = threading.Lock()
        self.docs = {}  # rel_path -> {"fields": dict, "updateTime": str}
        self.seq = 0
        self.queries = []
        self.fail_next_commit_status = None
        self.after_patch_get_hook = None

    def _next_ts(self):
        self.seq += 1
        return f"2026-12-03T00:00:{self.seq:02d}.000000Z"

    def _rel_from_name(self, name):
        prefix = self.doc_root
        if name.startswith(prefix):
            return name[len(prefix) :]
        return name

    def _matches_where(self, doc_data, where):
        if not where:
            return True
        if "fieldFilter" in where:
            ff = where["fieldFilter"]
            f_path = ff["field"]["fieldPath"]
            expected = ff["value"].get("stringValue")
            return doc_data.get(f_path) == expected
        if "compositeFilter" in where:
            cf = where["compositeFilter"]
            filters = cf.get("filters", [])
            return all(self._matches_where(doc_data, f) for f in filters)
        return True

    def req(self, method, rel_path, payload=None):
        if method == "POST" and rel_path == ":runQuery":
            with self.lock:
                sq = payload["structuredQuery"]
                self.queries.append(sq)
                coll = sq["from"][0]["collectionId"]
                where = sq.get("where")
                results = []
                for path_key, entry in self.docs.items():
                    if not path_key.startswith(f"/{coll}/"):
                        continue
                    doc_data = _from_fs_doc({"fields": entry["fields"]})
                    if not self._matches_where(doc_data, where):
                        continue
                    results.append(
                        {
                            "document": {
                                "name": self.doc_root + path_key,
                                "fields": dict(entry["fields"]),
                                "updateTime": entry["updateTime"],
                            }
                        }
                    )
                return 200, results

        if method == "GET":
            with self.lock:
                entry = self.docs.get(rel_path)
                if entry is not None:
                    res = (
                        200,
                        {
                            "name": self.doc_root + rel_path,
                            "fields": dict(entry["fields"]),
                            "updateTime": entry["updateTime"],
                        },
                    )
                elif rel_path.startswith("/visits/") or rel_path.startswith("/visit_media/"):
                    # Mirrors real Firestore rule `resource != null` returning 403 on missing private docs.
                    res = (403, {"error": {"message": "Permission denied"}})
                else:
                    res = (404, {})
            if rel_path.startswith("/patches/") and self.after_patch_get_hook:
                self.after_patch_get_hook(rel_path, res[0])
            return res

        if method == "PATCH":
            with self.lock:
                ts = self._next_ts()
                self.docs[rel_path] = {
                    "fields": dict(payload["fields"]),
                    "updateTime": ts,
                }
                return 200, {"fields": dict(payload["fields"]), "updateTime": ts}

        if method == "DELETE":
            with self.lock:
                self.docs.pop(rel_path, None)
                return 200, {}

        if method == "POST" and rel_path == ":commit":
            with self.lock:
                if self.fail_next_commit_status is not None:
                    code = self.fail_next_commit_status
                    self.fail_next_commit_status = None
                    return code, {"error": {"message": "Simulated commit failure"}}

                writes = payload.get("writes", [])
                # Validate all preconditions before mutating any document (strict atomicity).
                for w in writes:
                    target = self._rel_from_name(w["update"]["name"])
                    pre = w.get("currentDocument") or {}
                    cur = self.docs.get(target)
                    if "exists" in pre:
                        if pre["exists"] is False and cur is not None:
                            return 409, {"error": {"message": f"{target} already exists"}}
                        if pre["exists"] is True and cur is None:
                            return 400, {"error": {"message": f"{target} missing"}}
                    if "updateTime" in pre:
                        if cur is None or cur["updateTime"] != pre["updateTime"]:
                            return 409, {
                                "error": {"message": f"{target} updateTime mismatch"}
                            }

                # Apply all writes atomically.
                ts = self._next_ts()
                for w in writes:
                    target = self._rel_from_name(w["update"]["name"])
                    self.docs[target] = {
                        "fields": dict(w["update"]["fields"]),
                        "updateTime": ts,
                    }
                return 200, {"commitTime": ts, "writeResults": [{"updateTime": ts}] * len(writes)}

        return 500, {}


class SurveyRoundTrip(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.temp_dir = temp.name
        env = patch.dict(
            os.environ,
            {
                "FIELD_BUCKET": "",
                "FIELD_STORE": "sqlite",
                "FIELD_DB": temp.name + "/survey.db",
                "ALLOWED_EMAILS": "",
                "ALLOWED_PHONES": "",
                "FIREBASE_PROJECT_ID": "test-aranyascan-project",
            },
        )
        env.start()
        self.addCleanup(env.stop)

        def fake_verify(token, app=None):
            if token == "valid-google-token":
                return {
                    "uid": "user-123",
                    "email": "researcher@example.org",
                    "email_verified": True,
                }
            if token == "valid-phone-token":
                return {
                    "uid": "phone-user-456",
                    "phone_number": "+919876543210",
                }
            if token == "outsider-token":
                return {
                    "uid": "user-999",
                    "email": "visitor@example.org",
                    "email_verified": True,
                }
            if token == "admin-token":
                return {
                    "uid": "admin-001",
                    "email": "admin@example.org",
                    "email_verified": True,
                    "admin": True,
                }
            raise ValueError("Invalid Firebase ID token")

        ensure_patch = patch("backend.server._ensure_firebase_app", return_value=object())
        verify_patch = patch(
            "backend.server.firebase_auth.verify_id_token", side_effect=fake_verify
        )
        ensure_patch.start()
        verify_patch.start()
        self.addCleanup(ensure_patch.stop)
        self.addCleanup(verify_patch.stop)

        self.key = str(uuid.uuid4())
        self.record = dict(
            id=self.key,
            patch=str(uuid.uuid4()),
            at=1,
            phase="Baseline",
            source="Camera sweep",
            model="pilot",
            frames=18,
            review=True,
            cover=34,
            height=None,
            lat=12,
            lon=77,
            accuracy=8,
            photo=base64.b64encode((ASSETS / "shrub.jpg").read_bytes()).decode(),
            mask="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a57sAAAAASUVORK5CYII=",
        )

    def request(self, method, path, v=None, token="valid-google-token"):
        body = json.dumps(v).encode() if v is not None else b""
        env = {
            "PATH_INFO": path,
            "REQUEST_METHOD": method,
            "wsgi.input": io.BytesIO(body),
            "CONTENT_LENGTH": str(len(body)),
        }
        if token is not None:
            env["HTTP_AUTHORIZATION"] = "Bearer " + token
        status = []
        resp = b"".join(app(env, lambda s, h: status.append(int(s[:3]))))
        return status[0], resp

    def test_firebase_config_is_public(self):
        # Verify clean-checkout behavior with no local firebase-applet-config.json or .firebaserc.
        missing_cfg = Path(self.temp_dir) / "missing-firebase-applet-config.json"
        missing_rc = Path(self.temp_dir) / "missing-.firebaserc"
        with patch("backend.server.CONFIG_PATH", missing_cfg), patch(
            "backend.server.FIREBASERC_PATH", missing_rc
        ):
            code, raw = self.request("GET", "/firebase-config.json", token=None)
            self.assertEqual(code, 200)
            cfg = json.loads(raw)
            self.assertEqual(cfg.get("projectId"), "test-aranyascan-project")

    def test_cloud_build_packaging_and_assets(self):
        dockerfile = (ROOT / "cloud/gcp/Dockerfile").read_text(encoding="utf-8")
        dockerignore = (ROOT / ".dockerignore").read_text(encoding="utf-8")
        cloudbuild = (ROOT / "cloud/gcp/cloudbuild.yaml").read_text(encoding="utf-8")

        # Dockerfile must never depend on gitignored local Firebase config files.
        self.assertNotIn("firebase-applet-config.json", dockerfile)
        self.assertNotIn(".firebaserc", dockerfile)
        self.assertNotIn("!firebase-applet-config.json", dockerignore)
        self.assertNotIn("!.firebaserc", dockerignore)

        # Every static asset served by backend/server.py must be allowlisted and COPY'd.
        required_assets = [
            "index.html",
            "i18n.js",
            "field.js",
            "maps-bundle.js",
            "field.css",
            "shrub.jpg",
            "vanarekha.png",
            "google-sans.ttf",
            "google-sans-license.txt",
        ]
        for asset in required_assets:
            rel = f"mobile/app/src/main/assets/{asset}"
            self.assertIn(rel, dockerfile, f"Missing {rel} in cloud/gcp/Dockerfile")
            self.assertIn(f"!{rel}", dockerignore, f"Missing !{rel} in .dockerignore")

        # Cloud Build passes Firebase/Maps runtime env vars to Cloud Run.
        for var in (
            "FIREBASE_PROJECT_ID",
            "FIREBASE_API_KEY",
            "FIREBASE_AUTH_DOMAIN",
            "FIREBASE_APP_ID",
            "FIRESTORE_DATABASE",
            "GOOGLE_MAPS_CLIENT_KEY",
        ):
            self.assertIn(var, cloudbuild)

    def test_sync_and_auth_google_and_phone(self):
        path = "/visits/" + self.key
        self.assertEqual(self.request("PUT", path, self.record, token=None)[0], 401)
        self.assertEqual(self.request("PUT", path, self.record, token="wrong")[0], 401)
        self.assertEqual(self.request("GET", "/patches", token=None)[0], 401)

        code, me = self.request("GET", "/me", token="valid-google-token")
        self.assertEqual(code, 200)
        self.assertEqual(json.loads(me)["email"], "researcher@example.org")

        code, me_phone = self.request("GET", "/me", token="valid-phone-token")
        self.assertEqual(code, 200)
        self.assertEqual(json.loads(me_phone)["phone"], "+919876543210")

        code, saved_prof = self.request(
            "POST",
            "/profile",
            {"name": "Aarav Sharma", "email": "aarav@example.org"},
            token="valid-phone-token",
        )
        self.assertEqual(code, 200)
        self.assertEqual(json.loads(saved_prof)["name"], "Aarav Sharma")

        code, me_enriched = self.request("GET", "/me", token="valid-phone-token")
        self.assertEqual(code, 200)
        enriched = json.loads(me_enriched)
        self.assertEqual(enriched["name"], "Aarav Sharma")
        self.assertEqual(enriched["email"], "aarav@example.org")
        self.assertEqual(enriched["phone"], "+919876543210")

        for _ in range(2):
            self.assertEqual(
                self.request("PUT", path, self.record, token="valid-phone-token")[0],
                204,
            )
        self.assertEqual(
            self.request("PUT", path, dict(self.record, cover=12), token="valid-phone-token")[0],
            409,
        )
        # Owner can read full visit and list own visits.
        self.assertEqual(
            json.loads(self.request("GET", path, token="valid-phone-token")[1]),
            self.record,
        )
        items = json.loads(self.request("GET", "/visits", token="valid-phone-token")[1])
        self.assertEqual(len(items), 1)
        self.assertNotIn("photo", items[0])
        self.assertEqual(
            self.request("PUT", path, dict(self.record, cover=-1), token="valid-phone-token")[0],
            400,
        )

        # Second researcher sees shared patch coordinates via /patches, but cannot read private visit/photo.
        p_code, p_raw = self.request("GET", "/patches", token="valid-google-token")
        self.assertEqual(p_code, 200)
        shared_patches = json.loads(p_raw)
        self.assertEqual(len(shared_patches), 1)
        self.assertEqual(shared_patches[0]["id"], self.record["patch"])
        self.assertEqual(shared_patches[0]["lat"], 12)
        self.assertEqual(shared_patches[0]["lon"], 77)
        self.assertEqual(shared_patches[0]["visitCount"], 1)
        self.assertNotIn("photo", shared_patches[0])
        self.assertEqual(
            self.request("GET", path, token="valid-google-token")[0], 404
        )
        self.assertEqual(
            json.loads(self.request("GET", "/visits", token="valid-google-token")[1]),
            [],
        )

        # Legacy SQLite visit with unknown owner is hidden from researchers but visible to admins.
        legacy_key = str(uuid.uuid4())
        legacy_rec = dict(self.record, id=legacy_key, patch=str(uuid.uuid4()), at=2)
        legacy_meta = validate(legacy_rec, legacy_key)
        with sqlite3.connect(os.environ["FIELD_DB"]) as db:
            db.execute(
                "INSERT INTO visits VALUES(?,?,?)",
                (legacy_key, canonical(legacy_rec), canonical(legacy_meta)),
            )
        self.assertEqual(
            self.request("GET", "/visits/" + legacy_key, token="valid-google-token")[0],
            404,
        )
        self.assertEqual(
            self.request("GET", "/visits/" + legacy_key, token="admin-token")[0],
            200,
        )
        # Both researchers still see the legacy patch coordinates on the shared map.
        shared_after = json.loads(
            self.request("GET", "/patches", token="valid-google-token")[1]
        )
        self.assertEqual(len(shared_after), 2)

    def test_cloud_store_shared_patches_and_owner_scoped_visits(self):
        from google.api_core.exceptions import NotFound, PreconditionFailed

        blobs = {}

        class FakeBlob:
            def __init__(self, name):
                self.name = name
                self.metadata = None

            def upload_from_string(self, data, content_type=None, if_generation_match=None):
                if if_generation_match == 0 and self.name in blobs:
                    raise PreconditionFailed("exists")
                blobs[self.name] = {
                    "data": data if isinstance(data, bytes) else data.encode(),
                    "metadata": dict(self.metadata or {}),
                }

            def reload(self):
                if self.name not in blobs:
                    raise NotFound("missing")
                self.metadata = dict(blobs[self.name]["metadata"])

            def download_as_bytes(self):
                if self.name not in blobs:
                    raise NotFound("missing")
                return blobs[self.name]["data"]

            def delete(self):
                if self.name not in blobs:
                    raise NotFound("missing")
                del blobs[self.name]

        class FakeBucket:
            def blob(self, name):
                return FakeBlob(name)

            def list_blobs(self, prefix=""):
                out = []
                for name, entry in blobs.items():
                    if name.startswith(prefix):
                        b = FakeBlob(name)
                        b.metadata = dict(entry["metadata"])
                        out.append(b)
                return out

        class FakeStorageClient:
            def bucket(self, _name):
                return FakeBucket()

        with patch.dict(
            os.environ, {"FIELD_STORE": "", "FIELD_BUCKET": "test-bucket"}
        ), patch("google.cloud.storage.Client", return_value=FakeStorageClient()):
            store1 = CloudStore({"uid": "researcher-1"})
            store2 = CloudStore({"uid": "researcher-2"})
            admin_store = CloudStore({"uid": "admin-1", "admin": True})

            meta1 = validate(self.record, self.key)
            body1 = canonical(self.record)
            self.assertTrue(store1.put(self.key, body1, meta1))
            self.assertTrue(store1.put(self.key, body1, meta1))
            # Another researcher cannot claim the same visit ID.
            self.assertFalse(store2.put(self.key, body1, meta1))

            # Owner reads visit & photo; second researcher cannot read private visit/photo.
            self.assertIsNotNone(store1.get(self.key))
            self.assertEqual(len(store1.list()), 1)
            self.assertIsNone(store2.get(self.key))
            self.assertEqual(store2.list(), [])

            # Second researcher DOES see shared patch coordinates via list_patches().
            patches_for_r2 = store2.list_patches()
            self.assertEqual(len(patches_for_r2), 1)
            self.assertEqual(patches_for_r2[0]["id"], self.record["patch"])
            self.assertEqual(patches_for_r2[0]["lat"], 12)
            self.assertEqual(patches_for_r2[0]["lon"], 77)
            self.assertNotIn("photo", patches_for_r2[0])

            # Legacy blob without ownerId is admin-only for visit reads.
            legacy_key = str(uuid.uuid4())
            legacy_rec = dict(self.record, id=legacy_key, patch=str(uuid.uuid4()), at=5)
            blobs[f"visits/{legacy_key}.json"] = {
                "data": canonical(legacy_rec),
                "metadata": {"visit": canonical(validate(legacy_rec, legacy_key)).decode()},
            }
            self.assertIsNone(store2.get(legacy_key))
            self.assertIsNotNone(admin_store.get(legacy_key))

    def test_allowlist_restriction(self):
        with patch.dict(
            os.environ,
            {
                "ALLOWED_EMAILS": "researcher@example.org",
                "ALLOWED_PHONES": "+919876543210",
            },
        ):
            self.assertEqual(self.request("GET", "/me", token="valid-google-token")[0], 200)
            self.assertEqual(self.request("GET", "/me", token="valid-phone-token")[0], 200)
            self.assertEqual(
                self.request("GET", "/me", token="outsider-token")[0], 403
            )

    def test_firestore_atomic_commit_retry_and_shared_patches(self):
        store1 = FirestoreRestStore(
            "demo-aranyascan",
            "aranyascan-db",
            "token-1",
            {"uid": "user-123", "email": "researcher@example.org", "email_verified": True},
        )
        store2 = FirestoreRestStore(
            "demo-aranyascan",
            "aranyascan-db",
            "token-2",
            {"uid": "user-456", "email": "second@example.org", "email_verified": True},
        )
        fs = FakeFirestore(store1.doc_root)

        with patch.object(store1, "_req", side_effect=fs.req), patch.object(
            store2, "_req", side_effect=fs.req
        ):
            store1.save_profile(
                "user-123", {"name": "Dr. Aarav Sharma", "email": "aarav@atree.org"}
            )
            prof = store1.get_profile("user-123")
            self.assertEqual(prof["name"], "Dr. Aarav Sharma")
            self.assertEqual(prof["role"], "researcher")

            # 1. Baseline upload commits patch, visit, and visit_media atomically.
            meta1 = validate(self.record, self.key)
            body1 = json.dumps(self.record).encode()
            self.assertTrue(store1.put(self.key, body1, meta1))
            # Idempotent retry does not fail or double-increment visitCount.
            self.assertTrue(store1.put(self.key, body1, meta1))
            patch_doc = _from_fs_doc(fs.docs[f"/patches/{self.record['patch']}"])
            self.assertEqual(patch_doc["visitCount"], 1)
            self.assertEqual(patch_doc["latestVisitId"], self.key)

            # 2. Second researcher on another device sees the shared patch coordinates,
            #    cannot read researcher 1's private visits, and cannot overwrite researcher 1's patch.
            r2_patches = store2.list_patches()
            self.assertEqual(len(r2_patches), 1)
            self.assertEqual(r2_patches[0]["id"], self.record["patch"])
            self.assertEqual(r2_patches[0]["lat"], 12)
            self.assertEqual(r2_patches[0]["lon"], 77)
            self.assertEqual(r2_patches[0]["visitCount"], 1)
            self.assertEqual(store2.list(), [])

            key_foreign = str(uuid.uuid4())
            rec_foreign = dict(self.record, id=key_foreign, at=2, phase="Regrowth", cover=18)
            self.assertFalse(
                store2.put(
                    key_foreign,
                    json.dumps(rec_foreign).encode(),
                    validate(rec_foreign, key_foreign),
                )
            )
            self.assertFalse(store2.last_transient_error)

            # Researcher 2 can upload their own observation at the same shared location as a new patch,
            # and Researcher 1 sees both patches on the shared map.
            r2_patch_id = str(uuid.uuid4())
            r2_visit_id = str(uuid.uuid4())
            r2_rec = dict(
                self.record, id=r2_visit_id, patch=r2_patch_id, at=3, phase="Regrowth", cover=22
            )
            self.assertTrue(
                store2.put(
                    r2_visit_id, json.dumps(r2_rec).encode(), validate(r2_rec, r2_visit_id)
                )
            )
            self.assertEqual(len(store1.list_patches()), 2)

            # 3. Simulated commit failure on owner's follow-up visit leaves both visit AND summary untouched;
            #    subsequent retry cleanly commits both and increments visitCount to 2.
            key2 = str(uuid.uuid4())
            rec2 = dict(self.record, id=key2, at=2, phase="Regrowth", cover=18)
            meta2 = validate(rec2, key2)
            body2 = json.dumps(rec2).encode()

            fs.fail_next_commit_status = 503
            self.assertFalse(store1.put(key2, body2, meta2))
            self.assertTrue(store1.last_transient_error)
            self.assertNotIn(f"/visits/{key2}", fs.docs)
            self.assertNotIn(f"/visit_media/{key2}", fs.docs)
            self.assertEqual(
                _from_fs_doc(fs.docs[f"/patches/{self.record['patch']}"])["visitCount"],
                1,
            )

            # Retry recovers cleanly: owner's follow-up atomically increments visitCount to 2.
            self.assertTrue(store1.put(key2, body2, meta2))
            self.assertFalse(store1.last_transient_error)
            patch_doc2 = _from_fs_doc(fs.docs[f"/patches/{self.record['patch']}"])
            self.assertEqual(patch_doc2["visitCount"], 2)
            self.assertEqual(patch_doc2["latestPhase"], "Regrowth")
            self.assertEqual(patch_doc2["ownerId"], "user-123")
            self.assertEqual(
                _from_fs_doc(fs.docs[f"/visits/{key2}"])["ownerId"], "user-123"
            )
            # Another researcher attempting to reuse an existing visit ID gets conflict (False), not 503.
            self.assertFalse(store2.put(self.key, body1, meta1))
            self.assertFalse(store2.last_transient_error)

            full_loaded = json.loads(store1.get(self.key))
            self.assertEqual(full_loaded["photo"], self.record["photo"])
            self.assertEqual(full_loaded["researcherName"], "Dr. Aarav Sharma")

    def test_firestore_concurrent_uploads_on_same_patch(self):
        store_a1 = FirestoreRestStore(
            "demo-aranyascan", "aranyascan-db", "tok-a", {"uid": "user-a"}
        )
        store_a2 = FirestoreRestStore(
            "demo-aranyascan", "aranyascan-db", "tok-a", {"uid": "user-a"}
        )
        fs = FakeFirestore(store_a1.doc_root)
        patch_id = str(uuid.uuid4())

        # Part A: Two simultaneous visits racing to create a brand-new patch.
        barrier_new = threading.Barrier(2)
        used_new = threading.Event()

        def hook_new(_rel, code):
            if code == 404 and not used_new.is_set():
                try:
                    barrier_new.wait(timeout=3)
                finally:
                    used_new.set()

        fs.after_patch_get_hook = hook_new
        k1, k2 = str(uuid.uuid4()), str(uuid.uuid4())
        r1 = dict(self.record, id=k1, patch=patch_id, at=100, phase="Baseline", cover=20)
        r2 = dict(
            self.record, id=k2, patch=patch_id, at=200, phase="After clearance", cover=5
        )
        results = {}

        def upload(name, store, key, rec):
            with patch.object(store, "_req", side_effect=fs.req):
                results[name] = store.put(key, json.dumps(rec).encode(), validate(rec, key))

        t1 = threading.Thread(target=upload, args=("a", store_a1, k1, r1))
        t2 = threading.Thread(target=upload, args=("b", store_a2, k2, r2))
        t1.start()
        t2.start()
        t1.join(timeout=5)
        t2.join(timeout=5)

        self.assertTrue(results.get("a"))
        self.assertTrue(results.get("b"))
        p_after_new = _from_fs_doc(fs.docs[f"/patches/{patch_id}"])
        self.assertEqual(p_after_new["visitCount"], 2)
        self.assertEqual(p_after_new["updatedAt"], 200)
        self.assertEqual(p_after_new["latestPhase"], "After clearance")
        self.assertIn(f"/visits/{k1}", fs.docs)
        self.assertIn(f"/visits/{k2}", fs.docs)

        # Part B: Two simultaneous follow-up visits racing on the existing patch (same updateTime).
        barrier_existing = threading.Barrier(2)
        used_existing = threading.Event()

        def hook_existing(_rel, code):
            if code == 200 and not used_existing.is_set():
                try:
                    barrier_existing.wait(timeout=3)
                finally:
                    used_existing.set()

        fs.after_patch_get_hook = hook_existing
        k3, k4 = str(uuid.uuid4()), str(uuid.uuid4())
        r3 = dict(self.record, id=k3, patch=patch_id, at=300, phase="Regrowth", cover=42)
        r4 = dict(self.record, id=k4, patch=patch_id, at=250, phase="Regrowth", cover=31)
        results2 = {}

        def upload2(name, store, key, rec):
            with patch.object(store, "_req", side_effect=fs.req):
                results2[name] = store.put(
                    key, json.dumps(rec).encode(), validate(rec, key)
                )

        t3 = threading.Thread(target=upload2, args=("c", store_a1, k3, r3))
        t4 = threading.Thread(target=upload2, args=("d", store_a2, k4, r4))
        t3.start()
        t4.start()
        t3.join(timeout=5)
        t4.join(timeout=5)

        self.assertTrue(results2.get("c"))
        self.assertTrue(results2.get("d"))
        p_final = _from_fs_doc(fs.docs[f"/patches/{patch_id}"])
        self.assertEqual(p_final["visitCount"], 4)
        self.assertEqual(p_final["updatedAt"], 300)
        self.assertEqual(p_final["latestCover"], 42)
        self.assertIn(f"/visits/{k3}", fs.docs)
        self.assertIn(f"/visits/{k4}", fs.docs)

    def test_maps_config_and_geolocate_proxy(self):
        with patch.dict(
            os.environ,
            {
                "GOOGLE_MAPS_CLIENT_KEY": "test-client-key",
                "GOOGLE_MAPS_MAP_ID": "DEMO_MAP_ID",
                "GOOGLE_MAPS_API_KEY": "secret-server-key",
            },
        ):
            code, raw = self.request("GET", "/api/maps-config", token=None)
            self.assertEqual(code, 200)
            cfg = json.loads(raw)
            self.assertEqual(cfg["apiKey"], "test-client-key")
            self.assertEqual(cfg["mapId"], "DEMO_MAP_ID")
            self.assertTrue(cfg["hasServerGeolocation"])
            self.assertNotIn("secret-server-key", raw.decode())

            self.assertEqual(
                self.request("POST", "/api/geolocate", {"considerIp": True}, token=None)[0],
                401,
            )
            with patch(
                "backend.server.forward_geolocate",
                return_value=(
                    200,
                    {"location": {"lat": 12.97, "lng": 77.59}, "accuracy": 25.0},
                ),
            ):
                g_code, g_raw = self.request(
                    "POST",
                    "/api/geolocate",
                    {"considerIp": True},
                    token="valid-google-token",
                )
                self.assertEqual(g_code, 200)
                parsed = json.loads(g_raw)
                self.assertEqual(parsed["location"]["lat"], 12.97)
                self.assertEqual(parsed["accuracy"], 25.0)

    def test_delete_account_endpoint(self):
        self.assertEqual(self.request("DELETE", "/account", token=None)[0], 401)
        code, _ = self.request(
            "POST",
            "/profile",
            {"name": "Temp Researcher", "email": "temp@example.org"},
            token="valid-phone-token",
        )
        self.assertEqual(code, 200)
        with patch("backend.server.firebase_auth.delete_user") as mock_del:
            del_code, del_raw = self.request(
                "DELETE", "/account", token="valid-phone-token"
            )
            self.assertEqual(del_code, 200)
            self.assertTrue(json.loads(del_raw)["deleted"])
            mock_del.assert_called_once()
        me_code, me_raw = self.request("GET", "/me", token="valid-phone-token")
        self.assertEqual(me_code, 200)
        self.assertEqual(json.loads(me_raw)["name"], "")

    def test_firestore_admin_alignment_and_optional_nulls(self):
        role_admin_store = FirestoreRestStore(
            "demo-aranyascan", "aranyascan-db", "t1", {"uid": "role-admin"}
        )
        fs = FakeFirestore(role_admin_store.doc_root)
        fs.docs["/users/role-admin"] = {
            "fields": {
                "uid": {"stringValue": "role-admin"},
                "role": {"stringValue": "admin"},
            },
            "updateTime": "2026-12-03T00:00:00.000000Z",
        }

        # 1. Admin via Firestore /users/{uid}.role == 'admin' runs unfiltered visit list query.
        with patch.object(role_admin_store, "_req", side_effect=fs.req):
            role_admin_store.list()
            self.assertNotIn("where", fs.queries[-1])

        # 2. Admin via custom claim admin=True writes role='admin' on create and lists unfiltered.
        claim_admin_store = FirestoreRestStore(
            "demo-aranyascan",
            "aranyascan-db",
            "t2",
            {"uid": "claim-admin", "admin": True},
        )
        with patch.object(claim_admin_store, "_req", side_effect=fs.req):
            claim_admin_store.save_profile("claim-admin", {"name": "Lead Admin"})
            self.assertEqual(
                _from_fs_doc(fs.docs["/users/claim-admin"])["role"], "admin"
            )
            claim_admin_store.list()
            self.assertNotIn("where", fs.queries[-1])

        # 3. Regular researcher never escalates to admin and strips None on optional non-numeric visit keys.
        res_store = FirestoreRestStore(
            "demo-aranyascan", "aranyascan-db", "t3", {"uid": "res-1"}
        )
        with patch.object(res_store, "_req", side_effect=fs.req):
            res_store.save_profile("res-1", {"name": "Field User"})
            self.assertEqual(_from_fs_doc(fs.docs["/users/res-1"])["role"], "researcher")
            res_store.list()
            self.assertIn("where", fs.queries[-1])
            rec_with_nulls = dict(
                self.record, identificationReason=None, identity=None, hasCloseup=None
            )
            meta = validate(rec_with_nulls, self.key)
            self.assertTrue(
                res_store.put(self.key, json.dumps(rec_with_nulls).encode(), meta)
            )
            saved_visit = _from_fs_doc(fs.docs[f"/visits/{self.key}"])
            self.assertNotIn("identificationReason", saved_visit)
            self.assertNotIn("identity", saved_visit)
            self.assertNotIn("hasCloseup", saved_visit)

            # 4. Physical map source validates and stores cleanly (with and without optional cover).
            map_key = str(uuid.uuid4())
            map_rec = dict(
                self.record,
                id=map_key,
                patch=str(uuid.uuid4()),
                source="Physical map",
                model="physical-map-georef-v1",
                lat=11.9876,
                lon=76.5432,
                accuracy=15.0,
                review=True,
                identity="likely_lantana",
                cover=25.0,
            )
            map_meta = validate(map_rec, map_key)
            self.assertEqual(map_meta["source"], "Physical map")
            self.assertTrue(
                res_store.put(map_key, json.dumps(map_rec).encode(), map_meta)
            )

            map_key_no_cover = str(uuid.uuid4())
            map_rec_no_cover = dict(
                map_rec, id=map_key_no_cover, patch=str(uuid.uuid4()), cover=None
            )
            map_meta_no_cover = validate(map_rec_no_cover, map_key_no_cover)
            self.assertEqual(map_meta_no_cover["source"], "Physical map")
            self.assertTrue(
                res_store.put(
                    map_key_no_cover,
                    json.dumps(map_rec_no_cover).encode(),
                    map_meta_no_cover,
                )
            )


if __name__ == "__main__":
    unittest.main()
