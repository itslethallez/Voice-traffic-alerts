import { AppState } from 'react-native';
import { haversineDistance } from '../geo/distance';
import { useTripStore } from '../store/useTripStore';

/**
 * Drive-test aid, dev builds only (EXPO_PUBLIC_BANNER_DEMO=1, same switch as
 * the sample banner): each time Shotgun comes back on screen, the nearest
 * real alert is replayed as if it had just been spoken, so the live alert
 * card can be checked on the emulator without a simulated drive.
 */
if (__DEV__ && process.env.EXPO_PUBLIC_BANNER_DEMO === '1') {
  AppState.addEventListener('change', (next) => {
    if (next !== 'active') return;
    setTimeout(() => {
      const trip = useTripStore.getState();
      const here = trip.driverPosition;
      if (!here || trip.visibleAlerts.length === 0) return;
      const nearest = trip.visibleAlerts
        .map((alert) => ({ alert, meters: haversineDistance(here, { latitude: alert.latitude, longitude: alert.longitude }) }))
        .sort((a, b) => a.meters - b.meters)[0];
      const text = `Demo replay: alert ${Math.round(nearest.meters / 100) * 100} metres nearby.`;
      console.log(`[dev] alert card demo for ${nearest.alert.alert_id}`);
      trip.pushAnnouncement({
        alertId: nearest.alert.alert_id,
        text,
        announcedAtMs: Date.now(),
        isBriefing: false,
        candidate: {
          alert: nearest.alert,
          distanceMeters: nearest.meters * 1.6,
          bearingDeg: 0,
          bearingDiffDeg: 0,
          ageMinutes: 0,
          driverHeadingDeg: trip.driverHeadingDeg ?? 0,
        },
      });
    }, 1500);
  });
}
