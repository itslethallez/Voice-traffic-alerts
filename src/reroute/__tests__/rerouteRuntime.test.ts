import type { WazeAlert } from '../../api/waze/types';
import { setBannerPresenter, type Banner } from '../../banner/bannerPresenter';
import { setNavAppOpener } from '../../handoff/navAppOpener';
import { useHandoffStore } from '../../store/useHandoffStore';
import { useRerouteStore } from '../../store/useRerouteStore';
import { planDetour } from '../planDetour';
import { acceptReroute, checkReroute, declineReroute, OFFER_TTL_MS } from '../rerouteRuntime';

jest.mock('../planDetour', () => ({ ...jest.requireActual('../planDetour'), planDetour: jest.fn() }));

const planDetourMock = planDetour as jest.MockedFunction<typeof planDetour>;
const openNavAppMock = jest.fn<Promise<boolean>, unknown[]>();

const route = [
  { latitude: -34.95, longitude: 138.6 },
  { latitude: -34.9, longitude: 138.6 },
  { latitude: -34.85, longitude: 138.6 },
];
const driver = { latitude: -34.95, longitude: 138.6 };
const detourLine = [
  { latitude: -34.95, longitude: 138.6 },
  { latitude: -34.94, longitude: 138.62 },
  { latitude: -34.85, longitude: 138.6 },
];
const via = { latitude: -34.94, longitude: 138.62 };

function alert(type: string, latitude: number): WazeAlert {
  return { alert_id: `${type}-${latitude}`, type, subtype: null, latitude, longitude: 138.6, street: 'PORT RD' } as unknown as WazeAlert;
}

function ride(app: 'google' | 'waze') {
  useHandoffStore.setState({
    status: 'riding',
    app,
    destination: { label: 'Adelaide Oval', point: { latitude: -34.85, longitude: 138.6 }, address: null },
    route: { polyline: route, distanceMeters: 11_000, durationSeconds: 600, via: 'Port Rd' },
  });
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('reroute runtime', () => {
  let banners: Banner[];
  let dismissed: string[];

  beforeEach(() => {
    banners = [];
    dismissed = [];
    setBannerPresenter(
      (b) => banners.push(b),
      (kind) => dismissed.push(kind)
    );
    useRerouteStore.getState().reset();
    useHandoffStore.getState().end();
    planDetourMock.mockReset();
    openNavAppMock.mockReset();
    planDetourMock.mockResolvedValue({
      ok: true,
      detour: { polyline: detourLine, distanceMeters: 12_000, durationSeconds: 780, extraSeconds: 180, via },
    });
    openNavAppMock.mockResolvedValue(true);
    setNavAppOpener(openNavAppMock);
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    setBannerPresenter(null);
    setNavAppOpener(null);
    jest.restoreAllMocks();
  });

  it('offers a way around a crash on the route: voice line, banner, offer', async () => {
    ride('google');
    checkReroute({ driver, alerts: [alert('ACCIDENT', -34.93)], feedLive: true, nowMs: 0 });
    await flush();
    const state = useRerouteStore.getState();
    expect(state.offer?.kind).toBe('crash');
    expect(state.offer?.street).toBe('Port Road');
    expect(state.pendingSpeech).toBe(
      "There's a way around the crash on Port Road. Tap Reroute on Shotgun's banner - it adds about 3 minutes."
    );
    expect(banners).toEqual([
      expect.objectContaining({ kind: 'reroute', title: expect.stringMatching(/^Crash 2\.\d km ahead · reroute\?$/) }),
    ]);
  });

  it('never plans a reroute for police or cameras', async () => {
    ride('google');
    checkReroute({ driver, alerts: [alert('POLICE', -34.93), alert('MOBILE_CAMERA', -34.92)], feedLive: true, nowMs: 0 });
    await flush();
    expect(planDetourMock).not.toHaveBeenCalled();
    expect(useRerouteStore.getState().offer).toBeNull();
  });

  it("doesn't offer on a stale feed (the crash may already be cleared)", async () => {
    ride('google');
    checkReroute({ driver, alerts: [alert('ACCIDENT', -34.93)], feedLive: false, nowMs: 0 });
    await flush();
    expect(planDetourMock).not.toHaveBeenCalled();
  });

  it('Reroute with Google Maps sends the detour stop and follows the detour', async () => {
    ride('google');
    checkReroute({ driver, alerts: [alert('ACCIDENT', -34.93)], feedLive: true, nowMs: 0 });
    await flush();
    useRerouteStore.getState().takeSpeech();
    await expect(acceptReroute('strip')).resolves.toBe(true);
    expect(openNavAppMock).toHaveBeenCalledWith('google', { latitude: -34.85, longitude: 138.6 }, 'Adelaide Oval', via);
    expect(useHandoffStore.getState().route?.polyline).toBe(detourLine);
    expect(useRerouteStore.getState().offer).toBeNull();
    expect(useRerouteStore.getState().pendingSpeech).toBe('Okay, sending you around it.');
    expect(dismissed).toContain('reroute');
  });

  it('Reroute with Waze reopens to the destination and says Waze picks its own way', async () => {
    ride('waze');
    checkReroute({ driver, alerts: [alert('ACCIDENT', -34.93)], feedLive: true, nowMs: 0 });
    await flush();
    await acceptReroute('banner');
    expect(openNavAppMock).toHaveBeenCalledWith('waze', expect.anything(), 'Adelaide Oval', null);
    expect(useRerouteStore.getState().pendingSpeech).toMatch(/It picks its own way/);
  });

  it('Keep going clears the offer and never asks about that alert again', async () => {
    ride('google');
    const crash = alert('ACCIDENT', -34.93);
    checkReroute({ driver, alerts: [crash], feedLive: true, nowMs: 0 });
    await flush();
    declineReroute('app');
    expect(useRerouteStore.getState().offer).toBeNull();
    checkReroute({ driver, alerts: [crash], feedLive: true, nowMs: 1_000 });
    await flush();
    expect(planDetourMock).toHaveBeenCalledTimes(1);
  });

  it('withdraws an unanswered offer', async () => {
    ride('google');
    checkReroute({ driver, alerts: [alert('ACCIDENT', -34.93)], feedLive: true, nowMs: 0 });
    await flush();
    const offeredAt = useRerouteStore.getState().offer!.offeredAtMs;
    checkReroute({ driver, alerts: [], feedLive: true, nowMs: offeredAt + OFFER_TTL_MS + 1 });
    expect(useRerouteStore.getState().offer).toBeNull();
    expect(dismissed).toContain('reroute');
  });

  it('drops a plan that lands after the ride ended', async () => {
    ride('google');
    checkReroute({ driver, alerts: [alert('ACCIDENT', -34.93)], feedLive: true, nowMs: 0 });
    useHandoffStore.getState().end();
    await flush();
    expect(useRerouteStore.getState().offer).toBeNull();
  });
});
