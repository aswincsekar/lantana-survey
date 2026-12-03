# Google Cloud backend

Android scanning works offline. Cloud Run hosts the optional dashboard and visit API. Survey data is stored either in Cloud Firestore (`FIRESTORE_DATABASE`) or in a private Cloud Storage bucket (`FIELD_BUCKET`). Firebase Authentication (Google Sign-In / Phone OTP) authenticates researchers on both the web dashboard and Android background sync, verified server-side via the Firebase Admin SDK. GitHub Pages serves the temporary public APK download page separately.

Run Cloud Build from the repository root. Firebase web config is supplied at runtime through Cloud Run environment variables (no gitignored `firebase-applet-config.json` or `.firebaserc` files are copied into the Docker image). Supply an existing Artifact Registry Docker repository, a runtime service account, and either `_BUCKET` (with Storage Object Creator/Viewer) or `_FIRESTORE_DATABASE`. Ensure your Cloud Run domain is added to Firebase Authentication's authorized domains (`gcloud alpha firebase auth providers enable`). Optionally set `ALLOWED_EMAILS` on Cloud Run to restrict access to specific Google accounts.

```sh
gcloud builds submit --project="$PROJECT_ID" --config=cloud/gcp/cloudbuild.yaml \
  --substitutions="_REGION=$REGION,_IMAGE=$REGION-docker.pkg.dev/$PROJECT_ID/$ARTIFACT_REPO/lantana-survey:$VERSION,_SERVICE_ACCOUNT=$RUNTIME_ACCOUNT,_BUCKET=$VISIT_BUCKET,_FIREBASE_API_KEY=$FIREBASE_API_KEY,_FIREBASE_AUTH_DOMAIN=$FIREBASE_AUTH_DOMAIN,_FIREBASE_APP_ID=$FIREBASE_APP_ID,_FIRESTORE_DATABASE=$FIRESTORE_DATABASE,_GOOGLE_MAPS_CLIENT_KEY=$GOOGLE_MAPS_CLIENT_KEY" --quiet
```

The API verifies Firebase ID tokens inside the application (`Authorization: Bearer <id_token>`), so the Cloud Run HTTPS endpoint accepts public HTTPS requests while requiring a valid Firebase Auth session for `/me`, `/patches`, and `/visits`. Set the Cloud Run URL and sign in in the Android app's Settings screen.
