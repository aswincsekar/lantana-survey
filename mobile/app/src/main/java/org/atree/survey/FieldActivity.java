package org.atree.survey;

import android.Manifest;
import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.graphics.*;
import android.hardware.*;
import android.location.*;
import android.media.ExifInterface;
import android.net.Uri;
import android.os.*;
import android.util.Base64;
import android.webkit.*;
import android.widget.*;
import java.io.*;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.*;
import org.json.*;

public final class FieldActivity extends Activity implements LocationListener, SensorEventListener {
  WebView web;
  HandlerThread thread;
  Handler work, analysis;
  HandlerThread analysisThread;
  FrameLayout root;
  volatile ScanView scanView;
  String referenceVisit = "";
  volatile boolean active;
  Segmenter model;
  SweepCamera camera;
  Visits visits;
  Segmenter.Prediction best;
  SweepTrial trial;
  final ArrayList<Double> covers = new ArrayList<>(), heights = new ArrayList<>();
  Segmenter.Prediction preceding;
  int matches, inconsistent, supportedFrames, streak, closeFrames;
  Segmenter.Prediction supportedOverview, detailFrame;
  Location supportedLocation;
  Double supportedBearing;
  boolean closeup;
  long closeStarted;
  long started;
  volatile Location fix;
  volatile Double bearing;
  Location bestLocation;
  Double bestBearing;
  String patch, phase;
  volatile Double pendingImportLat, pendingImportLon, pendingImportAccuracy;
  volatile String pendingImportPatch = "", pendingImportPhase = "";
  volatile boolean scanning;
  boolean awaitingLocationPermission, resumeScan;
  LocationManager locations;
  SensorManager sensors;

  public void onCreate(Bundle saved) {
    super.onCreate(saved);
    thread = new HandlerThread("field-analysis");
    thread.start();
    work = new Handler(thread.getLooper());
    analysisThread = new HandlerThread("field-vision");
    analysisThread.start();
    analysis = new Handler(analysisThread.getLooper());
    visits = new Visits(this);
    JournalFileJob.schedule(this);
    locations = (LocationManager) getSystemService(LOCATION_SERVICE);
    sensors = (SensorManager) getSystemService(SENSOR_SERVICE);
    web = new WebView(this);
    web.setBackgroundColor(0xfff8faff);
    web.setFocusable(true);
    web.setFocusableInTouchMode(true);
    web.getSettings().setJavaScriptEnabled(true);
    web.getSettings().setDomStorageEnabled(true);
    web.getSettings().setCacheMode(WebSettings.LOAD_NO_CACHE);
    web.getSettings().setAllowContentAccess(false);
    web.getSettings().setAllowFileAccess(false);
    web.setWebViewClient(
        new WebViewClient() {
          @Override
          public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
            Uri uri = req.getUrl();
            String scheme = uri.getScheme();
            String host = uri.getHost();
            if ("data".equals(scheme) || "blob".equals(scheme)) return null;
            String path = uri.getPath();
            if ("fieldbook.invalid".equals(host)
                && "https".equals(scheme)
                && Arrays.asList(
                        "/index.html",
                        "/i18n.js",
                        "/field.js",
                        "/maps-bundle.js",
                        "/field.css",
                        "/shrub.jpg",
                        "/vanarekha.png",
                        "/google-sans.ttf")
                    .contains(path)) {
              String mime =
                  path.endsWith(".js")
                      ? "application/javascript"
                      : path.endsWith(".css")
                          ? "text/css"
                          : path.endsWith(".png")
                              ? "image/png"
                              : path.endsWith(".ttf")
                                  ? "font/ttf"
                                  : path.endsWith(".jpg") ? "image/jpeg" : "text/html";
              try {
                return new WebResourceResponse(
                    mime,
                    "UTF-8",
                    200,
                    "OK",
                    Collections.singletonMap("Cache-Control", "no-store"),
                    getAssets().open(path.substring(1)));
              } catch (IOException unavailable) {
                /* Fall through to local 404. */
              }
            }
            if (isAllowedNetworkOrigin(scheme, host)) return null;
            return new WebResourceResponse(
                "text/plain",
                "UTF-8",
                404,
                "Missing",
                Collections.emptyMap(),
                new ByteArrayInputStream(new byte[0]));
          }

          public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
            return true;
          }
        });
    web.addJavascriptInterface(new Bridge(), "Field");
    root = new FrameLayout(this);
    root.addView(web);
    setContentView(root);
    web.loadUrl("https://fieldbook.invalid/index.html");
    handleAuthIntent(getIntent());
    UploadJob.schedule(this);
  }

  protected void onNewIntent(Intent intent) {
    super.onNewIntent(intent);
    setIntent(intent);
    handleAuthIntent(intent);
  }

  void handleAuthIntent(Intent intent) {
    if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction())) return;
    Uri data = intent.getData();
    if (data == null
        || !"org.atree.survey".equals(data.getScheme())
        || !"auth".equals(data.getHost())) return;
    String rawParams = data.getEncodedFragment();
    if (rawParams == null || rawParams.isEmpty()) rawParams = data.getEncodedQuery();
    if (rawParams == null || rawParams.isEmpty()) return;
    Uri parsed = Uri.parse("https://auth.invalid/?" + rawParams);
    SharedPreferences prefs = getSharedPreferences("sync", 0);
    String expectedState = prefs.getString("pending_state", "");
    String pendingUrl = prefs.getString("pending_url", "");
    prefs.edit().remove("pending_state").remove("pending_url").apply();
    String state = parsed.getQueryParameter("state");
    String idToken = parsed.getQueryParameter("id_token");
    String refreshToken = parsed.getQueryParameter("refresh_token");
    String apiKey = parsed.getQueryParameter("api_key");
    String email = parsed.getQueryParameter("email");
    String phone = parsed.getQueryParameter("phone");
    String name = parsed.getQueryParameter("name");
    String provider = parsed.getQueryParameter("provider");
    if (expectedState.isEmpty()
        || !expectedState.equals(state)
        || pendingUrl.isEmpty()
        || idToken == null
        || idToken.isEmpty()
        || refreshToken == null
        || refreshToken.isEmpty()
        || apiKey == null
        || apiKey.isEmpty()) {
      message("Sign-in verification failed. Please try again.");
      return;
    }
    String cleanName = name == null ? "" : name.trim();
    String cleanEmail = email == null ? "" : email.trim();
    String cleanPhone = phone == null ? "" : phone.trim();
    String label =
        !cleanName.isEmpty()
            ? cleanName
            : (!cleanEmail.isEmpty() ? cleanEmail : cleanPhone);
    prefs
        .edit()
        .putString("url", pendingUrl)
        .putString("id_token", idToken)
        .putString("refresh_token", refreshToken)
        .putString("api_key", apiKey)
        .putString("name", cleanName)
        .putString("email", cleanEmail)
        .putString("phone", cleanPhone)
        .putString("provider", provider == null ? "" : provider)
        .putLong("expires_at", System.currentTimeMillis() + 50L * 60_000L)
        .remove("signed_out_fresh")
        .apply();
    UploadJob.schedule(this);
    work.post(
        () -> {
          UploadJob.syncPending(FieldActivity.this);
          fetchSharedPatchesFromServer();
        });
    js("if (typeof onNativeAuthComplete === 'function') onNativeAuthComplete();");
    message("Signed in" + (!label.isEmpty() ? " as " + label : "") + ".");
  }

  void js(String expression) {
    runOnUiThread(
        () -> {
          if (!isDestroyed()) web.evaluateJavascript(expression, null);
        });
  }

  void message(String text) {
    js("notice(" + JSONObject.quote(text) + ")");
  }

  void addPhotoCheck(JSONObject record) throws JSONException {
    if (record.has("identity")) return;
    JSONObject check = JournalFiles.readCheck(this, record.getString("id"));
    if (check != null) record.put("photoCheck", check);
  }

  class Bridge {
    @JavascriptInterface
    public String sweepFrame(String id, int index) {
      try {
        if (index < 0 || index > 99) return "";
        File folder =
            new File(JournalFiles.directory(FieldActivity.this), UUID.fromString(id).toString());
        File f = new File(folder, String.format(Locale.ROOT, "sweep/%03d.jpg", index));
        if (!f.isFile() || f.length() > 2000000) return "";
        return Base64.encodeToString(java.nio.file.Files.readAllBytes(f.toPath()), Base64.NO_WRAP);
      } catch (Exception unavailable) {
        return "";
      }
    }

    @JavascriptInterface
    public String sweepDepth(String id, int index, int width, int height) {
      try {
        File folder =
            new File(JournalFiles.directory(FieldActivity.this), UUID.fromString(id).toString());
        return SweepTrial.depthOverlay(folder, index, width, height);
      } catch (Exception unavailable) {
        return "";
      }
    }

    @JavascriptInterface
    public void photoDepth(String id) {
      work.post(
          () -> {
            String encodedMap = "";
            try {
              File map = PhotoDepth.generate(FieldActivity.this, id);
              encodedMap =
                  Base64.encodeToString(
                      java.nio.file.Files.readAllBytes(map.toPath()), Base64.NO_WRAP);
            } catch (Exception | LinkageError e) {
              android.util.Log.w("Fieldbook", "Photo depth unavailable", e);
            }
            js(
                "photoDepthResult("
                    + JSONObject.quote(id)
                    + ","
                    + JSONObject.quote(encodedMap)
                    + ")");
          });
    }

    @JavascriptInterface
    public void setupDepth() {
      runOnUiThread(
          () -> {
            try {
              if (com.google.ar.core.ArCoreApk.getInstance()
                      .requestInstall(FieldActivity.this, true)
                  == com.google.ar.core.ArCoreApk.InstallStatus.INSTALLED)
                message("Google Play Services for AR is ready. Start a sweep to check depth.");
            } catch (Exception unavailable) {
              message("AR setup unavailable on this device.");
            }
          });
    }

    @JavascriptInterface
    public String visits() {
      try {
        JSONArray saved = visits.list();
        for (int i = 0; i < saved.length(); i++) addPhotoCheck(saved.getJSONObject(i));
        android.util.Log.i("Fieldbook", "Journal loaded, visits=" + saved.length());
        return saved.toString();
      } catch (Exception e) {
        return "[]";
      }
    }

    @JavascriptInterface
    public String sharedPatches() {
      try {
        String cached = getSharedPreferences("sync", 0).getString("shared_patches_cache", "[]");
        return new JSONArray(cached).toString();
      } catch (Exception e) {
        return "[]";
      }
    }

    @JavascriptInterface
    public void refreshSharedPatches() {
      work.post(() -> fetchSharedPatchesFromServer());
    }

    @JavascriptInterface
    public String visit(String id) {
      try {
        JSONObject record = visits.read(id);
        if (record == null) return "null";
        addPhotoCheck(record);
        try {
          JSONObject comparison =
              SweepTrial.display(
                  new File(
                      JournalFiles.directory(FieldActivity.this), UUID.fromString(id).toString()));
          if (comparison != null) record.put("sweepTrial", comparison);
        } catch (Exception unavailable) {
          android.util.Log.w("Fieldbook", "Sweep comparison unavailable", unavailable);
        }
        return record.toString();
      } catch (Exception e) {
        return "null";
      }
    }

    @JavascriptInterface
    public void scan(String previous, String stage, String visitId) {
      runOnUiThread(
          () -> {
            if (scanning) return;
            if (!Arrays.asList("Baseline", "After clearance", "Regrowth").contains(stage)) return;
            referenceVisit = visitId;
            patch =
                previous.isEmpty()
                    ? UUID.randomUUID().toString()
                    : UUID.fromString(previous).toString();
            phase = stage;
            if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED
                || (!awaitingLocationPermission
                    && checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)
                        != PackageManager.PERMISSION_GRANTED)) {
              awaitingLocationPermission = true;
              requestPermissions(
                  new String[] {
                    Manifest.permission.CAMERA,
                    Manifest.permission.ACCESS_FINE_LOCATION,
                    Manifest.permission.ACCESS_COARSE_LOCATION
                  },
                  9);
            } else begin();
          });
    }

    @JavascriptInterface
    public void cancel() {
      work.post(
          () -> {
            stopCamera();
            js("home()");
          });
    }

    @JavascriptInterface
    public void pick() {
      runOnUiThread(
          () -> {
            if (scanning) return;
            pendingImportLat = null;
            pendingImportLon = null;
            pendingImportAccuracy = null;
            pendingImportPatch = "";
            pendingImportPhase = "";
            startActivityForResult(
                new Intent(Intent.ACTION_OPEN_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE)
                    .setType("image/*"),
                41);
          });
    }

    @JavascriptInterface
    public void pickAt(
        double lat, double lon, double accuracy, String targetPatch, String targetPhase) {
      runOnUiThread(
          () -> {
            if (scanning) return;
            if (!Double.isFinite(lat)
                || !Double.isFinite(lon)
                || lat < -90
                || lat > 90
                || lon < -180
                || lon > 180) return;
            pendingImportLat = lat;
            pendingImportLon = lon;
            pendingImportAccuracy =
                Double.isFinite(accuracy) && accuracy >= 0 && accuracy <= 1000000
                    ? accuracy
                    : 15.0;
            pendingImportPatch = targetPatch != null ? targetPatch.trim() : "";
            pendingImportPhase =
                targetPhase != null
                        && Arrays.asList("Baseline", "After clearance", "Regrowth")
                            .contains(targetPhase)
                    ? targetPhase
                    : "";
            startActivityForResult(
                new Intent(Intent.ACTION_OPEN_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE)
                    .setType("image/*"),
                41);
          });
    }

    @JavascriptInterface
    public void pickPhysicalMap() {
      runOnUiThread(
          () -> {
            if (scanning) return;
            startActivityForResult(
                new Intent(Intent.ACTION_OPEN_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE)
                    .setType("image/*"),
                42);
          });
    }

    @JavascriptInterface
    public void saveMapImports(String rawJson) {
      work.post(
          () -> {
            int saved = 0;
            try {
              JSONArray items = new JSONArray(rawJson);
              File rootDir = JournalFiles.directory(FieldActivity.this);
              for (int i = 0; i < items.length() && i < 100; i++) {
                JSONObject item = items.getJSONObject(i);
                String id = UUID.fromString(item.getString("id")).toString();
                double lat = item.getDouble("lat");
                double lon = item.getDouble("lon");
                double acc = item.optDouble("accuracy", 15.0);
                if (!Double.isFinite(lat)
                    || !Double.isFinite(lon)
                    || lat < -90
                    || lat > 90
                    || lon < -180
                    || lon > 180) continue;
                String patchId = item.optString("patch", "").trim();
                if (patchId.isEmpty()) {
                  String matched = findNearestPatchId(lat, lon, 25.0);
                  patchId = matched != null ? matched : UUID.randomUUID().toString();
                } else {
                  patchId = UUID.fromString(patchId).toString();
                }
                String phaseStr = item.optString("phase", "Baseline");
                if (!Arrays.asList("Baseline", "After clearance", "Regrowth").contains(phaseStr))
                  phaseStr = "Baseline";
                String photoB64 = item.optString("photo", "");
                String maskB64 = item.optString("mask", "");
                if (photoB64.length() < 16 || maskB64.length() < 16) continue;

                JSONObject meta = new JSONObject();
                meta.put("id", id)
                    .put("patch", patchId)
                    .put("at", item.optLong("at", System.currentTimeMillis() + i))
                    .put("phase", phaseStr)
                    .put("source", "Physical map")
                    .put("identity", item.optString("identity", "likely_lantana"))
                    .put("frames", 1)
                    .put("model", item.optString("model", "physical-map-georef-v1"))
                    .put("review", true)
                    .put("lat", lat)
                    .put("lon", lon)
                    .put("accuracy", Math.max(1.0, Math.min(Double.isFinite(acc) ? acc : 15.0, 1000000.0)));
                if (item.has("cover") && !item.isNull("cover")) {
                  double cov = item.getDouble("cover");
                  if (Double.isFinite(cov) && cov >= 0 && cov <= 100) meta.put("cover", cov);
                } else {
                  meta.put("cover", JSONObject.NULL);
                }
                meta.put("height", JSONObject.NULL);
                visits.save(meta, photoB64, maskB64, null);
                try {
                  JournalFiles.write(rootDir, visits, id, false);
                } catch (Exception ignored) {
                }
                saved++;
              }
              if (saved > 0) {
                UploadJob.schedule(FieldActivity.this);
                UploadJob.syncPending(FieldActivity.this);
                fetchSharedPatchesFromServer();
              }
              final int count = saved;
              js(
                  "if (typeof onNativeMapImportsSaved === 'function') onNativeMapImportsSaved("
                      + count
                      + ");");
            } catch (Exception e) {
              android.util.Log.e("Fieldbook", "Physical map import save failed", e);
              js("if (typeof onNativeMapImportsSaved === 'function') onNativeMapImportsSaved(-1);");
            }
          });
    }

    @JavascriptInterface
    public void example() {
      work.post(
          () -> {
            if (scanning) return;
            try (InputStream in = getAssets().open("shrub.jpg")) {
              ensureModel();
              long start = SystemClock.elapsedRealtime();
              Segmenter.Prediction p = model.predict(BitmapFactory.decodeStream(in));
              android.util.Log.i(
                  "Fieldbook",
                  String.format(
                      Locale.US,
                      "Sample inference: %.1f%% cover, %dx%d mask, %d ms",
                      p.cover,
                      p.mask.getWidth(),
                      p.mask.getHeight(),
                      SystemClock.elapsedRealtime() - start));
              js(
                  "exampleResult("
                      + JSONObject.quote(encoded(p.frame, false))
                      + ","
                      + JSONObject.quote(p.eligible ? encoded(p.mask, true) : "")
                      + ","
                      + (p.eligible ? Double.toString(p.cover) : "null")
                      + ")");
            } catch (Exception e) {
              android.util.Log.e("Fieldbook", "Sample inference failed", e);
              message("Sample analysis failed.");
            }
          });
    }

    @JavascriptInterface
    public void setup() {
      runOnUiThread(() -> syncDialog());
    }

    @JavascriptInterface
    public void startAuth(
        String endpointInput,
        String mode,
        String phoneNumber,
        String fullName,
        String email,
        String tab) {
      runOnUiThread(
          () -> launchBrowserAuth(endpointInput, mode, phoneNumber, fullName, email, tab));
    }

    @JavascriptInterface
    public String syncStatus() {
      try {
        SharedPreferences prefs = getSharedPreferences("sync", 0);
        String endpoint = prefs.getString("url", "http://localhost:8081");
        String refresh = prefs.getString("refresh_token", "");
        String name = prefs.getString("name", "");
        String email = prefs.getString("email", "");
        String phone = prefs.getString("phone", "");
        String provider = prefs.getString("provider", "");
        String identity = !name.isEmpty() ? name : (!email.isEmpty() ? email : phone);
        int pendingCount = visits != null ? visits.pendingCount() : 0;
        String lastSyncError = prefs.getString("last_sync_error", "");
        return new JSONObject()
            .put("signedIn", !endpoint.isEmpty() && !refresh.isEmpty())
            .put("url", endpoint)
            .put("name", name)
            .put("email", email)
            .put("phone", phone)
            .put("provider", provider)
            .put("identity", identity)
            .put("pendingCount", pendingCount)
            .put("lastSyncError", lastSyncError)
            .toString();
      } catch (Exception e) {
        return "{\"signedIn\":false,\"url\":\"http://localhost:8081\",\"name\":\"\",\"email\":\"\",\"phone\":\"\",\"provider\":\"\",\"identity\":\"\",\"pendingCount\":0,\"lastSyncError\":\"\"}";
      }
    }

    @JavascriptInterface
    public void syncNow() {
      message("Syncing visits to Cloud Firestore…");
      work.post(
          () -> {
            UploadJob.SyncOutcome out = UploadJob.syncPending(FieldActivity.this);
            fetchSharedPatchesFromServer();
            if (out.uploaded > 0 && out.remaining == 0) {
              message("Synced " + out.uploaded + (out.uploaded == 1 ? " visit" : " visits") + " to Cloud Firestore.");
            } else if (out.uploaded > 0) {
              message(
                  "Synced "
                      + out.uploaded
                      + " visits ("
                      + out.remaining
                      + " remaining"
                      + (out.error.isEmpty() ? "" : " · " + out.error)
                      + ").");
            } else if (out.remaining == 0) {
              message("All visits are already synced to Cloud Firestore.");
            } else {
              message(out.error.isEmpty() ? "Sync failed. Check server connection." : out.error);
            }
            js("if (typeof settings === 'function' && currentPage === 'settings') settings();");
          });
    }

    @JavascriptInterface
    public String currentPosition() {
      return currentPositionJson();
    }

    @JavascriptInterface
    public void requestPosition() {
      runOnUiThread(
          () -> {
            if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)
                    != PackageManager.PERMISSION_GRANTED
                && checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION)
                    != PackageManager.PERMISSION_GRANTED) {
              requestPermissions(
                  new String[] {
                    Manifest.permission.ACCESS_FINE_LOCATION,
                    Manifest.permission.ACCESS_COARSE_LOCATION
                  },
                  10);
            } else {
              listen();
              js(
                  "if (typeof onNativePosition === 'function') onNativePosition("
                      + currentPositionJson()
                      + ");");
            }
          });
    }

    @JavascriptInterface
    public String getLanguage() {
      return getSharedPreferences("sync", 0).getString("lang", "en");
    }

    @JavascriptInterface
    public void setLanguage(String code) {
      if (code == null) return;
      String clean = code.trim().toLowerCase(Locale.US);
      if (Arrays.asList("en", "hi", "gu", "ta", "te", "kn").contains(clean)) {
        getSharedPreferences("sync", 0).edit().putString("lang", clean).apply();
      }
    }

    @JavascriptInterface
    public void signOutSync() {
      runOnUiThread(
          () -> {
            clearSyncAuthPrefs(true);
            js("if (typeof refreshAuthUi === 'function') refreshAuthUi();");
            message("Signed out.");
          });
    }

    @JavascriptInterface
    public void updateProfile(String rawName, String rawEmail) {
      final String cleanName = rawName == null ? "" : rawName.trim();
      final String cleanEmail = rawEmail == null ? "" : rawEmail.trim();
      if (cleanName.length() < 2 || cleanName.length() > 120) {
        js(
            "if (typeof onNativeProfileError === 'function') onNativeProfileError("
                + JSONObject.quote("Enter your full name (at least 2 characters).")
                + ");");
        return;
      }
      int atIdx = cleanEmail.indexOf('@');
      if (!cleanEmail.isEmpty()
          && (cleanEmail.length() > 254
              || atIdx <= 0
              || cleanEmail.indexOf('.', atIdx) <= atIdx + 1)) {
        js(
            "if (typeof onNativeProfileError === 'function') onNativeProfileError("
                + JSONObject.quote("Enter a valid email address or leave it blank.")
                + ");");
        return;
      }
      work.post(
          () -> {
            try {
              SharedPreferences prefs = getSharedPreferences("sync", 0);
              String url = prefs.getString("url", "").trim().replaceAll("/+$", "");
              String token = UploadJob.validIdToken(prefs, false);
              if (url.isEmpty() || token == null) {
                js(
                    "if (typeof onNativeProfileError === 'function') onNativeProfileError("
                        + JSONObject.quote("Sign in again to update your profile.")
                        + ");");
                return;
              }
              byte[] body =
                  new JSONObject()
                      .put("name", cleanName)
                      .put("email", cleanEmail)
                      .toString()
                      .getBytes(StandardCharsets.UTF_8);
              HttpResult res = authedJsonRequest("POST", url + "/profile", token, body);
              if (res.code == 401) {
                token = UploadJob.validIdToken(prefs, true);
                if (token != null) {
                  res = authedJsonRequest("POST", url + "/profile", token, body);
                }
              }
              if (res.code >= 200 && res.code < 300) {
                String savedName = cleanName;
                String savedEmail = cleanEmail;
                try {
                  JSONObject obj = new JSONObject(res.body);
                  if (obj.has("name")) savedName = obj.optString("name", cleanName).trim();
                  if (obj.has("email")) savedEmail = obj.optString("email", cleanEmail).trim();
                } catch (Exception ignored) {
                }
                prefs
                    .edit()
                    .putString("name", savedName)
                    .putString("email", savedEmail)
                    .apply();
                js("if (typeof onNativeProfileUpdated === 'function') onNativeProfileUpdated();");
                message("Profile updated.");
              } else {
                String err = extractError(res.body, "Could not save profile (HTTP " + res.code + ").");
                js(
                    "if (typeof onNativeProfileError === 'function') onNativeProfileError("
                        + JSONObject.quote(err)
                        + ");");
              }
            } catch (Exception e) {
              android.util.Log.e("Fieldbook", "Profile update failed", e);
              js(
                  "if (typeof onNativeProfileError === 'function') onNativeProfileError("
                      + JSONObject.quote("Could not reach the server to save your profile.")
                      + ");");
            }
          });
    }

    @JavascriptInterface
    public void deleteAccount() {
      runOnUiThread(
          () ->
              new AlertDialog.Builder(FieldActivity.this)
                  .setTitle("Delete account?")
                  .setMessage(
                      "This permanently deletes your AranyaScan researcher profile and Firebase account, and signs you out on this device. Local offline visits remain stored on this device.")
                  .setNegativeButton("Cancel", null)
                  .setPositiveButton(
                      "Delete account",
                      (d, w) ->
                          work.post(
                              () -> {
                                try {
                                  SharedPreferences prefs = getSharedPreferences("sync", 0);
                                  String url =
                                      prefs.getString("url", "").trim().replaceAll("/+$", "");
                                  String apiKey = prefs.getString("api_key", "").trim();
                                  String token = UploadJob.validIdToken(prefs, false);
                                  if (url.isEmpty() || token == null) {
                                    message("Sign in again to delete your account.");
                                    return;
                                  }
                                  HttpResult res =
                                      authedJsonRequest("DELETE", url + "/account", token, null);
                                  if (res.code == 401) {
                                    token = UploadJob.validIdToken(prefs, true);
                                    if (token != null) {
                                      res =
                                          authedJsonRequest(
                                              "DELETE", url + "/account", token, null);
                                    }
                                  }
                                  if (res.code >= 200 && res.code < 300) {
                                    boolean authDeleted = false;
                                    try {
                                      authDeleted =
                                          new JSONObject(res.body).optBoolean("authDeleted", false);
                                    } catch (Exception ignored) {
                                    }
                                    if (!authDeleted && !apiKey.isEmpty() && token != null) {
                                      try {
                                        byte[] delBody =
                                            new JSONObject()
                                                .put("idToken", token)
                                                .toString()
                                                .getBytes(StandardCharsets.UTF_8);
                                        authedJsonRequest(
                                            "POST",
                                            "https://identitytoolkit.googleapis.com/v1/accounts:delete?key="
                                                + Uri.encode(apiKey),
                                            null,
                                            delBody);
                                      } catch (Exception ignored) {
                                      }
                                    }
                                    runOnUiThread(
                                        () -> {
                                          clearSyncAuthPrefs(true);
                                          js(
                                              "if (typeof onNativeAccountDeleted === 'function') onNativeAccountDeleted(); else if (typeof refreshAuthUi === 'function') refreshAuthUi();");
                                          message("Account deleted.");
                                        });
                                  } else {
                                    String err =
                                        extractError(
                                            res.body,
                                            "Could not delete account (HTTP " + res.code + ").");
                                    message(err);
                                  }
                                } catch (Exception e) {
                                  android.util.Log.e("Fieldbook", "Account delete failed", e);
                                  message(
                                      "Could not reach the server to delete your account.");
                                }
                              }))
                  .show());
    }
  }

  static final class HttpResult {
    final int code;
    final String body;

    HttpResult(int code, String body) {
      this.code = code;
      this.body = body;
    }
  }

  static HttpResult authedJsonRequest(String method, String url, String bearerToken, byte[] body)
      throws Exception {
    HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
    try {
      conn.setInstanceFollowRedirects(false);
      conn.setConnectTimeout(10000);
      conn.setReadTimeout(15000);
      conn.setRequestMethod(method);
      if (bearerToken != null && !bearerToken.isEmpty()) {
        conn.setRequestProperty("Authorization", "Bearer " + bearerToken);
      }
      if (body != null) {
        conn.setDoOutput(true);
        conn.setRequestProperty("Content-Type", "application/json");
        conn.setFixedLengthStreamingMode(body.length);
        try (OutputStream out = conn.getOutputStream()) {
          out.write(body);
        }
      }
      int code = conn.getResponseCode();
      InputStream stream = code >= 200 && code < 400 ? conn.getInputStream() : conn.getErrorStream();
      String text = "";
      if (stream != null) {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        byte[] chunk = new byte[4096];
        int n;
        while ((n = stream.read(chunk)) > 0) buf.write(chunk, 0, n);
        text = new String(buf.toByteArray(), StandardCharsets.UTF_8);
      }
      return new HttpResult(code, text);
    } finally {
      conn.disconnect();
    }
  }

  void fetchSharedPatchesFromServer() {
    try {
      SharedPreferences prefs = getSharedPreferences("sync", 0);
      String url = prefs.getString("url", "").trim().replaceAll("/+$", "");
      if (url.isEmpty()) return;
      String token = UploadJob.validIdToken(prefs, false);
      if (token == null) return;
      HttpResult res = authedJsonRequest("GET", url + "/patches", token, null);
      if (res.code == 401) {
        token = UploadJob.validIdToken(prefs, true);
        if (token != null) {
          res = authedJsonRequest("GET", url + "/patches", token, null);
        }
      }
      if (res.code >= 200 && res.code < 300 && res.body != null) {
        JSONArray arr = new JSONArray(res.body);
        String serialized = arr.toString();
        prefs.edit().putString("shared_patches_cache", serialized).apply();
        js(
            "if (typeof onSharedPatchesLoaded === 'function') onSharedPatchesLoaded("
                + serialized
                + ");");
      }
    } catch (Exception e) {
      android.util.Log.w("Fieldbook", "Shared patches fetch failed", e);
    }
  }

  static String extractError(String body, String fallback) {
    try {
      String msg = new JSONObject(body).optString("error", "").trim();
      if (!msg.isEmpty()) return msg;
    } catch (Exception ignored) {
    }
    return fallback;
  }

  void clearSyncAuthPrefs(boolean markFreshSignOut) {
    SharedPreferences prefs = getSharedPreferences("sync", 0);
    SharedPreferences.Editor ed =
        prefs
            .edit()
            .remove("id_token")
            .remove("refresh_token")
            .remove("api_key")
            .remove("name")
            .remove("email")
            .remove("phone")
            .remove("provider")
            .remove("expires_at")
            .remove("pending_state")
            .remove("pending_url")
            .remove("shared_patches_cache");
    if (markFreshSignOut) ed.putBoolean("signed_out_fresh", true);
    else ed.remove("signed_out_fresh");
    ed.apply();
    android.app.job.JobScheduler jobs =
        (android.app.job.JobScheduler) getSystemService(JOB_SCHEDULER_SERVICE);
    if (jobs != null) jobs.cancel(12);
  }

  public void onRequestPermissionsResult(int req, String[] names, int[] results) {
    super.onRequestPermissionsResult(req, names, results);
    if (req == 9) {
      if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
        if (active) begin();
        else resumeScan = true;
      } else message("Allow camera access to scan, or import a photograph.");
    } else if (req == 10) {
      if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)
              == PackageManager.PERMISSION_GRANTED
          || checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION)
              == PackageManager.PERMISSION_GRANTED) {
        listen();
        js(
            "if (typeof onNativePosition === 'function') onNativePosition("
                + currentPositionJson()
                + ");");
      } else {
        js(
            "if (typeof onNativePositionError === 'function') onNativePositionError("
                + JSONObject.quote(
                    "Location permission denied. Allow GPS access in Android settings for live positioning and Patch Match.")
                + ");");
      }
    }
  }

  boolean isAllowedNetworkOrigin(String scheme, String host) {
    if (host == null || scheme == null) return false;
    if ("http".equals(scheme) && ("localhost".equals(host) || "127.0.0.1".equals(host)))
      return true;
    if (!"https".equals(scheme)) return false;
    if (host.equals("maps.googleapis.com")
        || host.equals("maps.gstatic.com")
        || host.equals("fonts.googleapis.com")
        || host.equals("fonts.gstatic.com")
        || host.endsWith(".googleapis.com")
        || host.endsWith(".gstatic.com")
        || host.endsWith(".ggpht.com")
        || host.endsWith(".googleusercontent.com")) {
      return true;
    }
    String savedUrl = getSharedPreferences("sync", 0).getString("url", "");
    if (!savedUrl.isEmpty()) {
      String savedHost = Uri.parse(savedUrl).getHost();
      if (host.equals(savedHost)) return true;
    }
    return false;
  }

  long lastNativePosPushMs = 0;

  Location bestAvailableFix() {
    if (fix != null) return fix;
    if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)
            != PackageManager.PERMISSION_GRANTED
        && checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION)
            != PackageManager.PERMISSION_GRANTED) {
      return null;
    }
    Location bestKnown = null;
    for (String provider :
        new String[] {LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER}) {
      try {
        Location cand = locations.getLastKnownLocation(provider);
        if (cand != null
            && (bestKnown == null || cand.getTime() > bestKnown.getTime())) {
          bestKnown = cand;
        }
      } catch (SecurityException | IllegalArgumentException ignored) {
      }
    }
    if (bestKnown != null) fix = bestKnown;
    return bestKnown;
  }

  String currentPositionJson() {
    try {
      boolean granted =
          checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)
                  == PackageManager.PERMISSION_GRANTED
              || checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION)
                  == PackageManager.PERMISSION_GRANTED;
      Location loc = bestAvailableFix();
      JSONObject out = new JSONObject().put("permissionGranted", granted);
      if (loc != null) {
        out.put("lat", loc.getLatitude())
            .put("lng", loc.getLongitude())
            .put("accuracy", loc.hasAccuracy() ? loc.getAccuracy() : 15.0)
            .put("timestamp", loc.getTime())
            .put("provider", loc.getProvider() != null ? loc.getProvider() : "gps");
      }
      if (bearing != null) out.put("heading", bearing);
      return out.toString();
    } catch (Exception e) {
      return "{\"permissionGranted\":false}";
    }
  }

  void launchBrowserAuth(
      String rawEndpoint,
      String mode,
      String phoneNumber,
      String fullName,
      String email,
      String tab) {
    SharedPreferences prefs = getSharedPreferences("sync", 0);
    String fallback = prefs.getString("url", "http://localhost:8081");
    String endpoint =
        (rawEndpoint == null || rawEndpoint.trim().isEmpty() ? fallback : rawEndpoint)
            .trim()
            .replaceAll("/+$", "");
    Uri uri = Uri.parse(endpoint);
    String scheme = uri.getScheme();
    String host = uri.getHost();
    boolean allowedHttp =
        "http".equals(scheme) && ("localhost".equals(host) || "127.0.0.1".equals(host));
    if ((!"https".equals(scheme) && !allowedHttp) || host == null || uri.getUserInfo() != null) {
      message("Enter an HTTPS server URL (or http://localhost:8081 for local dev).");
      return;
    }
    byte[] nonce = new byte[16];
    new java.security.SecureRandom().nextBytes(nonce);
    StringBuilder hex = new StringBuilder(32);
    for (byte b : nonce) hex.append(String.format(Locale.US, "%02x", b));
    String state = hex.toString();
    prefs
        .edit()
        .putString("url", endpoint)
        .putString("pending_url", endpoint)
        .putString("pending_state", state)
        .apply();
    Uri.Builder target =
        Uri.parse(endpoint + "/")
            .buildUpon()
            .appendQueryParameter("android_auth", "1")
            .appendQueryParameter("state", state);
    if (tab != null && !tab.isEmpty()) target.appendQueryParameter("tab", tab);
    if (mode != null && !mode.isEmpty()) target.appendQueryParameter("mode", mode);
    if (phoneNumber != null && !phoneNumber.isEmpty())
      target.appendQueryParameter("phone", phoneNumber);
    if (fullName != null && !fullName.trim().isEmpty())
      target.appendQueryParameter("name", fullName.trim());
    if (email != null && !email.trim().isEmpty())
      target.appendQueryParameter("email", email.trim());
    String savedLang = prefs.getString("lang", "en");
    if (savedLang != null && !savedLang.isEmpty())
      target.appendQueryParameter("lang", savedLang);
    if (prefs.getBoolean("signed_out_fresh", false))
      target.appendQueryParameter("force_signout", "1");
    try {
      startActivity(new Intent(Intent.ACTION_VIEW, target.build()));
    } catch (ActivityNotFoundException unavailable) {
      message("No web browser found to complete authentication.");
    }
  }

  void syncDialog() {
    LinearLayout box = new LinearLayout(this);
    box.setOrientation(1);
    box.setPadding(40, 16, 40, 12);
    EditText url = new EditText(this);
    SharedPreferences prefs = getSharedPreferences("sync", 0);
    url.setHint("Server URL (https://... or http://localhost:8081)");
    url.setSingleLine();
    url.setText(prefs.getString("url", "http://localhost:8081"));
    box.addView(url);
    new AlertDialog.Builder(this)
        .setTitle("Configure AranyaScan server")
        .setView(box)
        .setNegativeButton("Cancel", null)
        .setPositiveButton(
            "Continue to Sign In",
            (d, w) -> launchBrowserAuth(url.getText().toString(), "", "", "", "", ""))
        .show();
  }

  void begin() {
    if (scanning || !active) return;
    listen();
    scanning = true;
    ScanView view =
        new ScanView(
            this,
            new ScanView.Actions() {
              public void ready(ScanView view, SurfaceTexture target) {
                startCamera(view, target);
              }

              public void cancel() {
                new Bridge().cancel();
              }

              public void lost(ScanView view, SurfaceTexture target) {
                work.post(
                    () -> {
                      try {
                        if (scanView == view) {
                          stopCamera();
                          js("home()");
                        }
                      } finally {
                        target.release();
                      }
                    });
              }
            });
    scanView = view;
    root.addView(view);
    web.setVisibility(android.view.View.INVISIBLE);
  }

  void startCamera(ScanView view, SurfaceTexture target) {
    work.post(
        () -> {
          try {
            if (scanView != view) return;
            if (!scanning || !active) {
              stopCamera();
              js("home()");
              return;
            }
            ensureModel();
            if (!referenceVisit.isEmpty()) {
              File file =
                  new File(
                      new File(
                          JournalFiles.directory(this), UUID.fromString(referenceVisit).toString()),
                      "photo.jpg");
              Bitmap ghost = BitmapFactory.decodeFile(file.getPath());
              runOnUiThread(
                  () -> {
                    if (scanView == view) view.ghost.setImageBitmap(ghost);
                  });
            }
            trial = new SweepTrial();
            best = null;
            preceding = null;
            matches = 0;
            inconsistent = 0;
            supportedFrames = streak = closeFrames = 0;
            supportedOverview = null;
            detailFrame = null;
            closeup = false;
            covers.clear();
            heights.clear();
            camera =
                new SweepCamera(
                    this,
                    work,
                    analysis,
                    target,
                    model,
                    new SweepCamera.Listener() {
                      public void ready(int w, int h) {
                        runOnUiThread(
                            () -> {
                              if (scanView != view) return;
                              view.aspect(w, h);
                            });
                      }

                      public void frame(Segmenter.Prediction p) {
                        receive(p);
                      }

                      public void error(String reason) {
                        fail(reason);
                      }
                    });
            camera.start();
            started = SystemClock.elapsedRealtime();
            work.postDelayed(timeout, 16000);
          } catch (Exception | LinkageError e) {
            android.util.Log.w("Fieldbook", "Camera startup failed", e);
            fail("Camera unavailable. Close other camera apps or import a photograph.");
          }
        });
  }

  final Runnable timeout =
      () -> {
        if (scanning) {
          if (best != null) finishScan(closeup && streak >= 3);
          else fail("No frames received. Try again with the camera unobstructed.");
        }
      };

  void ensureModel() throws Exception {
    if (model == null) model = new Segmenter(this);
  }

  void receive(Segmenter.Prediction p) {
    if (!scanning || !active) return;
    long elapsed = SystemClock.elapsedRealtime() - started;
    trial.add(p, elapsed, closeup);
    double overlap = preceding == null ? -1 : Segmenter.agreement(preceding, p);
    if (p.eligible) {
      streak = preceding != null && preceding.eligible && overlap >= .6 ? streak + 1 : 1;
    } else {
      streak = 0;
    }
    preceding = p;
    if (closeup) {
      closeFrames++;
      if (detailFrame == null
          || (p.eligible && !detailFrame.eligible)
          || (p.eligible == detailFrame.eligible && p.sharpness > detailFrame.sharpness))
        detailFrame = p;
    } else {
      covers.add(p.cover);
      if (p.height != null) heights.add(p.height);
      if (overlap >= 0) {
        matches++;
        if (overlap < .6) inconsistent++;
      }
      if (best == null || p.sharpness > best.sharpness) {
        best = p;
        bestLocation = fix;
        bestBearing = bearing;
      }
      if (p.eligible) supportedFrames++;
      if (streak >= 3 && betterOverview(p, supportedOverview)) {
        supportedOverview = p;
        supportedLocation = fix;
        supportedBearing = bearing;
      }
    }
    if (!closeup && elapsed >= 3000 && streak >= 3 && covers.size() >= 6 && hasOverview()) {
      finishScan(false);
      return;
    }
    if (!closeup && elapsed >= 6000 && covers.size() >= 4) {
      if (hasOverview()) {
        finishScan(false);
        return;
      }
      closeup = true;
      closeStarted = SystemClock.elapsedRealtime();
      preceding = null;
      streak = 0;
    }
    long closeElapsed = SystemClock.elapsedRealtime() - closeStarted;
    if (closeup && (closeElapsed >= 2000 && streak >= 3 || closeElapsed >= 5000)) {
      finishScan(streak >= 3);
      return;
    }
    String hint =
        closeup
            ? "Move closer to a leaf or flower cluster."
            : p.sharpness < 5
                ? "Hold still so the leaves come into focus."
                : p.eligible
                    ? "Possible Lantana. Hold steady while we check."
                    : "Keep the whole plant in view.";
    ScanView view = scanView;
    int percent =
        (int)
            (closeup
                ? 55 + Math.min(45, closeElapsed * 45 / 5000)
                : Math.min(55, elapsed * 55 / 6000));
    runOnUiThread(
        () -> {
          if (view == null || scanView != view) return;
          if (!hint.contentEquals(view.hint.getText())) view.hint.setText(hint);
          view.progress.setProgress(percent);
          view.overlay.setImageBitmap(p.eligible ? p.mask : null);
        });
  }

  static boolean betterOverview(Segmenter.Prediction candidate, Segmenter.Prediction previous) {
    if (previous == null) return true;
    if (candidate.depthSupported != previous.depthSupported) return candidate.depthSupported;
    return candidate.sharpness > previous.sharpness;
  }

  boolean hasOverview() {
    return supportedOverview != null && supportedFrames * 2 > covers.size();
  }

  void finishScan(boolean closeupMatch) {
    String identity = "unidentified";
    if (!closeup && hasOverview()) {
      identity = "likely_lantana";
      best = supportedOverview;
      bestBearing = supportedBearing;
      bestLocation = supportedLocation;
    } else if (closeupMatch) {
      identity = "closeup_match";
    }
    double avg = covers.stream().mapToDouble(d -> d).average().orElse(0);
    double spread =
        Math.sqrt(covers.stream().mapToDouble(d -> (d - avg) * (d - avg)).average().orElse(0));
    boolean poor =
        best.sharpness < 5
            || best.ambiguous > .35
            || spread > 12
            || covers.size() < 4
            || matches == 0
            || inconsistent * 2 > matches;
    if (best.height != null) {
      Collections.sort(heights);
      if (poor
          || heights.size() < 3
          || Math.abs(heights.get(heights.size() / 2) - best.height) > .25
          || heights.get(3 * heights.size() / 4) - heights.get(heights.size() / 4) > .35)
        best.height = null;
    }
    SweepTrial completed = trial;
    stopCamera();
    js("processingSweep()");
    save(best, "Camera sweep", poor, covers.size() + closeFrames, identity, completed);
  }

  static String encoded(Bitmap b, boolean mask) {
    ByteArrayOutputStream bytes = new ByteArrayOutputStream();
    b.compress(mask ? Bitmap.CompressFormat.PNG : Bitmap.CompressFormat.JPEG, 75, bytes);
    return Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP);
  }

  void save(
      Segmenter.Prediction p,
      String source,
      boolean poor,
      int frames,
      String identity,
      SweepTrial completed) {
    try {
      boolean imported = "Imported image".equals(source);
      boolean measured = "likely_lantana".equals(identity);
      PhotoDepth.Result relative = null;
      DepthOutline outline = null;
      String version = model.version;
      if (measured && p.eligible) {
        try {
          relative = PhotoDepth.estimate(this, p.frame);
          outline = relative.refine(p);
          p.mask =
              Bitmap.createBitmap(
                  outline.overlay, outline.width, outline.height, Bitmap.Config.ARGB_8888);
          p.cover = outline.cover();
          version += DepthOutline.VERSION;
          if (outline.foreground == 0) {
            measured = false;
            identity = "unidentified";
          }
        } catch (Exception | LinkageError e) {
          android.util.Log.w("Fieldbook", "Keeping RGB outline: relative depth unavailable", e);
        }
      }
      if (!measured) {
        p.height = null;
        p.mask =
            Bitmap.createBitmap(p.mask.getWidth(), p.mask.getHeight(), Bitmap.Config.ARGB_8888);
        poor = true;
      }
      JSONObject v = new JSONObject();
      String id = UUID.randomUUID().toString();
      v.put("id", id)
          .put("patch", patch)
          .put("at", System.currentTimeMillis())
          .put("phase", phase)
          .put("source", source)
          .put("identity", identity)
          .put("cover", measured ? p.cover : JSONObject.NULL)
          .put("frames", frames)
          .put("model", version)
          .put("review", poor)
          .put("height", p.height == null ? JSONObject.NULL : p.height);
      if ("unidentified".equals(identity)) {
        String reason =
            p.sharpness < 5
                    && (completed == null || detailFrame == null || detailFrame.sharpness < 5)
                ? "blur"
                : completed != null
                        && (supportedFrames > 0 || (detailFrame != null && detailFrame.eligible))
                    ? "inconsistent"
                    : "no_match";
        v.put("identificationReason", reason);
      }
      Location loc = bestLocation;
      if (loc != null
          && (imported
              || SystemClock.elapsedRealtimeNanos() - loc.getElapsedRealtimeNanos()
                  < 120000000000L)) {
        double lat = loc.getLatitude();
        double lon = loc.getLongitude();
        double acc = loc.hasAccuracy() ? loc.getAccuracy() : 15.0;
        if (Double.isFinite(lat)
            && Double.isFinite(lon)
            && lat >= -90
            && lat <= 90
            && lon >= -180
            && lon <= 180) {
          v.put("lat", lat)
              .put("lon", lon)
              .put("accuracy", Math.max(0.0, Math.min(acc, 1000000.0)));
        }
      }
      if (bestBearing != null
          && Double.isFinite(bestBearing)
          && bestBearing >= 0
          && bestBearing <= 360) v.put("heading", bestBearing);
      if (!poor && !imported && p.height != null && outline == null) {
        JSONObject biomass = calibrated(p);
        if (biomass != null) v.put("biomass", biomass);
      }
      String closePhoto =
          completed != null && closeup && detailFrame != null
              ? encoded(detailFrame.frame, false)
              : null;
      if (closePhoto != null) v.put("hasCloseup", true);
      if (completed != null)
        v.put(
            "depth",
            completed.depthSummary(
                p.sweepIndex, measured, outline == null ? null : outline.metricMask));
      visits.save(v, encoded(p.frame, false), encoded(p.mask, true), closePhoto);
      try {
        File root = JournalFiles.directory(this);
        JournalFiles.write(root, visits, id, closePhoto != null);
        if (relative != null) PhotoDepth.saveMap(new File(root, id), relative);
      } catch (Exception copyError) {
        android.util.Log.w("Fieldbook", "USB copy pending", copyError);
        JournalFileJob.schedule(this);
      }
      if (completed != null) {
        try {
          File folder = new File(JournalFiles.directory(this), id);
          JSONObject r = completed.save(folder, p.sweepIndex, measured, v.getJSONObject("depth"));
          android.util.Log.i(
              "Fieldbook",
              "Sweep comparison: frames="
                  + completed.frames.size()
                  + ", depth frames="
                  + r.optInt("depthFrames")
                  + ", usable cells="
                  + v.getJSONObject("depth").getInt("validCells"));
        } catch (Exception error) {
          android.util.Log.w("Fieldbook", "Visit saved without sweep comparison", error);
          message("Visit saved. Sweep comparison could not be stored.");
        }
      }
      android.util.Log.i(
          "Fieldbook",
          "Saved "
              + v.getString("source")
              + ", frames="
              + frames
              + ", identity="
              + identity
              + ", review="
              + poor);
      UploadJob.schedule(this);
      work.post(() -> UploadJob.syncPending(FieldActivity.this));
      js("detail(" + JSONObject.quote(id) + ")");
    } catch (Exception e) {
      fail("Visit could not be saved. Check free storage and retry.");
    }
  }

  JSONObject calibrated(Segmenter.Prediction p) throws Exception {
    try (InputStream in = getAssets().open("biomass.json")) {
      byte[] bytes = new byte[in.available()];
      new DataInputStream(in).readFully(bytes);
      JSONObject cal = new JSONObject(new String(bytes, java.nio.charset.StandardCharsets.UTF_8));
      JSONArray c = cal.getJSONArray("cover"),
          h = cal.getJSONArray("height"),
          w = cal.getJSONArray("coefficients");
      if (!model.version.equals(cal.getString("model"))
          || p.cover < c.getDouble(0)
          || p.cover > c.getDouble(1)
          || p.height < h.getDouble(0)
          || p.height > h.getDouble(1)) return null;
      double estimate =
          Math.max(
              0, w.getDouble(0) + p.cover / 100 * (w.getDouble(1) + p.height * w.getDouble(2)));
      double radius = cal.getDouble("radius");
      return new JSONObject()
          .put("estimate", estimate)
          .put("low", Math.max(0, estimate - radius))
          .put("high", estimate + radius);
    } catch (FileNotFoundException pending) {
      return null;
    }
  }

  void stopCamera() {
    trial = null;
    work.removeCallbacks(timeout);
    ScanView view = scanView;
    scanView = null;
    scanning = false;
    if (camera != null) {
      camera.close();
      camera = null;
    }
    if (view != null)
      runOnUiThread(
          () -> {
            root.removeView(view);
            if (scanView == null) web.setVisibility(android.view.View.VISIBLE);
          });
  }

  void fail(String reason) {
    stopCamera();
    js("home()");
    message(reason);
  }

  static Double parseExifDms(String raw, String ref) {
    if (raw == null || raw.isEmpty()) return null;
    try {
      String[] parts = raw.split(",");
      if (parts.length < 3) return null;
      double[] vals = new double[3];
      for (int i = 0; i < 3; i++) {
        String[] frac = parts[i].trim().split("/");
        double num = Double.parseDouble(frac[0]);
        double den = frac.length > 1 ? Double.parseDouble(frac[1]) : 1.0;
        if (den == 0) return null;
        vals[i] = num / den;
      }
      double deg = vals[0] + vals[1] / 60.0 + vals[2] / 3600.0;
      if ("S".equalsIgnoreCase(ref) || "W".equalsIgnoreCase(ref)) deg = -deg;
      return Double.isFinite(deg) ? deg : null;
    } catch (Exception ignored) {
      return null;
    }
  }

  Location extractExifLocation(Uri uri) {
    try (InputStream in = getContentResolver().openInputStream(uri)) {
      if (in == null) return null;
      ExifInterface exif = new ExifInterface(in);
      Double lat =
          parseExifDms(
              exif.getAttribute(ExifInterface.TAG_GPS_LATITUDE),
              exif.getAttribute(ExifInterface.TAG_GPS_LATITUDE_REF));
      Double lon =
          parseExifDms(
              exif.getAttribute(ExifInterface.TAG_GPS_LONGITUDE),
              exif.getAttribute(ExifInterface.TAG_GPS_LONGITUDE_REF));
      if (lat == null
          || lon == null
          || lat < -90
          || lat > 90
          || lon < -180
          || lon > 180
          || (Math.abs(lat) < 1e-6 && Math.abs(lon) < 1e-6)) {
        return null;
      }
      Location loc = new Location("exif");
      loc.setLatitude(lat);
      loc.setLongitude(lon);
      loc.setAccuracy(15.0f);
      return loc;
    } catch (Exception ignored) {
      return null;
    }
  }

  Double extractExifHeading(Uri uri) {
    try (InputStream in = getContentResolver().openInputStream(uri)) {
      if (in == null) return null;
      ExifInterface exif = new ExifInterface(in);
      double dir = exif.getAttributeDouble(ExifInterface.TAG_GPS_IMG_DIRECTION, -1.0);
      return (dir >= 0.0 && dir <= 360.0) ? dir : null;
    } catch (Exception ignored) {
      return null;
    }
  }

  static double haversineMeters(double lat1, double lon1, double lat2, double lon2) {
    double r = 6371000.0;
    double dLat = Math.toRadians(lat2 - lat1);
    double dLon = Math.toRadians(lon2 - lon1);
    double a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2)
            + Math.cos(Math.toRadians(lat1))
                * Math.cos(Math.toRadians(lat2))
                * Math.sin(dLon / 2)
                * Math.sin(dLon / 2);
    return 2.0 * r * Math.atan2(Math.sqrt(a), Math.sqrt(1.0 - a));
  }

  String findNearestPatchId(double lat, double lon, double maxMeters) {
    try {
      JSONArray all = visits.list();
      String bestPatch = null;
      double bestDist = maxMeters;
      for (int i = 0; i < all.length(); i++) {
        JSONObject item = all.getJSONObject(i);
        if (!item.has("lat") || item.isNull("lat") || !item.has("lon") || item.isNull("lon"))
          continue;
        double d = haversineMeters(lat, lon, item.getDouble("lat"), item.getDouble("lon"));
        if (d <= bestDist) {
          bestDist = d;
          bestPatch = item.optString("patch", "");
        }
      }
      return bestPatch != null && !bestPatch.isEmpty() ? bestPatch : null;
    } catch (Exception ignored) {
      return null;
    }
  }

  protected void onActivityResult(int req, int result, Intent data) {
    super.onActivityResult(req, result, data);
    if (req == 42) {
      if (result != RESULT_OK || data == null || data.getData() == null) return;
      final Uri mapUri = data.getData();
      work.post(
          () -> {
            try {
              Bitmap b =
                  ImageDecoder.decodeBitmap(
                      ImageDecoder.createSource(getContentResolver(), mapUri),
                      (decoder, info, s) -> {
                        int max = Math.max(info.getSize().getWidth(), info.getSize().getHeight());
                        decoder.setTargetSampleSize(Math.max(1, (int) Math.ceil(max / 1400.0)));
                        decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
                      });
              ByteArrayOutputStream out = new ByteArrayOutputStream();
              b.compress(Bitmap.CompressFormat.JPEG, 82, out);
              String b64 = Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP);
              js(
                  "if (typeof onPhysicalMapPicked === 'function') onPhysicalMapPicked("
                      + JSONObject.quote("data:image/jpeg;base64," + b64)
                      + ");");
            } catch (Exception e) {
              android.util.Log.e("Fieldbook", "Physical map decode failed", e);
              message("Unable to load the selected map image.");
            }
          });
      return;
    }
    if (req != 41 || result != RESULT_OK || data == null || data.getData() == null) {
      pendingImportLat = null;
      pendingImportLon = null;
      pendingImportAccuracy = null;
      pendingImportPatch = "";
      pendingImportPhase = "";
      return;
    }
    Uri uri = data.getData();
    Double pinLat = pendingImportLat;
    Double pinLon = pendingImportLon;
    Double pinAcc = pendingImportAccuracy;
    String pinPatch = pendingImportPatch;
    String pinPhase = pendingImportPhase;
    pendingImportLat = null;
    pendingImportLon = null;
    pendingImportAccuracy = null;
    pendingImportPatch = "";
    pendingImportPhase = "";
    scanning = true;
    js("importing()");
    work.post(
        () -> {
          try {
            ensureModel();
            Location importLoc = null;
            String geoOrigin = "";
            if (pinLat != null && pinLon != null) {
              importLoc = new Location("map_pin");
              importLoc.setLatitude(pinLat);
              importLoc.setLongitude(pinLon);
              importLoc.setAccuracy(pinAcc != null ? pinAcc.floatValue() : 10.0f);
              geoOrigin = "pinned map location";
            } else {
              importLoc = extractExifLocation(uri);
              if (importLoc != null) {
                geoOrigin = "photo EXIF GPS";
              } else {
                Location live = bestAvailableFix();
                if (live != null) {
                  importLoc = new Location(live);
                  geoOrigin = "device GPS";
                }
              }
            }
            bestLocation = importLoc;
            bestBearing = extractExifHeading(uri);

            String matchedPatch = null;
            if (pinPatch != null && !pinPatch.isEmpty()) {
              try {
                matchedPatch = UUID.fromString(pinPatch).toString();
              } catch (IllegalArgumentException ignored) {
              }
            } else if (importLoc != null) {
              matchedPatch =
                  findNearestPatchId(importLoc.getLatitude(), importLoc.getLongitude(), 25.0);
            }

            if (matchedPatch != null) {
              patch = matchedPatch;
              phase =
                  pinPhase != null && !pinPhase.isEmpty() ? pinPhase : "Regrowth";
            } else {
              patch = UUID.randomUUID().toString();
              phase =
                  pinPhase != null && !pinPhase.isEmpty() ? pinPhase : "Baseline";
            }

            Bitmap b =
                ImageDecoder.decodeBitmap(
                    ImageDecoder.createSource(getContentResolver(), uri),
                    (decoder, info, s) -> {
                      int max = Math.max(info.getSize().getWidth(), info.getSize().getHeight());
                      decoder.setTargetSampleSize(Math.max(1, (int) Math.ceil(max / 960.0)));
                      decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
                    });
            Segmenter.Prediction p = model.predict(b);
            save(
                p,
                "Imported image",
                p.sharpness < 5 || p.ambiguous > .35,
                1,
                p.eligible ? "likely_lantana" : "unidentified",
                null);
            if (importLoc != null) {
              String shortPatch = "Patch " + patch.substring(0, 6).toUpperCase(Locale.US);
              message(
                  matchedPatch != null
                      ? "Matched " + shortPatch + " via " + geoOrigin + " · added to Patch map."
                      : "Plotted on Patch map via " + geoOrigin + ".");
            } else {
              message("Saved to Journal (no EXIF or GPS fix available — pin a spot on Patch map to plot).");
            }
          } catch (Exception e) {
            fail("Unable to analyse this image.");
          } finally {
            scanning = false;
          }
        });
  }

  void listen() {
    if (!active) return;
    try {
      locations.requestLocationUpdates(LocationManager.GPS_PROVIDER, 1000, 0, this);
    } catch (SecurityException | IllegalArgumentException ignored) {
    }
    try {
      locations.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 2500, 0, this);
    } catch (SecurityException | IllegalArgumentException ignored) {
    }
    bestAvailableFix();
  }

  public void onLocationChanged(Location location) {
    fix = location;
    long now = SystemClock.elapsedRealtime();
    if (now - lastNativePosPushMs >= 800) {
      lastNativePosPushMs = now;
      js(
          "if (typeof onNativePosition === 'function') onNativePosition("
              + currentPositionJson()
              + ");");
    }
  }

  public void onProviderDisabled(String p) {}

  public void onProviderEnabled(String p) {}

  public void onStatusChanged(String p, int s, Bundle b) {}

  public void onAccuracyChanged(Sensor s, int accuracy) {}

  public void onSensorChanged(SensorEvent e) {
    if (e.accuracy == SensorManager.SENSOR_STATUS_UNRELIABLE) {
      bearing = null;
      return;
    }
    float[] m = new float[9];
    SensorManager.getRotationMatrixFromVector(m, e.values);
    bearing =
        Math.hypot(m[2], m[5]) < .2 ? null : (Math.toDegrees(Math.atan2(-m[2], -m[5])) + 360) % 360;
  }

  protected void onResume() {
    super.onResume();
    active = true;
    listen();
    if (resumeScan) {
      resumeScan = false;
      begin();
    }
    UploadJob.schedule(this);
    Sensor s = sensors.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR);
    if (s != null) sensors.registerListener(this, s, SensorManager.SENSOR_DELAY_NORMAL);
  }

  protected void onPause() {
    active = false;
    locations.removeUpdates(this);
    sensors.unregisterListener(this);
    bearing = null;
    work.post(
        () -> {
          if (scanView != null) {
            stopCamera();
            js("home()");
          }
        });
    super.onPause();
  }

  public void onBackPressed() {
    if (scanning) new Bridge().cancel();
    else js("back()");
  }

  protected void onDestroy() {
    work.post(
        () -> {
          stopCamera();
          analysis.post(
              () ->
                  work.post(
                      () -> {
                        try {
                          if (model != null) model.close();
                        } catch (Exception ignored) {
                        }
                        visits.close();
                        thread.quitSafely();
                        analysisThread.quitSafely();
                      }));
        });
    super.onDestroy();
  }
}
