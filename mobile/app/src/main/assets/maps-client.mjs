/**
 * AranyaScan Google Maps Platform Client Module
 * Uses official @googlemaps/js-api-loader v2 functional API (setOptions / importLibrary),
 * AdvancedMarkerElement, PinElement, InfoWindow, Circle, and Polyline.
 * Docs: https://developers.google.com/maps/documentation/javascript/advanced-markers/overview?utm_campaign=cloud_express_gmp
 */
import { setOptions, importLibrary } from "@googlemaps/js-api-loader";

let configuredKey = "";
let librariesPromise = null;
let activeAuthErrorCb = null;

export function registerAuthFailureHandler(callback) {
  activeAuthErrorCb = callback;
  window.gm_authFailure = () => {
    if (typeof activeAuthErrorCb === "function") {
      activeAuthErrorCb(
        "Google Maps authentication failed (gm_authFailure — e.g. ApiTargetBlockedMapError or RefererNotAllowedMapError). Make sure Maps JavaScript API is enabled in Google Cloud Console, allowed under your API key's API restrictions, and allows http://localhost/* and https://fieldbook.invalid/* referrers.",
      );
    }
  };
}

export async function loadMapsLibraries(apiKey) {
  if (!apiKey) {
    throw new Error(
      "Missing GOOGLE_MAPS_CLIENT_KEY. Add a restricted Maps JavaScript API key to .env and restart the server.",
    );
  }
  if (!configuredKey) {
    setOptions({
      key: apiKey,
      v: "weekly",
      language: "en",
      region: "IN",
    });
    configuredKey = apiKey;
  }
  if (!librariesPromise) {
    librariesPromise = Promise.all([
      importLibrary("maps"),
      importLibrary("marker"),
      importLibrary("core"),
      importLibrary("geometry"),
    ]).then(([mapsLib, markerLib, coreLib, geometryLib]) => ({
      mapsLib,
      markerLib,
      coreLib,
      geometryLib,
    }));
  }
  return librariesPromise;
}

function makeUserPositionDot(headingDeg) {
  const wrap = document.createElement("div");
  wrap.className = "gm-user-pos";
  if (typeof headingDeg === "number" && Number.isFinite(headingDeg)) {
    const cone = document.createElement("div");
    cone.className = "gm-user-cone";
    cone.style.transform = `translate(-50%, -100%) rotate(${Math.round(headingDeg)}deg)`;
    wrap.appendChild(cone);
  }
  const pulse = document.createElement("div");
  pulse.className = "gm-user-pulse";
  const core = document.createElement("div");
  core.className = "gm-user-core";
  wrap.appendChild(pulse);
  wrap.appendChild(core);
  return wrap;
}

function pinColorsForPatch(patchSummary, isMatched, isSelected) {
  const baseScale = isSelected ? 1.24 : isMatched ? 1.15 : 1.0;
  if (isMatched) {
    return {
      background: "#146c2e",
      borderColor: isSelected ? "#ffffff" : "#072711",
      glyphColor: "#ffffff",
      scale: baseScale,
    };
  }
  if (patchSummary.latestIdentity === "likely_lantana") {
    return {
      background: "#0b57d0",
      borderColor: isSelected ? "#ffffff" : "#041e49",
      glyphColor: "#ffffff",
      scale: baseScale,
    };
  }
  if (patchSummary.latestIdentity === "closeup_match") {
    return {
      background: "#00639b",
      borderColor: isSelected ? "#ffffff" : "#001d35",
      glyphColor: "#ffffff",
      scale: baseScale,
    };
  }
  return {
    background: "#5f6368",
    borderColor: isSelected ? "#ffffff" : "#202124",
    glyphColor: "#ffffff",
    scale: isSelected ? 1.2 : 0.96,
  };
}

export async function createPatchMapController(options) {
  const {
    container,
    apiKey,
    mapId,
    initialCenter,
    initialZoom,
    mapTypeId,
    onSelectPatch,
    onMapClick,
    onAuthError,
  } = options;

  registerAuthFailureHandler(onAuthError);
  const { mapsLib, markerLib, coreLib } = await loadMapsLibraries(apiKey);
  const { Map: GoogleMap, Circle, Polyline } = mapsLib;
  const { AdvancedMarkerElement, PinElement } = markerLib;
  const { LatLngBounds } = coreLib;

  if (!container.style.height) {
    container.style.height = "420px";
  }

  const map = new GoogleMap(container, {
    center: initialCenter,
    zoom: initialZoom || 16,
    mapId: mapId || "DEMO_MAP_ID",
    mapTypeId: mapTypeId || "hybrid",
    gestureHandling: "greedy",
    mapTypeControl: false,
    streetViewControl: false,
    fullscreenControl: false,
    zoomControl: window.innerWidth >= 720,
    rotateControl: false,
    internalUsageAttributionIds: ["cloud_express_gmp"],
  });

  const patchMarkerMap = new Map();
  let selectedPatchId = null;
  let lastMatchedPatchId = null;
  let lastMarkerClickMs = 0;
  let patchAccuracyCircle = null;
  let userMarker = null;
  let userDotEl = null;
  let manualPinMarker = null;
  let userAccuracyCircle = null;
  let matchRadiusCircle = null;
  let matchLine = null;
  let hasFittedInitialBounds = false;
  let destroyed = false;

  function safeDetach(overlay) {
    if (!overlay) return;
    try {
      if ("map" in overlay && typeof overlay.setMap !== "function") {
        overlay.map = null;
      } else if (typeof overlay.setMap === "function") {
        overlay.setMap(null);
      }
    } catch (_) {}
  }

  function updatePatchAccuracyCircle(patchSummary, style) {
    if (patchAccuracyCircle) {
      safeDetach(patchAccuracyCircle);
      patchAccuracyCircle = null;
    }
    if (
      !patchSummary ||
      patchSummary.lat == null ||
      patchSummary.lon == null ||
      patchSummary.accuracy == null ||
      !Number.isFinite(Number(patchSummary.accuracy))
    ) {
      return;
    }
    patchAccuracyCircle = new Circle({
      map,
      center: { lat: Number(patchSummary.lat), lng: Number(patchSummary.lon) },
      radius: Math.max(2, Math.min(Number(patchSummary.accuracy), 500)),
      fillColor: style.background,
      fillOpacity: 0.14,
      strokeColor: style.background,
      strokeOpacity: 0.55,
      strokeWeight: 1.5,
      clickable: false,
    });
  }

  function refreshMarkerVisual(entry) {
    const p = entry.patch;
    const isMatched = Boolean(lastMatchedPatchId && p.patch === lastMatchedPatchId);
    const isSelected = Boolean(selectedPatchId && p.patch === selectedPatchId);
    const styleKey = `${isMatched ? 1 : 0}|${isSelected ? 1 : 0}|${p.latestIdentity || ""}|${p.visitCount || 1}`;
    const style = pinColorsForPatch(p, isMatched, isSelected);
    entry.style = style;
    entry.marker.zIndex = isSelected ? 150 : isMatched ? 100 : 10;
    if (entry.styleKey !== styleKey) {
      entry.styleKey = styleKey;
      entry.marker.content = new PinElement({
        background: style.background,
        borderColor: style.borderColor,
        glyphColor: style.glyphColor,
        glyphText: String(p.visitCount || 1),
        scale: style.scale,
      });
    }
  }

  function selectPatchById(patchId, notify) {
    const prevId = selectedPatchId;
    selectedPatchId = patchId || null;
    if (prevId && prevId !== selectedPatchId) {
      const prevEntry = patchMarkerMap.get(prevId);
      if (prevEntry) refreshMarkerVisual(prevEntry);
    }
    const nextEntry = selectedPatchId ? patchMarkerMap.get(selectedPatchId) : null;
    if (nextEntry) {
      refreshMarkerVisual(nextEntry);
      updatePatchAccuracyCircle(nextEntry.patch, nextEntry.style);
    } else {
      updatePatchAccuracyCircle(null, null);
    }
    if (notify && typeof onSelectPatch === "function") {
      onSelectPatch(nextEntry ? nextEntry.patch : null);
    }
  }

  map.addListener("click", (event) => {
    if (destroyed || !event || !event.latLng) return;
    if (Date.now() - lastMarkerClickMs < 400) return;
    if (selectedPatchId) {
      selectPatchById(null, true);
      return;
    }
    if (typeof onMapClick === "function") {
      const lat = event.latLng.lat();
      const lng = event.latLng.lng();
      if (Number.isFinite(lat) && Number.isFinite(lng)) {
        onMapClick({ lat, lng });
      }
    }
  });

  function clearPatchMarkers() {
    for (const entry of patchMarkerMap.values()) safeDetach(entry.marker);
    patchMarkerMap.clear();
  }

  function renderPatches(patches, matchedPatchId) {
    if (destroyed) return;
    lastMatchedPatchId = matchedPatchId || null;
    const seenIds = new Set();
    const bounds = new LatLngBounds();
    let count = 0;

    for (const p of patches) {
      if (p.lat == null || p.lon == null) continue;
      const patchId = p.patch;
      seenIds.add(patchId);
      const pos = { lat: Number(p.lat), lng: Number(p.lon) };
      let entry = patchMarkerMap.get(patchId);

      if (!entry) {
        const isMatched = Boolean(lastMatchedPatchId && patchId === lastMatchedPatchId);
        const isSelected = Boolean(selectedPatchId && patchId === selectedPatchId);
        const style = pinColorsForPatch(p, isMatched, isSelected);
        const pin = new PinElement({
          background: style.background,
          borderColor: style.borderColor,
          glyphColor: style.glyphColor,
          glyphText: String(p.visitCount || 1),
          scale: style.scale,
        });

        const marker = new AdvancedMarkerElement({
          map,
          position: pos,
          title: p.label,
          content: pin,
          gmpClickable: true,
          zIndex: isSelected ? 150 : isMatched ? 100 : 10,
        });

        entry = {
          marker,
          patch: p,
          pos,
          style,
          styleKey: `${isMatched ? 1 : 0}|${isSelected ? 1 : 0}|${p.latestIdentity || ""}|${p.visitCount || 1}`,
        };
        patchMarkerMap.set(patchId, entry);

        marker.addListener("gmp-click", (ev) => {
          if (destroyed) return;
          lastMarkerClickMs = Date.now();
          if (ev && ev.domEvent && typeof ev.domEvent.stopPropagation === "function") {
            ev.domEvent.stopPropagation();
          }
          const currentEntry = patchMarkerMap.get(patchId);
          if (!currentEntry) return;
          selectPatchById(patchId, true);
          map.panTo(currentEntry.pos);
        });
      } else {
        entry.patch = p;
        if (entry.pos.lat !== pos.lat || entry.pos.lng !== pos.lng) {
          entry.pos = pos;
          entry.marker.position = pos;
        }
        entry.marker.title = p.label;
        refreshMarkerVisual(entry);
      }

      bounds.extend(pos);
      count++;
    }

    for (const [id, entry] of patchMarkerMap.entries()) {
      if (!seenIds.has(id)) {
        safeDetach(entry.marker);
        patchMarkerMap.delete(id);
        if (selectedPatchId === id) {
          selectedPatchId = null;
          updatePatchAccuracyCircle(null, null);
        }
      }
    }

    if (count > 1 && !hasFittedInitialBounds) {
      map.fitBounds(bounds, 56);
      hasFittedInitialBounds = true;
    } else if (count === 1 && !hasFittedInitialBounds) {
      map.setCenter(bounds.getCenter());
      map.setZoom(18);
      hasFittedInitialBounds = true;
    }
  }

  function updateUserPosition(pos, matchRadiusMeters, targetPatch, shouldPan) {
    if (destroyed || !pos || pos.lat == null || pos.lng == null) return;
    const center = { lat: Number(pos.lat), lng: Number(pos.lng) };

    if (!userMarker) {
      userDotEl = makeUserPositionDot(pos.heading);
      userMarker = new AdvancedMarkerElement({
        map,
        position: center,
        title: "Your current position",
        content: userDotEl,
        gmpClickable: false,
        zIndex: 90,
      });
      if (userMarker.style) userMarker.style.pointerEvents = "none";
    } else {
      userMarker.position = center;
      if (userDotEl) {
        let cone = userDotEl.querySelector(".gm-user-cone");
        if (typeof pos.heading === "number" && Number.isFinite(pos.heading)) {
          if (!cone) {
            cone = document.createElement("div");
            cone.className = "gm-user-cone";
            userDotEl.prepend(cone);
          }
          cone.style.transform = `translate(-50%, -100%) rotate(${Math.round(pos.heading)}deg)`;
        } else if (cone) {
          cone.remove();
        }
      }
    }

    const acc = Math.max(3, Math.min(Number(pos.accuracy) || 15, 1000));
    if (!userAccuracyCircle) {
      userAccuracyCircle = new Circle({
        map,
        center,
        radius: acc,
        fillColor: "#1a73e8",
        fillOpacity: 0.14,
        strokeColor: "#1a73e8",
        strokeOpacity: 0.45,
        strokeWeight: 1.5,
        clickable: false,
      });
    } else {
      userAccuracyCircle.setCenter(center);
      userAccuracyCircle.setRadius(acc);
    }

    if (matchRadiusMeters > 0) {
      if (!matchRadiusCircle) {
        matchRadiusCircle = new Circle({
          map,
          center,
          radius: matchRadiusMeters,
          fillColor: "#146c2e",
          fillOpacity: 0.06,
          strokeColor: "#146c2e",
          strokeOpacity: 0.65,
          strokeWeight: 1.5,
          clickable: false,
        });
      } else {
        matchRadiusCircle.setCenter(center);
        matchRadiusCircle.setRadius(matchRadiusMeters);
      }
    } else if (matchRadiusCircle) {
      safeDetach(matchRadiusCircle);
      matchRadiusCircle = null;
    }

    if (matchLine) {
      safeDetach(matchLine);
      matchLine = null;
    }
    if (targetPatch && targetPatch.lat != null && targetPatch.lon != null) {
      const targetPos = {
        lat: Number(targetPatch.lat),
        lng: Number(targetPatch.lon),
      };
      matchLine = new Polyline({
        map,
        path: [center, targetPos],
        geodesic: true,
        strokeColor:
          targetPatch.distanceM <= matchRadiusMeters ? "#146c2e" : "#0b57d0",
        strokeOpacity: 0.85,
        strokeWeight: 3,
      });
    }

    if (shouldPan) {
      if (
        targetPatch &&
        targetPatch.lat != null &&
        targetPatch.lon != null &&
        targetPatch.distanceM <= Math.max(matchRadiusMeters * 4, 200)
      ) {
        const b = new LatLngBounds();
        b.extend(center);
        b.extend({
          lat: Number(targetPatch.lat),
          lng: Number(targetPatch.lon),
        });
        map.fitBounds(b, 64);
      } else {
        map.panTo(center);
        if ((map.getZoom() || 15) < 17) map.setZoom(18);
      }
    }
  }

  function focusPatch(patchSummary) {
    if (destroyed || !patchSummary || patchSummary.lat == null || patchSummary.lon == null)
      return;
    const pos = {
      lat: Number(patchSummary.lat),
      lng: Number(patchSummary.lon),
    };
    map.panTo(pos);
    if ((map.getZoom() || 15) < 17) map.setZoom(18);
    selectPatchById(patchSummary.patch, true);
  }

  function setSelectedPatch(patchId) {
    if (destroyed) return;
    selectPatchById(patchId, false);
  }

  function setManualPin(pos) {
    if (destroyed) return;
    if (manualPinMarker) {
      safeDetach(manualPinMarker);
      manualPinMarker = null;
    }
    if (!pos || pos.lat == null || pos.lng == null) return;
    const pin = new PinElement({
      background: "#6750a4",
      borderColor: "#381e72",
      glyphColor: "#ffffff",
      glyphText: "+",
      scale: 1.1,
    });
    manualPinMarker = new AdvancedMarkerElement({
      map,
      position: { lat: Number(pos.lat), lng: Number(pos.lng) },
      title: "Pinned import location",
      content: pin,
      zIndex: 180,
    });
  }

  function setMapType(typeId) {
    if (destroyed) return;
    map.setMapTypeId(typeId);
  }

  function destroy() {
    destroyed = true;
    selectedPatchId = null;
    clearPatchMarkers();
    safeDetach(patchAccuracyCircle);
    safeDetach(userMarker);
    userDotEl = null;
    safeDetach(manualPinMarker);
    safeDetach(userAccuracyCircle);
    safeDetach(matchRadiusCircle);
    safeDetach(matchLine);
  }

  return {
    map,
    renderPatches,
    updateUserPosition,
    setManualPin,
    focusPatch,
    setSelectedPatch,
    setMapType,
    destroy,
  };
}

export async function createPhysicalMapAligner(options) {
  const {
    container,
    apiKey,
    mapId,
    initialCenter,
    initialZoom,
    mapTypeId,
    onMapClick,
    onAuthError,
  } = options;

  registerAuthFailureHandler(onAuthError);
  const { mapsLib, markerLib, coreLib } = await loadMapsLibraries(apiKey);
  const { Map: GoogleMap, Polygon } = mapsLib;
  const { AdvancedMarkerElement, PinElement } = markerLib;
  const { LatLngBounds } = coreLib;

  if (!container.style.height) {
    container.style.height = "340px";
  }

  const map = new GoogleMap(container, {
    center: initialCenter || { lat: 12.9716, lng: 77.5946 },
    zoom: initialZoom || 14,
    mapId: mapId || "DEMO_MAP_ID",
    mapTypeId: mapTypeId || "hybrid",
    gestureHandling: "greedy",
    mapTypeControl: false,
    streetViewControl: false,
    fullscreenControl: false,
    zoomControl: window.innerWidth >= 720,
    rotateControl: false,
    internalUsageAttributionIds: ["cloud_express_gmp"],
  });

  let gcpMarkers = [];
  let spotMarkers = [];
  let footprintPoly = null;
  let destroyed = false;

  function safeDetach(overlay) {
    if (!overlay) return;
    try {
      if ("map" in overlay && typeof overlay.setMap !== "function") {
        overlay.map = null;
      } else if (typeof overlay.setMap === "function") {
        overlay.setMap(null);
      }
    } catch (_) {}
  }

  map.addListener("click", (event) => {
    if (destroyed || !event || !event.latLng || typeof onMapClick !== "function") return;
    const lat = event.latLng.lat();
    const lng = event.latLng.lng();
    if (Number.isFinite(lat) && Number.isFinite(lng)) {
      onMapClick({ lat, lng });
    }
  });

  function setControlPoints(points) {
    if (destroyed) return;
    for (const m of gcpMarkers) safeDetach(m);
    gcpMarkers = [];
    for (let i = 0; i < points.length; i++) {
      const pt = points[i];
      if (!pt || pt.lat == null || pt.lng == null) continue;
      const label = String.fromCharCode(65 + (i % 26));
      const pin = new PinElement({
        background: "#b3261e",
        borderColor: "#ffffff",
        glyphColor: "#ffffff",
        glyphText: label,
        scale: 1.05,
      });
      const marker = new AdvancedMarkerElement({
        map,
        position: { lat: Number(pt.lat), lng: Number(pt.lng) },
        title: "Reference point " + label,
        content: pin,
        gmpClickable: false,
        zIndex: 120,
      });
      gcpMarkers.push(marker);
    }
  }

  function setFootprint(corners) {
    if (destroyed) return;
    if (footprintPoly) {
      safeDetach(footprintPoly);
      footprintPoly = null;
    }
    if (!Array.isArray(corners) || corners.length < 3) return;
    footprintPoly = new Polygon({
      map,
      paths: corners.map((c) => ({ lat: Number(c.lat), lng: Number(c.lng) })),
      strokeColor: "#0b57d0",
      strokeOpacity: 0.9,
      strokeWeight: 2,
      fillColor: "#0b57d0",
      fillOpacity: 0.12,
      clickable: false,
    });
  }

  function setPreviewSpots(spots) {
    if (destroyed) return;
    for (const m of spotMarkers) safeDetach(m);
    spotMarkers = [];
    for (let i = 0; i < spots.length; i++) {
      const s = spots[i];
      if (!s || s.lat == null || s.lng == null) continue;
      const pin = new PinElement({
        background: "#146c2e",
        borderColor: "#ffffff",
        glyphColor: "#ffffff",
        glyphText: String(i + 1),
        scale: 0.95,
      });
      const marker = new AdvancedMarkerElement({
        map,
        position: { lat: Number(s.lat), lng: Number(s.lng) },
        title: "Lantana #" + (i + 1),
        content: pin,
        gmpClickable: false,
        zIndex: 150,
      });
      spotMarkers.push(marker);
    }
  }

  function fitAll(points) {
    if (destroyed || !Array.isArray(points) || !points.length) return;
    if (points.length === 1) {
      map.panTo({ lat: Number(points[0].lat), lng: Number(points[0].lng) });
      if ((map.getZoom() || 14) < 16) map.setZoom(16);
      return;
    }
    const b = new LatLngBounds();
    for (const p of points) {
      if (p && p.lat != null && p.lng != null) {
        b.extend({ lat: Number(p.lat), lng: Number(p.lng) });
      }
    }
    map.fitBounds(b, 48);
  }

  function panTo(center, zoom) {
    if (destroyed || !center || center.lat == null || center.lng == null) return;
    map.panTo({ lat: Number(center.lat), lng: Number(center.lng) });
    if (zoom != null) map.setZoom(zoom);
  }

  function setMapType(typeId) {
    if (destroyed) return;
    map.setMapTypeId(typeId);
  }

  function destroy() {
    destroyed = true;
    for (const m of gcpMarkers) safeDetach(m);
    for (const m of spotMarkers) safeDetach(m);
    gcpMarkers = [];
    spotMarkers = [];
    safeDetach(footprintPoly);
    footprintPoly = null;
  }

  return {
    map,
    setControlPoints,
    setFootprint,
    setPreviewSpots,
    fitAll,
    panTo,
    setMapType,
    destroy,
  };
}
