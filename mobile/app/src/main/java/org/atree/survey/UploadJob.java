package org.atree.survey;

import android.app.job.*;
import android.content.*;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

public final class UploadJob extends JobService {
  private Thread worker;

  static void schedule(Context c) {
    SharedPreferences prefs = c.getSharedPreferences("sync", 0);
    if (prefs.getString("url", "").isEmpty() || prefs.getString("refresh_token", "").isEmpty())
      return;
    JobScheduler jobs = (JobScheduler) c.getSystemService(JOB_SCHEDULER_SERVICE);
    if (jobs.getPendingJob(12) == null)
      jobs.schedule(
          new JobInfo.Builder(12, new ComponentName(c, UploadJob.class))
              .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
              .setBackoffCriteria(30000, JobInfo.BACKOFF_POLICY_EXPONENTIAL)
              .build());
  }

  static String validIdToken(SharedPreferences prefs, boolean forceRefresh) throws Exception {
    String idToken = prefs.getString("id_token", "");
    String refreshToken = prefs.getString("refresh_token", "");
    String apiKey = prefs.getString("api_key", "");
    long expiresAt = prefs.getLong("expires_at", 0L);
    if (refreshToken.isEmpty() || apiKey.isEmpty()) return null;
    if (!forceRefresh && !idToken.isEmpty() && System.currentTimeMillis() < expiresAt)
      return idToken;

    HttpURLConnection conn =
        (HttpURLConnection)
            new URL(
                    "https://securetoken.googleapis.com/v1/token?key="
                        + URLEncoder.encode(apiKey, "UTF-8"))
                .openConnection();
    try {
      conn.setInstanceFollowRedirects(false);
      conn.setConnectTimeout(10000);
      conn.setReadTimeout(15000);
      conn.setRequestMethod("POST");
      conn.setDoOutput(true);
      conn.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");
      byte[] form =
          ("grant_type=refresh_token&refresh_token=" + URLEncoder.encode(refreshToken, "UTF-8"))
              .getBytes(StandardCharsets.UTF_8);
      conn.setFixedLengthStreamingMode(form.length);
      try (OutputStream out = conn.getOutputStream()) {
        out.write(form);
      }
      int code = conn.getResponseCode();
      if (code == 400 || code == 401 || code == 403) {
        prefs.edit().remove("id_token").remove("refresh_token").remove("expires_at").apply();
        return null;
      }
      if (code < 200 || code >= 300) return null;
      ByteArrayOutputStream buf = new ByteArrayOutputStream();
      try (InputStream in = conn.getInputStream()) {
        byte[] chunk = new byte[4096];
        int n;
        while ((n = in.read(chunk)) != -1) buf.write(chunk, 0, n);
      }
      JSONObject json = new JSONObject(new String(buf.toByteArray(), StandardCharsets.UTF_8));
      String freshToken = json.getString("id_token");
      String freshRefresh = json.optString("refresh_token", refreshToken);
      long expiresIn = Long.parseLong(json.optString("expires_in", "3600"));
      long nextExpiry = System.currentTimeMillis() + Math.max(60L, expiresIn - 300L) * 1000L;
      prefs
          .edit()
          .putString("id_token", freshToken)
          .putString("refresh_token", freshRefresh)
          .putLong("expires_at", nextExpiry)
          .apply();
      return freshToken;
    } finally {
      conn.disconnect();
    }
  }

  static final class PutResult {
    final int code;
    final String body;

    PutResult(int code, String body) {
      this.code = code;
      this.body = body;
    }
  }

  static final class SyncOutcome {
    final int uploaded;
    final int remaining;
    final boolean retry;
    final String error;

    SyncOutcome(int uploaded, int remaining, boolean retry, String error) {
      this.uploaded = uploaded;
      this.remaining = remaining;
      this.retry = retry;
      this.error = error;
    }
  }

  static PutResult putVisit(String url, String id, String token, byte[] body) throws Exception {
    String base = url.trim().replaceAll("/+$", "");
    HttpURLConnection conn = (HttpURLConnection) new URL(base + "/visits/" + id).openConnection();
    try {
      conn.setInstanceFollowRedirects(false);
      conn.setConnectTimeout(10000);
      conn.setReadTimeout(20000);
      conn.setRequestMethod("PUT");
      conn.setDoOutput(true);
      conn.setRequestProperty("Content-Type", "application/json");
      conn.setRequestProperty("Authorization", "Bearer " + token);
      conn.setFixedLengthStreamingMode(body.length);
      try (OutputStream out = conn.getOutputStream()) {
        out.write(body);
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
      return new PutResult(code, text);
    } finally {
      conn.disconnect();
    }
  }

  static synchronized SyncOutcome syncPending(Context context) {
    SharedPreferences prefs = context.getSharedPreferences("sync", 0);
    String url = prefs.getString("url", "").trim().replaceAll("/+$", "");
    int uploaded = 0;
    int remaining = 0;
    boolean retry = false;
    String lastError = "";
    try (Visits visits = new Visits(context)) {
      java.util.List<String> ids = visits.pendingIds();
      remaining = ids.size();
      if (ids.isEmpty()) {
        prefs.edit().putString("last_sync_error", "").apply();
        return new SyncOutcome(0, 0, false, "");
      }
      if (url.isEmpty()) {
        lastError = "Sync server URL is not configured.";
        prefs.edit().putString("last_sync_error", lastError).apply();
        android.util.Log.w("Fieldbook", "Sync skipped: " + lastError);
        return new SyncOutcome(0, remaining, false, lastError);
      }
      android.util.Log.i("Fieldbook", "Sync starting: pending=" + remaining + " url=" + url);
      for (String id : ids) {
        if (Thread.currentThread().isInterrupted()) break;
        String token = validIdToken(prefs, false);
        if (token == null) {
          boolean hasRefresh = !prefs.getString("refresh_token", "").isEmpty();
          retry = hasRefresh;
          lastError =
              hasRefresh
                  ? "Could not refresh Firebase ID token. Check internet connectivity."
                  : "Session expired. Please sign in again.";
          android.util.Log.w("Fieldbook", "Sync auth failed: " + lastError);
          break;
        }
        JSONObject rec = visits.read(id);
        if (rec == null) continue;
        byte[] body = rec.toString().getBytes(StandardCharsets.UTF_8);
        PutResult res = putVisit(url, id, token, body);
        if (res.code == 401) {
          token = validIdToken(prefs, true);
          if (token == null) {
            boolean hasRefresh = !prefs.getString("refresh_token", "").isEmpty();
            retry = hasRefresh;
            lastError = "Authentication failed (401). Sign in again.";
            android.util.Log.w("Fieldbook", "Sync token refresh failed after 401");
            break;
          }
          res = putVisit(url, id, token, body);
        }
        if (res.code >= 200 && res.code < 300) {
          visits.acknowledged(id);
          uploaded++;
          remaining = Math.max(0, remaining - 1);
          android.util.Log.i("Fieldbook", "Synced visit " + id + " (HTTP " + res.code + ")");
        } else {
          String snippet = res.body == null ? "" : res.body.trim();
          if (snippet.length() > 160) snippet = snippet.substring(0, 160);
          lastError =
              "Upload failed for "
                  + id.substring(0, Math.min(6, id.length()))
                  + " (HTTP "
                  + res.code
                  + (snippet.isEmpty() ? "" : ": " + snippet)
                  + ", size="
                  + body.length
                  + "B)";
          android.util.Log.w("Fieldbook", "Sync error: " + lastError);
          if (res.code == 400 || res.code == 409 || res.code == 413) {
            // Permanent per-visit issue: continue trying remaining visits instead of blocking queue
            continue;
          }
          retry = res.code != 403;
          break;
        }
      }
      remaining = visits.pendingCount();
    } catch (Exception e) {
      retry = true;
      lastError = e.getClass().getSimpleName() + ": " + (e.getMessage() != null ? e.getMessage() : "network error");
      android.util.Log.w("Fieldbook", "Sync exception: " + lastError, e);
    }
    prefs
        .edit()
        .putString("last_sync_error", lastError)
        .putLong("last_sync_at", System.currentTimeMillis())
        .apply();
    android.util.Log.i(
        "Fieldbook",
        "Sync finished: uploaded=" + uploaded + " remaining=" + remaining + " retry=" + retry);
    return new SyncOutcome(uploaded, remaining, retry, lastError);
  }

  public boolean onStartJob(JobParameters params) {
    worker =
        new Thread(
            () -> {
              SyncOutcome out = syncPending(this);
              if (!Thread.currentThread().isInterrupted()) jobFinished(params, out.retry);
            },
            "field-sync");
    worker.start();
    return true;
  }

  public boolean onStopJob(JobParameters p) {
    if (worker != null) worker.interrupt();
    return true;
  }
}
