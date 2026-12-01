# Google Cloud backend

Android scanning works offline. Cloud Run hosts the optional dashboard and visit API. A private Cloud Storage bucket holds immutable visit records. Firebase Authentication (Google Sign-In) authenticates researchers on both the web dashboard and Android background sync, verified server-side via the Firebase Admin SDK. GitHub Pages serves the temporary public APK download page separately.

Run Cloud Build from the repository root. Supply a private bucket, an existing Artifact Registry Docker repository, and a runtime service account. Grant the runtime account object creator and object viewer on the bucket. Ensure your Cloud Run domain is added to Firebase Authentication's authorized domains (`gcloud alpha firebase auth providers enable`). Optionally set `ALLOWED_EMAILS` on Cloud Run to restrict access to specific Google accounts.

```sh
gcloud builds submit --project="$PROJECT_ID" --config=cloud/gcp/cloudbuild.yaml \
  --substitutions="_REGION=$REGION,_IMAGE=$REGION-docker.pkg.dev/$PROJECT_ID/$ARTIFACT_REPO/lantana-survey:$VERSION,_SERVICE_ACCOUNT=$RUNTIME_ACCOUNT,_BUCKET=$VISIT_BUCKET" --quiet
```

The API verifies Firebase ID tokens inside the application (`Authorization: Bearer <id_token>`), so the Cloud Run HTTPS endpoint accepts public HTTPS requests while requiring a valid Firebase Auth session for `/me` and `/visits`. Set the Cloud Run URL and sign in with Google in the Android app's Settings screen.
