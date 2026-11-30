import { useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Camera as CameraIcon, LocateFixed, Minus, Plus, X } from 'lucide-react-native';
import type { WazeAlert } from '../../api/waze/types';
import { env } from '../../config/env';
import type { FixedSpeedCamera } from '../../data/fixedSpeedCameras';
import { selectClosestOnPathAlert } from '../../engine/selectClosestOnPathAlert';
import { compassDirection } from '../../geo/bearing';
import { clusterMarkers, markerSeparationMeters } from '../../geo/declutterMarkers';
import { haversineDistance } from '../../geo/distance';
import { MAX_ZOOM, MIN_ZOOM } from '../../geo/mercatorZoom';
import { awarenessCircleCoordinates, awarenessZoomLevel } from '../../geo/mapScale';
import { nearestAlertToDriver } from '../../geo/nearestAlert';
import { announcementLocation, resolveAreaName } from '../../speech/formatAnnouncement';
import { visibleManualReportAlerts } from '../../store/manualReportAlert';
import { visibleNearbyReportAlerts } from '../../store/nearbyReportAlert';
import { MAP_STYLE_JSON, MAP_STYLE_URL } from '../../config/mapStyle';
import { visibleTypesFromFilters, wazeTypeToAlertFilter } from '../../store/settingsDefaults';
import { useNavigationStore } from '../../store/useNavigationStore';
import { useRouteOptionsStore } from '../../store/useRouteOptionsStore';
import { useSettingsStore } from '../../store/useSettingsStore';
import { maxAlertDistanceMeters } from '../../engine/alertDistance';
import { useTripStore, type NearbyReport } from '../../store/useTripStore';
import { alertTypeMeta } from '../../theme/alertTypeMeta';
import {
  baseExaggerationAtZoom,
  exaggerationScaleForRelief,
  reliefSamplePoints,
  scaledExaggerationExpression,
  TERRAIN_EXAGGERATION_CURVE,
  TERRAIN_RELIEF_RESAMPLE_DISTANCE_M,
  trimmedReliefM,
  trueReliefFromMeasured,
} from '../../geo/terrainRelief';
import { alpha, colors, map3d, radii, shadows, sizes, spacing, typography } from '../../theme/tokens';
import { alertVisual } from '../cruise/alertVisual';
import { REPORT_DIAL_SIZE } from './ReportBar';
import type {
  AtmosphereLayerStyle,
  FillExtrusionLayerStyle,
  HillshadeLayerStyle,
  TerrainLayerStyle,
} from '@rnmapbox/maps';
import { ClosestReportPanel } from './ClosestReportPanel';
import { formatCompactDistance } from './formatCompactDistance';
import { PoliceLightBar } from './PoliceLightBar';
import { ROUTE_OPTION_COLORS } from './routeOptionPresentation';
import { Speedometer } from './Speedometer';
import { scheduledWindowLabel } from '../cruise/scheduledWindowLabel';
import { formatRelativeTime } from '../formatRelativeTime';

/**
 * @rnmapbox/maps throws at *import time* if its native module isn't
 * linked (Expo Go, web, or any build that predates this dependency and
 * hasn't been rebuilt since). A static top-level `import` would take
 * down the whole JS bundle before this component ever got a chance to
 * render a fallback. Loading it lazily behind a try/catch keeps that
 * throw local to this module and catchable, so everything else in the
 * app - including the rest of this radar-style Drive screen - keeps
 * working. Works the same way on both Android and iOS - the native
 * module is either linked (real dev client/EAS build) or it isn't
 * (Expo Go), regardless of platform.
 */
type MapboxModule = typeof import('@rnmapbox/maps');
let Mapbox: MapboxModule | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  Mapbox = require('@rnmapbox/maps') as MapboxModule;
  if (env.mapboxAccessToken) {
    Mapbox.setAccessToken(env.mapboxAccessToken);
  }
} catch {
  Mapbox = null;
}

/**
 * Default until the first GPS fix or map layout is known. Once both are
 * available the camera uses awarenessZoomLevel(), derived from the active
 * "Warn me from" radius instead.
 */
const DEFAULT_ZOOM = 13;
/** The warning circle's diameter occupies this fraction of the shorter map
 * edge. Keeping a margin means the circle is fully readable even above the
 * map's status overlays. */
const AWARENESS_CIRCLE_VIEWPORT_COVERAGE = 0.78;
/** Fixed zoom for a focused alert; the awareness view resumes when focus ends. */
const FOCUSED_ALERT_ZOOM = 16;
const AWARENESS_CIRCLE_SEGMENTS = 48;
/** Fixed heading-up follow zoom while navigating - tighter than the
 * awareness/nearest views, matching a normal turn-by-turn app's driving
 * view rather than this app's usual wide situational-awareness framing. */
const NAVIGATING_ZOOM = 17;
const DRIVER_PUCK_IMAGE = 'shotgun-driver-arrow';
// Raster of driverArrowGlyph's SVG (teal arrow, white edge, teal halo) at 1x/2x/3x.
const DRIVER_PUCK_SOURCE = require('../../../assets/driver-arrow.png');
/**
 * §7 Navigate personality: the turn-by-turn camera sits lower and more
 * forward-tilted than Cruising's 50 degrees, and keeps the driver anchored
 * in the lower third of the frame (the same fraction cruising uses - one
 * consistent forward anchor across modes). Zoom and heading-up follow were
 * already correct; this pass adds the pitch and the framing.
 */
const NAVIGATING_PITCH = 62;
const CRUISING_PITCH = 50;

/**
 * 3D design guide §2: in Cruising's driver-following view the vehicle mark
 * anchors in the lower third of the screen so the road ahead owns the
 * frame. Top camera padding of this fraction of the map height pushes the
 * camera's anchor point down without changing the pitch.
 */
const CRUISING_LOOK_AHEAD_PADDING_FRACTION = 0.32;
/**
 * Building extrusions start fading in at this zoom - below it the style's
 * flat building fill is enough and extrusions would only clutter the
 * wider view the driver needs.
 */
const BUILDING_EXTRUSION_MIN_ZOOM = 13;

/**
 * 3D guide §3 paint values - module constants rather than inline literals
 * so each layer's `style` prop keeps a stable reference across renders
 * (same reason cameraPadding is memoized: @rnmapbox forwards changed
 * props straight to the native style engine).
 */
/** The 3D guide §3 exaggeration curve lives in geo/terrainRelief.ts
 * (TERRAIN_EXAGGERATION_CURVE) so the relief normalisation uses the same
 * numbers the style applies - stronger relief zoomed out on
 * open/regional roads, easing off in the city where buildings take over. */
const HILLSHADE_3D_STYLE: HillshadeLayerStyle = {
  hillshadeExaggeration: 0.25,
  hillshadeShadowColor: map3d.hillshadeShadow,
  hillshadeHighlightColor: map3d.hillshadeHighlight,
};
const BUILDINGS_3D_STYLE: FillExtrusionLayerStyle = {
  fillExtrusionColor: map3d.building,
  fillExtrusionHeight: ['interpolate', ['linear'], ['zoom'], BUILDING_EXTRUSION_MIN_ZOOM, 0, BUILDING_EXTRUSION_MIN_ZOOM + 0.5, ['get', 'height']],
  fillExtrusionBase: ['get', 'min_height'],
  fillExtrusionOpacity: 0.55,
  fillExtrusionVerticalGradient: true,
  fillExtrusionAmbientOcclusionIntensity: 0.35,
  // Sit on the DEM terrain instead of the flat plane so extrusions on
  // slopes don't float or bury.
  fillExtrusionHeightAlignment: 'terrain',
  fillExtrusionBaseAlignment: 'terrain',
};
const ATMOSPHERE_3D_STYLE: AtmosphereLayerStyle = {
  range: [1.5, 20],
  color: map3d.atmosphereHorizon,
  highColor: map3d.atmosphereHigh,
  spaceColor: map3d.atmosphereSpace,
  horizonBlend: 0.12,
  starIntensity: 0,
};

/**
 * How long the camera lingers on a genuinely-new alert's exact location
 * before returning to the close driver-following view - a brief
 * interruption, not a tour. "Genuinely new" means an alert_id not already
 * in seenAlertIds below; already-seen alerts never retrigger this, however
 * many times they're re-fetched.
 */
const NEW_ALERT_LOCATE_HOLD_MS = 3000;
/** Minimum time between one auto-locate interruption and the next, so a
 * dense stretch of road introducing several new alerts within a few polls
 * doesn't turn back into a touring loop - at most one interruption per
 * cooldown window; any other new alerts in the meantime are marked seen
 * (never revisited) but shown with no camera treatment. */
const NEW_ALERT_LOCATE_COOLDOWN_MS = 20000;

/**
 * Focus-change transition (Step 13 #4): jumping the camera straight to a
 * newly-focused alert (or back to following the driver) loses the
 * driver's sense of where that point actually is relative to them. Zoom
 * out toward a pivot between the driver and the target first, then zoom
 * into the actual target, instead of a single direct pan+zoom.
 */
const TRANSITION_ZOOM_OUT_DURATION_MS = 400;
const TRANSITION_ZOOM_IN_DURATION_MS = 500;
const FOCUS_BOUNDS_PADDING = [72, 56, 148, 56];

function ageMinutesOf(alert: WazeAlert, nowMs: number): number {
  return (nowMs - Date.parse(alert.publish_datetime_utc)) / 60_000;
}

interface RadarMapProps {
  /** Map-first mode keeps markers and focused-alert labels but removes the
   * large closest-report panel, leaving the map as the primary surface. */
  minimal?: boolean;
  /** Set by the Drive screen's alert feed (Step 12 #25) when the driver
   * taps a row - the camera centers on this alert instead of following the
   * driver for a few seconds, then the caller clears it. The only
   * deliberate zoom-to-an-alert trigger; takes priority over the
   * automatic new-alert spotlight below if both are somehow active. */
  focusedAlert?: WazeAlert | null;
  /** Drives the closest-alert focus panel's live "REPORTED {n} MIN AGO" and
   * closing-time text (Step 12 #25's `Voice Traffic Alerts - Current UI.dc.html`
   * turn 6) - passed down from DriveScreen.tsx's own 1s ticker rather than
   * this component running a second one, since only one subscriber actually
   * needs sub-render-cycle freshness. Falls back to a one-shot Date.now() if
   * omitted, which just means that display won't tick on its own. */
  now?: number;
  /** Notified whenever the auto-locate new-alert spotlight (below) starts
   * or ends - DriveScreen.tsx uses this to suppress its own `closest`
   * ledger exclusion for exactly as long as this component suppresses its
   * own focus panel, since the spotlight is internal state here that
   * DriveScreen has no other way to know about. */
  onSpotlightChange?: (active: boolean) => void;
  /** DriveScreen's own measured height for NavigationStatusBar (0 when it
   * isn't rendering, i.e. status is 'idle') - used to keep alertDetailCard
   * clear of it instead of a fixed offset tuned only for the pre-nav
   * control row. */
  navStatusBarHeight?: number;
  /** Height of DriveScreen's collapsed bottom sheet - the tapped-alert
   * detail card sits just above it. Defaults to the pre-Stage-8 layout. */
  sheetPeekHeight?: number;
  /** Absolute y of the bottom edge of DriveScreen's measured top overlay
   * chrome (safe-area inset + panel content, including the ManeuverBanner
   * while navigating). Everything this component anchors to the top edge
   * starts below it - the previous fixed 78px offset is what let the nav
   * banner overlap the mode-switch cards. */
  topOverlayBottom?: number;
}

type MapPresentation = 'nearest' | 'range' | 'free';

/** Pre-measurement fallback for topOverlayBottom - the approximate height
 * of DriveScreen's top chrome (inset + logo row + mode switch + filter
 * toggle). Only used until the first onLayout lands. */
const TOP_OVERLAY_FALLBACK = 170;

export function RadarMap({
  focusedAlert = null,
  now = Date.now(),
  onSpotlightChange,
  minimal = false,
  navStatusBarHeight = 0,
  sheetPeekHeight = 100,
  topOverlayBottom = TOP_OVERLAY_FALLBACK,
}: RadarMapProps) {
  // Start in overview mode: show the driver's travel arrow and the closest
  // visible report. A single tap switches to the exact Warn me from radius;
  // a pan or pinch leaves the camera entirely in the driver's control.
  const insets = useSafeAreaInsets();
  const [mapPresentation, setMapPresentation] = useState<MapPresentation>('nearest');
  const [zoomAdjustment, setZoomAdjustment] = useState(0);
  const [selectedAlert, setSelectedAlert] = useState<WazeAlert | null>(null);
  const [settledFocusKey, setSettledFocusKey] = useState<string | null>(null);
  const driverPosition = useTripStore((state) => state.driverPosition);
  const driverHeadingDeg = useTripStore((state) => state.driverHeadingDeg);
  const driverSpeedKmh = useTripStore((state) => state.driverSpeedKmh);
  const visibleAlerts = useTripStore((state) => state.visibleAlerts);
  const fixedCameras = useTripStore((state) => state.fixedCameras);
  const manualReports = useTripStore((state) => state.manualReports);
  const nearbyReports = useTripStore((state) => state.nearbyReports);
  const confirmNearbyReport = useTripStore((state) => state.confirmNearbyReport);
  const latestAnnouncement = useTripStore((state) => state.recentAnnouncements[0] ?? null);
  const alertTypeFilters = useSettingsStore((state) => state.alertTypeFilters);
  const announceDistanceMeters = useSettingsStore((state) => maxAlertDistanceMeters(state.alertDistance));
  const showRangeOnMap = useSettingsStore((state) => state.showRangeOnMap);
  const toggleRangeOnMap = useSettingsStore((state) => state.toggleRangeOnMap);
  const navigationStatus = useNavigationStore((state) => state.status);
  const activeRoute = useNavigationStore((state) => state.activeRoute);
  const isNavigating = navigationStatus === 'navigating' || navigationStatus === 'rerouting';
  /** Stage B's route-option previews - drawn as up-to-three candidate
   * lines (selected card emphasised) while the RouteOptionsPanel is up,
   * before any of them becomes Stage C's single activeRoute above. */
  const routeOptionsStatus = useRouteOptionsStore((state) => state.status);
  const routeOptions = useRouteOptionsStore((state) => state.options);
  const selectedRouteOptionId = useRouteOptionsStore((state) => state.selectedId);

  /**
   * The Settings screen's SHOW RANGE ON MAP switch drives the 'range'
   * presentation now (it replaced DriveScreen's old RANGE button). Flipping
   * it on jumps to the north-up awareness-circle view; flipping it off
   * returns to driver-follow only if the camera is still in that view -
   * a 'free' pan the driver made while the ring was up is left alone
   * rather than yanked back to follow mode.
   */
  useEffect(() => {
    if (showRangeOnMap) {
      setZoomAdjustment(0);
      setMapPresentation('range');
    } else {
      setMapPresentation((current) => (current === 'range' ? 'nearest' : current));
    }
  }, [showRangeOnMap]);

  /** What the map shows: every category whose Drive-screen filter pill is
   * on. Speech is gated separately (speakableTypesFromFilters in
   * tripRuntime.ts feeds engine/selectAlerts.ts) - a voice-muted category
   * keeps its markers, and a hidden one is neither shown nor spoken. */
  const enabledTypes = useMemo(
    () => visibleTypesFromFilters(alertTypeFilters),
    [alertTypeFilters]
  );
  const mapVisibleAlerts = useMemo(() => {
    const waze = visibleAlerts.filter((alert) => enabledTypes.has(alert.type));
    // Each report's own category gates it now, not a blanket POLICE check -
    // a report can be ACCIDENT/HAZARD since the category picker (Report
    // button) shipped, so gating all of them on the POLICE toggle would hide
    // a driver's own accident/hazard reports when POLICE is off, and never
    // hide them when ACCIDENT/HAZARD themselves are off.
    // `now`, not Date.now() - DriveScreen.tsx's rawAlerts rebuilds every
    // second from its own ticking `now` state and passes it down as a prop
    // for exactly this reason; calling Date.now() here instead would only
    // re-evaluate the live-report age/distance window when this memo's
    // other deps change, not every second, so a report the ledger has
    // already aged out could linger on the map (and in `closest`/the
    // auto-locate spotlight below) until something unrelated re-renders it.
    const ownReports = visibleManualReportAlerts(manualReports, driverPosition, now, announceDistanceMeters).filter(
      (alert) => enabledTypes.has(alert.type)
    );
    const nearby = visibleNearbyReportAlerts(nearbyReports, driverPosition, now, announceDistanceMeters).filter(
      (alert) => enabledTypes.has(alert.type)
    );
    return [...waze, ...ownReports, ...nearby];
  }, [visibleAlerts, manualReports, nearbyReports, enabledTypes, driverPosition, announceDistanceMeters, now]);

  /** A SHOW ON MAP target can have just fallen outside the current poll or
   * category-filtered marker set. Keep one explicit target marker alive so
   * the camera never flies to an anonymous point. */
  const mapRenderableAlerts = useMemo(() => {
    if (!focusedAlert || mapVisibleAlerts.some((alert) => alert.alert_id === focusedAlert.alert_id)) {
      return mapVisibleAlerts;
    }
    return [...mapVisibleAlerts, focusedAlert];
  }, [mapVisibleAlerts, focusedAlert]);

  // Presentation changes dismiss transient report detail UI. A newly supplied
  // SHOW ON MAP target, however, is selected and opens its own detail card.
  useEffect(() => {
    setSelectedAlert(null);
    setSettledFocusKey(null);
  }, [mapPresentation]);
  useEffect(() => {
    setSelectedAlert(focusedAlert);
  }, [focusedAlert?.alert_id]);

  // The map is intentionally broader than TTS: it shows the nearest visible
  // Police / Accident / Hazard (or other enabled alert) even if it is not on
  // the driver's route. Speech remains gated by range and travel direction in
  // selectAnnounceableAlerts().
  const nearestMapAlert = useMemo(
    () => nearestAlertToDriver(mapVisibleAlerts, driverPosition),
    [mapVisibleAlerts, driverPosition]
  );

  /**
   * Fixed speed cameras (SAPOL data via the central database, or the
   * bundled fallback - tripRuntime.ts's getActiveFixedCameras) as their own
   * map layer, distinct from mapVisibleAlerts above: a camera is permanent
   * infrastructure, not a live Waze/report alert, so it has no `type` to
   * run through enabledTypes - gated on the fixed_camera filter pill
   * instead, matching checkSpeedCameraWarning's own gating in
   * tripRuntime.ts (a driver who's hidden fixed cameras has said "don't
   * show me cameras"). Bounded to announceDistanceMeters of the driver,
   * the same "nearby and current" radius the manual/nearby report layers
   * above already use, rather than every camera in the whole (statewide)
   * dataset at once.
   */
  const mapVisibleCameras = useMemo(() => {
    if (!driverPosition || !alertTypeFilters.fixed_camera) return [];
    return fixedCameras.filter(
      (camera) => haversineDistance(driverPosition, camera.position) <= announceDistanceMeters
    );
  }, [fixedCameras, driverPosition, alertTypeFilters.fixed_camera, announceDistanceMeters]);

  const nearbyReportsById = useMemo(() => new Map(nearbyReports.map((report) => [report.id, report])), [nearbyReports]);

  /**
   * Auto-locate for genuinely new alerts (two-zone layout rework): briefly
   * spotlights an alert the driver hasn't seen this session, then returns
   * to the close view - never a repeating tour. `seenAlertIds` is
   * deliberately never cleared (not reset per-trip) - tied to this
   * component's own mount lifetime, which per App.tsx's permanent-mount
   * pattern is effectively the whole app session.
   */
  const seenAlertIdsRef = useRef<Set<string>>(new Set());
  const lastLocateAtRef = useRef(0);
  const [newAlertSpotlight, setNewAlertSpotlight] = useState<WazeAlert | null>(null);
  const newAlertClearTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const newlyArrived = mapVisibleAlerts.filter((alert) => !seenAlertIdsRef.current.has(alert.alert_id));
    if (newlyArrived.length === 0) return;

    for (const alert of newlyArrived) {
      seenAlertIdsRef.current.add(alert.alert_id);
    }

    // Navigate owns the camera - a new alert arriving mid-drive must not
    // steal it for the cruising spotlight tour (it's still marked seen so
    // it won't fire late after navigation ends either).
    if (isNavigating) return;

    const alreadySpotlighting = newAlertClearTimeoutRef.current !== null;
    const cooledDown = Date.now() - lastLocateAtRef.current >= NEW_ALERT_LOCATE_COOLDOWN_MS;
    if (alreadySpotlighting || !cooledDown || !driverPosition) return;

    const nearest = newlyArrived.reduce((closest, alert) => {
      const alertPos = { latitude: alert.latitude, longitude: alert.longitude };
      const closestPos = { latitude: closest.latitude, longitude: closest.longitude };
      return haversineDistance(driverPosition, alertPos) < haversineDistance(driverPosition, closestPos)
        ? alert
        : closest;
    });

    lastLocateAtRef.current = Date.now();
    setNewAlertSpotlight(nearest);
    newAlertClearTimeoutRef.current = setTimeout(() => {
      setNewAlertSpotlight(null);
      newAlertClearTimeoutRef.current = null;
    }, NEW_ALERT_LOCATE_HOLD_MS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapVisibleAlerts, isNavigating]);
  useEffect(
    () => () => {
      if (newAlertClearTimeoutRef.current !== null) clearTimeout(newAlertClearTimeoutRef.current);
    },
    []
  );
  // Only newAlertSpotlight, not the full displayFocus below - focusedAlert
  // is DriveScreen's own state already, so it has no need to be told about
  // itself; it's newAlertSpotlight (private to this component) that it
  // otherwise has no way to know about.
  useEffect(() => {
    onSpotlightChange?.(newAlertSpotlight !== null);
  }, [newAlertSpotlight, onSpotlightChange]);

  // Cruising's focus machinery (tap-to-focus and the new-alert spotlight)
  // is suspended while navigating: cameraFocus outranks the nav-follow
  // center below, so a focus already settled at GO - or any alert
  // arriving mid-drive - would otherwise keep the camera on the alert
  // instead of the driver, leaving Navigate looking exactly like
  // Cruising. The focus isn't cleared, just ignored for the duration.
  const displayFocus = isNavigating ? null : (focusedAlert ?? newAlertSpotlight);

  /**
   * Closest-alert focus panel (`Voice Traffic Alerts - Current UI.dc.html`
   * turn 6) - the same `closest` value DriveScreen.tsx's "ALSO AHEAD"
   * ledger uses to exclude this alert from its own list, computed
   * independently there from the same unified alert set so both agree
   * without one passing the other props. null (falls back to the plain
   * compass heading chip below) whenever there's no driver position yet,
   * or nothing within the announce distance window - and deliberately
   * suppressed while displayFocus (tap-to-focus or the new-alert
   * spotlight) is active, so this never fights that feature's own
   * heading-chip override for the same screen real estate.
   */
  const closest = useMemo(() => {
    // Suppressed while navigating too - the closest-report panel is
    // cruising chrome, and the maneuver banner/status bar own that slot.
    if (!driverPosition || displayFocus || isNavigating) return null;
    return selectClosestOnPathAlert(mapVisibleAlerts, driverPosition, driverHeadingDeg, announceDistanceMeters);
  }, [driverPosition, displayFocus, isNavigating, mapVisibleAlerts, driverHeadingDeg, announceDistanceMeters]);

  /** The Mapbox viewport must be measured at runtime: a zoom that makes a
   * five-kilometre circle fit a compact phone map would be wrong on a tablet
   * or after an orientation change. */
  const [mapViewport, setMapViewport] = useState({ width: 0, height: 0 });
  const handleMapLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setMapViewport((current) => (current.width === width && current.height === height ? current : { width, height }));
  };

  const awarenessCircle = useMemo(() => {
    if (!driverPosition) return null;
    const coordinates = awarenessCircleCoordinates(driverPosition, announceDistanceMeters, AWARENESS_CIRCLE_SEGMENTS);
    if (coordinates.length === 0) return null;
    return {
      type: 'Feature' as const,
      properties: {},
      geometry: { type: 'Polygon' as const, coordinates: [coordinates] },
    };
  }, [driverPosition?.latitude, driverPosition?.longitude, announceDistanceMeters]);

  /** The active navigation route as a GeoJSON LineString - converted from
   * useNavigationStore's GeoPoint[] polyline (already [lat,lon]) back to
   * Mapbox's own [lon,lat] coordinate order once here. */
  const routeLine = useMemo(() => {
    if (!activeRoute || activeRoute.polyline.length < 2) return null;
    return {
      type: 'Feature' as const,
      properties: {},
      geometry: {
        type: 'LineString' as const,
        coordinates: activeRoute.polyline.map((point) => [point.longitude, point.latitude]),
      },
    };
  }, [activeRoute]);

  /** Each route option's candidate line, in the same GeoJSON conversion as
   * routeLine above. All three draw at once so the geometry differences
   * (side-streets vs highway, safest vs fastest) are visible before the
   * driver commits to one. */
  const routeOptionLines = useMemo(
    () =>
      routeOptions
        .filter((option) => option.route.polyline.length >= 2)
        .map((option) => ({
          id: option.id,
          feature: {
            type: 'Feature' as const,
            properties: {},
            geometry: {
              type: 'LineString' as const,
              coordinates: option.route.polyline.map((point) => [point.longitude, point.latitude]),
            },
          },
        })),
    [routeOptions]
  );

  /** Navigation starting (GO on the options panel, or a future direct
   * startNavigation call) re-engages driver-follow: route planning leaves
   * mapPresentation 'free' so GPS ticks couldn't recentre mid-preview, and
   * a nav view that doesn't follow is useless. On nav end nothing special
   * is needed - 'nearest' is the cruising default anyway. */
  const wasNavigatingRef = useRef(false);
  useEffect(() => {
    if (isNavigating && !wasNavigatingRef.current) {
      setMapPresentation('nearest');
    }
    wasNavigatingRef.current = isNavigating;
  }, [isNavigating]);

  // Device-log diagnostics for the nav-mode camera question: this line
  // should show presentation=nearest + nav=navigating + no focus right
  // after GO. If it shows presentation=free or a focus target, the map is
  // deliberately not following the driver and the reason is readable here.
  useEffect(() => {
    console.log(
      `[map] presentation=${mapPresentation} nav=${navigationStatus} ` +
        `focus=${displayFocus?.alert_id ?? 'none'}`
    );
  }, [mapPresentation, navigationStatus, displayFocus?.alert_id]);

  /**
   * Terrain-drape legibility fix (geo/terrainRelief.ts): all non-elevated
   * line layers render draped onto the DEM mesh while terrain is on, so a
   * few metres of DEM ripple turn flat-city streets visibly wavy. Sample
   * the terrain's own elevations on a ring around the driver and scale
   * exaggeration down when the measured relief is flat - hills keep the
   * full guide curve. Resampled only after the driver has genuinely
   * moved; relief is a slow signal.
   */
  const mapViewRef = useRef<ComponentRef<MapboxModule['MapView']> | null>(null);
  const [terrainScale, setTerrainScale] = useState(1);
  /** Set once the native map has finished loading. Terrain sampling waits
   * for it: before that, @rnmapbox queues queryTerrainElevation calls in
   * its own pre-ref loop, which has no catch - a "no elevation data"
   * rejection there escaped as an uncaught promise (red toast) no matter
   * what this component chained onto the call. */
  const [mapLoaded, setMapLoaded] = useState(false);
  /** The scale currently applied to the terrain style - needed to undo
   * the exaggeration baked into queryTerrainElevation's readings. */
  const appliedTerrainScaleRef = useRef(1);
  const lastReliefSampleRef = useRef<{ latitude: number; longitude: number } | null>(null);
  useEffect(() => {
    const view = mapViewRef.current;
    if (!driverPosition || !view || !mapLoaded) return;
    const last = lastReliefSampleRef.current;
    if (
      last &&
      haversineDistance(driverPosition, last) < TERRAIN_RELIEF_RESAMPLE_DISTANCE_M
    ) {
      return;
    }
    let cancelled = false;
    const points = reliefSamplePoints(driverPosition);
    void Promise.all([
      ...points.map((point) =>
        view.queryTerrainElevation([point.longitude, point.latitude]).catch(() => null)
      ),
      view.getZoom().catch(() => NaN),
    ]).then((results) => {
      if (cancelled) return;
      const zoom = results[results.length - 1];
      const valid = (results.slice(0, -1) as Array<number | null>).filter(
        (value): value is number => typeof value === 'number' && Number.isFinite(value)
      );
      // DEM tiles not loaded yet - leave lastReliefSampleRef unset so the
      // next fix retries instead of waiting for a 600m move.
      if (valid.length < 5) return;
      lastReliefSampleRef.current = driverPosition;
      const reliefM = trueReliefFromMeasured(
        trimmedReliefM(valid),
        baseExaggerationAtZoom(
          typeof zoom === 'number' && Number.isFinite(zoom)
            ? zoom
            : TERRAIN_EXAGGERATION_CURVE.cityZoom
        ) * appliedTerrainScaleRef.current
      );
      const scale = exaggerationScaleForRelief(reliefM);
      appliedTerrainScaleRef.current = scale;
      console.log(`[map] terrain relief ${reliefM.toFixed(0)}m -> exaggeration scale ${scale.toFixed(2)}`);
      setTerrainScale(scale);
    });
    return () => {
      cancelled = true;
    };
    // Keyed on position primitives; driverPosition is a new object each fix.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [driverPosition?.latitude, driverPosition?.longitude, mapLoaded]);

  /** Terrain style with the measured local-relief scale folded in - a new
   * object only when the scale actually changes (same prop-reference
   * discipline as cameraPadding). */
  const terrain3dStyle = useMemo<TerrainLayerStyle>(
    () => ({
      exaggeration: scaledExaggerationExpression(
        terrainScale
      ) as unknown as TerrainLayerStyle['exaggeration'],
    }),
    [terrainScale]
  );

  const awarenessZoom = useMemo(() => {
    if (!driverPosition || mapViewport.width <= 0 || mapViewport.height <= 0) return DEFAULT_ZOOM;
    return awarenessZoomLevel({
      latitude: driverPosition.latitude,
      radiusMeters: announceDistanceMeters,
      viewportWidth: mapViewport.width,
      viewportHeight: mapViewport.height,
      coverage: AWARENESS_CIRCLE_VIEWPORT_COVERAGE,
      minZoom: MIN_ZOOM,
      maxZoom: MAX_ZOOM,
    });
  }, [driverPosition?.latitude, announceDistanceMeters, mapViewport.width, mapViewport.height]);

  /** An overview uses the actual distance between driver and closest marker,
   * so both stay visible rather than showing an arbitrary fixed zoom. */
  const nearestAlertZoom = useMemo(() => {
    if (!driverPosition || !nearestMapAlert || mapViewport.width <= 0 || mapViewport.height <= 0) return awarenessZoom;
    const distanceMeters = haversineDistance(driverPosition, nearestMapAlert);
    return awarenessZoomLevel({
      latitude: driverPosition.latitude,
      radiusMeters: Math.max(distanceMeters / 2, 1),
      viewportWidth: mapViewport.width,
      viewportHeight: mapViewport.height,
      coverage: AWARENESS_CIRCLE_VIEWPORT_COVERAGE,
      minZoom: MIN_ZOOM,
      maxZoom: MAX_ZOOM,
    });
  }, [driverPosition, nearestMapAlert, mapViewport.width, mapViewport.height, awarenessZoom]);

  /**
   * The closest-alert focus panel's actually-rendered height (either
   * variant - full on-path panel or the stood-down quiet line), reported up
   * via ClosestReportPanel's onLayout - used below to pad the map Camera so
   * the driver mark sits clear of the panel instead of centred underneath
   * it (6a/6b: "sits at 34% of map height so it clears the focus panel").
   * Measured rather than hardcoded since the two panel states differ in
   * height.
   */
  const [focusPanelHeight, setFocusPanelHeight] = useState(0);
  const showsFocusPanel = !minimal && closest !== null && !displayFocus;
  /** Top y for this map's own floating elements (heading chip, controls
   * column, range badge) - just below DriveScreen's measured top chrome.
   * The ManeuverBanner lives in that chrome while navigating, so nothing
   * extra is needed for it here. */
  const topClearance = topOverlayBottom + spacing.xs;
  /**
   * @rnmapbox/maps's Camera re-issues its native setCamera command whenever
   * this `padding` object's *reference* changes (its own internal
   * useEffect lists `padding` directly in its deps, not a deep-equals) -
   * a fresh `{...}` literal here every render would retrigger that 600ms
   * ease animation on every one of RadarMap's renders, including the
   * once-a-second re-render driven by DriveScreen's `now` ticker, even
   * when the actual padding hasn't changed. Memoized on the primitive
   * inputs (not `closest` itself, which is a new object every render
   * since it's downstream of that same `now` tick) so the reference only
   * changes when the padding should actually change.
   */
  /** Cruising gets the lower-third vehicle anchor from the 3D guide - in
   * 'nearest' (driver-following) and kept in 'free' so the padding doesn't
   * ease away under the driver right after their own pan gesture. Suspended
   * in 'range' (the awareness circle keeps its centred framing) and while an
   * alert is focused. Navigate keeps the SAME lower-third anchor (§7: the
   * forward view belongs to the road ahead) - the web adapter holds this via
   * transform.padding, so without this branch the native puck would recenter
   * the moment navigation started. */
  const cruisingLookAhead =
    mapPresentation !== 'range' && !isNavigating && displayFocus === null;
  const cameraPadding = useMemo(
    () => ({
      paddingTop:
        cruisingLookAhead || isNavigating
          ? Math.round(mapViewport.height * CRUISING_LOOK_AHEAD_PADDING_FRACTION)
          : 0,
      paddingLeft: 0,
      paddingRight: 0,
      paddingBottom: showsFocusPanel ? focusPanelHeight : 0,
    }),
    [cruisingLookAhead, isNavigating, mapViewport.height, showsFocusPanel, focusPanelHeight]
  );

  /** Camera targets are declarative only while Shotgun is presenting one of
   * its two useful automatic views. Once the driver pans or pinches, omit
   * them so a GPS update never snaps the map away from their exploration. */
  const cameraFollowsPresentation = mapPresentation !== 'free';
  const focusKey = displayFocus?.alert_id ?? null;
  /** Do not hand the declarative Camera the focused coordinate until the
   * imperative bounds-fit has completed; otherwise its child effect can jump
   * straight to zoom 16 before RadarMap establishes driver-to-target context. */
  const cameraFocus = displayFocus && settledFocusKey === focusKey ? displayFocus : null;
  /** Navigate hands the camera to Mapbox's native follow mode, driven by the
   * same native location feed as the LocationPuck - one timing source, so
   * the puck and camera can't drift apart the way a JS-driven easeTo per
   * Expo fix did. Any user gesture flips presentation to 'free', which
   * releases follow; recenter re-engages it. */
  const nativeFollow = isNavigating && cameraFollowsPresentation && !cameraFocus;
  const cameraCenterCoordinate = useMemo<[number, number] | undefined>(() => {
    if (!cameraFollowsPresentation) return undefined;
    if (cameraFocus) return [cameraFocus.longitude, cameraFocus.latitude];
    // Navigate: Mapbox's native follow mode owns the camera (PR #5).
    if (nativeFollow) return undefined;
    // Co-pilot Cruise: the puck stays centred (lower third while moving,
    // via cameraPadding's cruisingLookAhead above) regardless of what else
    // is on screen. This used to center 'nearest' mode on the midpoint
    // between the driver and the closest visible alert instead, so the
    // driver mark visibly drifted off-centre - toward whatever direction
    // the nearest hazard happened to be - every time one was in range,
    // which on a real route is most of the time. nearestAlertZoom below
    // still zooms out for a close hazard, so it stays visible on screen;
    // it just no longer moves the centre away from the driver to do it.
    if (driverPosition) return [driverPosition.longitude, driverPosition.latitude];
    return undefined;
  }, [
    cameraFollowsPresentation,
    cameraFocus?.longitude,
    cameraFocus?.latitude,
    nativeFollow,
    driverPosition?.longitude,
    driverPosition?.latitude,
  ]);
  const cameraZoomLevel =
    (cameraFocus
      ? FOCUSED_ALERT_ZOOM
      : isNavigating
        ? NAVIGATING_ZOOM
        : mapPresentation === 'nearest' && nearestMapAlert
          ? nearestAlertZoom
          : awarenessZoom) + zoomAdjustment;
  // Range/notify mode keeps the same locked 50-degree drive perspective; the
  // notification label and awareness zoom still communicate the configured
  // warning distance without switching the map to a flat camera. Navigating
  // always follows the driver's heading (heading-up) regardless of
  // mapPresentation - a turn-by-turn view has to rotate with the driver,
  // not sit north-up the way range mode deliberately does.
  const cameraHeading = !cameraFollowsPresentation || nativeFollow
    ? undefined
    : cameraFocus
      ? 0
      : isNavigating
        ? driverHeadingDeg
        : mapPresentation === 'range'
          ? 0
          : driverHeadingDeg;

  const cameraRef = useRef<ComponentRef<MapboxModule['Camera']> | null>(null);
  /** Tracks the map's actual live zoom (from Mapbox's own onCameraChanged),
   * independent of `cameraZoomLevel` below - that value only reflects the
   * declarative nearest/range presets and goes unused while the camera is
   * in 'free' mode (a user pan/pinch), which previously left the ZOOM
   * IN/OUT buttons with nothing to act on once the driver left those two
   * presets. This ref is what those buttons nudge via cameraRef.zoomTo in
   * free mode instead. */
  const liveZoomRef = useRef(DEFAULT_ZOOM);
  const focusTransitionTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /**
   * On-map marker decluttering (geo/declutterMarkers.ts): alerts and
   * fixed cameras each render as individual MarkerViews, so a cluster at
   * one intersection previously stacked into an unreadable pile. Markers
   * closer than one glyph-width on screen group into a cluster - the
   * most relevant one (pinned = selected/focused, else nearest the
   * driver) draws with a "+N" badge; the rest stay listed and announced.
   */
  const markerClusters = useMemo(() => {
    const pinnedIds = new Set(
      [selectedAlert?.alert_id, focusedAlert?.alert_id]
        .filter((id): id is string => Boolean(id))
        .map((id) => `alert:${id}`)
    );
    const zoom = cameraFollowsPresentation ? cameraZoomLevel : liveZoomRef.current;
    const items: Array<
      { id: string; latitude: number; longitude: number } & (
        | { kind: 'camera'; camera: FixedSpeedCamera }
        | { kind: 'alert'; alert: WazeAlert }
      )
    > = [
      ...mapVisibleCameras.map((camera) => ({
        id: `camera:${camera.id}`,
        kind: 'camera' as const,
        latitude: camera.position.latitude,
        longitude: camera.position.longitude,
        camera,
      })),
      ...mapRenderableAlerts.map((alert) => ({
        id: `alert:${alert.alert_id}`,
        kind: 'alert' as const,
        latitude: alert.latitude,
        longitude: alert.longitude,
        alert,
      })),
    ];
    return clusterMarkers(items, {
      separationMeters: markerSeparationMeters(zoom, driverPosition?.latitude ?? -34.9285),
      driverPosition,
      pinnedIds,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    mapVisibleCameras,
    mapRenderableAlerts,
    driverPosition,
    selectedAlert?.alert_id,
    focusedAlert?.alert_id,
    cameraZoomLevel,
    cameraFollowsPresentation,
  ]);
  useEffect(() => {
    if (focusTransitionTimeoutRef.current !== null) {
      clearTimeout(focusTransitionTimeoutRef.current);
      focusTransitionTimeoutRef.current = null;
    }

    // Route planning owns the camera - a new alert arriving mid-plan must
    // not steal the route-extent fit the planning effect just ran.
    if (routeOptionsStatus !== 'idle') {
      setSettledFocusKey(null);
      return;
    }

    if (!displayFocus) {
      setSettledFocusKey(null);
      return;
    }
    if (!cameraRef.current || !driverPosition) {
      setSettledFocusKey(focusKey);
      return;
    }

    const targetCoordinate: [number, number] = [displayFocus.longitude, displayFocus.latitude];
    const northEast: [number, number] = [
      Math.max(driverPosition.longitude, displayFocus.longitude),
      Math.max(driverPosition.latitude, displayFocus.latitude),
    ];
    const southWest: [number, number] = [
      Math.min(driverPosition.longitude, displayFocus.longitude),
      Math.min(driverPosition.latitude, displayFocus.latitude),
    ];

    cameraRef.current.fitBounds(
      northEast,
      southWest,
      FOCUS_BOUNDS_PADDING,
      TRANSITION_ZOOM_OUT_DURATION_MS
    );

    focusTransitionTimeoutRef.current = setTimeout(() => {
      setSettledFocusKey(focusKey);
      cameraRef.current?.setCamera({
        centerCoordinate: targetCoordinate,
        zoomLevel: FOCUSED_ALERT_ZOOM,
        heading: 0,
        animationDuration: TRANSITION_ZOOM_IN_DURATION_MS,
        animationMode: 'easeTo',
      });
      focusTransitionTimeoutRef.current = null;
    }, TRANSITION_ZOOM_OUT_DURATION_MS);

    return () => {
      if (focusTransitionTimeoutRef.current !== null) {
        clearTimeout(focusTransitionTimeoutRef.current);
        focusTransitionTimeoutRef.current = null;
      }
    };
    // Deliberately keyed on focusKey alone so GPS updates do not restart the
    // two-stage transition while it is in progress.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusKey, routeOptionsStatus]);

  /** Route planning owns the camera while it's active: release the
   * declarative driver-follow (so a GPS tick can't recentre and hide the
   * candidates) and fit the whole route extent once the options land.
   * Clearing the plan hands the camera back to 'nearest' follow. */
  const wasPlanningRef = useRef(false);
  useEffect(() => {
    if (routeOptionsStatus === 'ready' && routeOptionLines.length > 0) {
      setMapPresentation('free');
      const coordinates = routeOptionLines.flatMap((line) => line.feature.geometry.coordinates);
      const longitudes = coordinates.map(([longitude]) => longitude);
      const latitudes = coordinates.map(([, latitude]) => latitude);
      // The options panel owns the bottom ~half of the screen - pad the
      // fit so no candidate line tucks behind it.
      const bottomPad = Math.max(FOCUS_BOUNDS_PADDING[2], Math.round(mapViewport.height * 0.45));
      cameraRef.current?.fitBounds(
        [Math.max(...longitudes), Math.max(...latitudes)],
        [Math.min(...longitudes), Math.min(...latitudes)],
        [FOCUS_BOUNDS_PADDING[0], FOCUS_BOUNDS_PADDING[1], bottomPad, FOCUS_BOUNDS_PADDING[3]],
        TRANSITION_ZOOM_IN_DURATION_MS
      );
      wasPlanningRef.current = true;
    } else if (routeOptionsStatus === 'idle' && wasPlanningRef.current) {
      wasPlanningRef.current = false;
      setMapPresentation('nearest');
    }
    // Keyed on status alone - routeOptionLines being populated is exactly
    // what 'ready' means; mapViewport only supplies the latest height at
    // fit time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeOptionsStatus]);

  if (!Mapbox) {
    return (
      <Unsupported message="Radar map needs a rebuilt dev client with the Mapbox native module linked - it will not appear in Expo Go." />
    );
  }
  if (!env.mapboxAccessToken) {
    return <Unsupported message="Add EXPO_PUBLIC_MAPBOX_ACCESS_TOKEN to .env to load the map." />;
  }

  const headingStreet = latestAnnouncement ? announcementLocation(latestAnnouncement.candidate).street : null;

  // When the camera is focused on a specific alert (tapped or newly
  // located), the heading chip below is replaced with this - without it,
  // the driver sees a silent zoomed-in map with no way to tell what
  // they're actually looking at. Reuses announcementLocation()'s existing
  // street/area resolution (including route-number filtering and the
  // suburb-preferring fallback) rather than re-deriving it, same pattern
  // as DriveScreen.tsx's feed rows.
  const focusLocation = displayFocus
    ? announcementLocation({
        alert: displayFocus,
        distanceMeters: 0,
        bearingDeg: 0,
        bearingDiffDeg: 0,
        ageMinutes: 0,
        driverHeadingDeg,
      })
    : null;
  const focusLabel = focusLocation
    ? [focusLocation.street, focusLocation.area, `${capitalize(focusLocation.direction)}bound`]
        .filter((part): part is string => Boolean(part))
        .join(' · ')
    : null;
  /** Heading chip text, or null when that slot holds something else
   * (closest-report panel, or nothing while navigating a route). */
  const headingText = displayFocus
    ? (focusLabel ?? headingLabel(driverHeadingDeg, headingStreet))
    : (isNavigating && activeRoute) || (closest && !minimal)
      ? null
      : headingLabel(driverHeadingDeg, headingStreet);
  const showRangeBadge = showRangeOnMap && !displayFocus;

  return (
    <View style={styles.root}>
      <Mapbox.MapView
        ref={mapViewRef}
        style={styles.root}
        onLayout={handleMapLayout}
        // "Shotgun Night" - bundled decluttered/repaletted copy of
        // navigation-night-v1 (see src/config/mapStyle.ts); a Studio-hosted
        // style URL via EXPO_PUBLIC_MAPBOX_STYLE_URL takes over if set.
        {...(MAP_STYLE_URL
          ? { styleURL: MAP_STYLE_URL }
          : { styleJSON: MAP_STYLE_JSON })}
        compassEnabled={false}
        scaleBarEnabled={false}
        onDidFinishLoadingMap={() => {
          console.log('[map] native map loaded - terrain sampling enabled');
          setMapLoaded(true);
        }}
        // Mapbox's ToS require the logo + attribution control on any map
        // using their data/styling - leave both at their (enabled) default.
        //
        // The map starts with a useful alert overview but remains fully
        // explorable. onRegionWillChange releases automatic follow only for
        // a real user gesture; programmatic camera moves retain their mode.
        scrollEnabled
        zoomEnabled
        pitchEnabled
        rotateEnabled
        onPress={() => {
          // A map tap flips the same SHOW RANGE ON MAP setting the
          // Settings screen toggles - one mechanism, no divergent state.
          toggleRangeOnMap();
        }}
        onRegionWillChange={(event) => {
          if (event.properties.isUserInteraction) {
            setSelectedAlert(null);
            setMapPresentation('free');
          }
        }}
        onCameraChanged={(state) => {
          liveZoomRef.current = state.properties.zoom;
        }}
      >
        <Mapbox.Camera
          ref={cameraRef}
          centerCoordinate={cameraCenterCoordinate}
          heading={cameraHeading}
          pitch={isNavigating ? NAVIGATING_PITCH : CRUISING_PITCH}
          zoomLevel={cameraFollowsPresentation && !nativeFollow ? cameraZoomLevel : undefined}
          padding={cameraPadding}
          followUserLocation={nativeFollow}
          followUserMode={Mapbox.UserTrackingMode.FollowWithCourse}
          followZoomLevel={NAVIGATING_ZOOM + zoomAdjustment}
          followPitch={NAVIGATING_PITCH}
          followPadding={cameraPadding}
          onUserTrackingModeChange={(event) => {
            console.log(
              `[map] native follow=${event.nativeEvent.payload.followUserLocation} ` +
                `mode=${event.nativeEvent.payload.followUserMode ?? 'none'}`
            );
          }}
          animationMode="easeTo"
          animationDuration={600}
        />

        {/* 3D guide §3 - the world treatment. The DEM source feeds Terrain
            (shaped relief on open/regional roads), a restrained hillshade so
            hills and valleys read against the near-black base, and a subtle
            horizon atmosphere (never a bright game-like sky). */}
        <Mapbox.RasterDemSource
          id="shotgun-terrain-dem"
          url="mapbox://mapbox.mapbox-terrain-dem-v1"
          tileSize={514}
          maxZoomLevel={14}
        >
          <Mapbox.Terrain style={terrain3dStyle} />
          {/* belowLayerID puts the hillshade under buildings, roads and
              labels so carriageways stay the lightest thing in view. */}
          <Mapbox.HillshadeLayer
            id="shotgun-hillshade"
            belowLayerID="building-outline"
            style={HILLSHADE_3D_STYLE}
          />
          <Mapbox.Atmosphere style={ATMOSPHERE_3D_STYLE} />
        </Mapbox.RasterDemSource>

        {/* Charcoal/graphite extrusions reusing the style's own composite
            source (mapbox-streets v8) - no extra tileset is fetched.
            Inserted below the style's first symbol layer so labels and road
            names still render on top. */}
        <Mapbox.FillExtrusionLayer
          id="shotgun-3d-buildings"
          sourceID="composite"
          sourceLayerID="building"
          filter={['==', 'extrude', 'true']}
          minZoomLevel={BUILDING_EXTRUSION_MIN_ZOOM}
          maxZoomLevel={24}
          belowLayerID="turning-feature-outline-navigation"
          style={BUILDINGS_3D_STYLE}
        />

        {showRangeOnMap && awarenessCircle && !displayFocus ? (
          <Mapbox.ShapeSource id="awareness-circle-source" shape={awarenessCircle}>
            <Mapbox.FillLayer
              id="awareness-circle-fill"
              style={{ fillColor: colors.accent, fillOpacity: 0.08, fillAntialias: true }}
            />
            <Mapbox.LineLayer
              id="awareness-circle-outline"
              style={{ lineColor: colors.accent, lineWidth: 2, lineOpacity: 0.9 }}
            />
          </Mapbox.ShapeSource>
        ) : null}

        {/* Stage B previews - every candidate drawn at once in its option
            colour; the selected card's line sits brighter/thicker so taps
            on the panel are confirmed on the map immediately. Unmounted
            wholesale when the plan clears. */}
        {routeOptionLines.map((line) => (
          <Mapbox.ShapeSource key={line.id} id={`route-option-source-${line.id}`} shape={line.feature}>
            <Mapbox.LineLayer
              id={`route-option-line-${line.id}`}
              style={{
                lineColor: ROUTE_OPTION_COLORS[line.id],
                lineWidth: line.id === selectedRouteOptionId ? 6 : 4,
                lineOpacity: line.id === selectedRouteOptionId ? 0.95 : 0.4,
                lineCap: 'round',
                lineJoin: 'round',
              }}
            />
          </Mapbox.ShapeSource>
        ))}

        {/* §5's route treatment: a bright narrow core over two blurred,
            widening accent layers - reads as one glowing line against the
            dark base, unmistakable at a glance. */}
        {routeLine ? (
          <Mapbox.ShapeSource id="route-line-source" shape={routeLine}>
            <Mapbox.LineLayer
              id="route-line-glow-outer"
              style={{ lineColor: map3d.routeLine, lineWidth: 18, lineBlur: 10, lineOpacity: 0.22, lineCap: 'round', lineJoin: 'round' }}
            />
            <Mapbox.LineLayer
              id="route-line-glow"
              style={{ lineColor: map3d.routeLine, lineWidth: 10, lineBlur: 4, lineOpacity: 0.45, lineCap: 'round', lineJoin: 'round' }}
            />
            <Mapbox.LineLayer
              id="route-line"
              style={{ lineColor: map3d.routeLine, lineWidth: 4.5, lineOpacity: 1, lineCap: 'round', lineJoin: 'round' }}
            />
          </Mapbox.ShapeSource>
        ) : null}

        {/* Mapbox's native puck rides the native location feed, the same
            one native follow mode tracks. Not snapped to the route line -
            navigationRuntime still runs step/ETA/off-route on Expo fixes. */}
        <Mapbox.Images images={{ [DRIVER_PUCK_IMAGE]: DRIVER_PUCK_SOURCE }} />
        <Mapbox.LocationPuck
          topImage={DRIVER_PUCK_IMAGE}
          puckBearing="course"
          puckBearingEnabled
          pulsing={{ isEnabled: false }}
          visible={driverPosition !== null}
        />

        {markerClusters.map((cluster) => {
          const primary = cluster.primary;
          const extraCount = cluster.members.length - 1;
          return primary.kind === 'camera' ? (
            <Mapbox.MarkerView
              key={primary.id}
              coordinate={[primary.camera.position.longitude, primary.camera.position.latitude]}
              anchor={{ x: 0.5, y: markerAnchorY(driverPosition !== null, false) }}
            >
              <View>
                <FixedCameraMarker camera={primary.camera} driverPosition={driverPosition} />
                {extraCount > 0 ? <MarkerClusterBadge extraCount={extraCount} /> : null}
              </View>
            </Mapbox.MarkerView>
          ) : (
            <Mapbox.MarkerView
              key={primary.id}
              coordinate={[primary.alert.longitude, primary.alert.latitude]}
              anchor={{
                x: 0.5,
                y: markerAnchorY(driverPosition !== null, nearbyReportsById.has(primary.alert.alert_id)),
              }}
            >
              <View>
                <AlertMarker
                  alert={primary.alert}
                  driverPosition={driverPosition}
                  nearbyReport={nearbyReportsById.get(primary.alert.alert_id)}
                  onConfirm={confirmNearbyReport}
                  onSelect={setSelectedAlert}
                  isSelected={
                    selectedAlert?.alert_id === primary.alert.alert_id ||
                    focusedAlert?.alert_id === primary.alert.alert_id
                  }
                />
                {extraCount > 0 ? <MarkerClusterBadge extraCount={extraCount} /> : null}
              </View>
            </Mapbox.MarkerView>
          );
        })}
      </Mapbox.MapView>

      {selectedAlert ? (
        <SelectedAlertCard
          alert={selectedAlert}
          nowMs={now}
          // Sits above the report button (bottom-right, same peek offset)
          // so neither covers the other's tap target.
          bottom={
            sheetPeekHeight +
            spacing.sm +
            REPORT_DIAL_SIZE +
            spacing.md +
            (navStatusBarHeight > 0 ? navStatusBarHeight + spacing.compact : 0)
          }
          onClose={() => setSelectedAlert(null)}
        />
      ) : null}

      {/* Speed roundel: Navigate only. Cruise drops it (owner, 29 Nov
          2026) - the car already shows speed, and on Cruise it sat over
          the tapped-alert card. Read-only - never eats a map gesture. */}
      {isNavigating ? (
        <View style={[styles.speedSignWrap, { left: spacing.sm + insets.left }]} pointerEvents="none">
          <Speedometer />
        </View>
      ) : null}

      <View
        style={[
          styles.mapControls,
          { top: topOverlayBottom + spacing.sm, right: spacing.sm + insets.right },
        ]}
      >
        <Pressable
          style={[styles.recenterButton, !driverPosition && styles.recenterButtonDisabled]}
          onPress={() => {
            if (!driverPosition) return;
            setSelectedAlert(null);
            setZoomAdjustment(0);
            // 'nearest', not 'range' - recentering returns to the app's
            // default driver-centered view; the SHOW RANGE ON MAP setting
            // (and its ring) stays untouched either way.
            setMapPresentation('nearest');
            // While navigating, 'nearest' re-engages native follow itself.
            if (isNavigating) return;
            cameraRef.current?.setCamera({
              centerCoordinate: [driverPosition.longitude, driverPosition.latitude],
              zoomLevel: awarenessZoom,
              heading: driverHeadingDeg,
              pitch: CRUISING_PITCH,
              animationMode: 'easeTo',
              animationDuration: 650,
            });
          }}
          disabled={!driverPosition}
          accessibilityRole="button"
          accessibilityLabel="Recentre on my location"
          accessibilityHint="Centres the map on your current location"
        >
          <View style={styles.controlButton}>
            <LocateFixed size={22} strokeWidth={2.2} color={colors.accent} />
          </View>
        </Pressable>
        <Pressable
          style={styles.zoomButton}
          onPress={() => {
            setSelectedAlert(null);
            if (cameraFollowsPresentation) {
              setZoomAdjustment((value) => Math.min(3, value + 1));
            } else {
              // Free mode (the driver has panned/pinched): the declarative
              // zoomAdjustment above has nothing to apply to, so nudge the
              // map's actual live zoom directly instead of doing nothing.
              const next = Math.min(MAX_ZOOM, liveZoomRef.current + 1);
              liveZoomRef.current = next;
              cameraRef.current?.zoomTo(next, 300);
            }
          }}
          accessibilityRole="button"
          accessibilityLabel="Zoom in"
          accessibilityHint="Increases the map zoom by one level"
        >
          <View style={styles.controlButton}>
            <Plus size={22} strokeWidth={2.2} color={colors.textPrimary} />
          </View>
        </Pressable>
        <Pressable
          style={styles.zoomButton}
          onPress={() => {
            setSelectedAlert(null);
            if (cameraFollowsPresentation) {
              setZoomAdjustment((value) => Math.max(-3, value - 1));
            } else {
              const next = Math.max(MIN_ZOOM, liveZoomRef.current - 1);
              liveZoomRef.current = next;
              cameraRef.current?.zoomTo(next, 300);
            }
          }}
          accessibilityRole="button"
          accessibilityLabel="Zoom out"
          accessibilityHint="Decreases the map zoom by one level"
        >
          <View style={styles.controlButton}>
            <Minus size={22} strokeWidth={2.2} color={colors.textPrimary} />
          </View>
        </Pressable>
      </View>

      {/* Top-left stack: the heading chip and the "alert range" badge share
          one flow column so they can never overlap (they used to both sit
          at topClearance, the badge centred over a long street name). */}
      {headingText !== null || showRangeBadge ? (
        <View style={[styles.topLeftStack, { top: topClearance, left: spacing.sm + insets.left }]} pointerEvents="none">
          {headingText !== null ? (
            <View style={styles.headingChip}>
              <Text style={styles.headingChipText}>{headingText}</Text>
            </View>
          ) : null}
          {showRangeBadge ? (
            <View style={styles.rangeLabelBadge}>
              <View style={styles.rangeLabelDot} />
              <Text style={styles.rangeLabelText}>{formatCompactDistance(announceDistanceMeters)} alert range</Text>
            </View>
          ) : null}
        </View>
      ) : null}

      {/* The next-turn banner lives in DriveScreen's top overlay while
          navigating, so this slot only holds the closest-report panel. */}
      {!displayFocus && !(isNavigating && activeRoute) && closest && !minimal ? (
        <ClosestReportPanel
          closest={closest}
          driverHeadingDeg={driverHeadingDeg}
          driverSpeedKmh={driverSpeedKmh}
          nowMs={now}
          nearbyReport={nearbyReportsById.get(closest.alert.alert_id)}
          onConfirm={confirmNearbyReport}
          onLayout={(event) => setFocusPanelHeight(event.nativeEvent.layout.height)}
        />
      ) : null}
    </View>
  );
}

function capitalize(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
}

/** "Northbound · Main North Rd" - the heading chip, sentence case (Stage 8). */
function headingLabel(headingDeg: number, street: string | null | undefined): string {
  const direction = `${capitalize(compassDirection(headingDeg))}bound`;
  return street ? `${direction} · ${street}` : direction;
}

/**
 * Stage 8 tapped-alert card: the "Ahead of you" row's tinted glyph tile
 * and sentence-case type, the when-line ("All day today" for a police
 * notice, "12 min ago" for a report) and the place. Round close button
 * with a full touch target.
 */
function SelectedAlertCard({
  alert,
  nowMs,
  bottom,
  onClose,
}: {
  alert: WazeAlert;
  nowMs: number;
  bottom: number;
  onClose: () => void;
}) {
  const category = wazeTypeToAlertFilter(alert.type);
  const visual = category ? alertVisual(category) : null;
  // A police notice is a whole-day listing, not a sighting - its "start"
  // is local midnight, so an age would mislead.
  const when =
    scheduledWindowLabel(alert, nowMs) ??
    (Number.isFinite(Date.parse(alert.publish_datetime_utc))
      ? formatRelativeTime(Date.parse(alert.publish_datetime_utc), nowMs)
      : `${Math.max(0, Math.round(ageMinutesOf(alert, nowMs)))}m ago`);
  const place = resolveAreaName(alert) ?? ([alert.street, alert.city].filter(Boolean).join(' · ') || null);
  const title = alertTypeMeta(alert.type, alert.subtype).label;
  return (
    <View style={[styles.alertDetailCard, visual ? { borderColor: visual.color } : null, { bottom }]}>
      <View style={[styles.alertDetailTile, { backgroundColor: visual?.tint ?? colors.surfaceInset }]}>
        {visual ? <visual.Icon size={20} strokeWidth={2.2} color={visual.color} /> : null}
      </View>
      <View style={styles.alertDetailText}>
        <Text style={styles.alertDetailTitle} numberOfLines={2}>
          {title}
        </Text>
        <Text style={styles.alertDetailMeta} numberOfLines={2}>
          {place ? `${when} · ${place}` : when}
        </Text>
      </View>
      <Pressable
        style={styles.alertDetailClose}
        onPress={onClose}
        accessibilityRole="button"
        accessibilityLabel="Close report details"
      >
        <X size={20} strokeWidth={2.2} color={colors.textPrimary} />
      </Pressable>
    </View>
  );
}

/** The "+N" pip on a decluttered cluster's primary marker - the count of
 * other markers sharing that spot (geo/declutterMarkers.ts). */
function MarkerClusterBadge({ extraCount }: { extraCount: number }) {
  return (
    <View style={styles.clusterBadge} pointerEvents="none">
      <Text style={styles.clusterBadgeText}>+{extraCount}</Text>
    </View>
  );
}

function AlertMarker({
  alert,
  driverPosition,
  nearbyReport,
  onConfirm,
  onSelect,
  isSelected,
}: {
  alert: WazeAlert;
  driverPosition: { latitude: number; longitude: number } | null;
  /** Set only when this marker is another device's report (RadarMap's
   * nearbyReportsById lookup) - undefined for Waze's own alerts and for
   * this device's own reports, neither of which are confirmable. */
  nearbyReport?: NearbyReport;
  onConfirm?: (id: string) => void;
  onSelect: (alert: WazeAlert) => void;
  isSelected: boolean;
}) {
  const meta = useMemo(() => alertTypeMeta(alert.type, alert.subtype), [alert.type, alert.subtype]);
  const isPolice = alert.type === 'POLICE';
  const distanceMeters = useMemo(
    () =>
      driverPosition
        ? haversineDistance(driverPosition, { latitude: alert.latitude, longitude: alert.longitude })
        : null,
    [driverPosition, alert.latitude, alert.longitude]
  );

  const baseLabel =
    distanceMeters !== null
      ? `${meta.label} alert, ${formatCompactDistance(distanceMeters)} ahead`
      : `${meta.label} alert`;
  const canConfirm = nearbyReport !== undefined && !nearbyReport.confirmedByThisDevice;
  const accessibilityLabel = nearbyReport
    ? nearbyReport.confirmedByThisDevice
      ? `${baseLabel}, reported by another driver, confirmed`
      : `${baseLabel}, reported by another driver`
    : baseLabel;

  // Shape is the at-a-glance differentiator: police is blue, both camera
  // kinds are amber (Stage 8), so shape separates them at driving distance: a live sighting keeps the square + light bar it
  // already had, a scheduled mobile-camera window is a rotated tag
  // (temporary, fixed location), and permanent infrastructure is a ring.
  let shape: ReactNode;
  if (isPolice) {
    shape = (
      <View style={[styles.policeSquare, isSelected && styles.selectedMarker]}>
        <PoliceLightBar orientation="horizontal" width={POLICE_MARKER_SIZE} height={POLICE_LIGHT_BAR_HEIGHT} />
        <Text style={styles.policeLetter}>P</Text>
      </View>
    );
  } else if (alert.type === 'MOBILE_CAMERA') {
    shape = (
      <View style={[styles.cameraDiamond, isSelected && styles.selectedMarker]}>
        <Text style={styles.cameraGlyph}>{meta.letter}</Text>
      </View>
    );
  } else if (alert.type === 'FIXED_CAMERA') {
    shape = (
      <View style={[styles.cameraRing, isSelected && styles.selectedMarker]}>
        <Text style={styles.cameraRingGlyph}>{meta.letter}</Text>
      </View>
    );
  } else {
    shape = (
      <View style={[styles.alertPin, { backgroundColor: meta.color }, isSelected && styles.selectedMarker]}>
        <Text style={styles.alertPinLetter}>{meta.letter}</Text>
      </View>
    );
  }

  const marker = (
    <View style={styles.alertMarker}>
      {/* The icon lives in a fixed-height box so MarkerView's anchor
          fraction (markerAnchorY at the callsite) lands the icon's centre
          on the coordinate regardless of the chips below. */}
      <View style={styles.markerIconBox}>{shape}</View>
      {distanceMeters !== null ? (
        <View style={styles.alertDistanceChip}>
          <Text style={styles.alertDistanceText}>{formatCompactDistance(distanceMeters)}</Text>
        </View>
      ) : null}
    </View>
  );

  if (!nearbyReport) {
    return <Pressable onPress={() => onSelect(alert)} accessibilityRole="button" accessibilityState={{ selected: isSelected }} accessibilityLabel={`${accessibilityLabel}. Show details`}>{marker}</Pressable>;
  }

  // Another device's report: the marker itself opens details like any other
  // alert; the STILL THERE? chip below it is its own separate control that
  // actually confirms the report via onConfirm - it previously shared the
  // marker's onSelect Pressable with no confirm action wired to it at all,
  // despite its label promising one ("double tap to confirm it's still
  // there"), so tapping it only ever opened the detail card.
  return (
    <View style={styles.alertMarker}>
      <Pressable
        onPress={() => onSelect(alert)}
        accessibilityRole="button"
        accessibilityState={{ selected: isSelected }}
        accessibilityLabel={`${accessibilityLabel}. Show details`}
      >
        {marker}
      </Pressable>
      <Pressable
        onPress={canConfirm ? () => onConfirm?.(alert.alert_id) : undefined}
        disabled={!canConfirm}
        style={[styles.confirmChip, nearbyReport.confirmedByThisDevice && styles.confirmChipDone]}
        accessibilityRole={canConfirm ? 'button' : undefined}
        accessibilityLabel={nearbyReport.confirmedByThisDevice ? 'Confirmed still there' : "Confirm it's still there"}
      >
        <Text style={[styles.confirmChipText, nearbyReport.confirmedByThisDevice && styles.confirmChipTextDone]}>
          {nearbyReport.confirmedByThisDevice ? 'CONFIRMED' : 'STILL THERE?'}
        </Text>
      </Pressable>
    </View>
  );
}

/**
 * Deliberately visually distinct from AlertMarker's pins: a small camera
 * glyph in an ink badge, so permanent enforcement infrastructure doesn't
 * read as a live Waze/report alert. Not tappable/confirmable - a camera is a
 * fact, not a report.
 */
function FixedCameraMarker({
  camera,
  driverPosition,
}: {
  camera: FixedSpeedCamera;
  driverPosition: { latitude: number; longitude: number } | null;
}) {
  const distanceMeters = useMemo(
    () => (driverPosition ? haversineDistance(driverPosition, camera.position) : null),
    [driverPosition, camera.position]
  );

  const accessibilityLabel =
    distanceMeters !== null
      ? `Fixed speed camera, ${formatCompactDistance(distanceMeters)} ahead, ${camera.label}`
      : `Fixed speed camera, ${camera.label}`;

  return (
    <View accessibilityLabel={accessibilityLabel} style={styles.cameraMarker}>
      <View style={styles.markerIconBox}>
        <View style={styles.cameraSquare}>
          <CameraIcon size={20} strokeWidth={2.2} color={colors.textPrimary} />
        </View>
      </View>
      {distanceMeters !== null ? (
        <View style={styles.cameraDistanceChip}>
          <Text style={styles.alertDistanceText}>{formatCompactDistance(distanceMeters)}</Text>
        </View>
      ) : null}
    </View>
  );
}

function Unsupported({ message }: { message: string }) {
  return (
    <View style={[styles.root, styles.unsupported]}>
      <Text style={styles.unsupportedText}>{message}</Text>
    </View>
  );
}

/** Marker anchoring: a MarkerView's frame is measured from its content,
 * and the old y:1 anchor put the *bottom of the distance chip* on the
 * coordinate - pushing every icon ~40px up-screen, which reads as metres
 * of ground drift once zoomed out. The icon always sits centred in a
 * fixed-height box at the top of the marker column, so the correct
 * anchor fraction is icon-centre / total-frame-height, computed from
 * exactly which chips are in flow (chip heights are fixed below). */
const MARKER_ICON_BOX_H = 36;
const MARKER_CHIP_H = 18;
const MARKER_CONFIRM_H = 22;
function markerAnchorY(hasDistanceChip: boolean, hasConfirmChip: boolean): number {
  const totalH =
    MARKER_ICON_BOX_H +
    (hasDistanceChip ? spacing.xxs + MARKER_CHIP_H : 0) +
    (hasConfirmChip ? spacing.xxs + MARKER_CONFIRM_H : 0);
  return MARKER_ICON_BOX_H / 2 / totalH;
}

const POLICE_MARKER_SIZE = 34;
const FIXED_CAMERA_MARKER_SIZE = 34;
const POLICE_LIGHT_BAR_HEIGHT = 9;
const CAMERA_TAG_SIZE = 26;
const CAMERA_RING_SIZE = 30;
const CAMERA_RING_BORDER = 4;
const ALERT_PIN_SIZE = 28;
const ALERT_PIN_BORDER_WIDTH = 2;

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  unsupported: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.background,
    paddingHorizontal: spacing.xl,
  },
  unsupportedText: {
    fontFamily: typography.fontFamily.bodyMedium,
    fontSize: typography.fontSize.body,
    lineHeight: 22,
    color: colors.textSecondary,
    textAlign: 'center',
  },
  topLeftStack: {
    position: 'absolute',
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: spacing.xs,
  },
  headingChip: {
    // Stage 8 chrome: solid surface pill, like the Cruising status pill.
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.pill,
    backgroundColor: colors.surface,
    ...shadows.chrome,
  },
  headingChipText: {
    fontFamily: typography.fontFamily.bodySemibold,
    fontSize: typography.fontSize.meta,
    color: colors.textPrimary,
  },
  mapControls: {
    position: 'absolute',
    // `top` comes from the measured topOverlayBottom prop and `right` from
    // the safe-area inset at the usage site - the controls column must sit
    // below DriveScreen's top overlay panel (taller or shorter depending on
    // mode) and clear of edge notches.
    // site - it must sit below DriveScreen's top overlay panel, which is
    // taller or shorter depending on mode (mode switch vs maneuver banner).
    flexDirection: 'column',
    gap: spacing.xs,
  },
  /** The paired speed sign anchors to the map's left edge at driver
   * level (the cruising look-ahead padding parks the puck in the lower
   * third, so the capsule's top edge sits just above centre). */
  speedSignWrap: {
    position: 'absolute',
    // `left` comes from the safe-area inset at the usage site - edge
    // clearance matches ScreenContainer's inset pattern, not a fixed
    // pixel offset that lands under a landscape notch.
    top: '55%',
  },
  rangeLabelBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radii.pill,
    backgroundColor: colors.surface,
    ...shadows.chrome,
  },
  rangeLabelDot: {
    width: sizes.statusDot,
    height: sizes.statusDot,
    borderRadius: radii.pill,
    borderWidth: 2,
    borderColor: colors.accent,
  },
  rangeLabelText: {
    fontFamily: typography.fontFamily.bodySemibold,
    fontSize: typography.fontSize.meta,
    color: colors.textPrimary,
  },
  clusterBadge: {
    position: 'absolute',
    top: -6,
    right: -8,
    minWidth: 18,
    height: 18,
    paddingHorizontal: spacing.xxs,
    borderRadius: radii.pill,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  clusterBadgeText: {
    fontFamily: typography.fontFamily.display,
    fontSize: typography.fontSize.eyebrow,
    color: colors.background,
  },
  alertDetailCard: {
    position: 'absolute',
    left: spacing.screenPadding,
    right: spacing.screenPadding,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radii.xl,
    borderWidth: 2,
    borderColor: colors.border,
    backgroundColor: colors.surfaceRaised,
    ...shadows.card,
  },
  alertDetailTile: {
    width: sizes.tileSm + spacing.xs,
    height: sizes.tileSm + spacing.xs,
    borderRadius: radii.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  alertDetailText: {
    flex: 1,
    gap: spacing.xxs,
  },
  alertDetailTitle: {
    fontFamily: typography.fontFamily.heavy,
    fontSize: typography.fontSize.sheetTitle,
    color: colors.textPrimary,
  },
  alertDetailMeta: {
    fontFamily: typography.fontFamily.body,
    fontSize: typography.fontSize.meta,
    color: colors.textTertiary,
  },
  alertDetailClose: {
    width: sizes.button - spacing.xxs,
    height: sizes.button - spacing.xxs,
    borderRadius: radii.pill,
    backgroundColor: colors.surfaceTrack,
    alignItems: 'center',
    justifyContent: 'center',
  },
  recenterButton: {
    width: sizes.button,
    height: sizes.button,
  },
  recenterButtonDisabled: {
    opacity: 1,
  },
  zoomButton: {
    width: sizes.button,
    height: sizes.button,
  },
  /** Stage 8 round chrome button - same surface + shadow as the mute and
   * settings buttons beside the Cruising pill. */
  controlButton: {
    flex: 1,
    borderRadius: radii.pill,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    ...shadows.chrome,
  },
  alertMarker: {
    // Chips must centre on the icon: a wider chip widening the frame on
    // one side only would move anchor.x=0.5 off the icon's centre.
    alignItems: 'center',
    gap: spacing.xxs,
  },
  markerIconBox: {
    height: MARKER_ICON_BOX_H,
    alignItems: 'center',
    justifyContent: 'center',
  },
  policeSquare: {
    width: POLICE_MARKER_SIZE,
    height: POLICE_MARKER_SIZE,
    borderRadius: radii.sm,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'flex-start',
    backgroundColor: colors.coolBlue,
  },
  policeLetter: {
    marginTop: 1,
    fontFamily: typography.fontFamily.display,
    fontSize: typography.fontSize.body,
    lineHeight: 15,
    color: colors.white,
  },
  cameraDiamond: {
    width: CAMERA_TAG_SIZE,
    height: CAMERA_TAG_SIZE,
    borderRadius: radii.sm,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.camera,
    transform: [{ rotate: '45deg' }],
  },
  cameraGlyph: {
    fontFamily: typography.fontFamily.display,
    fontSize: typography.fontSize.body,
    lineHeight: 15,
    color: colors.onCaution,
    transform: [{ rotate: '-45deg' }],
  },
  cameraRing: {
    width: CAMERA_RING_SIZE,
    height: CAMERA_RING_SIZE,
    borderRadius: CAMERA_RING_SIZE / 2,
    borderWidth: CAMERA_RING_BORDER,
    borderColor: colors.camera,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: alpha(colors.camera, 0.25),
  },
  cameraRingGlyph: {
    fontFamily: typography.fontFamily.display,
    fontSize: typography.fontSize.eyebrow,
    lineHeight: 11,
    color: colors.white,
  },
  alertPin: {
    width: ALERT_PIN_SIZE,
    height: ALERT_PIN_SIZE,
    borderRadius: ALERT_PIN_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
    borderWidth: ALERT_PIN_BORDER_WIDTH,
    borderColor: colors.white,
  },
  alertPinLetter: {
    fontFamily: typography.fontFamily.display,
    fontSize: typography.fontSize.body,
    lineHeight: 15,
    color: colors.white,
  },
  selectedMarker: {
    borderWidth: 3,
    borderColor: colors.accent,
    transform: [{ scale: 1.18 }],
    shadowColor: colors.accent,
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.9,
    shadowRadius: 7,
    elevation: 8,
  },
  alertDistanceChip: {
    // Fixed height - markerAnchorY at the callsite depends on it.
    height: MARKER_CHIP_H,
    justifyContent: 'center',
    paddingHorizontal: spacing.xs,
    borderRadius: radii.pill,
    backgroundColor: colors.surface,
  },
  alertDistanceText: {
    fontFamily: typography.fontFamily.bodyBold,
    fontSize: typography.fontSize.caption,
    color: colors.textPrimary,
    fontVariant: ['tabular-nums'],
  },
  cameraMarker: {
    alignItems: 'center',
    gap: spacing.xxs,
  },
  cameraSquare: {
    width: FIXED_CAMERA_MARKER_SIZE,
    height: FIXED_CAMERA_MARKER_SIZE,
    borderRadius: radii.sm,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
  },
  cameraDistanceChip: {
    // Fixed height - markerAnchorY at the callsite depends on it.
    height: MARKER_CHIP_H,
    justifyContent: 'center',
    paddingHorizontal: spacing.xs,
    borderRadius: radii.sm,
    backgroundColor: colors.surface,
  },
  confirmChip: {
    // Fixed height - markerAnchorY at the callsite depends on it.
    height: MARKER_CONFIRM_H,
    justifyContent: 'center',
    paddingHorizontal: spacing.xs,
    borderRadius: radii.sm,
    backgroundColor: colors.accent,
  },
  confirmChipDone: {
    backgroundColor: colors.surface,
    opacity: 0.7,
  },
  confirmChipText: {
    fontFamily: typography.fontFamily.display,
    fontSize: typography.fontSize.eyebrow,
    letterSpacing: typography.letterSpacing.tight,
    color: colors.charcoal,
  },
  confirmChipTextDone: {
    color: colors.textSecondary,
  },
});
