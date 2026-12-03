"use strict";
const $ = (id) => document.getElementById(id),
  main = $("main"),
  topbar = $("topbar"),
  headerBadge = $("header-badge"),
  phone = typeof Field !== "undefined",
  i18n = window.AranyaI18n || {
    LANGUAGES: [{ code: "en", nativeName: "English", englishName: "English", locale: "en-IN" }],
    getLanguage: () => "en",
    setLanguage: () => "en",
    getLocale: () => "en-IN",
    getLanguageMeta: () => ({ code: "en", nativeName: "English", englishName: "English" }),
    t: (k) => k,
    tPhase: (p) => p,
    tSource: (s) => s,
    tIdentity: (x) => x,
    applyStaticChrome: () => {},
  },
  t = (key, vars) => i18n.t(key, vars),
  tPhase = (phase) => i18n.tPhase(phase),
  tSource = (source) => i18n.tSource(source),
  tIdentity = (id) => i18n.tIdentity(id);

function mapTypeLabel(typeId) {
  if (typeId === "satellite") return t("map_type_satellite");
  if (typeId === "terrain") return t("map_type_terrain");
  if (typeId === "roadmap") return t("map_type_roadmap");
  return t("map_type_hybrid");
}

function createLanguageSelect(compact) {
  const sel = el("select", undefined, "m3-lang-select");
  sel.setAttribute("aria-label", t("language_label"));
  const cur = i18n.getLanguage();
  for (const lang of i18n.LANGUAGES) {
    const label =
      compact || lang.code === "en"
        ? lang.nativeName
        : lang.nativeName + " · " + lang.englishName;
    const opt = el("option", label);
    opt.value = lang.code;
    if (lang.code === cur) opt.selected = true;
    sel.append(opt);
  }
  sel.onchange = () => {
    const code = sel.value;
    i18n.setLanguage(code);
    const meta = i18n.getLanguageMeta(code);
    notice(t("language_changed", { lang: meta.nativeName }));
    rerenderCurrentPage();
  };
  return sel;
}

function rerenderCurrentPage() {
  i18n.applyStaticChrome();
  updateChrome();
  if (currentPage === "auth") authScreen();
  else if (currentPage === "journal") home();
  else if (currentPage === "map") map();
  else if (currentPage === "physmap") physicalMapImport();
  else if (currentPage === "settings") settings();
  else if (currentPage === "detail" && current) detail(current);
}

let records = [],
  current = "",
  currentPage = "",
  timer,
  receiveDepth,
  firebaseAuth = null,
  firebaseConfig = null,
  firebaseOps = null,
  firebaseDb = null,
  firebaseFs = null,
  firestoreVisits = null,
  firestorePatches = [],
  unsubVisits = null,
  unsubPatches = null,
  authUser = null,
  userProfile = { name: "", email: "", phone: "", role: "researcher" },
  hasAdminTokenClaim = false,
  authReady = phone,
  authAlert = "",
  authTab = "login",
  signupName = "",
  signupEmail = "",
  countryCode = "+91",
  phoneInputVal = "",
  otpConfirmation = null,
  otpSentTo = "",
  otpSending = false,
  resendSeconds = 0,
  resendInterval = null,
  recaptchaVerifier = null,
  androidAutoTriggered = false,
  authFlowInFlight = false,
  needsProfileCompletion = false,
  pendingAuthProvider = "",
  profileFormName = "",
  profileFormEmail = "",
  profileFormError = "",
  editingProfile = false,
  profileSaving = false,
  confirmDeleteAccount = false,
  deletingAccount = false;

const initialParams = !phone ? new URLSearchParams(location.search) : null;
const androidAuthState =
  initialParams && initialParams.get("android_auth") === "1"
    ? initialParams.get("state") || ""
    : "";
const androidInitialMode = initialParams ? initialParams.get("mode") || "" : "";
const androidInitialPhone = initialParams ? initialParams.get("phone") || "" : "";
const androidInitialName = initialParams ? initialParams.get("name") || "" : "";
const androidInitialEmail = initialParams ? initialParams.get("email") || "" : "";
const androidInitialTab = initialParams ? initialParams.get("tab") || "" : "";
const androidForceSignOut = initialParams
  ? initialParams.get("force_signout") === "1"
  : false;

if (androidInitialTab === "signup" || androidInitialName || androidInitialEmail) {
  authTab = "signup";
}
if (androidInitialName) signupName = androidInitialName;
if (androidInitialEmail) signupEmail = androidInitialEmail;

if (androidInitialPhone) {
  const matched = ["+91", "+1", "+44", "+61", "+65", "+971"].find((c) =>
    androidInitialPhone.startsWith(c),
  );
  if (matched) {
    countryCode = matched;
    phoneInputVal = androidInitialPhone.slice(matched.length);
  } else {
    countryCode = "custom";
    phoneInputVal = androidInitialPhone;
  }
}

window.addEventListener(
  "scroll",
  () => {
    if (topbar) topbar.classList.toggle("scrolled", window.scrollY > 4);
  },
  { passive: true },
);

function el(tag, text, cls) {
  const n = document.createElement(tag);
  if (text !== undefined) n.textContent = text;
  if (cls) n.className = cls;
  return n;
}
function button(parent, label, action, cls) {
  const b = el("button", label, cls);
  b.type = "button";
  b.onclick = action;
  parent.append(b);
  return b;
}
function svgIcon(pathD, viewBox) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", viewBox || "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const p = document.createElementNS(ns, "path");
  p.setAttribute("d", pathD);
  svg.append(p);
  return svg;
}
function m3OutlinedField(labelText, controls, id, supportingLeft, supportingRight) {
  const wrap = el("div", undefined, "m3-field-wrap");
  const box = el("div", undefined, "m3-outlined-box");
  const lbl = el("label", labelText);
  if (id) {
    const target = Array.isArray(controls) ? controls[controls.length - 1] : controls;
    target.id = id;
    lbl.setAttribute("for", id);
  }
  box.append(lbl);
  if (Array.isArray(controls)) {
    controls.forEach((c) => box.append(c));
  } else {
    box.append(controls);
  }
  wrap.append(box);
  if (supportingLeft || supportingRight) {
    const row = el("div", undefined, "m3-supporting-row");
    row.append(el("span", supportingLeft || ""));
    if (supportingRight) row.append(supportingRight);
    wrap.append(row);
  }
  return wrap;
}
function notice(text) {
  clearTimeout(timer);
  $("notice").textContent = text;
  timer = setTimeout(() => ($("notice").textContent = ""), 4500);
}

function phoneSyncStatus() {
  if (!phone)
    return {
      signedIn: false,
      url: "",
      name: "",
      email: "",
      phone: "",
      provider: "",
      identity: "",
    };
  try {
    if (typeof Field.syncStatus === "function")
      return JSON.parse(Field.syncStatus());
  } catch (_) {}
  return {
    signedIn: false,
    url: "http://localhost:8081",
    name: "",
    email: "",
    phone: "",
    provider: "",
    identity: "",
  };
}

function isLoggedIn() {
  return phone ? phoneSyncStatus().signedIn : Boolean(authUser);
}

function currentIdentityLabel() {
  if (phone) {
    const s = phoneSyncStatus();
    return s.name || s.identity || s.email || s.phone || t("signed_in");
  }
  if (!authUser) return "";
  return (
    userProfile.name ||
    authUser.displayName ||
    userProfile.email ||
    authUser.email ||
    userProfile.phone ||
    authUser.phoneNumber ||
    t("signed_in")
  );
}

function sectionTitleFor(name) {
  if (name === "map") return t("nav_map");
  if (name === "settings") return t("nav_account");
  if (name === "detail") return t("section_recent_obs");
  if (name === "example") return t("diag_title");
  return t("nav_journal");
}

function updateChrome() {
  i18n.applyStaticChrome();
  const authed = isLoggedIn() && !androidAuthState && !needsProfileCompletion;
  topbar.hidden = !authed;
  $("nav").hidden = !authed;
  main.classList.toggle("auth-layout", !authed);
  if (authed && headerBadge) {
    const lbl = currentIdentityLabel();
    headerBadge.replaceChildren(
      el("span", initialsFor(lbl), "m3-account-dot"),
      el("span", lbl),
    );
    headerBadge.onclick = settings;
  }
}

function page(name) {
  if (currentPage === "map" && name !== "map") {
    cleanupPatchMap();
  }
  if (currentPage === "physmap" && name !== "physmap") {
    cleanupPhysicalMap();
  }
  if (name !== "settings") {
    editingProfile = false;
    profileSaving = false;
    confirmDeleteAccount = false;
    deletingAccount = false;
    if (name !== "auth") profileFormError = "";
  }
  currentPage = name;
  receiveDepth = null;
  main.replaceChildren();
  updateChrome();
  for (const id of ["journal", "map", "settings"])
    $(id).setAttribute("aria-current", String(id === name));
  window.scrollTo(0, 0);
}

function refreshAuthUi() {
  editingProfile = false;
  profileSaving = false;
  confirmDeleteAccount = false;
  deletingAccount = false;
  profileFormError = "";
  updateChrome();
  if (isLoggedIn()) home();
  else authScreen();
}

function onNativeAuthComplete() {
  otpConfirmation = null;
  otpSentTo = "";
  otpSending = false;
  authAlert = "";
  needsProfileCompletion = false;
  home();
}

function onNativeProfileUpdated() {
  editingProfile = false;
  profileSaving = false;
  profileFormError = "";
  updateChrome();
  settings();
}

function onNativeProfileError(msg) {
  profileSaving = false;
  profileFormError = msg || "Could not update profile.";
  settings();
}

function onNativeAccountDeleted() {
  records = [];
  refreshAuthUi();
}

async function api(path, method, payload) {
  if (!authUser) {
    authScreen();
    throw Error("Sign in to access AranyaScan.");
  }
  const token = await authUser.getIdToken();
  const opts = {
    method: method || "GET",
    headers: { Authorization: "Bearer " + token },
    cache: "no-store",
  };
  if (payload !== undefined) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(payload);
  }
  const r = await fetch(path, opts);
  if (r.status === 401 || r.status === 403) {
    throw Error(
      r.status === 403
        ? "This account is not on the allowed researcher list."
        : "Session expired. Please sign in again.",
    );
  }
  if (!r.ok) throw Error("Could not read dashboard (" + r.status + ").");
  if (r.status === 204) return null;
  return r.json();
}
function formatFirestoreError(error, operationType, path) {
  const u = firebaseAuth && firebaseAuth.currentUser;
  return {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: u ? u.uid : null,
      email: u ? u.email : null,
      emailVerified: u ? u.emailVerified : null,
      isAnonymous: u ? u.isAnonymous : null,
      tenantId: u ? u.tenantId : null,
      providerInfo: u && u.providerData
        ? u.providerData.map((p) => ({
            providerId: p.providerId,
            email: p.email,
          }))
        : [],
    },
  };
}

function handleFirestoreError(error, operationType, path) {
  const errInfo = formatFirestoreError(error, operationType, path);
  console.error("Firestore Error: ", JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

function stopFirestoreListeners() {
  if (unsubVisits) {
    unsubVisits();
    unsubVisits = null;
  }
  if (unsubPatches) {
    unsubPatches();
    unsubPatches = null;
  }
  firestoreVisits = null;
  firestorePatches = [];
}

async function checkAdminClaim(user) {
  if (!user || typeof user.getIdTokenResult !== "function") return false;
  try {
    const res = await user.getIdTokenResult();
    return Boolean(res && res.claims && res.claims.admin === true);
  } catch (_) {
    return false;
  }
}

function isCurrentUserAdmin() {
  return Boolean(
    hasAdminTokenClaim || (userProfile && userProfile.role === "admin"),
  );
}

function startFirestoreListeners(user) {
  stopFirestoreListeners();
  if (!user || !firebaseDb || !firebaseFs || androidAuthState) return;
  const isAdmin = isCurrentUserAdmin();
  const visitsRef = firebaseFs.collection(firebaseDb, "visits");
  const patchesRef = firebaseFs.collection(firebaseDb, "patches");
  const visitsQuery = isAdmin
    ? visitsRef
    : firebaseFs.query(visitsRef, firebaseFs.where("ownerId", "==", user.uid));
  /* Shared non-PII patch locations are visible to all authenticated researchers on the map. */
  const patchesQuery = patchesRef;

  unsubVisits = firebaseFs.onSnapshot(
    visitsQuery,
    (snap) => {
      firestoreVisits = snap.docs
        .map((d) => d.data())
        .sort((a, b) => (b.at || 0) - (a.at || 0));
      if (currentPage === "journal") home();
      else if (currentPage === "map") {
        records = firestoreVisits;
        currentPatchSummaries = mergePatchSummaries(records, firestorePatches);
        refreshPatchMatchUi(false);
      }
    },
    (err) => {
      try {
        handleFirestoreError(err, "list", "visits");
      } catch (_) {}
    },
  );

  unsubPatches = firebaseFs.onSnapshot(
    patchesQuery,
    (snap) => {
      firestorePatches = snap.docs.map((d) => d.data());
      if (currentPage === "map") {
        currentPatchSummaries = mergePatchSummaries(records, firestorePatches);
        refreshPatchMatchUi(false);
      } else if (currentPage === "physmap") {
        currentPatchSummaries = mergePatchSummaries(records, firestorePatches);
        refreshPhysicalMapUi();
      }
    },
    (err) => {
      try {
        handleFirestoreError(err, "list", "patches");
      } catch (_) {}
    },
  );
}

async function listSharedPatches() {
  if (phone) {
    let cached = [];
    if (typeof Field.sharedPatches === "function") {
      try {
        cached = JSON.parse(Field.sharedPatches());
      } catch (_) {
        cached = [];
      }
    }
    if (typeof Field.refreshSharedPatches === "function") {
      try {
        Field.refreshSharedPatches();
      } catch (_) {}
    }
    return Array.isArray(cached) ? cached : [];
  }
  if (firestorePatches && firestorePatches.length) return firestorePatches;
  if (firebaseDb && firebaseFs && authUser) {
    try {
      const snap = await firebaseFs.getDocs(
        firebaseFs.collection(firebaseDb, "patches"),
      );
      firestorePatches = snap.docs.map((d) => d.data());
      return firestorePatches;
    } catch (err) {
      handleFirestoreError(err, "list", "patches");
    }
  }
  try {
    const remote = await api("/patches");
    return Array.isArray(remote) ? remote : [];
  } catch (_) {
    return [];
  }
}

function onSharedPatchesLoaded(patches) {
  if (!Array.isArray(patches)) return;
  firestorePatches = patches;
  currentPatchSummaries = mergePatchSummaries(records, firestorePatches);
  if (currentPage === "map") refreshPatchMatchUi(false);
  else if (currentPage === "physmap") refreshPhysicalMapUi();
}

async function list() {
  if (phone) return JSON.parse(Field.visits());
  if (firestoreVisits !== null) return firestoreVisits;
  if (firebaseDb && firebaseFs && authUser) {
    const isAdmin = isCurrentUserAdmin();
    const visitsRef = firebaseFs.collection(firebaseDb, "visits");
    const q = isAdmin
      ? visitsRef
      : firebaseFs.query(
          visitsRef,
          firebaseFs.where("ownerId", "==", authUser.uid),
        );
    try {
      const snap = await firebaseFs.getDocs(q);
      return snap.docs
        .map((d) => d.data())
        .sort((a, b) => (b.at || 0) - (a.at || 0));
    } catch (err) {
      handleFirestoreError(err, "list", "visits");
    }
  }
  return api("/visits");
}

async function read(id) {
  if (phone) return JSON.parse(Field.visit(id));
  if (firebaseDb && firebaseFs && authUser) {
    const visitPath = "visits/" + id;
    try {
      const vSnap = await firebaseFs.getDoc(
        firebaseFs.doc(firebaseDb, "visits", id),
      );
      if (vSnap.exists()) {
        const record = { ...vSnap.data() };
        try {
          const mSnap = await firebaseFs.getDoc(
            firebaseFs.doc(firebaseDb, "visit_media", id),
          );
          if (mSnap.exists()) {
            const media = mSnap.data();
            record.photo = media.photo || "";
            record.mask = media.mask || "";
            if (media.closeup) record.closeup = media.closeup;
          }
        } catch (_) {}
        return record;
      }
    } catch (err) {
      handleFirestoreError(err, "get", visitPath);
    }
  }
  return api("/visits/" + encodeURIComponent(id));
}
function time(v) {
  return new Date(v.at).toLocaleString(i18n.getLocale(), {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}
function patchName(v) {
  return t("patch_prefix", { code: v.patch.slice(0, 6).toUpperCase() });
}
function identityLabel(v) {
  return tIdentity(v && v.identity);
}
function identityChipClass(v) {
  if (v.identity === "likely_lantana") return "m3-status-chip chip-confirmed";
  if (v.identity === "closeup_match") return "m3-status-chip chip-possible";
  return "m3-status-chip chip-neutral";
}

function row(v, container) {
  const b = button(container || main, "", () => detail(v.id), "row");
  const info = el("span", undefined, "row-main");
  const titleRow = el("span", undefined, "row-title");
  titleRow.append(
    el("span", patchName(v)),
    el("span", "· " + tPhase(v.phase), "row-phase"),
  );
  info.append(titleRow, el("small", time(v)));
  const metric = el("span", undefined, "metric");
  const check = v.photoCheck || v;
  if (!v.photoCheck && v.cover != null) {
    metric.append(el("span", Math.round(v.cover) + "%", "cover-value"));
  }
  metric.append(el("span", identityLabel(check), identityChipClass(check)));
  b.append(info, metric);
}

/* ==========================================================================
   M3 AUTH SCREEN (GOOGLE + MOBILE OTP)
   ========================================================================== */

function normalizeE164(prefix, rawDigits) {
  const cleaned = rawDigits.replace(/[\s\-()]/g, "");
  if (cleaned.startsWith("+")) return cleaned;
  if (prefix === "custom") return "+" + cleaned.replace(/^\+/, "");
  return prefix + cleaned.replace(/^0+/, "");
}

function clearRecaptcha() {
  if (recaptchaVerifier) {
    try {
      recaptchaVerifier.clear();
    } catch (_) {}
    recaptchaVerifier = null;
  }
  const host = document.getElementById("recaptcha-host");
  if (host) {
    host.replaceChildren();
    const slot = el("div");
    slot.id = "recaptcha-slot";
    host.append(slot);
  }
}

function startResendTimer() {
  clearInterval(resendInterval);
  resendSeconds = 30;
  resendInterval = setInterval(() => {
    resendSeconds = Math.max(0, resendSeconds - 1);
    const btn = document.getElementById("resend-otp-btn");
    if (btn) {
      btn.disabled = resendSeconds > 0;
      btn.textContent =
        resendSeconds > 0
          ? t("auth_resend_in", { s: resendSeconds })
          : t("auth_resend_code");
    }
    if (resendSeconds === 0) clearInterval(resendInterval);
  }, 1000);
}

async function syncFirestoreUserDoc(user, nameHint, emailHint, explicitEmail) {
  if (!firebaseDb || !firebaseFs || !user) return null;
  const path = "users/" + user.uid;
  const userRef = firebaseFs.doc(firebaseDb, "users", user.uid);
  let existing = null;
  try {
    const snap = await firebaseFs.getDocFromServer(userRef);
    if (snap.exists()) existing = snap.data();
  } catch (err) {
    if (err instanceof Error && err.message.includes("the client is offline")) {
      console.error("Please check your Firebase configuration.");
    } else if (
      err instanceof Error &&
      err.message.includes("Missing or insufficient permissions")
    ) {
      handleFirestoreError(err, "get", path);
    }
  }
  const resolvedName = (
    nameHint ||
    (existing && existing.name) ||
    user.displayName ||
    ""
  )
    .trim()
    .slice(0, 120);
  const rawEmail = (
    explicitEmail
      ? emailHint || user.email || ""
      : emailHint || user.email || (existing && existing.email) || ""
  )
    .trim()
    .slice(0, 320);
  const emailRegex = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
  const resolvedEmail = emailRegex.test(rawEmail) ? rawEmail : "";
  const resolvedPhone = (
    user.phoneNumber ||
    (existing && existing.phone) ||
    ""
  ).slice(0, 24);
  const claimAdmin = await checkAdminClaim(user);
  hasAdminTokenClaim = claimAdmin;
  const resolvedRole =
    existing && existing.role
      ? existing.role
      : claimAdmin
        ? "admin"
        : "researcher";
  const docData = {
    uid: user.uid,
    name: resolvedName,
    email: resolvedEmail,
    phone: resolvedPhone,
    provider: user.phoneNumber && !user.email ? "phone" : "google",
    role: resolvedRole,
    createdAt:
      existing && existing.createdAt
        ? existing.createdAt
        : firebaseFs.serverTimestamp(),
    lastLoginAt: firebaseFs.serverTimestamp(),
  };
  try {
    await firebaseFs.setDoc(userRef, docData);
    return {
      uid: user.uid,
      name: resolvedName,
      email: resolvedEmail,
      phone: resolvedPhone,
      role: resolvedRole,
      existed: Boolean(existing),
    };
  } catch (err) {
    handleFirestoreError(err, existing ? "update" : "create", path);
  }
}

async function syncUserProfile(user, opts) {
  const options = opts || {};
  const explicitEmail = Boolean(options.explicitEmail);
  const pendingName =
    options.name !== undefined
      ? options.name.trim()
      : signupName.trim() || user.displayName || "";
  const pendingEmail =
    options.email !== undefined
      ? options.email.trim()
      : signupEmail.trim() || user.email || "";
  if (
    pendingName &&
    pendingName !== (user.displayName || "") &&
    firebaseOps &&
    typeof firebaseOps.updateProfile === "function"
  ) {
    try {
      await firebaseOps.updateProfile(user, { displayName: pendingName });
    } catch (_) {}
  }
  let existed = false;
  let fsProf = null;
  try {
    fsProf = await syncFirestoreUserDoc(
      user,
      pendingName,
      pendingEmail,
      explicitEmail,
    );
    if (fsProf) {
      existed = Boolean(fsProf.existed);
      userProfile = {
        uid: fsProf.uid,
        name: fsProf.name,
        email: fsProf.email,
        phone: fsProf.phone,
        role: fsProf.role || "researcher",
      };
    }
  } catch (_) {}
  if (pendingName || pendingEmail || explicitEmail) {
    try {
      const apiProf = await api("/profile", "POST", {
        name: pendingName,
        email: pendingEmail,
      });
      userProfile = {
        ...userProfile,
        ...apiProf,
        name: apiProf.name || userProfile.name || "",
        email: explicitEmail
          ? apiProf.email || ""
          : apiProf.email || userProfile.email || "",
        role: apiProf.role || userProfile.role || "researcher",
      };
      return { ...userProfile, existed };
    } catch (_) {}
  }
  try {
    const me = await api("/me");
    userProfile = {
      uid: me.uid || user.uid,
      name: me.name || userProfile.name || user.displayName || "",
      email: me.email || userProfile.email || user.email || "",
      phone: me.phone || userProfile.phone || user.phoneNumber || "",
      role: me.role || userProfile.role || "researcher",
    };
  } catch (_) {}
  return { ...userProfile, existed };
}

function validateProfileFields(rawName, rawEmail) {
  const cleanName = (rawName || "").trim();
  const cleanEmail = (rawEmail || "").trim();
  if (cleanName.length < 2 || cleanName.length > 120) {
    return { error: "Enter your full name (at least 2 characters)." };
  }
  if (
    cleanEmail &&
    (cleanEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail))
  ) {
    return { error: "Enter a valid email address or leave it blank." };
  }
  return { name: cleanName, email: cleanEmail, error: "" };
}

async function saveProfileChanges(rawName, rawEmail, fromOnboarding) {
  const check = validateProfileFields(rawName, rawEmail);
  if (check.error) {
    profileFormError = check.error;
    if (fromOnboarding) authScreen();
    else settings();
    return;
  }
  profileFormError = "";
  profileSaving = true;
  if (phone && !fromOnboarding) {
    settings();
    Field.updateProfile(check.name, check.email);
    return;
  }
  if (!authUser) {
    profileSaving = false;
    authScreen();
    return;
  }
  if (fromOnboarding) authScreen();
  else settings();
  try {
    await syncUserProfile(authUser, {
      name: check.name,
      email: check.email,
      explicitEmail: true,
    });
    profileSaving = false;
    editingProfile = false;
    profileFormName = "";
    profileFormEmail = "";
    if (fromOnboarding) {
      needsProfileCompletion = false;
      signupName = "";
      signupEmail = "";
      if (androidAuthState) {
        const deepLink = await buildAndroidDeepLink(
          authUser,
          pendingAuthProvider,
        );
        location.href = deepLink;
        authScreen(deepLink);
        return;
      }
      startFirestoreListeners(authUser);
      notice(t("auth_welcome_new", { name: check.name }));
      home();
    } else {
      updateChrome();
      notice(t("auth_profile_updated"));
      settings();
    }
  } catch (err) {
    profileSaving = false;
    profileFormError =
      err && err.message ? err.message : "Could not save profile changes.";
    if (fromOnboarding) authScreen();
    else settings();
  }
}

async function deleteWebAccount() {
  if (!authUser || !firebaseOps) return;
  deletingAccount = true;
  settings();
  try {
    const lastSignInMs =
      authUser.metadata && authUser.metadata.lastSignInTime
        ? Date.parse(authUser.metadata.lastSignInTime)
        : 0;
    const isGoogleUser =
      Array.isArray(authUser.providerData) &&
      authUser.providerData.some((p) => p && p.providerId === "google.com");
    const sessionStale =
      lastSignInMs > 0 && Date.now() - lastSignInMs > 4.5 * 60 * 1000;
    if (sessionStale) {
      if (isGoogleUser && typeof firebaseOps.reauthenticateWithPopup === "function") {
        const provider = new firebaseOps.GoogleAuthProvider();
        provider.setCustomParameters({ prompt: "select_account" });
        await firebaseOps.reauthenticateWithPopup(authUser, provider);
      } else {
        deletingAccount = false;
        confirmDeleteAccount = false;
        notice(
          "For your security, please sign out and sign back in, then tap Delete account again.",
        );
        settings();
        return;
      }
    }
    const uid = authUser.uid;
    stopFirestoreListeners();
    if (firebaseDb && firebaseFs) {
      try {
        await firebaseFs.deleteDoc(firebaseFs.doc(firebaseDb, "users", uid));
      } catch (_) {}
    }
    let authDeletedOnServer = false;
    try {
      const res = await api("/account", "DELETE");
      authDeletedOnServer = Boolean(res && res.authDeleted);
    } catch (_) {}
    if (authDeletedOnServer) {
      try {
        await firebaseOps.signOut(firebaseAuth);
      } catch (_) {}
    } else {
      await firebaseOps.deleteUser(authUser);
    }
    authUser = null;
    hasAdminTokenClaim = false;
    userProfile = { name: "", email: "", phone: "", role: "researcher" };
    records = [];
    authAlert = "";
    editingProfile = false;
    confirmDeleteAccount = false;
    deletingAccount = false;
    needsProfileCompletion = false;
    notice("Account permanently deleted.");
    authScreen();
  } catch (err) {
    deletingAccount = false;
    const code = err && err.code ? err.code : "";
    if (code === "auth/requires-recent-login") {
      confirmDeleteAccount = false;
      notice(
        "For your security, please sign out and sign back in, then tap Delete account again.",
      );
    } else if (
      code === "auth/popup-closed-by-user" ||
      code === "auth/cancelled-popup-request"
    ) {
      notice("Re-authentication cancelled. Your account was not deleted.");
    } else {
      notice(
        err && err.message
          ? err.message
          : "Could not delete account. Please try again.",
      );
    }
    settings();
  }
}

async function buildAndroidDeepLink(user, providerName) {
  const me = await syncUserProfile(user);
  const idToken = await user.getIdToken(true);
  const params = new URLSearchParams({
    state: androidAuthState,
    id_token: idToken,
    refresh_token: user.refreshToken || "",
    api_key: (firebaseConfig && firebaseConfig.apiKey) || "",
    name: me.name || signupName.trim() || user.displayName || "",
    email: me.email || signupEmail.trim() || user.email || "",
    phone: me.phone || user.phoneNumber || "",
    provider:
      providerName || (user.phoneNumber && !user.email ? "phone" : "google"),
  });
  return "org.atree.survey://auth#" + params.toString();
}

async function completeSignInSuccess(user, providerName) {
  authUser = user;
  pendingAuthProvider =
    providerName || (user.phoneNumber && !user.email ? "phone" : "google");
  otpConfirmation = null;
  otpSentTo = "";
  otpSending = false;
  const prof = await syncUserProfile(user);
  if (authTab === "signup" && prof && prof.existed) {
    notice(t("auth_welcome_back"));
  }
  if (!prof || !prof.name || !prof.name.trim()) {
    needsProfileCompletion = true;
    profileFormName = "";
    profileFormEmail = (prof && prof.email) || user.email || "";
    profileFormError = "";
    authScreen();
    return;
  }
  needsProfileCompletion = false;
  if (androidAuthState) {
    const deepLink = await buildAndroidDeepLink(user, pendingAuthProvider);
    location.href = deepLink;
    authScreen(deepLink);
    return;
  }
  signupName = "";
  signupEmail = "";
  startFirestoreListeners(user);
  home();
}

async function sendPhoneOtp(e164, submitBtn) {
  if (!/^\+[1-9]\d{7,14}$/.test(e164)) {
    authAlert = "Enter a valid mobile number with country code (e.g. +91 98765 43210).";
    authScreen();
    return;
  }
  if (!firebaseAuth || !firebaseOps) {
    notice("Authentication is still loading. Try again in a moment.");
    return;
  }
  authAlert = "";
  otpSending = true;
  const activeBtn = submitBtn || document.querySelector(".auth-submit");
  if (activeBtn) {
    activeBtn.disabled = true;
    activeBtn.textContent = t("auth_sending_otp");
  }
  try {
    clearRecaptcha();
    const slot = document.getElementById("recaptcha-slot");
    recaptchaVerifier = new firebaseOps.RecaptchaVerifier(
      firebaseAuth,
      slot || "recaptcha-host",
      { size: "invisible" },
    );
    otpConfirmation = await firebaseOps.signInWithPhoneNumber(
      firebaseAuth,
      e164,
      recaptchaVerifier,
    );
    otpSending = false;
    otpSentTo = e164;
    startResendTimer();
    authScreen();
  } catch (err) {
    otpSending = false;
    clearRecaptcha();
    const code = err && err.code ? err.code : "";
    if (code === "auth/invalid-phone-number") {
      authAlert = "Invalid mobile number format. Check country code and digits.";
    } else if (code === "auth/too-many-requests") {
      authAlert = "Too many OTP attempts. Wait a few minutes or use the test number.";
    } else if (code === "auth/billing-not-enabled") {
      authAlert =
        "Carrier SMS requires Cloud Billing on Firebase, or test immediately with +91 99999 99999 (OTP: 123456).";
    } else {
      authAlert = err && err.message ? err.message : "Could not send SMS verification code.";
    }
    authScreen();
  }
}

async function verifyPhoneOtp(code, verifyBtn) {
  const clean = (code || "").replace(/\D/g, "");
  if (clean.length !== 6) {
    authAlert = "Enter the 6-digit verification code.";
    authScreen();
    return;
  }
  if (!otpConfirmation) {
    authAlert = "Session expired. Request a new OTP.";
    otpSentTo = "";
    authScreen();
    return;
  }
  authAlert = "";
  if (verifyBtn) {
    verifyBtn.disabled = true;
    verifyBtn.textContent = "Verifying…";
  }
  authFlowInFlight = true;
  try {
    const cred = await otpConfirmation.confirm(clean);
    await completeSignInSuccess(cred.user, "phone");
  } catch (err) {
    const errCode = err && err.code ? err.code : "";
    authAlert =
      errCode === "auth/invalid-verification-code"
        ? "Incorrect OTP code. Please check and try again."
        : err && err.message
          ? err.message
          : "OTP verification failed.";
    authScreen();
  } finally {
    authFlowInFlight = false;
  }
}

async function signInGoogle() {
  if (!firebaseAuth || !firebaseOps) {
    notice("Authentication is still loading. Try again in a moment.");
    return;
  }
  authAlert = "";
  authFlowInFlight = true;
  try {
    const provider = new firebaseOps.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });
    const cred = await firebaseOps.signInWithPopup(firebaseAuth, provider);
    await completeSignInSuccess(cred.user, "google");
  } catch (err) {
    const code = err && err.code ? err.code : "";
    if (
      code === "auth/popup-blocked" ||
      code === "auth/popup-closed-by-user" ||
      code === "auth/cancelled-popup-request" ||
      code === "auth/unauthorized-domain"
    ) {
      authAlert =
        code === "auth/unauthorized-domain"
          ? "This domain is not authorized in Firebase Auth yet. Open on localhost or an authorized Cloud Run URL."
          : "Google Sign-In popup could not finish here. Open in a full browser tab or sign in with Mobile OTP above.";
    } else {
      authAlert = err && err.message ? err.message : "Google Sign-In failed.";
    }
    authScreen();
  } finally {
    authFlowInFlight = false;
  }
}

function createGoogleSvg() {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const paths = [
    ["#4285F4", "M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"],
    ["#34A853", "M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"],
    ["#FBBC05", "M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.13-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"],
    ["#EA4335", "M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"],
  ];
  for (const [fill, d] of paths) {
    const p = document.createElementNS(ns, "path");
    p.setAttribute("fill", fill);
    p.setAttribute("d", d);
    svg.append(p);
  }
  return svg;
}

function appendBrowserFallback(container) {
  const standaloneUrl = new URL(location.href);
  if (standaloneUrl.hostname === "127.0.0.1")
    standaloneUrl.hostname = "localhost";
  if (authAlert) {
    const alertBox = el("div", authAlert, "alert");
    alertBox.setAttribute("role", "alert");
    container.append(alertBox);
  }
  if (!phone && (window.self !== window.top || authAlert.includes("popup"))) {
    const link = el("a", "Open in Browser to Sign In", "button-link");
    link.href = standaloneUrl.toString();
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    container.append(link);
  }
}

let showEndpointDrawer = false;

function buildAuthAside() {
  const aside = el("aside", undefined, "auth-aside");
  const brand = el("div", undefined, "auth-aside-brand");
  const logo = el("img");
  logo.src = "vanarekha.png";
  logo.alt = "";
  brand.append(logo, el("span", "AranyaScan"));

  const copy = el("div", undefined, "auth-aside-copy");
  copy.append(
    el("span", t("aside_tag"), "auth-aside-tag"),
    el("h2", t("aside_title")),
    el("p", t("aside_desc")),
  );

  const specs = el("div", undefined, "auth-aside-specs");
  for (const [title, desc] of [
    [t("aside_spec1_t"), t("aside_spec1_d")],
    [t("aside_spec2_t"), t("aside_spec2_d")],
    [t("aside_spec3_t"), t("aside_spec3_d")],
  ]) {
    const cell = el("div");
    cell.append(el("b", title), el("span", desc));
    specs.append(cell);
  }

  aside.append(brand, copy, specs);
  return aside;
}

function authScreen(readyDeepLink) {
  page("auth");
  const shell = el("div", undefined, "auth-shell");
  shell.append(buildAuthAside());

  const panel = el("section", undefined, "auth-main");
  const syncState = phoneSyncStatus();
  let serverUrlInput = null;

  /* Clean top utility row */
  const topRow = el("div", undefined, "auth-top-row");
  const mobileBrand = el("div", undefined, "auth-mobile-brand");
  const mLogo = el("img");
  mLogo.src = "vanarekha.png";
  mLogo.alt = "";
  mobileBrand.append(mLogo, el("span", "AranyaScan"));
  topRow.append(mobileBrand);

  const topActions = el("div", undefined, "auth-top-actions");
  topActions.append(createLanguageSelect(true));

  if (phone) {
    const epBtn = el("button", undefined, "auth-endpoint-btn");
    epBtn.type = "button";
    epBtn.append(
      svgIcon(
        "M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58a.49.49 0 0 0 .12-.61l-1.92-3.32a.49.49 0 0 0-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54a.48.48 0 0 0-.48-.41h-3.84a.48.48 0 0 0-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96a.49.49 0 0 0-.59.22L2.74 8.87a.48.48 0 0 0 .12.61l2.03 1.58c-.05.3-.07.62-.07.94s.02.64.07.94l-2.03 1.58a.49.49 0 0 0-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32a.49.49 0 0 0-.12-.61l-2.01-1.58zM12 15.6A3.6 3.6 0 1 1 12 8.4a3.6 3.6 0 0 1 0 7.2z",
      ),
      el("span", t("auth_server_btn")),
    );
    epBtn.onclick = () => {
      showEndpointDrawer = !showEndpointDrawer;
      authScreen(readyDeepLink);
    };
    topActions.append(epBtn);
  }
  topRow.append(topActions);
  panel.append(topRow);

  const body = el("div", undefined, "auth-body");

  if (!authReady) {
    const heading = el("div", undefined, "auth-heading");
    heading.append(
      el("h1", t("auth_connecting")),
      el("p", t("auth_connecting_sub"), "sub"),
    );
    body.append(heading);
    panel.append(body, el("div", undefined, "auth-footer"));
    shell.append(panel);
    main.append(shell);
    return;
  }

  /* First-time researcher profile completion (e.g. first Mobile OTP sign-in) */
  if (!phone && authUser && needsProfileCompletion) {
    const who = authUser.phoneNumber || authUser.email || "";
    const heading = el("div", undefined, "auth-heading");
    heading.append(
      el("h1", t("auth_complete_title")),
      el(
        "p",
        who ? t("auth_complete_sub_who", { who }) : t("auth_complete_sub"),
        "sub",
      ),
    );
    body.append(heading);

    const stack = el("div", undefined, "m3-form-stack");
    const nameInput = el("input");
    nameInput.type = "text";
    nameInput.autocomplete = "name";
    nameInput.placeholder = "Dr. Aarav Sharma";
    nameInput.value = profileFormName;
    nameInput.oninput = () => {
      profileFormName = nameInput.value;
    };

    const emailInput = el("input");
    emailInput.type = "email";
    emailInput.autocomplete = "email";
    emailInput.placeholder = "aarav@atree.org";
    emailInput.value = profileFormEmail || authUser.email || "";
    const isGoogleEmailLocked = Boolean(authUser.email);
    if (isGoogleEmailLocked) emailInput.readOnly = true;
    emailInput.oninput = () => {
      profileFormEmail = emailInput.value;
    };

    stack.append(
      m3OutlinedField(t("auth_full_name"), nameInput, "onboard-name-input"),
      m3OutlinedField(
        isGoogleEmailLocked ? t("auth_email") : t("auth_email_optional"),
        emailInput,
        "onboard-email-input",
        isGoogleEmailLocked ? t("auth_email_managed_google") : "",
      ),
    );
    body.append(stack);

    if (profileFormError) {
      const errBox = el("div", profileFormError, "alert");
      errBox.setAttribute("role", "alert");
      body.append(errBox);
    }

    const saveBtn = button(
      body,
      profileSaving ? t("auth_saving") : t("auth_save_continue"),
      () => saveProfileChanges(nameInput.value, emailInput.value, true),
      "m3-btn-filled btn-block auth-submit",
    );
    saveBtn.disabled = profileSaving;

    nameInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") saveBtn.click();
    });
    emailInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") saveBtn.click();
    });

    const switchWrap = el("div", undefined, "actions");
    switchWrap.style.marginTop = "12px";
    button(
      switchWrap,
      t("auth_use_different"),
      async () => {
        await firebaseOps.signOut(firebaseAuth);
        authUser = null;
        needsProfileCompletion = false;
        profileFormName = "";
        profileFormEmail = "";
        profileFormError = "";
        authAlert = "";
        authScreen();
      },
      "m3-btn-text",
    );
    body.append(switchWrap);

    const footer = el("footer", undefined, "auth-footer");
    footer.append(
      el("span", t("auth_footer_left")),
      el("span", t("auth_footer_right")),
    );
    panel.append(body, footer);
    shell.append(panel);
    main.append(shell);
    setTimeout(() => nameInput.focus(), 50);
    return;
  }

  /* Android browser handoff once authenticated */
  if (!phone && androidAuthState && authUser && !otpSentTo) {
    const who =
      userProfile.name ||
      authUser.displayName ||
      authUser.email ||
      authUser.phoneNumber ||
      authUser.uid;
    const heading = el("div", undefined, "auth-heading");
    heading.append(
      el("h1", t("auth_continue_app")),
      el("p", t("auth_verified_session", { who }), "sub"),
    );
    body.append(heading);
    button(
      body,
      t("auth_open_app"),
      async () => {
        try {
          const link = readyDeepLink || (await buildAndroidDeepLink(authUser));
          location.href = link;
        } catch (err) {
          authAlert = err.message || "Unable to authorize this account.";
          authScreen();
        }
      },
      "m3-btn-filled btn-block auth-submit",
    );
    const switchWrap = el("div", undefined, "actions");
    switchWrap.style.marginTop = "12px";
    button(
      switchWrap,
      t("auth_use_different"),
      async () => {
        await firebaseOps.signOut(firebaseAuth);
        authUser = null;
        needsProfileCompletion = false;
        authAlert = "";
        authScreen();
      },
      "m3-btn-text",
    );
    body.append(switchWrap);
    appendBrowserFallback(body);
    panel.append(body, el("div", undefined, "auth-footer"));
    shell.append(panel);
    main.append(shell);
    return;
  }

  const heading = el("div", undefined, "auth-heading");
  heading.append(
    el(
      "h1",
      androidAuthState
        ? t("auth_verify_identity")
        : authTab === "login"
          ? t("auth_sign_in")
          : t("auth_create_account"),
    ),
    el(
      "p",
      authTab === "login" ? t("auth_login_sub") : t("auth_signup_sub"),
      "sub",
    ),
  );
  body.append(heading);

  /* M3 Primary Tabs (Sign in | Create account) */
  const tabs = el("div", undefined, "m3-tabs");
  tabs.setAttribute("role", "tablist");
  for (const [id, label] of [
    ["login", t("auth_tab_signin")],
    ["signup", t("auth_tab_signup")],
  ]) {
    const selected = authTab === id;
    const btn = el("button", label, "m3-tab");
    btn.type = "button";
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-selected", String(selected));
    btn.onclick = () => {
      authTab = id;
      authAlert = "";
      authScreen();
    };
    tabs.append(btn);
  }
  body.append(tabs);

  if (!phone && otpSentTo) {
    const statusRow = el("div", undefined, "m3-otp-banner");
    statusRow.append(el("span", t("auth_code_sent_to", { phone: otpSentTo })));
    button(
      statusRow,
      t("auth_change"),
      () => {
        otpSentTo = "";
        otpConfirmation = null;
        authAlert = "";
        authScreen();
      },
      "m3-btn-text",
    );
    body.append(statusRow);

    const otpInput = el("input", undefined, "otp-code-field");
    otpInput.type = "tel";
    otpInput.inputMode = "numeric";
    otpInput.autocomplete = "one-time-code";
    otpInput.maxLength = 6;
    otpInput.placeholder = "000000";
    body.append(
      m3OutlinedField(
        t("auth_otp_label"),
        otpInput,
        "otp-code-input",
        t("auth_otp_help"),
      ),
    );

    const verifyBtn = button(
      body,
      authTab === "login" ? t("auth_verify_signin") : t("auth_verify_signup"),
      () => verifyPhoneOtp(otpInput.value, verifyBtn),
      "m3-btn-filled btn-block auth-submit",
    );
    otpInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") verifyPhoneOtp(otpInput.value, verifyBtn);
    });

    const resendRow = el("div", undefined, "actions");
    resendRow.style.justifyContent = "space-between";
    resendRow.append(el("small", t("auth_no_sms")));
    const resendBtn = button(
      resendRow,
      resendSeconds > 0
        ? t("auth_resend_in", { s: resendSeconds })
        : t("auth_resend_code"),
      () => sendPhoneOtp(otpSentTo, resendBtn),
      "m3-btn-text",
    );
    resendBtn.id = "resend-otp-btn";
    resendBtn.disabled = resendSeconds > 0;
    body.append(resendRow);
    setTimeout(() => otpInput.focus(), 50);
  } else {
    const stack = el("div", undefined, "m3-form-stack");
    let nameInput = null;
    let emailInput = null;

    if (authTab === "signup") {
      nameInput = el("input");
      nameInput.type = "text";
      nameInput.autocomplete = "name";
      nameInput.placeholder = "Dr. Aarav Sharma";
      nameInput.value = signupName;
      nameInput.oninput = () => {
        signupName = nameInput.value;
      };

      emailInput = el("input");
      emailInput.type = "email";
      emailInput.autocomplete = "email";
      emailInput.placeholder = "aarav@atree.org";
      emailInput.value = signupEmail;
      emailInput.oninput = () => {
        signupEmail = emailInput.value;
      };

      stack.append(
        m3OutlinedField(t("auth_full_name"), nameInput, "signup-name-input"),
        m3OutlinedField(t("auth_email"), emailInput, "signup-email-input"),
      );
    }

    /* Unified M3 Outlined Phone Input */
    const ccSelect = el("select", undefined, "m3-cc-select");
    ccSelect.setAttribute("aria-label", "Country code");
    for (const [val, txt] of [
      ["+91", "IN +91"],
      ["+1", "US +1"],
      ["+44", "GB +44"],
      ["+61", "AU +61"],
      ["+65", "SG +65"],
      ["+971", "AE +971"],
      ["custom", "INTL +"],
    ]) {
      const opt = el("option", txt);
      opt.value = val;
      if (val === countryCode) opt.selected = true;
      ccSelect.append(opt);
    }

    const telInput = el("input");
    telInput.type = "tel";
    telInput.inputMode = "tel";
    telInput.autocomplete = "tel-national";
    telInput.placeholder =
      countryCode === "custom" ? "+91 98765 43210" : "98765 43210";
    telInput.value = phoneInputVal;
    ccSelect.onchange = () => {
      countryCode = ccSelect.value;
      telInput.placeholder =
        countryCode === "custom" ? "+91 98765 43210" : "98765 43210";
    };
    telInput.oninput = () => {
      phoneInputVal = telInput.value;
    };

    let testHelper = null;
    if (
      phone ||
      location.hostname === "localhost" ||
      location.hostname === "127.0.0.1"
    ) {
      testHelper = el("button", t("auth_use_test_number"), "m3-inline-link");
      testHelper.type = "button";
      testHelper.onclick = () => {
        countryCode = "+91";
        ccSelect.value = "+91";
        phoneInputVal = "99999 99999";
        telInput.value = phoneInputVal;
        if (authTab === "signup") {
          if (nameInput && !nameInput.value.trim()) {
            signupName = "Field Researcher";
            nameInput.value = signupName;
          }
          if (emailInput && !emailInput.value.trim()) {
            signupEmail = "researcher@atree.org";
            emailInput.value = signupEmail;
          }
        }
        notice(t("auth_test_number_filled"));
      };
    }

    stack.append(
      m3OutlinedField(
        t("auth_mobile_number"),
        [ccSelect, telInput],
        "phone-number-input",
        t("auth_mobile_help"),
        testHelper,
      ),
    );

    if (phone && showEndpointDrawer) {
      serverUrlInput = el("input");
      serverUrlInput.type = "url";
      serverUrlInput.value = syncState.url || "http://localhost:8081";
      serverUrlInput.placeholder = "https://... or http://localhost:8081";
      stack.append(
        m3OutlinedField(t("auth_sync_server_url"), serverUrlInput, "srv-url"),
      );
    }

    body.append(stack);

    const otpBtn = button(
      body,
      otpSending
        ? t("auth_sending_otp")
        : authTab === "login"
          ? t("auth_send_login_otp")
          : t("auth_send_signup_otp"),
      () => {
        if (nameInput) signupName = nameInput.value;
        if (emailInput) signupEmail = emailInput.value;
        phoneInputVal = telInput.value;

        if (authTab === "signup") {
          if (signupName.trim().length < 2) {
            authAlert = "Enter your full name to create an account.";
            authScreen();
            return;
          }
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(signupEmail.trim())) {
            authAlert = "Enter a valid email address to create an account.";
            authScreen();
            return;
          }
        }

        const e164 = normalizeE164(ccSelect.value, telInput.value);
        if (phone) {
          if (!/^\+[1-9]\d{7,14}$/.test(e164)) {
            authAlert = "Enter a valid mobile number (e.g. 98765 43210).";
            authScreen();
            return;
          }
          const endpoint = serverUrlInput
            ? serverUrlInput.value
            : syncState.url;
          Field.startAuth(
            endpoint,
            "phone",
            e164,
            authTab === "signup" ? signupName.trim() : "",
            authTab === "signup" ? signupEmail.trim() : "",
            authTab,
          );
        } else {
          sendPhoneOtp(e164, otpBtn);
        }
      },
      "m3-btn-filled btn-block auth-submit",
    );
    otpBtn.disabled = otpSending;
    telInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") otpBtn.click();
    });
  }

  const recaptchaHost = el("div");
  recaptchaHost.id = "recaptcha-host";
  const recaptchaSlot = el("div");
  recaptchaSlot.id = "recaptcha-slot";
  recaptchaHost.append(recaptchaSlot);
  body.append(recaptchaHost);

  const div = el("div", undefined, "m3-divider");
  div.append(el("span", t("auth_or")));
  body.append(div);

  const gBtn = el("button", undefined, "m3-google-btn");
  gBtn.type = "button";
  gBtn.append(
    createGoogleSvg(),
    el(
      "span",
      authTab === "login" ? t("auth_continue_google") : t("auth_signup_google"),
    ),
  );
  gBtn.onclick = () => {
    if (phone) {
      const endpoint = serverUrlInput ? serverUrlInput.value : syncState.url;
      Field.startAuth(
        endpoint,
        "google",
        "",
        authTab === "signup" ? signupName.trim() : "",
        authTab === "signup" ? signupEmail.trim() : "",
        authTab,
      );
    } else {
      signInGoogle();
    }
  };
  body.append(gBtn);

  appendBrowserFallback(body);

  const footer = el("footer", undefined, "auth-footer");
  footer.append(
    el("span", t("auth_footer_left")),
    el("span", t("auth_footer_right")),
  );

  panel.append(body, footer);
  shell.append(panel);
  main.append(shell);
}

/* ==========================================================================
   ARCHITECTURAL MAIN APPLICATION VIEWS (ZERO FLOATING CARDS)
   ========================================================================== */

async function home() {
  if (!isLoggedIn()) {
    authScreen();
    return;
  }
  page("journal");
  try {
    records = await list();
  } catch (e) {
    records = [];
    notice(e.message);
  }
  if (currentPage !== "journal") return;

  const uniquePatches = new Set(records.map((r) => r.patch)).size;
  const confirmedCount = records.filter(
    (r) =>
      (r.photoCheck || r).identity === "likely_lantana" ||
      (!r.identity && r.cover != null),
  ).length;

  const hero = el("section", undefined, "journal-hero");
  hero.append(
    el("h1", t("journal_title")),
    el("p", phone ? t("journal_sub_phone") : t("journal_sub_web")),
  );
  const stats = el("div", undefined, "journal-hero-stats");
  for (const [num, lbl] of [
    [String(records.length), t("stat_visits")],
    [String(uniquePatches), t("stat_patches")],
    [String(confirmedCount), t("stat_confirmed")],
  ]) {
    const tile = el("div", undefined, "journal-hero-tile");
    tile.append(el("b", num), el("small", lbl));
    stats.append(tile);
  }
  hero.append(stats);
  main.append(hero);

  if (phone) {
    const headActions = el("div", undefined, "actions");
    headActions.style.marginBottom = "18px";
    button(headActions, t("btn_import_photo"), () => Field.pick(), "btn-soft");
    button(headActions, t("btn_model_check"), () => Field.example());
    main.append(headActions);
  }

  if (phone) {
    const fab = el("button", undefined, "m3-extended-fab");
    fab.type = "button";
    fab.append(
      svgIcon(
        "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Zm8-4h-3.17L15 3H9L7.17 5H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2Zm-8 13a5 5 0 1 1 0-10 5 5 0 0 1 0 10Z",
      ),
      el("span", t("fab_scan_patch")),
    );
    fab.onclick = () => Field.scan("", "Baseline", "");
    main.append(fab);
  }

  const bar = el("div", undefined, "section-bar");
  bar.append(el("h2", t("section_recent_obs")));
  if (records.length) {
    bar.append(
      el(
        "small",
        records.length === 1
          ? t("count_visit_one")
          : t("count_visit_many", { n: records.length }),
      ),
    );
  }
  main.append(bar);

  if (!records.length) {
    main.append(
      el(
        "div",
        phone ? t("empty_journal_phone") : t("empty_journal_web"),
        "empty-state",
      ),
    );
    return;
  }
  const listWrap = el("div", undefined, "m3-list");
  records.forEach((v) => row(v, listWrap));
  main.append(listWrap);
}

function photo(frame, mask) {
  const b = el("div", undefined, "photo");
  const img = el("img");
  img.alt = "Survey overview";
  img.src = "data:image/jpeg;base64," + frame;
  b.append(img);
  if (mask) {
    const m = el("img", undefined, "mask");
    m.alt = "Predicted Lantana mask";
    m.src = "data:image/png;base64," + mask;
    b.append(m);
  }
  return b;
}

function processingSweep() {
  page("processing");
  $("nav").hidden = true;
  main.append(
    el("h1", t("saving_title")),
    el("p", t("saving_sub"), "sub"),
  );
}

function depthSection(stats, sweep, visit) {
  const section = el("section", undefined, "m3-tonal-section");
  section.append(el("h3", "Measured sweep depth"));
  const pct = (100 * stats.validCells) / stats.totalCells;
  section.append(
    el(
      "p",
      stats.validCells
        ? pct.toFixed(1) + "% of the saved depth overview has usable depth."
        : "No usable depth in the overview. Move sideways with the patch in view and check AR setup under Account.",
      "sub",
    ),
  );
  if (stats.sceneMedianM != null)
    section.append(
      el("p", "Median scene depth " + stats.sceneMedianM.toFixed(2) + " m"),
    );
  if (stats.observedProjectedAreaM2 != null)
    section.append(
      el(
        "p",
        "Observed projected Lantana area " +
          stats.observedProjectedAreaM2.toFixed(2) +
          " m² · " +
          Math.round((100 * stats.supportedMaskCells) / stats.maskCells) +
          "% of the predicted shrub has depth.",
      ),
    );
  if (!sweep) return section;
  section.append(
    el(
      "small",
      sweep.depthFrames +
        " of " +
        sweep.count +
        " frames captured depth. Amber is 0.5 m, blue is 5 m.",
    ),
  );
  const slider = el("input"),
    view = el("div"),
    label = el("small");
  slider.type = "range";
  slider.min = 0;
  slider.max = sweep.count - 1;
  slider.value = stats.frame;
  slider.setAttribute("aria-label", "Depth replay frame");
  function select() {
    const i = Number(slider.value),
      jpeg = Field.sweepFrame(visit.id, i);
    const overlay = Field.sweepDepth(
      visit.id,
      i,
      sweep.gridWidth,
      sweep.gridHeight,
    );
    label.textContent =
      "Frame " +
      (i + 1) +
      " of " +
      sweep.count +
      (overlay ? " · depth recorded" : " · no usable depth");
    view.replaceChildren();
    if (jpeg) {
      const image = photo(jpeg, overlay);
      if (overlay) image.querySelector(".mask").alt = "Measured depth";
      view.append(image);
    }
  }
  slider.oninput = select;
  select();
  section.append(view, label, slider);
  return section;
}

function photoControls(visit, view) {
  const section = el("section"),
    actions = el("div", undefined, "actions");
  const original = view.querySelector("img"),
    mask = view.querySelector(".mask");
  const status = el("small");
  status.setAttribute("role", "status");
  let visible = false,
    loading = false,
    depth = "",
    showMask = true;
  let outline;
  if (mask)
    outline = button(
      actions,
      t("btn_hide_mask"),
      () => {
        showMask = !showMask;
        mask.hidden = !showMask;
        outline.textContent = showMask ? t("btn_hide_mask") : t("btn_show_mask");
      },
      "btn-soft",
    );
  if (phone) {
    const toggle = button(actions, t("btn_show_depth"), () => {
      visible = !visible;
      render();
      if (visible && !loading && !depth) {
        loading = true;
        status.textContent = t("depth_preparing");
        Field.photoDepth(visit.id);
      }
    });
    toggle.setAttribute("aria-pressed", "false");
    function render() {
      const show = visible && !!depth;
      original.src = show
        ? "data:image/png;base64," + depth
        : "data:image/jpeg;base64," + visit.photo;
      original.alt = show
        ? "Relative depth of this plant photo"
        : "Plant photo";
      if (mask) {
        mask.hidden = show || !showMask;
        outline.hidden = show;
      }
      toggle.textContent = visible ? t("btn_hide_depth") : t("btn_show_depth");
      toggle.setAttribute("aria-pressed", String(visible));
      status.textContent = visible
        ? show
          ? t("depth_legend")
          : t("depth_preparing")
        : "";
    }
    receiveDepth = (encoded) => {
      loading = false;
      depth = encoded;
      if (!encoded) {
        const wasVisible = visible;
        visible = false;
        render();
        if (wasVisible)
          status.textContent = t("depth_unavailable");
      } else if (visible) render();
    };
  }
  section.append(actions, status);
  return section;
}

function photoDepthResult(id, encoded) {
  if (currentPage === "detail" && id === current && receiveDepth)
    receiveDepth(encoded);
}

function identificationHelp(v) {
  if (v.identity === "closeup_match") return t("help_closeup");
  if (v.identity === "unidentified") {
    if (v.identificationReason === "blur") return t("help_blur");
    if (v.identificationReason === "inconsistent") return t("help_inconsistent");
    return t("help_no_match");
  }
  if (v.identity === "likely_lantana")
    return v.review ? t("help_likely_review") : t("help_likely_ok");
  return t("help_legacy");
}

function importing() {
  page("import");
  main.append(
    el("h1", t("importing_title")),
    el("p", t("importing_sub"), "sub"),
  );
}

async function detail(id) {
  if (!isLoggedIn()) {
    authScreen();
    return;
  }
  if (currentPage === "map" || currentPage === "journal") {
    lastDetailOrigin = currentPage;
  }
  page("detail");
  current = id;
  try {
    const [v, all] = await Promise.all([read(id), list()]);
    if (currentPage !== "detail" || current !== id) return;
    records = all;
    const result = v.photoCheck || v;

    const backBar = el("div", undefined, "breadcrumb-bar");
    button(
      backBar,
      lastDetailOrigin === "map" ? t("back_to_map") : t("back_to_journal"),
      () => (lastDetailOrigin === "map" ? map() : home()),
      "btn-ghost",
    );
    main.append(backBar);

    main.append(
      el(
        "h1",
        result.identity === "unidentified"
          ? t("obs_unconfirmed_title")
          : identityLabel(result),
      ),
      el("p", patchName(v) + " · " + tPhase(v.phase) + " · " + time(v), "sub"),
    );

    const kpis = el("section", undefined, "m3-metrics-row");
    for (const [lbl, val, accent] of [
      [
        t("kpi_visible_cover"),
        result.cover == null ? "—" : result.cover.toFixed(1) + "%",
        true,
      ],
      [
        t("kpi_canopy_height"),
        v.photoCheck || v.height == null ? "—" : v.height.toFixed(2) + " m",
        false,
      ],
      [
        t("kpi_gps_accuracy"),
        v.accuracy == null ? t("kpi_no_fix") : "±" + Math.round(v.accuracy) + " m",
        false,
      ],
    ]) {
      const cell = el("div", undefined, accent ? "m3-metric-tile accent" : "m3-metric-tile");
      cell.append(el("small", lbl), el("strong", val));
      kpis.append(cell);
    }
    main.append(kpis);

    main.append(el("p", identificationHelp(result), "sub"));

    const view = photo(
      v.photo,
      (v.cover == null && v.source !== "Physical map") || v.photoCheck
        ? null
        : v.mask,
    );
    main.append(view, photoControls(v, view));

    const metaSec = el("section", undefined, "m3-tonal-section");
    metaSec.append(
      el("h3", t("section_telemetry")),
      el(
        "p",
        v.lat == null
          ? t("gps_unavailable")
          : v.lat.toFixed(5) +
              ", " +
              v.lon.toFixed(5) +
              " · " +
              tSource(v.source) +
              " · " +
              (v.frames === 1 ? t("frame_one") : t("frame_many", { n: v.frames })),
        "sub",
      ),
    );
    if (v.researcherName) {
      metaSec.append(el("small", t("recorded_by", { name: v.researcherName })));
    }
    if (v.closeup) {
      const cuSec = el("div");
      cuSec.style.marginTop = "14px";
      cuSec.append(el("h3", t("closeup_verification")), photo(v.closeup, null));
      metaSec.append(cuSec);
    }
    main.append(metaSec);

    const depth = v.depth || v.sweepTrial?.depth;
    if (depth) main.append(depthSection(depth, v.sweepTrial, v));

    if (!v.photoCheck && v.biomass) {
      const bioSec = el("section", undefined, "m3-tonal-section");
      bioSec.append(
        el("h3", t("section_biomass")),
        el(
          "p",
          v.biomass.estimate.toFixed(2) +
            " kg/m² (" +
            v.biomass.low.toFixed(2) +
            "–" +
            v.biomass.high.toFixed(2) +
            " kg/m²)",
          "sub",
        ),
      );
      main.append(bioSec);
    }

    const past = records
      .filter((o) => o.patch === v.patch && o.at < v.at)
      .sort((a, b) => a.at - b.at);
    if (past.length) {
      const base = await read(past[0].id);
      if (currentPage !== "detail" || current !== id) return;
      const diffSec = el("section", undefined, "m3-tonal-section");
      const pair = el("div", undefined, "pair");
      for (const item of [base, v]) {
        const side = el("div");
        side.append(photo(item.photo, null), el("small", time(item)));
        pair.append(side);
      }
      diffSec.append(
        el("h3", t("section_comparison")),
        pair,
        el(
          "p",
          !v.photoCheck &&
            !base.photoCheck &&
            v.cover != null &&
            base.cover != null &&
            v.model === base.model
            ? t("cover_delta", { delta: (v.cover - base.cover).toFixed(1) })
            : t("cover_delta_unavailable"),
          "sub",
        ),
      );
      main.append(diffSec);
    }

    if (phone) {
      const revisitSec = el("section", undefined, "m3-tonal-section");
      revisitSec.append(el("h3", t("section_followup")));
      const actions = el("div", undefined, "actions");
      if (
        result.identity === "unidentified" ||
        result.identity === "closeup_match"
      ) {
        button(
          actions,
          t("btn_retake_view"),
          () => Field.scan(v.patch, v.phase, ""),
          "btn-soft",
        );
      }
      const stages = el("select");
      stages.setAttribute("aria-label", t("section_followup"));
      for (const s of ["After clearance", "Regrowth", "Baseline"]) {
        const opt = el("option", tPhase(s));
        opt.value = s;
        stages.append(opt);
      }
      actions.append(stages);
      button(
        actions,
        t("btn_record_followup"),
        () => Field.scan(v.patch, stages.value, v.id),
        "btn-primary",
      );
      revisitSec.append(actions);
      main.append(revisitSec);
    }
  } catch (e) {
    notice("Unable to open this visit.");
  }
}

/* ==========================================================================
   GOOGLE MAPS LIVE POSITIONING & SPATIAL PATCH MATCH ENGINE
   ========================================================================== */
let mapsConfigCache = null;
let activeMapController = null;
let activeMapType = "hybrid";
let patchMatchRadiusM = 25;
let livePosition = null;
let pinnedPosition = null;
let liveTrackingEnabled = false;
let geoWatchId = null;
let positionErrorMsg = "";
let mapsRuntimeError = "";
let currentPatchSummaries = [];
let selectedPatchId = null;
let lastDetailOrigin = "journal";
let mapUiRefs = null;

function cleanupPatchMap() {
  if (geoWatchId != null && navigator.geolocation) {
    navigator.geolocation.clearWatch(geoWatchId);
    geoWatchId = null;
  }
  liveTrackingEnabled = false;
  pinnedPosition = null;
  selectedPatchId = null;
  if (activeMapController) {
    try {
      activeMapController.destroy();
    } catch (_) {}
    activeMapController = null;
  }
  mapUiRefs = null;
}

function nextFollowUpStage(phase) {
  return phase === "Baseline" ? "After clearance" : "Regrowth";
}

function haversineMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function bearingDegrees(lat1, lon1, lat2, lon2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const y = Math.sin(toRad(lon2 - lon1)) * Math.cos(toRad(lat2));
  const x =
    Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
    Math.sin(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.cos(toRad(lon2 - lon1));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

function compassLabel(deg) {
  const norm = ((deg % 360) + 360) % 360;
  const dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  return dirs[Math.round(norm / 45) % 8];
}

function formatHeading(deg) {
  const norm = ((Math.round(deg) % 360) + 360) % 360;
  return compassLabel(norm) + " " + norm + "°";
}

function formatDistance(meters) {
  if (meters == null || !Number.isFinite(meters)) return "";
  if (meters < 1000) return meters < 10 ? meters.toFixed(1) + " m" : Math.round(meters) + " m";
  return (meters / 1000).toFixed(2) + " km";
}

function summarizePatches(visits) {
  const byPatch = new Map();
  for (const v of visits || []) {
    if (v.lat == null || v.lon == null) continue;
    const key = v.patch || v.id;
    const existing = byPatch.get(key);
    if (!existing) {
      byPatch.set(key, {
        patch: key,
        label: patchName(v),
        lat: Number(v.lat),
        lon: Number(v.lon),
        accuracy: v.accuracy != null ? Number(v.accuracy) : null,
        latestVisit: v,
        hasOwnVisit: true,
        ownerId: v.ownerId || "",
        latestPhase: v.phase,
        latestIdentity: (v.photoCheck || v).identity || "unidentified",
        latestCover: !v.photoCheck && v.cover != null ? Number(v.cover) : null,
        visitCount: 1,
        updatedAt: Number(v.at || 0),
        visits: [v],
      });
    } else {
      existing.visitCount += 1;
      existing.visits.push(v);
      if ((v.at || 0) > (existing.updatedAt || 0)) {
        existing.latestVisit = v;
        existing.updatedAt = Number(v.at || 0);
        existing.lat = Number(v.lat);
        existing.lon = Number(v.lon);
        existing.accuracy = v.accuracy != null ? Number(v.accuracy) : existing.accuracy;
        existing.latestPhase = v.phase;
        existing.latestIdentity = (v.photoCheck || v).identity || "unidentified";
        existing.latestCover = !v.photoCheck && v.cover != null ? Number(v.cover) : null;
      }
    }
  }
  return Array.from(byPatch.values()).sort(
    (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0),
  );
}

function mergePatchSummaries(visits, sharedPatches) {
  const byPatch = new Map();
  for (const summary of summarizePatches(visits)) {
    byPatch.set(summary.patch, summary);
  }
  for (const sp of sharedPatches || []) {
    if (!sp || sp.lat == null || sp.lon == null) continue;
    const key = sp.patch || sp.id;
    if (!key) continue;
    const spUpdatedAt = Number(sp.updatedAt || sp.firstObservedAt || 0);
    const spCount = Math.max(1, Number(sp.visitCount || 1));
    const existing = byPatch.get(key);
    if (!existing) {
      byPatch.set(key, {
        patch: key,
        label: patchName({ patch: key }),
        lat: Number(sp.lat),
        lon: Number(sp.lon),
        accuracy: sp.accuracy != null ? Number(sp.accuracy) : null,
        latestVisit: null,
        hasOwnVisit: false,
        ownerId: sp.ownerId || "",
        latestPhase: sp.latestPhase || "Baseline",
        latestIdentity: sp.latestIdentity || "legacy",
        latestCover: sp.latestCover != null ? Number(sp.latestCover) : null,
        visitCount: spCount,
        updatedAt: spUpdatedAt,
        visits: [],
      });
    } else {
      existing.visitCount = Math.max(existing.visitCount, spCount);
      if (spUpdatedAt > (existing.updatedAt || 0)) {
        existing.updatedAt = spUpdatedAt;
        existing.lat = Number(sp.lat);
        existing.lon = Number(sp.lon);
        existing.accuracy =
          sp.accuracy != null ? Number(sp.accuracy) : existing.accuracy;
        existing.latestPhase = sp.latestPhase || existing.latestPhase;
        existing.latestIdentity = sp.latestIdentity || existing.latestIdentity;
        existing.latestCover =
          sp.latestCover != null ? Number(sp.latestCover) : existing.latestCover;
      }
    }
  }
  return Array.from(byPatch.values()).sort(
    (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0),
  );
}

function evaluatePatchMatches(patches, pos, radiusM) {
  const evaluated = patches.map((p) => {
    if (!pos || pos.lat == null || pos.lng == null) {
      return { ...p, distanceM: null, bearingDeg: null, matchTier: "none", gpsOverlap: false };
    }
    const distanceM = haversineMeters(pos.lat, pos.lng, p.lat, p.lon);
    const bearingDeg = bearingDegrees(pos.lat, pos.lng, p.lat, p.lon);
    const combinedAcc = (Number(pos.accuracy) || 12) + (Number(p.accuracy) || 10);
    const gpsOverlap = distanceM <= combinedAcc;
    const matchTier =
      distanceM <= radiusM
        ? "exact"
        : distanceM <= Math.max(radiusM * 4, 250)
          ? "nearby"
          : "far";
    return { ...p, distanceM, bearingDeg, matchTier, gpsOverlap };
  });
  if (pos && pos.lat != null && pos.lng != null) {
    evaluated.sort((a, b) => (a.distanceM ?? 1e12) - (b.distanceM ?? 1e12));
  }
  return evaluated;
}

async function fetchMapsConfig() {
  if (mapsConfigCache && mapsConfigCache.apiKey) return mapsConfigCache;
  const baseUrl = phone
    ? (phoneSyncStatus().url || "http://localhost:8081").replace(/\/+$/, "")
    : "";
  try {
    const resp = await fetch(baseUrl + "/api/maps-config", { cache: "no-store" });
    if (resp.ok) {
      mapsConfigCache = await resp.json();
      return mapsConfigCache;
    }
  } catch (_) {}
  return { apiKey: "", mapId: "DEMO_MAP_ID", hasServerGeolocation: false };
}

async function fallbackServerGeolocate() {
  const cfg = await fetchMapsConfig();
  if (!cfg.hasServerGeolocation || phone || !authUser) return null;
  try {
    const data = await api("/api/geolocate", "POST", { considerIp: true });
    if (data && data.location && data.location.lat != null && data.location.lng != null) {
      return {
        lat: Number(data.location.lat),
        lng: Number(data.location.lng),
        accuracy: Number(data.accuracy) || 1000,
        heading: null,
        provider: "Google Geolocation API",
        timestamp: Date.now(),
      };
    }
  } catch (_) {}
  return null;
}

function renderSelectedPatchCard(selected) {
  if (!mapUiRefs || !mapUiRefs.patchCard || !mapUiRefs.mapWrap) return;
  const { patchCard, mapWrap } = mapUiRefs;
  if (!selected) {
    patchCard.hidden = true;
    patchCard.dataset.patchId = "";
    patchCard._distEl = null;
    patchCard.replaceChildren();
    mapWrap.classList.remove("has-patch-card");
    return;
  }

  const distText =
    selected.distanceM != null
      ? formatDistance(selected.distanceM) +
        " " +
        compassLabel(selected.bearingDeg) +
        " (" +
        Math.round(selected.bearingDeg) +
        "°)"
      : selected.lat.toFixed(5) + ", " + selected.lon.toFixed(5);

  /* If same patch is already rendered, update live distance text in place so buttons never detach mid-tap */
  if (!patchCard.hidden && patchCard.dataset.patchId === selected.patch) {
    if (patchCard._distEl) patchCard._distEl.textContent = distText;
    return;
  }

  patchCard.dataset.patchId = selected.patch;
  patchCard.replaceChildren();

  const top = el("div", undefined, "gm-patch-card-head");
  const titleWrap = el("div", undefined, "gm-patch-card-title");
  titleWrap.append(
    el("h4", selected.label),
    el("span", tPhase(selected.latestPhase), "m3-status-chip chip-possible"),
  );
  const closeBtn = el("button", undefined, "gm-patch-card-close");
  closeBtn.type = "button";
  closeBtn.setAttribute("aria-label", "Close patch details");
  closeBtn.append(
    svgIcon(
      "M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z",
    ),
  );
  closeBtn.onclick = (e) => {
    e.stopPropagation();
    selectedPatchId = null;
    if (activeMapController && typeof activeMapController.setSelectedPatch === "function") {
      activeMapController.setSelectedPatch(null);
    }
    renderSelectedPatchCard(null);
  };
  top.append(titleWrap, closeBtn);

  const summary = el(
    "p",
    identityLabel({ identity: selected.latestIdentity }) +
      (selected.latestCover != null
        ? " · " + t("map_card_cover", { cover: selected.latestCover.toFixed(1) })
        : "") +
      " · " +
      (selected.visitCount === 1
        ? t("count_visit_one")
        : t("count_visit_many", { n: selected.visitCount })),
    "gm-patch-card-meta",
  );
  const distEl = el("p", distText, "gm-patch-card-dist");
  patchCard._distEl = distEl;

  const acts = el("div", undefined, "gm-patch-card-actions");
  if (selected.latestVisit && selected.latestVisit.id) {
    const openBtn = button(
      acts,
      t("map_card_open_visit"),
      (e) => {
        e.stopPropagation();
        detail(selected.latestVisit.id);
      },
      "m3-btn-tonal",
    );
    openBtn.setAttribute("aria-label", t("map_card_open_visit") + " · " + selected.label);
  }

  if (phone) {
    const nextStage = nextFollowUpStage(selected.latestPhase);
    const targetPatch = selected.hasOwnVisit ? selected.patch : "";
    button(
      acts,
      t("map_card_followup"),
      (e) => {
        e.stopPropagation();
        Field.scan(
          targetPatch,
          nextStage,
          selected.latestVisit ? selected.latestVisit.id : "",
        );
      },
      "m3-btn-filled",
    );
    if (typeof Field.pickAt === "function") {
      button(
        acts,
        t("map_card_import"),
        (e) => {
          e.stopPropagation();
          Field.pickAt(
            selected.lat,
            selected.lon,
            selected.accuracy || 10,
            targetPatch,
            nextStage,
          );
        },
        "m3-btn-outlined",
      );
    }
  }

  patchCard.append(top, summary, distEl, acts);
  patchCard.hidden = false;
  mapWrap.classList.add("has-patch-card");
}

function refreshPatchMatchUi(shouldPan) {
  if (currentPage !== "map" || !mapUiRefs) return;
  const activeRefPos = pinnedPosition || livePosition;
  const ranked = evaluatePatchMatches(
    currentPatchSummaries,
    activeRefPos,
    patchMatchRadiusM,
  );
  const topCandidate = ranked.length ? ranked[0] : null;
  const matched =
    topCandidate && topCandidate.matchTier === "exact" ? topCandidate : null;

  /* Update floating Google Maps HUD GPS pill & radius badge */
  const { hudPill, radiusPill, trackBtn, alertSlot, matchSlot, listSlot, countLabel } =
    mapUiRefs;
  if (radiusPill) {
    radiusPill.textContent =
      mapTypeLabel(activeMapType) + " · " + patchMatchRadiusM + " m";
  }
  if (hudPill) {
    hudPill.replaceChildren();
    if (pinnedPosition && pinnedPosition.lat != null) {
      hudPill.append(
        el("span", "", "gm-hud-dot pinned"),
        el(
          "span",
          t("map_pin_prefix") +
            " · " +
            pinnedPosition.lat.toFixed(5) +
            ", " +
            pinnedPosition.lng.toFixed(5),
        ),
      );
    } else if (livePosition && livePosition.lat != null) {
      const acc = Math.round(livePosition.accuracy || 0);
      hudPill.append(
        el("span", "", "gm-hud-dot live"),
        el(
          "span",
          livePosition.lat.toFixed(5) +
            ", " +
            livePosition.lng.toFixed(5) +
            (acc ? " · ±" + acc + " m" : "") +
            (livePosition.heading != null
              ? " · " + formatHeading(livePosition.heading)
              : ""),
        ),
      );
    } else {
      hudPill.append(
        el("span", "", "gm-hud-dot"),
        el("span", t("map_hud_idle")),
      );
    }
  }
  if (trackBtn) {
    trackBtn.setAttribute("aria-pressed", String(liveTrackingEnabled));
    trackBtn.textContent = liveTrackingEnabled ? t("map_live_on") : t("map_live_off");
  }

  /* Surface any Maps auth / key / GPS errors in a visible role="alert" banner */
  alertSlot.replaceChildren();
  const errLines = [];
  if (mapsRuntimeError) errLines.push(mapsRuntimeError);
  if (positionErrorMsg) errLines.push(positionErrorMsg);
  if (errLines.length) {
    const box = el("div", undefined, "gm-alert-box");
    box.setAttribute("role", "alert");
    box.append(el("strong", t("map_status_title")));
    for (const msg of errLines) box.append(el("div", msg));
    if (mapsRuntimeError && mapsRuntimeError.includes("GOOGLE_MAPS_CLIENT_KEY")) {
      const tip = el("div");
      tip.style.marginTop = "6px";
      tip.append(
        document.createTextNode("Create a referrer-restricted key in "),
      );
      const a = el("a", "Google Cloud Console → Maps Credentials");
      const projParam =
        firebaseConfig && firebaseConfig.projectId
          ? "project=" + encodeURIComponent(firebaseConfig.projectId) + "&"
          : "";
      a.href =
        "https://console.cloud.google.com/google/maps-apis/credentials?" +
        projParam +
        "utm_campaign=cloud_express_gmp";
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      tip.append(
        a,
        document.createTextNode(", add "),
        el("code", "GOOGLE_MAPS_CLIENT_KEY=..."),
        document.createTextNode(" to "),
        el("code", ".env"),
        document.createTextNode(", and restart the server. Spatial Patch Match still works below with GPS."),
      );
      box.append(tip);
    }
    alertSlot.append(box);
  }

  /* Update Google Maps markers, blue dot, accuracy halo, match ring, & vector polyline */
  if (activeMapController && !mapsRuntimeError) {
    try {
      activeMapController.renderPatches(
        ranked,
        matched ? matched.patch : null,
      );
      if (livePosition) {
        activeMapController.updateUserPosition(
          livePosition,
          patchMatchRadiusM,
          pinnedPosition ? null : topCandidate,
          Boolean(shouldPan),
        );
      }
      if (typeof activeMapController.setManualPin === "function") {
        activeMapController.setManualPin(pinnedPosition);
      }
    } catch (mapErr) {
      try {
        activeMapController.destroy();
      } catch (_) {}
      activeMapController = null;
      if (!mapsRuntimeError) {
        mapsRuntimeError =
          "Google Maps failed to render (" +
          ((mapErr && mapErr.message) || "API key blocked") +
          "). Verify Maps JavaScript API is enabled and allowed on GOOGLE_MAPS_CLIENT_KEY.";
      }
    }
  }

  /* Update floating selected-patch card without detaching its buttons on live GPS ticks */
  const selectedPatch = selectedPatchId
    ? ranked.find((r) => r.patch === selectedPatchId) || null
    : null;
  if (selectedPatchId && !selectedPatch) selectedPatchId = null;
  renderSelectedPatchCard(selectedPatch);

  /* Update Patch Match Decision Panel */
  matchSlot.replaceChildren();
  const panel = el(
    "section",
    undefined,
    matched
      ? "match-panel matched"
      : topCandidate && topCandidate.matchTier === "nearby"
        ? "match-panel nearby"
        : "match-panel",
  );
  if (matched) {
    const headRow = el("div", undefined, "match-panel-head");
    headRow.append(
      el("h3", t("map_matched_title", { label: matched.label })),
      el(
        "span",
        matched.gpsOverlap
          ? t("map_high_overlap")
          : t("map_within_radius", { r: patchMatchRadiusM }),
        "m3-status-chip chip-matched",
      ),
    );
    panel.append(
      headRow,
      el(
        "p",
        formatDistance(matched.distanceM) +
          " " +
          compassLabel(matched.bearingDeg) +
          " (" +
          Math.round(matched.bearingDeg) +
          "°) · " +
          t("map_latest_stage", { stage: tPhase(matched.latestPhase) }) +
          " · " +
          (matched.visitCount === 1
            ? t("map_recorded_one")
            : t("map_recorded_many", { n: matched.visitCount })),
        "sub",
      ),
    );
    const acts = el("div", undefined, "actions");
    if (phone) {
      const stages = el("select");
      stages.setAttribute("aria-label", t("section_followup"));
      for (const s of ["After clearance", "Regrowth", "Baseline"]) {
        const opt = el("option", tPhase(s));
        opt.value = s;
        stages.append(opt);
      }
      acts.append(stages);
      const matchedTargetPatch = matched.hasOwnVisit ? matched.patch : "";
      button(
        acts,
        t("map_btn_match_scan"),
        () =>
          Field.scan(
            matchedTargetPatch,
            stages.value,
            matched.latestVisit ? matched.latestVisit.id : "",
          ),
        "m3-btn-filled",
      );
      if (activeRefPos && typeof Field.pickAt === "function") {
        button(
          acts,
          t("map_btn_import_patch"),
          () =>
            Field.pickAt(
              activeRefPos.lat,
              activeRefPos.lng,
              activeRefPos.accuracy || 10,
              matchedTargetPatch,
              stages.value,
            ),
          "m3-btn-tonal",
        );
      }
    }
    if (matched.latestVisit && matched.latestVisit.id) {
      button(
        acts,
        t("map_btn_open_history"),
        () => detail(matched.latestVisit.id),
        "m3-btn-text",
      );
    }
    if (pinnedPosition) {
      button(
        acts,
        t("map_btn_clear_pin"),
        () => {
          pinnedPosition = null;
          refreshPatchMatchUi(false);
        },
        "m3-btn-text",
      );
    }
    panel.append(acts);
  } else if (activeRefPos && topCandidate) {
    const distStr =
      formatDistance(topCandidate.distanceM) + " " + compassLabel(topCandidate.bearingDeg);
    const headRow = el("div", undefined, "match-panel-head");
    headRow.append(
      el(
        "h3",
        pinnedPosition
          ? t("map_pinned_no_patch", { r: patchMatchRadiusM })
          : t("map_no_patch_within", { r: patchMatchRadiusM }),
      ),
      el("span", t("map_nearest_chip", { dist: distStr }), "m3-status-chip chip-possible"),
    );
    panel.append(
      headRow,
      el(
        "p",
        t("map_closest_desc", { label: topCandidate.label, dist: distStr }),
        "sub",
      ),
    );
    const acts = el("div", undefined, "actions");
    if (phone) {
      if (typeof Field.pickAt === "function") {
        button(
          acts,
          pinnedPosition ? t("map_btn_import_pin") : t("map_btn_import_here"),
          () =>
            Field.pickAt(
              activeRefPos.lat,
              activeRefPos.lng,
              activeRefPos.accuracy || 10,
              "",
              "Baseline",
            ),
          "m3-btn-filled",
        );
      }
      button(
        acts,
        t("map_btn_new_baseline"),
        () => Field.scan("", "Baseline", ""),
        "m3-btn-tonal",
      );
    }
    button(
      acts,
      t("map_btn_focus", { label: topCandidate.label }),
      () => {
        if (activeMapController) {
          activeMapController.focusPatch(topCandidate);
          if (mapUiRefs && mapUiRefs.mapWrap) {
            mapUiRefs.mapWrap.scrollIntoView({ behavior: "smooth", block: "nearest" });
          }
        } else if (topCandidate.latestVisit && topCandidate.latestVisit.id) {
          detail(topCandidate.latestVisit.id);
        }
      },
      "m3-btn-text",
    );
    if (pinnedPosition) {
      button(
        acts,
        t("map_btn_clear_pin"),
        () => {
          pinnedPosition = null;
          refreshPatchMatchUi(false);
        },
        "m3-btn-text",
      );
    }
    panel.append(acts);
  } else if (activeRefPos) {
    panel.append(
      el(
        "h3",
        pinnedPosition ? t("map_pin_ready_title") : t("map_gps_ready_title"),
      ),
      el("p", t("map_no_geotagged_yet"), "sub"),
    );
    const acts = el("div", undefined, "actions");
    if (phone) {
      if (typeof Field.pickAt === "function") {
        button(
          acts,
          pinnedPosition ? t("map_btn_import_pin") : t("map_btn_import_here"),
          () =>
            Field.pickAt(
              activeRefPos.lat,
              activeRefPos.lng,
              activeRefPos.accuracy || 10,
              "",
              "Baseline",
            ),
          "m3-btn-filled",
        );
      }
      button(
        acts,
        t("map_btn_start_baseline"),
        () => Field.scan("", "Baseline", ""),
        "m3-btn-tonal",
      );
    }
    if (pinnedPosition) {
      button(
        acts,
        t("map_btn_clear_pin"),
        () => {
          pinnedPosition = null;
          refreshPatchMatchUi(false);
        },
        "m3-btn-text",
      );
    }
    if (acts.children.length) panel.append(acts);
  } else {
    panel.append(
      el("h3", t("map_intro_title")),
      el("p", t("map_intro_sub"), "sub"),
    );
  }
  matchSlot.append(panel);

  /* Update Geotagged Patches List (nearest-first when positioned) */
  if (countLabel) {
    countLabel.textContent =
      (ranked.length === 1
        ? t("map_patch_one")
        : t("map_patch_many", { n: ranked.length })) +
      (livePosition ? " · " + t("map_sorted_distance") : "");
  }
  listSlot.replaceChildren();
  if (!ranked.length) {
    listSlot.append(el("div", t("map_empty_patches"), "empty-state"));
    return;
  }
  const listWrap = el("div", undefined, "m3-list");
  for (const p of ranked) {
    const b = button(
      listWrap,
      "",
      () => {
        if (activeMapController) {
          activeMapController.focusPatch(p);
          if (mapUiRefs && mapUiRefs.mapWrap) {
            mapUiRefs.mapWrap.scrollIntoView({ behavior: "smooth", block: "nearest" });
          }
        } else if (p.latestVisit && p.latestVisit.id) {
          detail(p.latestVisit.id);
        }
      },
      "row",
    );
    const info = el("span", undefined, "row-main");
    const titleRow = el("span", undefined, "row-title");
    titleRow.append(
      el("span", p.label),
      el(
        "span",
        "· " +
          tPhase(p.latestPhase) +
          " · " +
          (p.visitCount === 1
            ? t("count_visit_one")
            : t("count_visit_many", { n: p.visitCount })),
        "row-phase",
      ),
    );
    const updatedTs = p.updatedAt || (p.latestVisit && p.latestVisit.at) || 0;
    const subText =
      p.lat.toFixed(5) +
      ", " +
      p.lon.toFixed(5) +
      (updatedTs ? " · " + time({ at: updatedTs }) : "");
    info.append(titleRow, el("small", subText));

    const metric = el("span", undefined, "metric");
    if (p.distanceM != null) {
      metric.append(
        el(
          "span",
          formatDistance(p.distanceM) + " " + compassLabel(p.bearingDeg),
          p.matchTier === "exact" ? "row-distance in-range" : "row-distance",
        ),
      );
    } else if (p.latestCover != null) {
      metric.append(el("span", Math.round(p.latestCover) + "%", "cover-value"));
    }
    metric.append(
      p.matchTier === "exact"
        ? el("span", t("map_chip_matched"), "m3-status-chip chip-matched")
        : el(
            "span",
            identityLabel({ identity: p.latestIdentity }),
            identityChipClass({ identity: p.latestIdentity }),
          ),
    );
    b.append(info, metric);
  }
  listSlot.append(listWrap);
}

function onNativePosition(pos) {
  if (!pos || pos.lat == null || pos.lng == null) {
    if (pos && pos.permissionGranted) {
      positionErrorMsg =
        "Waiting for Android GPS satellite fix… Move near an open sky view or set a location in Emulator Extended Controls.";
      refreshPatchMatchUi(false);
    }
    return;
  }
  positionErrorMsg = "";
  const isFirst = !livePosition;
  livePosition = {
    lat: Number(pos.lat),
    lng: Number(pos.lng),
    accuracy: pos.accuracy != null ? Number(pos.accuracy) : 15,
    heading: pos.heading != null ? Number(pos.heading) : null,
    provider: pos.provider || "Android GPS",
    timestamp: pos.timestamp || Date.now(),
  };
  refreshPatchMatchUi(isFirst);
}

function onNativePositionError(msg) {
  positionErrorMsg = msg || "Android location unavailable.";
  liveTrackingEnabled = false;
  refreshPatchMatchUi(false);
}

async function locateOnce(panToMe) {
  positionErrorMsg = "";
  if (phone) {
    if (typeof Field.requestPosition === "function") {
      Field.requestPosition();
      try {
        const cur = JSON.parse(Field.currentPosition());
        if (cur && cur.lat != null && cur.lng != null) {
          livePosition = {
            lat: Number(cur.lat),
            lng: Number(cur.lng),
            accuracy: cur.accuracy != null ? Number(cur.accuracy) : 15,
            heading: cur.heading != null ? Number(cur.heading) : null,
            provider: cur.provider || "Android GPS",
            timestamp: cur.timestamp || Date.now(),
          };
          refreshPatchMatchUi(Boolean(panToMe));
        }
      } catch (_) {}
    }
    return;
  }
  if (!navigator.geolocation) {
    const serverPos = await fallbackServerGeolocate();
    if (serverPos) {
      livePosition = serverPos;
      refreshPatchMatchUi(Boolean(panToMe));
    } else {
      positionErrorMsg = "Geolocation is not supported in this browser.";
      refreshPatchMatchUi(false);
    }
    return;
  }
  navigator.geolocation.getCurrentPosition(
    (p) => {
      positionErrorMsg = "";
      livePosition = {
        lat: p.coords.latitude,
        lng: p.coords.longitude,
        accuracy: p.coords.accuracy,
        heading:
          typeof p.coords.heading === "number" && Number.isFinite(p.coords.heading)
            ? p.coords.heading
            : null,
        provider: "Browser GPS",
        timestamp: p.timestamp,
      };
      refreshPatchMatchUi(Boolean(panToMe));
    },
    async (err) => {
      const serverPos = await fallbackServerGeolocate();
      if (serverPos) {
        livePosition = serverPos;
        positionErrorMsg = "";
        refreshPatchMatchUi(Boolean(panToMe));
        return;
      }
      positionErrorMsg =
        err && err.code === 1
          ? "Location permission denied. Allow location access in browser settings to match nearby patches."
          : "Unable to get current GPS position (" + ((err && err.message) || "timeout") + ").";
      refreshPatchMatchUi(false);
    },
    { enableHighAccuracy: true, timeout: 12000, maximumAge: 5000 },
  );
}

function toggleLivePositioning() {
  if (liveTrackingEnabled) {
    liveTrackingEnabled = false;
    if (geoWatchId != null && navigator.geolocation) {
      navigator.geolocation.clearWatch(geoWatchId);
      geoWatchId = null;
    }
    refreshPatchMatchUi(false);
    return;
  }
  liveTrackingEnabled = true;
  if (phone) {
    locateOnce(true);
    refreshPatchMatchUi(false);
    return;
  }
  if (!navigator.geolocation) {
    locateOnce(true);
    return;
  }
  geoWatchId = navigator.geolocation.watchPosition(
    (p) => {
      positionErrorMsg = "";
      const first = !livePosition;
      livePosition = {
        lat: p.coords.latitude,
        lng: p.coords.longitude,
        accuracy: p.coords.accuracy,
        heading:
          typeof p.coords.heading === "number" && Number.isFinite(p.coords.heading)
            ? p.coords.heading
            : null,
        provider: "Live GPS",
        timestamp: p.timestamp,
      };
      refreshPatchMatchUi(first);
    },
    (err) => {
      positionErrorMsg =
        err && err.code === 1
          ? "Location permission denied. Enable location access for live tracking."
          : "Live GPS interrupted (" + ((err && err.message) || "unavailable") + ").";
      liveTrackingEnabled = false;
      refreshPatchMatchUi(false);
    },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 3000 },
  );
  refreshPatchMatchUi(false);
}

async function map() {
  if (!isLoggedIn()) {
    authScreen();
    return;
  }
  page("map");
  mapsRuntimeError = "";

  /* Compact Single-Row Header */
  const head = el("div", undefined, "map-head");
  head.append(el("h1", t("map_title")));
  const headRight = el("div", undefined, "map-head-actions");
  button(
    headRight,
    t("btn_import_physical_map"),
    () => physicalMapImport(),
    "m3-btn-tonal map-import-btn",
  );
  const radiusPill = el(
    "button",
    mapTypeLabel(activeMapType) + " · " + patchMatchRadiusM + " m",
    "map-radius-pill",
  );
  radiusPill.type = "button";
  headRight.append(radiusPill);
  head.append(headRight);
  main.append(head);

  const alertSlot = el("div");
  main.append(alertSlot);

  /* Map-First Google Maps Viewport with Floating M3 HUD Controls */
  const mapWrap = el("div", undefined, "map-wrap");
  const mapCanvas = el("div", undefined, "gm-canvas");
  mapCanvas.id = "patch-google-map";
  mapWrap.append(mapCanvas);

  /* Top HUD: Live Coordinates Pill + Circular Layers Button */
  const hudTop = el("div", undefined, "gm-hud-top");
  const hudPill = el("div", undefined, "gm-hud-pill");
  const layersBtn = el("button", undefined, "gm-circle-btn");
  layersBtn.type = "button";
  layersBtn.setAttribute("aria-label", t("map_type_label"));
  layersBtn.append(
    svgIcon(
      "M11.99 18.54l-7.37-5.73L3 14.07l9 7 9-7-1.63-1.27-7.38 5.74zM12 16l7.36-5.73L21 9l-9-7-9 7 1.63 1.27L12 16z",
    ),
  );
  hudTop.append(hudPill, layersBtn);
  mapWrap.append(hudTop);

  /* Floating Layers & Match Radius Popover */
  const layersSheet = el("div", undefined, "gm-layers-sheet");
  layersSheet.hidden = true;
  layersSheet.append(el("span", t("map_type_label"), "gm-sheet-label"));
  const typeGrid = el("div", undefined, "gm-chip-grid");
  for (const [id, lbl] of [
    ["hybrid", t("map_type_hybrid")],
    ["satellite", t("map_type_satellite")],
    ["terrain", t("map_type_terrain")],
    ["roadmap", t("map_type_roadmap")],
  ]) {
    const c = el("button", lbl, "m3-filter-chip");
    c.type = "button";
    c.setAttribute("aria-pressed", String(activeMapType === id));
    c.onclick = () => {
      activeMapType = id;
      for (const sibling of typeGrid.children)
        sibling.setAttribute("aria-pressed", String(sibling === c));
      if (activeMapController) activeMapController.setMapType(id);
      refreshPatchMatchUi(false);
    };
    typeGrid.append(c);
  }
  layersSheet.append(typeGrid);

  layersSheet.append(el("span", t("map_radius_label"), "gm-sheet-label"));
  const radiusGrid = el("div", undefined, "gm-radius-grid");
  for (const r of [15, 25, 50, 100]) {
    const c = el("button", r + " m", "m3-filter-chip");
    c.type = "button";
    c.setAttribute("aria-pressed", String(patchMatchRadiusM === r));
    c.onclick = () => {
      patchMatchRadiusM = r;
      for (const sibling of radiusGrid.children)
        sibling.setAttribute("aria-pressed", String(sibling === c));
      refreshPatchMatchUi(false);
    };
    radiusGrid.append(c);
  }
  layersSheet.append(radiusGrid);
  mapWrap.append(layersSheet);

  const toggleLayers = () => {
    layersSheet.hidden = !layersSheet.hidden;
  };
  layersBtn.onclick = toggleLayers;
  radiusPill.onclick = toggleLayers;

  /* Bottom-Right Google Maps Action Stack: Live Pill + Circular Locate FAB */
  const fabStack = el("div", undefined, "gm-fab-stack");
  const trackBtn = el("button", "Live", "gm-live-pill");
  trackBtn.type = "button";
  trackBtn.setAttribute("aria-pressed", "false");
  trackBtn.onclick = toggleLivePositioning;

  const locateBtn = el("button", undefined, "gm-circle-btn locate-btn");
  locateBtn.type = "button";
  locateBtn.setAttribute("aria-label", "Locate me");
  locateBtn.append(
    svgIcon(
      "M12 8c-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4-1.79-4-4-4zm8.94 3A8.994 8.994 0 0 0 13 3.06V1h-2v2.06A8.994 8.994 0 0 0 3.06 11H1v2h2.06A8.994 8.994 0 0 0 11 20.94V23h2v-2.06A8.994 8.994 0 0 0 20.94 13H23v-2h-2.06zM12 19c-3.87 0-7-3.13-7-7s3.13-7 7-7 7 3.13 7 7-3.13 7-7 7z",
    ),
  );
  locateBtn.onclick = () => {
    pinnedPosition = null;
    layersSheet.hidden = true;
    locateOnce(true);
  };
  fabStack.append(trackBtn, locateBtn);
  mapWrap.append(fabStack);

  /* Floating M3 Selected Patch Card (native DOM overlay — never closed by GPS ticks) */
  const patchCard = el("div", undefined, "gm-patch-card");
  patchCard.hidden = true;
  patchCard.setAttribute("role", "dialog");
  patchCard.setAttribute("aria-label", "Selected patch details");
  mapWrap.append(patchCard);

  main.append(mapWrap);

  const matchSlot = el("div");
  main.append(matchSlot);

  const bar = el("div", undefined, "section-bar");
  const countLabel = el("small", "");
  bar.append(el("h2", t("map_section_patches")), countLabel);
  main.append(bar);

  const listSlot = el("div");
  main.append(listSlot);

  mapUiRefs = {
    mapWrap,
    patchCard,
    hudPill,
    radiusPill,
    trackBtn,
    alertSlot,
    matchSlot,
    listSlot,
    countLabel,
  };

  try {
    const [allVisits, sharedPatches, cfg] = await Promise.all([
      list(),
      listSharedPatches(),
      fetchMapsConfig(),
    ]);
    if (currentPage !== "map") return;
    records = allVisits;
    firestorePatches = sharedPatches;
    currentPatchSummaries = mergePatchSummaries(records, sharedPatches);

    /* Seed initial native GPS fix if permission is already granted on Android */
    if (phone && typeof Field.currentPosition === "function") {
      try {
        const cur = JSON.parse(Field.currentPosition());
        if (cur && cur.lat != null && cur.lng != null) {
          livePosition = {
            lat: Number(cur.lat),
            lng: Number(cur.lng),
            accuracy: cur.accuracy != null ? Number(cur.accuracy) : 15,
            heading: cur.heading != null ? Number(cur.heading) : null,
            provider: cur.provider || "Android GPS",
            timestamp: cur.timestamp || Date.now(),
          };
        }
      } catch (_) {}
    }

    if (!cfg || !cfg.apiKey) {
      mapWrap.hidden = true;
      mapsRuntimeError =
        "Google Maps is not configured yet (missing GOOGLE_MAPS_CLIENT_KEY in .env).";
      refreshPatchMatchUi(false);
      return;
    }

    if (typeof window.AranyaMaps === "undefined") {
      mapWrap.hidden = true;
      mapsRuntimeError = "Google Maps client bundle (maps-bundle.js) failed to load.";
      refreshPatchMatchUi(false);
      return;
    }

    const initialCenter = livePosition
      ? { lat: livePosition.lat, lng: livePosition.lng }
      : currentPatchSummaries.length
        ? { lat: currentPatchSummaries[0].lat, lng: currentPatchSummaries[0].lon }
        : { lat: 12.9716, lng: 77.5946 };

    activeMapController = await window.AranyaMaps.createPatchMapController({
      container: mapCanvas,
      apiKey: cfg.apiKey,
      mapId: cfg.mapId || "DEMO_MAP_ID",
      initialCenter,
      initialZoom: currentPatchSummaries.length || livePosition ? 17 : 6,
      mapTypeId: activeMapType,
      onSelectPatch: (p) => {
        layersSheet.hidden = true;
        selectedPatchId = p ? p.patch : null;
        if (p) pinnedPosition = null;
        refreshPatchMatchUi(false);
      },
      onMapClick: (coords) => {
        layersSheet.hidden = true;
        selectedPatchId = null;
        pinnedPosition = {
          lat: coords.lat,
          lng: coords.lng,
          accuracy: 10,
          provider: "Map pin",
        };
        refreshPatchMatchUi(false);
      },
      onAuthError: (msg) => {
        if (activeMapController) {
          try {
            activeMapController.destroy();
          } catch (_) {}
          activeMapController = null;
        }
        mapWrap.hidden = true;
        mapsRuntimeError = msg;
        refreshPatchMatchUi(false);
      },
    });
    if (currentPage !== "map") {
      cleanupPatchMap();
      return;
    }
    refreshPatchMatchUi(Boolean(livePosition));
  } catch (e) {
    mapsRuntimeError =
      e && e.message ? e.message : "Unable to initialize Google Maps.";
    mapWrap.hidden = !activeMapController;
    refreshPatchMatchUi(false);
  }
}

/* ==========================================================================
   PHYSICAL MAP IMPORT & GEOREFERENCING (2-PT HELMERT / 3+ PT AFFINE)
   ========================================================================== */

let pmImage = null,
  pmImageDataUrl = "",
  pmImageName = "",
  pmGcps = [],
  pmSpots = [],
  pmMode = "align",
  pmStage = "Baseline",
  pmCoverInput = "",
  pmAligner = null,
  pmMapType = "hybrid",
  pmMapError = "",
  pmImporting = false,
  pmUiRefs = null;

function cleanupPhysicalMap() {
  if (pmAligner) {
    try {
      pmAligner.destroy();
    } catch (_) {}
    pmAligner = null;
  }
  pmUiRefs = null;
}

window.addEventListener(
  "resize",
  () => {
    if (currentPage === "physmap" && pmImage) drawPhysicalMapCanvas();
  },
  { passive: true },
);

function resetPhysicalMapState() {
  cleanupPhysicalMap();
  pmImage = null;
  pmImageDataUrl = "";
  pmImageName = "";
  pmGcps = [];
  pmSpots = [];
  pmMode = "align";
  pmImporting = false;
  pmMapError = "";
}

function generateUuid() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return (
    hex.slice(0, 8) +
    "-" +
    hex.slice(8, 12) +
    "-" +
    hex.slice(12, 16) +
    "-" +
    hex.slice(16, 20) +
    "-" +
    hex.slice(20)
  );
}

function solve3x3(mat, rhs) {
  const a = [
    [mat[0][0], mat[0][1], mat[0][2], rhs[0]],
    [mat[1][0], mat[1][1], mat[1][2], rhs[1]],
    [mat[2][0], mat[2][1], mat[2][2], rhs[2]],
  ];
  for (let col = 0; col < 3; col++) {
    let pivot = col;
    for (let row = col + 1; row < 3; row++) {
      if (Math.abs(a[row][col]) > Math.abs(a[pivot][col])) pivot = row;
    }
    if (Math.abs(a[pivot][col]) < 1e-10) return null;
    if (pivot !== col) {
      const tmp = a[col];
      a[col] = a[pivot];
      a[pivot] = tmp;
    }
    const div = a[col][col];
    for (let j = col; j < 4; j++) a[col][j] /= div;
    for (let row = 0; row < 3; row++) {
      if (row === col) continue;
      const factor = a[row][col];
      for (let j = col; j < 4; j++) a[row][j] -= factor * a[col][j];
    }
  }
  const sol = [a[0][3], a[1][3], a[2][3]];
  if (!sol.every((v) => Number.isFinite(v))) return null;
  return sol;
}

function computePhysicalMapTransform(gcps) {
  const valid = (gcps || []).filter(
    (g) =>
      g &&
      g.imgX != null &&
      g.imgY != null &&
      g.lat != null &&
      g.lng != null &&
      Number.isFinite(g.imgX) &&
      Number.isFinite(g.imgY) &&
      Number.isFinite(g.lat) &&
      Number.isFinite(g.lng),
  );
  if (valid.length < 2) return null;

  let lat0 = 0,
    lng0 = 0;
  for (const p of valid) {
    lat0 += p.lat;
    lng0 += p.lng;
  }
  lat0 /= valid.length;
  lng0 /= valid.length;

  const mPerLat = 111320;
  const mPerLng = Math.max(1000, 111320 * Math.cos((lat0 * Math.PI) / 180));
  const local = valid.map((p) => ({
    x: p.imgX,
    y: p.imgY,
    E: (p.lng - lng0) * mPerLng,
    N: (p.lat - lat0) * mPerLat,
  }));

  /* 3+ points: least-squares 2D affine transform */
  if (local.length >= 3) {
    const M = [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
    ];
    const rhsE = [0, 0, 0];
    const rhsN = [0, 0, 0];
    for (const p of local) {
      const r = [1, p.x, p.y];
      for (let i = 0; i < 3; i++) {
        rhsE[i] += r[i] * p.E;
        rhsN[i] += r[i] * p.N;
        for (let j = 0; j < 3; j++) M[i][j] += r[i] * r[j];
      }
    }
    const cE = solve3x3(M, rhsE);
    const cN = solve3x3(M, rhsN);
    if (cE && cN) {
      let errSq = 0;
      for (const p of local) {
        const predE = cE[0] + cE[1] * p.x + cE[2] * p.y;
        const predN = cN[0] + cN[1] * p.x + cN[2] * p.y;
        errSq += (predE - p.E) * (predE - p.E) + (predN - p.N) * (predN - p.N);
      }
      const rmsM = Math.sqrt(errSq / local.length);
      return {
        mode: "affine",
        count: local.length,
        rmsM,
        pixelToLatLng(px, py) {
          const E = cE[0] + cE[1] * px + cE[2] * py;
          const N = cN[0] + cN[1] * px + cN[2] * py;
          const lat = lat0 + N / mPerLat;
          const lng = lng0 + E / mPerLng;
          if (
            !Number.isFinite(lat) ||
            !Number.isFinite(lng) ||
            lat < -90 ||
            lat > 90 ||
            lng < -180 ||
            lng > 180
          ) {
            return null;
          }
          return { lat, lng };
        },
      };
    }
  }

  /* 2-point (or collinear fallback): right-handed conformal Helmert similarity */
  let p1 = local[0],
    p2 = local[1],
    bestD2 = 0;
  for (let i = 0; i < local.length; i++) {
    for (let j = i + 1; j < local.length; j++) {
      const dx = local[j].x - local[i].x;
      const dy = local[j].y - local[i].y;
      const d2 = dx * dx + dy * dy;
      if (d2 > bestD2) {
        bestD2 = d2;
        p1 = local[i];
        p2 = local[j];
      }
    }
  }
  if (bestD2 < 1) return null;

  /* Convert image coordinates (x right, y down) to right-handed (u = x, v = -y) */
  const u1 = p1.x,
    v1 = -p1.y;
  const u2 = p2.x,
    v2 = -p2.y;
  const du = u2 - u1,
    dv = v2 - v1;
  const dE = p2.E - p1.E,
    dN = p2.N - p1.N;
  const denom = du * du + dv * dv;
  if (denom < 1) return null;

  const a = (dE * du + dN * dv) / denom;
  const b = (dN * du - dE * dv) / denom;
  const tx = p1.E - (a * u1 - b * v1);
  const ty = p1.N - (b * u1 + a * v1);

  let errSq = 0;
  for (const p of local) {
    const u = p.x,
      v = -p.y;
    const predE = a * u - b * v + tx;
    const predN = b * u + a * v + ty;
    errSq += (predE - p.E) * (predE - p.E) + (predN - p.N) * (predN - p.N);
  }
  const rmsM = Math.sqrt(errSq / local.length);

  return {
    mode: "similarity",
    count: local.length,
    rmsM,
    pixelToLatLng(px, py) {
      const u = px,
        v = -py;
      const E = a * u - b * v + tx;
      const N = b * u + a * v + ty;
      const lat = lat0 + N / mPerLat;
      const lng = lng0 + E / mPerLng;
      if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lng) ||
        lat < -90 ||
        lat > 90 ||
        lng < -180 ||
        lng > 180
      ) {
        return null;
      }
      return { lat, lng };
    },
  };
}

function autoDetectMapMarks(img, colorMode) {
  if (!img || !img.naturalWidth || !img.naturalHeight) return [];
  const maxDim = 440;
  const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(16, Math.round(img.naturalWidth * scale));
  const h = Math.max(16, Math.round(img.naturalHeight * scale));
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;

  const mask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const r = data[i * 4],
      g = data[i * 4 + 1],
      b = data[i * 4 + 2];
    if (colorMode === "green") {
      if (g >= 105 && g - r >= 32 && g - b >= 24 && r < 185) mask[i] = 1;
    } else {
      const isRedOrange = r >= 135 && r - g >= 48 && r - b >= 42;
      const isMagentaPink = r >= 165 && b >= 100 && r - g >= 55 && b - g >= 30;
      if (isRedOrange || isMagentaPink) mask[i] = 1;
    }
  }

  const visited = new Uint8Array(w * h);
  const maxArea = Math.max(1600, Math.round(w * h * 0.025));
  const rawBlobs = [];
  const queue = new Int32Array(w * h);

  for (let idx = 0; idx < w * h; idx++) {
    if (!mask[idx] || visited[idx]) continue;
    let head = 0,
      tail = 0;
    queue[tail++] = idx;
    visited[idx] = 1;
    let count = 0,
      sumX = 0,
      sumY = 0,
      minX = w,
      maxX = 0,
      minY = h,
      maxY = 0;
    while (head < tail) {
      const cur = queue[head++];
      const x = cur % w;
      const y = (cur - x) / w;
      count++;
      sumX += x;
      sumY += y;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= w) continue;
          const nIdx = ny * w + nx;
          if (mask[nIdx] && !visited[nIdx]) {
            visited[nIdx] = 1;
            queue[tail++] = nIdx;
          }
        }
      }
    }
    if (count < 5 || count > maxArea) continue;
    const bw = maxX - minX + 1;
    const bh = maxY - minY + 1;
    const aspect = Math.max(bw, bh) / Math.max(1, Math.min(bw, bh));
    if (aspect > 4.5) continue;
    rawBlobs.push({ cx: sumX / count, cy: sumY / count, area: count });
  }

  rawBlobs.sort((a, b) => b.area - a.area);
  const merged = [];
  const mergeDistSq = 14 * 14;
  for (const blob of rawBlobs) {
    let found = null;
    for (const m of merged) {
      const dx = blob.cx - m.cx;
      const dy = blob.cy - m.cy;
      if (dx * dx + dy * dy <= mergeDistSq) {
        found = m;
        break;
      }
    }
    if (found) {
      const total = found.area + blob.area;
      found.cx = (found.cx * found.area + blob.cx * blob.area) / total;
      found.cy = (found.cy * found.area + blob.cy * blob.area) / total;
      found.area = total;
    } else {
      merged.push({ ...blob });
    }
  }

  merged.sort((a, b) => a.cy - b.cy || a.cx - b.cx);
  return merged.slice(0, 40).map((m) => ({
    imgX: m.cx / scale,
    imgY: m.cy / scale,
  }));
}

function buildPhysicalMapVisitMedia(img, spot) {
  const outSize = 480;
  const nw = img.naturalWidth;
  const nh = img.naturalHeight;
  const cropSide = Math.max(
    140,
    Math.min(Math.round(Math.min(nw, nh) * 0.36), Math.min(nw, nh), 640),
  );
  const sx = Math.max(0, Math.min(nw - cropSide, Math.round(spot.imgX - cropSide / 2)));
  const sy = Math.max(0, Math.min(nh - cropSide, Math.round(spot.imgY - cropSide / 2)));

  const photoCanvas = document.createElement("canvas");
  photoCanvas.width = outSize;
  photoCanvas.height = outSize;
  const pCtx = photoCanvas.getContext("2d");
  pCtx.fillStyle = "#ffffff";
  pCtx.fillRect(0, 0, outSize, outSize);
  pCtx.drawImage(img, sx, sy, cropSide, cropSide, 0, 0, outSize, outSize);
  const photoB64 = photoCanvas.toDataURL("image/jpeg", 0.84).split(",")[1] || "";

  const px = ((spot.imgX - sx) / cropSide) * outSize;
  const py = ((spot.imgY - sy) / cropSide) * outSize;

  const maskCanvas = document.createElement("canvas");
  maskCanvas.width = outSize;
  maskCanvas.height = outSize;
  const mCtx = maskCanvas.getContext("2d");
  mCtx.clearRect(0, 0, outSize, outSize);
  mCtx.beginPath();
  mCtx.arc(px, py, 32, 0, Math.PI * 2);
  mCtx.fillStyle = "rgba(20, 108, 46, 0.34)";
  mCtx.fill();
  mCtx.lineWidth = 5;
  mCtx.strokeStyle = "rgba(20, 108, 46, 0.92)";
  mCtx.stroke();
  mCtx.beginPath();
  mCtx.arc(px, py, 7, 0, Math.PI * 2);
  mCtx.fillStyle = "#146c2e";
  mCtx.fill();
  const maskB64 = maskCanvas.toDataURL("image/png").split(",")[1] || "";

  return { photo: photoB64, mask: maskB64 };
}

function loadPhysicalMapDataUrl(dataUrl, labelName) {
  if (!dataUrl) return;
  const img = new Image();
  img.onload = () => {
    pmImage = img;
    pmImageDataUrl = dataUrl;
    pmImageName = labelName || "";
    pmGcps = [];
    pmSpots = [];
    pmMode = "align";
    pmImporting = false;
    if (currentPage === "physmap") physicalMapImport();
  };
  img.onerror = () => {
    notice("Unable to load selected map image.");
  };
  img.src = dataUrl;
}

function onPhysicalMapPicked(dataUrl) {
  loadPhysicalMapDataUrl(dataUrl, "");
}

function onNativeMapImportsSaved(count) {
  pmImporting = false;
  if (count > 0) {
    notice(t("pm_imported_done", { n: count }));
    resetPhysicalMapState();
    map();
  } else {
    notice("Unable to save imported physical map locations.");
    if (currentPage === "physmap") refreshPhysicalMapUi();
  }
}

function findOwnedMatchingPatch(lat, lng, radiusM) {
  let best = null;
  let bestDist = Infinity;
  for (const p of currentPatchSummaries) {
    if (p.lat == null || p.lon == null) continue;
    /* Only attach to patches owned by the current researcher (or any patch for admins). */
    if (phone) {
      if (!p.hasOwnVisit) continue;
    } else if (authUser && !isCurrentUserAdmin()) {
      const ownerId = p.ownerId || (p.latestVisit && p.latestVisit.ownerId) || "";
      if (ownerId && ownerId !== authUser.uid) continue;
      if (!ownerId && !p.hasOwnVisit) continue;
    }
    const d = haversineMeters(lat, lng, p.lat, p.lon);
    if (d <= radiusM && d < bestDist) {
      bestDist = d;
      best = p;
    }
  }
  return best;
}

function drawPhysicalMapCanvas() {
  if (!pmUiRefs || !pmUiRefs.canvas || !pmImage) return;
  const canvas = pmUiRefs.canvas;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const maxW = Math.max(260, canvas.parentElement ? canvas.parentElement.clientWidth - 2 : 520);
  const aspect = pmImage.naturalHeight / Math.max(1, pmImage.naturalWidth);
  const cssW = maxW;
  const cssH = Math.max(220, Math.min(520, Math.round(cssW * aspect)));
  const drawW = Math.min(cssW, cssH / Math.max(0.01, aspect));
  const drawH = drawW * aspect;

  canvas.style.width = Math.round(drawW) + "px";
  canvas.style.height = Math.round(drawH) + "px";
  canvas.width = Math.max(1, Math.round(drawW * dpr));
  canvas.height = Math.max(1, Math.round(drawH * dpr));

  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, drawW, drawH);
  ctx.drawImage(pmImage, 0, 0, drawW, drawH);

  const sx = drawW / pmImage.naturalWidth;
  const sy = drawH / pmImage.naturalHeight;

  /* Draw Lantana spots (green numbered markers) */
  for (let i = 0; i < pmSpots.length; i++) {
    const s = pmSpots[i];
    const x = s.imgX * sx;
    const y = s.imgY * sy;
    ctx.beginPath();
    ctx.arc(x, y, 12, 0, Math.PI * 2);
    ctx.fillStyle = "#146c2e";
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();

    ctx.fillStyle = "#ffffff";
    ctx.font = "600 11px 'Google Sans', Roboto, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(i + 1), x, y + 0.5);
  }

  /* Draw Landmark GCPs (red lettered badges A, B, C...) */
  for (let i = 0; i < pmGcps.length; i++) {
    const g = pmGcps[i];
    const x = g.imgX * sx;
    const y = g.imgY * sy;
    const pending = g.lat == null || g.lng == null;
    const lbl = String.fromCharCode(65 + (i % 26));

    ctx.beginPath();
    ctx.arc(x, y, 13, 0, Math.PI * 2);
    ctx.fillStyle = pending ? "#0b57d0" : "#b3261e";
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();

    if (pending) {
      ctx.beginPath();
      ctx.arc(x, y, 18, 0, Math.PI * 2);
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 2;
      ctx.strokeStyle = "#0b57d0";
      ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.fillStyle = "#ffffff";
    ctx.font = "700 12px 'Google Sans', Roboto, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(lbl, x, y + 0.5);
  }
}

function refreshPhysicalMapUi() {
  if (!pmUiRefs || currentPage !== "physmap") return;
  const {
    alignBtn,
    markBtn,
    statusChip,
    banner,
    detectActions,
    spotList,
    importBtn,
    mapErrorSlot,
  } = pmUiRefs;

  const transform = computePhysicalMapTransform(pmGcps);
  const completedGcps = pmGcps.filter((g) => g.lat != null && g.lng != null);
  const pendingGcpIdx = pmGcps.findIndex((g) => g.lat == null || g.lng == null);

  if (pmMode === "mark" && !transform) pmMode = "align";

  alignBtn.textContent = t("pm_mode_align", { n: completedGcps.length });
  alignBtn.setAttribute("aria-pressed", String(pmMode === "align"));
  markBtn.textContent = t("pm_mode_mark", { n: pmSpots.length });
  markBtn.setAttribute("aria-pressed", String(pmMode === "mark"));
  markBtn.disabled = !transform;

  if (!transform) {
    statusChip.textContent = t("pm_need_landmarks");
    statusChip.className = "m3-status-chip chip-possible";
  } else if (transform.count <= 2) {
    statusChip.textContent = t("pm_aligned_2pt");
    statusChip.className = "m3-status-chip chip-matched";
  } else {
    statusChip.textContent = t("pm_aligned_rms", {
      n: transform.count,
      rms: Math.round(transform.rmsM),
    });
    statusChip.className = "m3-status-chip chip-matched";
  }

  if (pmMode === "mark" && transform) {
    banner.textContent = t("pm_mark_prompt");
    banner.className = "pm-banner ready";
  } else if (pendingGcpIdx >= 0) {
    const lbl = String.fromCharCode(65 + (pendingGcpIdx % 26));
    banner.textContent = t("pm_align_prompt_gmap", { label: lbl });
    banner.className = "pm-banner waiting";
  } else {
    const nextLbl = String.fromCharCode(65 + (pmGcps.length % 26));
    banner.textContent = t("pm_align_prompt_img", { label: nextLbl });
    banner.className = "pm-banner";
  }

  detectActions.hidden = !transform;

  drawPhysicalMapCanvas();

  /* Sync Google Maps aligner overlays */
  const geoSpots = [];
  if (transform) {
    for (let i = 0; i < pmSpots.length; i++) {
      const geo = transform.pixelToLatLng(pmSpots[i].imgX, pmSpots[i].imgY);
      geoSpots.push(geo ? { ...geo, idx: i } : null);
    }
  }

  if (pmAligner && !pmMapError) {
    pmAligner.setControlPoints(pmGcps);
    if (transform && pmImage) {
      const nw = pmImage.naturalWidth,
        nh = pmImage.naturalHeight;
      const corners = [
        transform.pixelToLatLng(0, 0),
        transform.pixelToLatLng(nw, 0),
        transform.pixelToLatLng(nw, nh),
        transform.pixelToLatLng(0, nh),
      ].filter(Boolean);
      pmAligner.setFootprint(corners.length === 4 ? corners : []);
    } else {
      pmAligner.setFootprint([]);
    }
    pmAligner.setPreviewSpots(geoSpots.filter(Boolean));
  }

  /* Render Google Maps error alert if any */
  mapErrorSlot.replaceChildren();
  if (pmMapError) {
    const box = el("div", undefined, "gm-alert-box");
    box.setAttribute("role", "alert");
    box.append(el("strong", t("map_status_title")), el("div", pmMapError));
    mapErrorSlot.append(box);
  }

  /* Render Step 3 review list */
  spotList.replaceChildren();
  if (!pmSpots.length || !transform) {
    spotList.append(el("p", t("pm_no_spots"), "empty"));
  } else {
    for (let i = 0; i < pmSpots.length; i++) {
      const geo = geoSpots[i];
      if (!geo) continue;
      const matched = findOwnedMatchingPatch(geo.lat, geo.lng, 25);
      const row = el("div", undefined, "pm-spot-row");
      row.append(el("span", String(i + 1), "pm-spot-badge"));
      const copy = el("div", undefined, "pm-spot-copy");
      copy.append(
        el("b", geo.lat.toFixed(5) + ", " + geo.lng.toFixed(5)),
        el(
          "small",
          matched
            ? t("pm_spot_matched", { label: matched.label })
            : t("pm_spot_new"),
        ),
      );
      const chip = el(
        "span",
        matched ? t("map_chip_matched") : t("pm_spot_new"),
        matched ? "m3-status-chip chip-matched" : "m3-status-chip chip-possible",
      );
      const rmBtn = el("button", "×", "m3-btn-text pm-remove-btn");
      rmBtn.type = "button";
      rmBtn.setAttribute("aria-label", "Remove location " + (i + 1));
      rmBtn.onclick = () => {
        pmSpots.splice(i, 1);
        refreshPhysicalMapUi();
      };
      row.append(copy, chip, rmBtn);
      spotList.append(row);
    }
  }

  const validCount = geoSpots.filter(Boolean).length;
  importBtn.disabled = pmImporting || !transform || validCount === 0;
  importBtn.textContent = pmImporting
    ? t("pm_importing")
    : validCount === 1
      ? t("pm_btn_import_one")
      : t("pm_btn_import_all", { n: validCount });
}

async function runPhysicalMapBatchImport() {
  if (pmImporting || !pmImage) return;
  const transform = computePhysicalMapTransform(pmGcps);
  if (!transform || !pmSpots.length) return;

  let parsedCover = null;
  const trimmedCover = String(pmCoverInput || "").trim();
  if (trimmedCover !== "") {
    const num = Number(trimmedCover);
    if (Number.isFinite(num) && num >= 0 && num <= 100) {
      parsedCover = Math.round(num * 10) / 10;
    }
  }

  const accuracyM = Math.max(
    5,
    Math.min(Math.round(transform.rmsM > 0 ? Math.max(10, transform.rmsM) : 15), 500),
  );
  const nowBase = Date.now();
  const payload = [];

  for (let i = 0; i < pmSpots.length && i < 100; i++) {
    const spot = pmSpots[i];
    const geo = transform.pixelToLatLng(spot.imgX, spot.imgY);
    if (!geo) continue;
    const matched = findOwnedMatchingPatch(geo.lat, geo.lng, 25);
    const patchId = matched ? matched.patch : generateUuid();
    const visitId = generateUuid();
    const media = buildPhysicalMapVisitMedia(pmImage, spot);
    if (!media.photo || !media.mask) continue;

    const item = {
      id: visitId,
      patch: patchId,
      at: nowBase + i,
      phase: pmStage,
      source: "Physical map",
      identity: "likely_lantana",
      frames: 1,
      model: "physical-map-georef-v1",
      review: true,
      lat: Number(geo.lat.toFixed(7)),
      lon: Number(geo.lng.toFixed(7)),
      accuracy: accuracyM,
      photo: media.photo,
      mask: media.mask,
    };
    if (parsedCover !== null) item.cover = parsedCover;
    payload.push(item);
  }

  if (!payload.length) return;
  pmImporting = true;
  refreshPhysicalMapUi();

  if (phone && typeof Field.saveMapImports === "function") {
    Field.saveMapImports(JSON.stringify(payload));
    return;
  }

  let saved = 0;
  let lastError = "";
  for (const item of payload) {
    try {
      await api("/visits/" + item.id, "PUT", item);
      saved++;
    } catch (err) {
      lastError = (err && err.message) || "Upload failed";
    }
  }

  pmImporting = false;
  if (saved > 0) {
    notice(t("pm_imported_done", { n: saved }));
    resetPhysicalMapState();
    map();
  } else {
    notice(lastError || "Unable to import locations.");
    refreshPhysicalMapUi();
  }
}

async function physicalMapImport() {
  if (!isLoggedIn()) {
    authScreen();
    return;
  }
  cleanupPhysicalMap();
  page("physmap");
  pmMapError = "";

  const backBar = el("div", undefined, "breadcrumb-bar");
  button(backBar, t("back_to_map"), () => map(), "btn-ghost");
  main.append(backBar);

  main.append(el("h1", t("pm_title")), el("p", t("pm_subtitle"), "sub"));

  /* Step 1: Select or replace the paper map image */
  const step1 = el("section", undefined, "m3-tonal-section");
  const step1Head = el("div", undefined, "pm-step-head");
  step1Head.append(el("h3", t("pm_step1_title")));
  const fileInput = el("input");
  fileInput.type = "file";
  fileInput.accept = "image/*";
  fileInput.hidden = true;
  fileInput.onchange = () => {
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        loadPhysicalMapDataUrl(reader.result, file.name);
      }
    };
    reader.readAsDataURL(file);
  };
  button(
    step1Head,
    pmImage ? t("pm_replace_image") : t("pm_choose_image"),
    () => {
      if (phone && typeof Field.pickPhysicalMap === "function") {
        Field.pickPhysicalMap();
      } else {
        fileInput.click();
      }
    },
    pmImage ? "m3-btn-tonal" : "m3-btn-filled",
  );
  step1.append(step1Head, fileInput);
  if (pmImage) {
    const info =
      (pmImageName ? pmImageName + " · " : "") +
      pmImage.naturalWidth +
      "×" +
      pmImage.naturalHeight +
      " px";
    step1.append(el("small", info));
  } else {
    step1.append(el("p", t("pm_no_image_hint"), "sub"));
  }
  main.append(step1);

  if (!pmImage) {
    /* Preload existing & shared patches in the background so matching is instant once image loads */
    try {
      const [all, shared] = await Promise.all([list(), listSharedPatches()]);
      records = all;
      firestorePatches = shared;
      currentPatchSummaries = mergePatchSummaries(records, shared);
    } catch (_) {}
    return;
  }

  /* Step 2: Interactive Georeferencing & Lantana Spot Marking */
  const step2 = el("section", undefined, "m3-tonal-section pm-step2");
  const modeBar = el("div", undefined, "pm-mode-bar");
  const modeGroup = el("div", undefined, "pm-mode-group");
  const alignBtn = el("button", "", "m3-filter-chip");
  alignBtn.type = "button";
  alignBtn.onclick = () => {
    pmMode = "align";
    refreshPhysicalMapUi();
  };
  const markBtn = el("button", "", "m3-filter-chip");
  markBtn.type = "button";
  markBtn.onclick = () => {
    if (!computePhysicalMapTransform(pmGcps)) return;
    pmMode = "mark";
    refreshPhysicalMapUi();
  };
  modeGroup.append(alignBtn, markBtn);

  const statusChip = el("span", "", "m3-status-chip");
  modeBar.append(modeGroup, statusChip);

  const banner = el("div", "", "pm-banner");
  banner.setAttribute("role", "status");

  const toolRow = el("div", undefined, "pm-tool-row");
  button(
    toolRow,
    t("pm_btn_undo"),
    () => {
      if (pmMode === "mark" && pmSpots.length) {
        pmSpots.pop();
      } else if (pmGcps.length) {
        pmGcps.pop();
      }
      refreshPhysicalMapUi();
    },
    "m3-btn-tonal pm-mini-btn",
  );
  button(
    toolRow,
    t("pm_btn_clear_align"),
    () => {
      pmGcps = [];
      pmMode = "align";
      refreshPhysicalMapUi();
    },
    "m3-btn-text pm-mini-btn",
  );
  button(
    toolRow,
    t("pm_btn_my_gps"),
    () => {
      if (livePosition && pmAligner) {
        pmAligner.panTo({ lat: livePosition.lat, lng: livePosition.lng }, 16);
        return;
      }
      if (navigator.geolocation && !phone) {
        navigator.geolocation.getCurrentPosition(
          (p) => {
            livePosition = {
              lat: p.coords.latitude,
              lng: p.coords.longitude,
              accuracy: p.coords.accuracy,
              provider: "Browser GPS",
              timestamp: p.timestamp,
            };
            if (pmAligner) {
              pmAligner.panTo({ lat: livePosition.lat, lng: livePosition.lng }, 16);
            }
          },
          () => notice("Unable to fetch current GPS location."),
          { enableHighAccuracy: true, timeout: 10000 },
        );
      } else if (phone && typeof Field.currentPosition === "function") {
        try {
          const cur = JSON.parse(Field.currentPosition());
          if (cur && cur.lat != null && cur.lng != null && pmAligner) {
            pmAligner.panTo({ lat: Number(cur.lat), lng: Number(cur.lng) }, 16);
          }
        } catch (_) {}
      }
    },
    "m3-btn-text pm-mini-btn",
  );

  const detectActions = el("div", undefined, "pm-tool-row");
  detectActions.hidden = true;
  button(
    detectActions,
    t("pm_btn_detect_red"),
    () => {
      const found = autoDetectMapMarks(pmImage, "red");
      if (found.length) {
        pmSpots = found;
        pmMode = "mark";
        notice(t("pm_detect_found", { n: found.length }));
      } else {
        notice(t("pm_detect_none", { color: "red" }));
      }
      refreshPhysicalMapUi();
    },
    "m3-btn-tonal pm-mini-btn",
  );
  button(
    detectActions,
    t("pm_btn_detect_green"),
    () => {
      const found = autoDetectMapMarks(pmImage, "green");
      if (found.length) {
        pmSpots = found;
        pmMode = "mark";
        notice(t("pm_detect_found", { n: found.length }));
      } else {
        notice(t("pm_detect_none", { color: "green" }));
      }
      refreshPhysicalMapUi();
    },
    "m3-btn-tonal pm-mini-btn",
  );
  button(
    detectActions,
    t("pm_btn_clear_spots"),
    () => {
      pmSpots = [];
      refreshPhysicalMapUi();
    },
    "m3-btn-text pm-mini-btn",
  );

  const workspace = el("div", undefined, "pm-workspace");

  /* Left pane: interactive physical map canvas */
  const paperPane = el("div", undefined, "pm-pane");
  paperPane.append(el("span", t("pm_paper_pane"), "pm-pane-label"));
  const canvasWrap = el("div", undefined, "pm-canvas-wrap");
  const canvas = el("canvas", undefined, "pm-canvas");
  canvas.onclick = (ev) => {
    if (!pmImage) return;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const imgX = ((ev.clientX - rect.left) / rect.width) * pmImage.naturalWidth;
    const imgY = ((ev.clientY - rect.top) / rect.height) * pmImage.naturalHeight;
    if (pmMode === "mark" && computePhysicalMapTransform(pmGcps)) {
      pmSpots.push({ imgX, imgY });
      refreshPhysicalMapUi();
      return;
    }
    const pendingIdx = pmGcps.findIndex((g) => g.lat == null || g.lng == null);
    if (pendingIdx >= 0) {
      pmGcps[pendingIdx].imgX = imgX;
      pmGcps[pendingIdx].imgY = imgY;
    } else {
      pmGcps.push({ imgX, imgY, lat: null, lng: null });
    }
    refreshPhysicalMapUi();
  };
  canvasWrap.append(canvas);
  paperPane.append(canvasWrap);

  /* Right pane: Google Maps alignment & live GPS preview */
  const gmapPane = el("div", undefined, "pm-pane");
  const gmapHead = el("div", undefined, "pm-pane-head");
  gmapHead.append(el("span", t("pm_gmap_pane"), "pm-pane-label"));
  const typeChips = el("div", undefined, "pm-maptype-chips");
  for (const [id, lbl] of [
    ["hybrid", t("map_type_hybrid")],
    ["satellite", t("map_type_satellite")],
    ["terrain", t("map_type_terrain")],
    ["roadmap", t("map_type_roadmap")],
  ]) {
    const chip = el("button", lbl, "m3-filter-chip pm-type-chip");
    chip.type = "button";
    chip.setAttribute("aria-pressed", String(pmMapType === id));
    chip.onclick = () => {
      pmMapType = id;
      for (const s of typeChips.children) s.setAttribute("aria-pressed", String(s === chip));
      if (pmAligner) pmAligner.setMapType(id);
    };
    typeChips.append(chip);
  }
  gmapHead.append(typeChips);

  const mapErrorSlot = el("div");
  const gmapDiv = el("div", undefined, "pm-gmap");
  gmapPane.append(gmapHead, mapErrorSlot, gmapDiv);

  workspace.append(paperPane, gmapPane);
  step2.append(modeBar, banner, toolRow, detectActions, workspace);
  main.append(step2);

  /* Step 3: Stage, optional cover %, spot review & batch import */
  const step3 = el("section", undefined, "m3-tonal-section");
  step3.append(el("h3", t("pm_step3_title")));

  const controls = el("div", undefined, "pm-controls-grid");
  const stageField = el("label", undefined, "pm-field");
  stageField.append(el("span", t("pm_stage_label")));
  const stageSel = el("select");
  for (const s of ["Baseline", "After clearance", "Regrowth"]) {
    const opt = el("option", tPhase(s));
    opt.value = s;
    if (s === pmStage) opt.selected = true;
    stageSel.append(opt);
  }
  stageSel.onchange = () => {
    pmStage = stageSel.value;
  };
  stageField.append(stageSel);

  const coverField = el("label", undefined, "pm-field");
  coverField.append(el("span", t("pm_cover_label")));
  const coverInp = el("input");
  coverInp.type = "number";
  coverInp.min = "0";
  coverInp.max = "100";
  coverInp.step = "1";
  coverInp.placeholder = "0–100";
  coverInp.value = pmCoverInput;
  coverInp.oninput = () => {
    pmCoverInput = coverInp.value;
  };
  coverField.append(coverInp);
  controls.append(stageField, coverField);

  const spotList = el("div", undefined, "pm-spot-list");
  const importBar = el("div", undefined, "actions");
  const importBtn = button(
    importBar,
    t("pm_btn_import_all", { n: 0 }),
    () => runPhysicalMapBatchImport(),
    "m3-btn-filled",
  );
  step3.append(controls, spotList, importBar);
  main.append(step3);

  pmUiRefs = {
    canvas,
    alignBtn,
    markBtn,
    statusChip,
    banner,
    detectActions,
    spotList,
    importBtn,
    mapErrorSlot,
  };
  refreshPhysicalMapUi();

  try {
    const [allVisits, sharedPatches, cfg] = await Promise.all([
      list(),
      listSharedPatches(),
      fetchMapsConfig(),
    ]);
    if (currentPage !== "physmap") return;
    records = allVisits;
    firestorePatches = sharedPatches;
    currentPatchSummaries = mergePatchSummaries(records, sharedPatches);

    if (!cfg || !cfg.apiKey) {
      pmMapError =
        "Google Maps is not configured yet (missing GOOGLE_MAPS_CLIENT_KEY in .env).";
      refreshPhysicalMapUi();
      return;
    }
    if (
      typeof window.AranyaMaps === "undefined" ||
      typeof window.AranyaMaps.createPhysicalMapAligner !== "function"
    ) {
      pmMapError = "Google Maps aligner bundle (maps-bundle.js) failed to load.";
      refreshPhysicalMapUi();
      return;
    }

    const validGcps = pmGcps.filter((g) => g.lat != null && g.lng != null);
    const initialCenter = validGcps.length
      ? { lat: validGcps[0].lat, lng: validGcps[0].lng }
      : livePosition
        ? { lat: livePosition.lat, lng: livePosition.lng }
        : currentPatchSummaries.length
          ? { lat: currentPatchSummaries[0].lat, lng: currentPatchSummaries[0].lon }
          : { lat: 12.9716, lng: 77.5946 };

    pmAligner = await window.AranyaMaps.createPhysicalMapAligner({
      container: gmapDiv,
      apiKey: cfg.apiKey,
      mapId: cfg.mapId || "DEMO_MAP_ID",
      initialCenter,
      initialZoom: validGcps.length || livePosition || currentPatchSummaries.length ? 15 : 6,
      mapTypeId: pmMapType,
      onMapClick: (coords) => {
        if (currentPage !== "physmap") return;
        const pendingIdx = pmGcps.findIndex((g) => g.lat == null || g.lng == null);
        if (pendingIdx < 0) {
          if (pmMode === "align") {
            const nextLbl = String.fromCharCode(65 + (pmGcps.length % 26));
            notice(t("pm_align_prompt_img", { label: nextLbl }));
          }
          return;
        }
        pmGcps[pendingIdx].lat = coords.lat;
        pmGcps[pendingIdx].lng = coords.lng;
        const doneCount = pmGcps.filter((g) => g.lat != null && g.lng != null).length;
        if (doneCount === 2 && pmMode === "align") {
          pmMode = "mark";
        }
        refreshPhysicalMapUi();
      },
      onAuthError: (msg) => {
        if (pmAligner) {
          try {
            pmAligner.destroy();
          } catch (_) {}
          pmAligner = null;
        }
        pmMapError = msg;
        refreshPhysicalMapUi();
      },
    });
    if (currentPage !== "physmap") {
      cleanupPhysicalMap();
      return;
    }
    refreshPhysicalMapUi();
  } catch (e) {
    pmMapError =
      (e && e.message) || "Unable to initialize Google Maps for physical map alignment.";
    refreshPhysicalMapUi();
  }
}

function initialsFor(label) {
  const parts = label.replace(/^\+/, "").trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return ((parts[0] && parts[0][0]) || "A").toUpperCase();
}

function settingsRow(container, title, subtitle, btnLabel, onClick, btnCls) {
  const r = el("div", undefined, "m3-settings-row");
  const copy = el("div", undefined, "m3-settings-copy");
  copy.append(el("b", title), el("small", subtitle));
  r.append(copy);
  if (btnLabel && onClick) {
    button(r, btnLabel, onClick, btnCls || "");
  }
  container.append(r);
}

function settings() {
  if (!isLoggedIn()) {
    authScreen();
    return;
  }
  page("settings");
  const head = el("div", undefined, "page-head");
  head.append(el("h1", t("settings_title")));
  main.append(head);

  const label = currentIdentityLabel();
  const acctBar = el("section", undefined, "m3-account-header");
  const ident = el("div", undefined, "m3-account-identity");
  ident.append(el("div", initialsFor(label), "m3-avatar"));
  const meta = el("div");
  meta.append(el("h3", label));

  const sync = phone ? phoneSyncStatus() : null;
  const currentName = phone
    ? sync.name || ""
    : userProfile.name || (authUser && authUser.displayName) || "";
  const currentEmail = phone
    ? sync.email || ""
    : userProfile.email || (authUser && authUser.email) || "";
  const currentPhone = phone
    ? sync.phone || ""
    : userProfile.phone || (authUser && authUser.phoneNumber) || "";
  const isPhoneProvider = phone
    ? sync.provider === "phone" || (!sync.email && Boolean(sync.phone))
    : Boolean(authUser && authUser.phoneNumber && !authUser.email);

  const detailsLine = [currentEmail, currentPhone]
    .filter((x) => x && x !== label)
    .join(" · ");
  if (detailsLine) meta.append(el("p", detailsLine, "sub"));
  const methodLabel = isPhoneProvider ? t("provider_phone") : t("provider_google");
  meta.append(
    el(
      "small",
      phone
        ? t("settings_sub_phone", { method: methodLabel })
        : t("settings_sub_web", { method: methodLabel }),
    ),
  );
  ident.append(meta);
  acctBar.append(ident);

  const acctActions = el("div", undefined, "m3-account-actions");
  button(
    acctActions,
    editingProfile ? t("btn_close_edit") : t("btn_edit_profile"),
    () => {
      editingProfile = !editingProfile;
      if (editingProfile) {
        profileFormName = currentName;
        profileFormEmail = currentEmail;
        profileFormError = "";
      }
      settings();
    },
    "m3-btn-tonal",
  );
  if (phone) {
    button(acctActions, t("btn_sign_out"), () => Field.signOutSync(), "m3-btn-error");
  } else {
    button(
      acctActions,
      t("btn_sign_out"),
      async () => {
        stopFirestoreListeners();
        await firebaseOps.signOut(firebaseAuth);
        authUser = null;
        hasAdminTokenClaim = false;
        userProfile = { name: "", email: "", phone: "", role: "researcher" };
        records = [];
        authAlert = "";
        editingProfile = false;
        confirmDeleteAccount = false;
        needsProfileCompletion = false;
        notice(t("auth_signed_out"));
        authScreen();
      },
      "m3-btn-error",
    );
  }
  acctBar.append(acctActions);
  main.append(acctBar);

  if (editingProfile) {
    const editSec = el("section", undefined, "m3-tonal-section");
    editSec.append(el("h3", t("edit_profile_title")));
    const stack = el("div", undefined, "m3-form-stack");
    stack.style.marginTop = "12px";

    const nameInput = el("input");
    nameInput.type = "text";
    nameInput.autocomplete = "name";
    nameInput.placeholder = "Dr. Aarav Sharma";
    nameInput.value = profileFormName;
    nameInput.oninput = () => {
      profileFormName = nameInput.value;
    };

    const emailInput = el("input");
    emailInput.type = "email";
    emailInput.autocomplete = "email";
    emailInput.placeholder = "aarav@atree.org";
    emailInput.value = profileFormEmail;
    const lockEmail = !isPhoneProvider && Boolean(currentEmail);
    if (lockEmail) emailInput.readOnly = true;
    emailInput.oninput = () => {
      profileFormEmail = emailInput.value;
    };

    stack.append(
      m3OutlinedField(t("auth_full_name"), nameInput, "edit-profile-name"),
      m3OutlinedField(
        lockEmail ? t("auth_email") : t("auth_email_optional"),
        emailInput,
        "edit-profile-email",
        lockEmail ? t("auth_email_managed_google") : "",
      ),
    );
    editSec.append(stack);

    if (profileFormError) {
      const errBox = el("div", profileFormError, "alert");
      errBox.setAttribute("role", "alert");
      editSec.append(errBox);
    }

    const editBtns = el("div", undefined, "actions");
    editBtns.style.marginTop = "16px";
    const saveBtn = button(
      editBtns,
      profileSaving ? t("auth_saving") : t("btn_save_changes"),
      () => saveProfileChanges(nameInput.value, emailInput.value, false),
      "m3-btn-filled",
    );
    saveBtn.disabled = profileSaving;
    button(
      editBtns,
      t("btn_cancel"),
      () => {
        editingProfile = false;
        profileSaving = false;
        profileFormError = "";
        settings();
      },
      "m3-btn-text",
    );
    editSec.append(editBtns);
    main.append(editSec);
  }

  /* Preferences (Language selector for Web & Android) */
  const prefBar = el("div", undefined, "section-bar");
  prefBar.append(el("h2", t("section_preferences")));
  main.append(prefBar);

  const prefList = el("div", undefined, "m3-list");
  const langRow = el("div", undefined, "m3-settings-row");
  const langCopy = el("div", undefined, "m3-settings-copy");
  langCopy.append(el("b", t("language_label")), el("small", t("language_subtitle")));
  langRow.append(langCopy, createLanguageSelect(false));
  prefList.append(langRow);
  main.append(prefList);

  if (phone) {
    const bar = el("div", undefined, "section-bar");
    bar.append(el("h2", t("section_field_tools")));
    main.append(bar);

    const listWrap = el("div", undefined, "m3-list");
    const pendingCount = Number(sync.pendingCount || 0);
    const syncDesc =
      pendingCount === 0
        ? t("row_cloud_sync_ok")
        : (pendingCount === 1
            ? t("row_cloud_sync_pending_one")
            : t("row_cloud_sync_pending_many", { n: pendingCount })) +
          (sync.lastSyncError ? " · " + sync.lastSyncError : "");
    settingsRow(
      listWrap,
      t("row_cloud_sync"),
      syncDesc,
      t("btn_sync_now"),
      () => Field.syncNow(),
      pendingCount > 0 ? "m3-btn-filled" : "m3-btn-tonal",
    );
    settingsRow(
      listWrap,
      t("row_import_physical_map"),
      t("row_import_physical_map_sub"),
      t("btn_import"),
      () => physicalMapImport(),
      "m3-btn-tonal",
    );
    settingsRow(
      listWrap,
      t("row_sync_endpoint"),
      sync.url || "http://localhost:8081",
      t("btn_configure"),
      () => Field.setup(),
    );
    settingsRow(
      listWrap,
      t("row_arcore"),
      t("row_arcore_sub"),
      t("btn_configure"),
      () => Field.setupDepth(),
    );
    settingsRow(
      listWrap,
      t("row_import_archive"),
      t("row_import_archive_sub"),
      t("btn_import"),
      () => Field.pick(),
      "m3-btn-tonal",
    );
    settingsRow(
      listWrap,
      t("row_model_check"),
      t("row_model_check_sub"),
      t("btn_run_check"),
      () => Field.example(),
    );
    main.append(listWrap);
  } else {
    const bar = el("div", undefined, "section-bar");
    bar.append(el("h2", t("section_field_tools")));
    main.append(bar);

    const webTools = el("div", undefined, "m3-list");
    settingsRow(
      webTools,
      t("row_import_physical_map"),
      t("row_import_physical_map_sub"),
      t("btn_import"),
      () => physicalMapImport(),
      "m3-btn-tonal",
    );
    main.append(webTools);
  }

  const acctBarTitle = el("div", undefined, "section-bar");
  acctBarTitle.append(el("h2", t("section_account_mgmt")));
  main.append(acctBarTitle);

  const mgmtList = el("div", undefined, "m3-list");
  settingsRow(
    mgmtList,
    t("row_delete_account"),
    t("row_delete_account_sub"),
    t("row_delete_account"),
    () => {
      if (phone) {
        Field.deleteAccount();
      } else {
        confirmDeleteAccount = !confirmDeleteAccount;
        settings();
      }
    },
    "m3-btn-error",
  );
  main.append(mgmtList);

  if (!phone && confirmDeleteAccount) {
    const danger = el("section", undefined, "m3-danger-box");
    danger.setAttribute("role", "alert");
    danger.append(
      el("h3", t("delete_confirm_title")),
      el("p", t("delete_confirm_body")),
    );
    const dActions = el("div", undefined, "actions");
    const confirmBtn = button(
      dActions,
      deletingAccount ? t("btn_deleting") : t("btn_confirm_delete"),
      () => deleteWebAccount(),
      "m3-btn-error",
    );
    confirmBtn.disabled = deletingAccount;
    const cancelBtn = button(
      dActions,
      t("btn_cancel"),
      () => {
        confirmDeleteAccount = false;
        settings();
      },
      "m3-btn-text",
    );
    cancelBtn.disabled = deletingAccount;
    danger.append(dActions);
    main.append(danger);
  }

  const aboutSec = el("section", undefined, "m3-tonal-section");
  aboutSec.append(
    el("h3", t("section_about")),
    el("p", t("about_desc"), "sub"),
    el("small", t("about_credit")),
  );
  main.append(aboutSec);
}

function exampleResult(frame, mask, cover) {
  page("example");
  const backRow = el("div", undefined, "breadcrumb-bar");
  button(backRow, t("back_to_account"), () => settings(), "btn-ghost");
  main.append(
    backRow,
    el("h1", t("diag_title")),
    el(
      "p",
      cover == null
        ? t("diag_unidentified")
        : t("diag_cover_pred", { cover: cover.toFixed(1) }),
      "sub",
    ),
    photo(frame, mask),
    el("small", t("diag_credit")),
  );
}

function back() {
  if (!isLoggedIn()) authScreen();
  else if (currentPage === "scan") Field.cancel();
  else home();
}

async function initWebAuth() {
  const standaloneUrl = new URL(location.href);
  if (standaloneUrl.hostname === "127.0.0.1") {
    standaloneUrl.hostname = "localhost";
    location.replace(standaloneUrl.toString());
    return;
  }
  authScreen();
  try {
    const cfgResp = await fetch("/firebase-config.json", { cache: "no-store" });
    if (!cfgResp.ok) throw Error("Could not load /firebase-config.json.");
    firebaseConfig = await cfgResp.json();
    const [appMod, authMod, fsMod] = await Promise.all([
      import("https://www.gstatic.com/firebasejs/11.4.0/firebase-app.js"),
      import("https://www.gstatic.com/firebasejs/11.4.0/firebase-auth.js"),
      import("https://www.gstatic.com/firebasejs/11.4.0/firebase-firestore.js"),
    ]);
    const fbApp = appMod.initializeApp(firebaseConfig);
    firebaseAuth = authMod.getAuth(fbApp);
    firebaseOps = authMod;
    if (firebaseConfig.firestoreDatabaseId) {
      firebaseDb = fsMod.getFirestore(
        fbApp,
        firebaseConfig.firestoreDatabaseId,
      );
      firebaseFs = fsMod;
    }
    if (androidForceSignOut) {
      try {
        if (typeof firebaseAuth.authStateReady === "function") {
          await firebaseAuth.authStateReady();
        }
        await authMod.signOut(firebaseAuth);
      } catch (_) {}
      try {
        const cleanUrl = new URL(location.href);
        cleanUrl.searchParams.delete("force_signout");
        history.replaceState(null, "", cleanUrl.toString());
      } catch (_) {}
    }
    authMod.onAuthStateChanged(firebaseAuth, async (user) => {
      authUser = user;
      authReady = true;
      if (authFlowInFlight) return;
      if (!user) {
        stopFirestoreListeners();
        hasAdminTokenClaim = false;
        needsProfileCompletion = false;
      }
      if (androidAuthState) {
        if (!user && !androidAutoTriggered) {
          if (androidInitialMode === "google") {
            androidAutoTriggered = true;
            authScreen();
            signInGoogle();
            return;
          }
          if (
            androidInitialMode === "phone" &&
            /^\+[1-9]\d{7,14}$/.test(androidInitialPhone)
          ) {
            androidAutoTriggered = true;
            authScreen();
            sendPhoneOtp(androidInitialPhone);
            return;
          }
        }
        if (user && !otpSentTo && !needsProfileCompletion) {
          try {
            const prof = await syncUserProfile(user);
            if (!prof || !prof.name || !prof.name.trim()) {
              needsProfileCompletion = true;
              profileFormName = "";
              profileFormEmail = (prof && prof.email) || user.email || "";
            }
          } catch (_) {}
        }
        authScreen();
        return;
      }
      if (user) {
        try {
          const prof = await syncUserProfile(user);
          if (!prof || !prof.name || !prof.name.trim()) {
            needsProfileCompletion = true;
            profileFormName = "";
            profileFormEmail = (prof && prof.email) || user.email || "";
            authScreen();
            return;
          }
          needsProfileCompletion = false;
          startFirestoreListeners(user);
          if (currentPage === "auth" || !currentPage) home();
          else updateChrome();
        } catch (err) {
          stopFirestoreListeners();
          authAlert = err.message || "Access denied.";
          await authMod.signOut(firebaseAuth);
          authUser = null;
          needsProfileCompletion = false;
          userProfile = { name: "", email: "", phone: "" };
          authScreen();
        }
      } else {
        userProfile = { name: "", email: "", phone: "" };
        authScreen();
      }
    });
  } catch (err) {
    authReady = true;
    authAlert =
      err && err.message
        ? err.message
        : "Unable to initialize Firebase Authentication.";
    authScreen();
  }
}

$("journal").onclick = home;
$("map").onclick = map;
$("settings").onclick = settings;
i18n.applyStaticChrome();

if (phone) {
  if (isLoggedIn()) home();
  else authScreen();
} else {
  initWebAuth();
}
