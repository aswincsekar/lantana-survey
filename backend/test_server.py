"""Exercise the Android upload contract, Firebase Google & Phone OTP verification, and dashboard reads."""

import base64
import io
import json
import os
import tempfile
import unittest
import uuid
from unittest.mock import patch

from backend.server import ASSETS, FirestoreRestStore, _from_fs_doc, _to_fs_val, app, validate


class SurveyRoundTrip(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        env = patch.dict(
            os.environ,
            {
                "FIELD_BUCKET": "",
                "FIELD_STORE": "sqlite",
                "FIELD_DB": temp.name + "/survey.db",
                "ALLOWED_EMAILS": "",
                "ALLOWED_PHONES": "",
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
        code, raw = self.request("GET", "/firebase-config.json", token=None)
        self.assertEqual(code, 200)
        cfg = json.loads(raw)
        self.assertIn("projectId", cfg)

    def test_sync_and_auth_google_and_phone(self):
        path = "/visits/" + self.key
        self.assertEqual(self.request("PUT", path, self.record, token=None)[0], 401)
        self.assertEqual(self.request("PUT", path, self.record, token="wrong")[0], 401)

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
            self.request("PUT", path, dict(self.record, cover=12))[0], 409
        )
        self.assertEqual(json.loads(self.request("GET", path)[1]), self.record)
        items = json.loads(self.request("GET", "/visits")[1])
        self.assertEqual(len(items), 1)
        self.assertNotIn("photo", items[0])
        self.assertEqual(
            self.request("PUT", path, dict(self.record, cover=-1))[0], 400
        )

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

    def test_firestore_rest_store_roundtrip_and_repeat_visit(self):
        docs = {}

        def fake_req(method, rel_path, payload=None):
            if method == "POST" and rel_path == ":runQuery":
                return 200, [
                    {"document": {"fields": fields}}
                    for path_key, fields in docs.items()
                    if path_key.startswith("/visits/")
                ]
            if "?documentId=" in rel_path:
                coll, doc_id = rel_path.split("?documentId=", 1)
                doc_path = f"{coll}/{doc_id}"
                if doc_path in docs:
                    return 403, {}
                docs[doc_path] = payload["fields"]
                return 200, {"fields": docs[doc_path]}
            if method == "GET":
                if rel_path not in docs:
                    return 404, {}
                return 200, {"fields": docs[rel_path]}
            if method == "PATCH":
                docs[rel_path] = payload["fields"]
                return 200, {"fields": docs[rel_path]}
            return 500, {}

        store = FirestoreRestStore(
            "demo-aranyascan",
            "aranyascan-db",
            "token-1",
            {"uid": "user-123", "email": "researcher@example.org", "email_verified": True},
        )
        with patch.object(store, "_req", side_effect=fake_req):
            store.save_profile("user-123", {"name": "Dr. Aarav Sharma", "email": "aarav@atree.org"})
            prof = store.get_profile("user-123")
            self.assertEqual(prof["name"], "Dr. Aarav Sharma")
            self.assertEqual(prof["role"], "researcher")

            meta1 = validate(self.record, self.key)
            body1 = json.dumps(self.record).encode()
            self.assertTrue(store.put(self.key, body1, meta1))
            # Idempotent retry does not fail or double-increment visitCount
            self.assertTrue(store.put(self.key, body1, meta1))
            patch_doc = _from_fs_doc({"fields": docs[f"/patches/{self.record['patch']}"]})
            self.assertEqual(patch_doc["visitCount"], 1)

            # Follow-up Regrowth visit on the same patch increments visitCount to 2
            key2 = str(uuid.uuid4())
            rec2 = dict(self.record, id=key2, at=2, phase="Regrowth", cover=18)
            meta2 = validate(rec2, key2)
            self.assertTrue(store.put(key2, json.dumps(rec2).encode(), meta2))
            patch_doc2 = _from_fs_doc({"fields": docs[f"/patches/{self.record['patch']}"]})
            self.assertEqual(patch_doc2["visitCount"], 2)
            self.assertEqual(patch_doc2["latestPhase"], "Regrowth")
            self.assertEqual(len(store.list()), 2)
            full_loaded = json.loads(store.get(key2))
            self.assertEqual(full_loaded["photo"], self.record["photo"])
            self.assertEqual(full_loaded["researcherName"], "Dr. Aarav Sharma")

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
                return_value=(200, {"location": {"lat": 12.97, "lng": 77.59}, "accuracy": 25.0}),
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
            del_code, del_raw = self.request("DELETE", "/account", token="valid-phone-token")
            self.assertEqual(del_code, 200)
            self.assertTrue(json.loads(del_raw)["deleted"])
            mock_del.assert_called_once()
        me_code, me_raw = self.request("GET", "/me", token="valid-phone-token")
        self.assertEqual(me_code, 200)
        self.assertEqual(json.loads(me_raw)["name"], "")

    def test_firestore_admin_alignment_and_optional_nulls(self):
        queries = []
        docs = {
            "/users/role-admin": {
                "uid": {"stringValue": "role-admin"},
                "role": {"stringValue": "admin"},
            }
        }

        def fake_req(method, rel_path, payload=None):
            if method == "POST" and rel_path == ":runQuery":
                queries.append(payload["structuredQuery"])
                return 200, []
            if "?documentId=" in rel_path:
                coll, doc_id = rel_path.split("?documentId=", 1)
                doc_path = f"{coll}/{doc_id}"
                if doc_path in docs:
                    return 409, {}
                docs[doc_path] = payload["fields"]
                return 200, {"fields": docs[doc_path]}
            if method == "GET":
                return (200, {"fields": docs[rel_path]}) if rel_path in docs else (404, {})
            if method == "PATCH":
                docs[rel_path] = payload["fields"]
                return 200, {"fields": docs[rel_path]}
            return 500, {}

        # 1. Admin via Firestore /users/{uid}.role == 'admin' runs unfiltered list query
        role_admin_store = FirestoreRestStore(
            "demo-aranyascan", "aranyascan-db", "t1", {"uid": "role-admin"}
        )
        with patch.object(role_admin_store, "_req", side_effect=fake_req):
            role_admin_store.list()
            self.assertNotIn("where", queries[-1])

        # 2. Admin via custom claim admin=True writes role='admin' on create and lists unfiltered
        claim_admin_store = FirestoreRestStore(
            "demo-aranyascan", "aranyascan-db", "t2", {"uid": "claim-admin", "admin": True}
        )
        with patch.object(claim_admin_store, "_req", side_effect=fake_req):
            claim_admin_store.save_profile("claim-admin", {"name": "Lead Admin"})
            self.assertEqual(
                _from_fs_doc({"fields": docs["/users/claim-admin"]})["role"], "admin"
            )
            claim_admin_store.list()
            self.assertNotIn("where", queries[-1])

        # 3. Regular researcher never escalates to admin and strips None on optional non-numeric visit keys
        res_store = FirestoreRestStore(
            "demo-aranyascan", "aranyascan-db", "t3", {"uid": "res-1"}
        )
        with patch.object(res_store, "_req", side_effect=fake_req):
            res_store.save_profile("res-1", {"name": "Field User"})
            self.assertEqual(
                _from_fs_doc({"fields": docs["/users/res-1"]})["role"], "researcher"
            )
            res_store.list()
            self.assertIn("where", queries[-1])
            rec_with_nulls = dict(
                self.record, identificationReason=None, identity=None, hasCloseup=None
            )
            meta = validate(rec_with_nulls, self.key)
            self.assertTrue(res_store.put(self.key, json.dumps(rec_with_nulls).encode(), meta))
            saved_visit = _from_fs_doc({"fields": docs[f"/visits/{self.key}"]})
            self.assertNotIn("identificationReason", saved_visit)
            self.assertNotIn("identity", saved_visit)
            self.assertNotIn("hasCloseup", saved_visit)

            # 4. Physical map source validates and stores cleanly (with and without optional cover)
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
            self.assertTrue(res_store.put(map_key, json.dumps(map_rec).encode(), map_meta))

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
