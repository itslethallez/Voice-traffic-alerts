import { haversineDistance } from '../geo/distance';
import type { GeoPoint } from '../geo/types';
import { useHandoffStore } from '../store/useHandoffStore';

/** Within this of the destination, the ride is over. */
export const ARRIVAL_RADIUS_M = 150;

export function endHandoff(reason: 'driver' | 'arrived' | 'cancelled'): void {
  if (useHandoffStore.getState().status === 'idle') return;
  console.log(`[handoff] ended (${reason})`);
  useHandoffStore.getState().end();
}

/** Called on every driver fix (tripRuntime) - foreground or background -
 * so arrival clears the ride even with the screen off. Kept free of
 * react-native imports so the trip loop's graph stays plain TS. */
export function checkHandoffArrival(position: GeoPoint): void {
  const { status, destination } = useHandoffStore.getState();
  if (status !== 'riding' || !destination) return;
  if (haversineDistance(position, destination.point) <= ARRIVAL_RADIUS_M) endHandoff('arrived');
}
