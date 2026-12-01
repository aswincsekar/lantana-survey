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

  static int putVisit(String url, String id, String token, byte[] body) throws Exception {
    HttpURLConnection conn = (HttpURLConnection) new URL(url + "/visits/" + id).openConnection();
    try {
      conn.setInstanceFollowRedirects(false);
      conn.setConnectTimeout(10000);
      conn.setReadTimeout(15000);
      conn.setRequestMethod("PUT");
      conn.setDoOutput(true);
      conn.setRequestProperty("Content-Type", "application/json");
      conn.setRequestProperty("Authorization", "Bearer " + token);
      conn.setFixedLengthStreamingMode(body.length);
      try (OutputStream out = conn.getOutputStream()) {
        out.write(body);
      }
      return conn.getResponseCode();
    } finally {
      conn.disconnect();
    }
  }

  public boolean onStartJob(JobParameters params) {
    worker =
        new Thread(
            () -> {
              boolean retry = false;
              try (Visits visits = new Visits(this)) {
                SharedPreferences prefs = getSharedPreferences("sync", 0);
                String url = prefs.getString("url", "");
                String id;
                while (!Thread.currentThread().isInterrupted() && (id = visits.pending()) != null) {
                  String token = validIdToken(prefs, false);
                  if (token == null) {
                    retry = !prefs.getString("refresh_token", "").isEmpty();
                    break;
                  }
                  byte[] body = visits.read(id).toString().getBytes(StandardCharsets.UTF_8);
                  int code = putVisit(url, id, token, body);
                  if (code == 401) {
                    token = validIdToken(prefs, true);
                    if (token == null) {
                      retry = !prefs.getString("refresh_token", "").isEmpty();
                      break;
                    }
                    code = putVisit(url, id, token, body);
                  }
                  if (code < 200 || code >= 300) {
                    retry = code != 403 && code != 409 && code != 400;
                    break;
                  }
                  visits.acknowledged(id);
                }
              } catch (Exception e) {
                retry = true;
              }
              if (!Thread.currentThread().isInterrupted()) jobFinished(params, retry);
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
