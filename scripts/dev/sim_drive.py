"""Emulator drive simulator: moves the Android emulator's GPS along a real
road route at driving speed, so Google Maps / Waze navigate it and Shotgun
rides along on the same fixes (strip, banners, voice).

Dev-only (Python 3, no packages). Run from the repo root:
    python scripts/dev/sim_drive.py            # to the destination last picked in Shotgun
    python scripts/dev/sim_drive.py --to -34.915,138.596 --kmh 70
    python scripts/dev/sim_drive.py --leave-at 1.5   # turn off Shotgun's route after 1.5 km

Build with EXPO_PUBLIC_DRIVE_SIM=1 in .env (release builds too) so Shotgun
places sample police / mobile camera / crash / road closure on the route and
logs the route for this script. --leave-at drives off the route (via a point
600 m to the side) so Shotgun's re-plan ([handoff] replanned) can be checked.

Start point = the emulator's current GPS position. Route = Mapbox Directions
(driving) with the app's public token from .env. Sends one NMEA GPRMC fix a
second with speed AND course - `geo fix` can't set a course, so the emulator
reports due north and Shotgun would treat everything ahead as behind it.
Falls back to `geo fix` if the emulator ignores NMEA. Ctrl+C stops.
"""
import argparse
import json
import math
import os
import re
import subprocess
import sys
import time
import urllib.request

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
ADB = os.path.join(os.environ.get('LOCALAPPDATA', ''), 'Android', 'Sdk', 'platform-tools', 'adb.exe')
if not os.path.exists(ADB):
    ADB = 'adb'


def adb(*args):
    return subprocess.run([ADB, *args], capture_output=True, text=True).stdout


def mapbox_token():
    for name in ('.env.local', '.env'):
        path = os.path.join(ROOT, name)
        if os.path.exists(path):
            for line in open(path, encoding='utf-8'):
                if line.startswith('EXPO_PUBLIC_MAPBOX_ACCESS_TOKEN='):
                    return line.split('=', 1)[1].strip().strip('"')
    sys.exit('No EXPO_PUBLIC_MAPBOX_ACCESS_TOKEN in .env')


def current_position():
    m = re.search(r'last location=Location\[(?:gps|fused) (-?[\d.]+),(-?[\d.]+)', adb('shell', 'dumpsys', 'location'))
    if not m:
        sys.exit('Could not read the emulator position - is it running?')
    return float(m.group(1)), float(m.group(2))


def planned_route():
    """The route Shotgun planned for the last handoff (dev builds log it), so
    the car drives where Shotgun placed its sample alerts."""
    hits = re.findall(r'\[handoff\] route polyline (\S+)', adb('logcat', '-d', '-s', 'ReactNativeJS:*'))
    return decode_polyline(hits[-1]) if hits else None


def decode_polyline(s):
    pts, i, lat, lng = [], 0, 0, 0
    while i < len(s):
        for which in (0, 1):
            shift = result = 0
            while True:
                b = ord(s[i]) - 63
                i += 1
                result |= (b & 0x1f) << shift
                shift += 5
                if b < 0x20:
                    break
            d = ~(result >> 1) if result & 1 else result >> 1
            if which == 0:
                lat += d
            else:
                lng += d
        pts.append((lat / 1e5, lng / 1e5))
    return pts


def offset(p, course_deg, meters):
    """The point `meters` from p on bearing course_deg (flat-earth, short range)."""
    d = meters / 6371000
    b = math.radians(course_deg)
    return (p[0] + math.degrees(d * math.cos(b)), p[1] + math.degrees(d * math.sin(b)) / math.cos(math.radians(p[0])))


def mapbox_route(points):
    coords = ';'.join(f'{q[1]},{q[0]}' for q in points)
    url = (f'https://api.mapbox.com/directions/v5/mapbox/driving/{coords}'
           f'?geometries=geojson&overview=full&access_token={mapbox_token()}')
    return json.load(urllib.request.urlopen(url))['routes'][0]


def picked_destination():
    hits = re.findall(r'\[handoff\] destination picked "([^"]*)" at (-?[\d.]+),(-?[\d.]+)', adb('logcat', '-d', '-s', 'ReactNativeJS:*'))
    if not hits:
        sys.exit('No destination picked yet - pick one in Shotgun first, or pass --to lat,lng')
    label, lat, lng = hits[-1]
    return label, float(lat), float(lng)


def bearing(a, b):
    p1, p2 = math.radians(a[0]), math.radians(b[0])
    dl = math.radians(b[1] - a[1])
    y = math.sin(dl) * math.cos(p2)
    x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return (math.degrees(math.atan2(y, x)) + 360) % 360


def gprmc(lat, lng, knots, course):
    now = time.gmtime()

    def dm(v, width):
        a = abs(v)
        deg = int(a)
        return f'{deg:0{width}d}{(a - deg) * 60:07.4f}'

    body = (f'GPRMC,{time.strftime("%H%M%S", now)}.00,A,{dm(lat, 2)},{"S" if lat < 0 else "N"},'
            f'{dm(lng, 3)},{"W" if lng < 0 else "E"},{knots:.1f},{course:.1f},{time.strftime("%d%m%y", now)},,,A')
    cs = 0
    for ch in body:
        cs ^= ord(ch)
    return f'${body}*{cs:02X}'


def send_fix(lat, lng, knots, course, use_nmea):
    if use_nmea:
        adb('emu', 'geo', 'nmea', gprmc(lat, lng, knots, course))
    else:
        adb('emu', 'geo', 'fix', f'{lng:.6f}', f'{lat:.6f}', '10', '8', f'{knots:.1f}')


def nmea_works(lat, lng):
    send_fix(lat + 0.0001, lng, 10, 180, True)
    time.sleep(2.5)
    got = current_position()
    return abs(got[0] - (lat + 0.0001)) < 0.00002


def hav(a, b):
    p1, p2 = math.radians(a[0]), math.radians(b[0])
    dp, dl = p2 - p1, math.radians(b[1] - a[1])
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * 6371000 * math.asin(math.sqrt(h))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--to', help='lat,lng (default: last destination picked in Shotgun)')
    ap.add_argument('--kmh', type=float, default=60)
    ap.add_argument('--leave-at', type=float, help="km after which to drive off Shotgun's route")
    args = ap.parse_args()

    if args.to:
        lat, lng = (float(v) for v in args.to.split(','))
        label = args.to
    else:
        label, lat, lng = picked_destination()
    start = current_position()
    planned = None if args.to else planned_route()
    if planned:
        pts = planned
        total = sum(hav(pts[k], pts[k + 1]) for k in range(len(pts) - 1))
        route = {'distance': total}
        print("Following Shotgun's planned route (where its sample alerts are).", flush=True)
    else:
        route = mapbox_route([start, (lat, lng)])
        pts = [(c[1], c[0]) for c in route['geometry']['coordinates']]
    print(f'Driving to {label}: {route["distance"] / 1000:.1f} km at {args.kmh:.0f} km/h '
          f'(~{route["distance"] / (args.kmh / 3.6) / 60:.0f} min). Ctrl+C to stop.', flush=True)

    step = args.kmh / 3.6
    knots = args.kmh / 1.852
    use_nmea = nmea_works(*start)
    print('Using NMEA fixes (speed + course).' if use_nmea else
          'NMEA ignored by this emulator - using geo fix (no course: Shotgun may treat alerts as behind).', flush=True)
    pos, i, done = pts[0], 0, 0.0
    course = 0.0
    left_route = args.leave_at is None
    try:
        while i < len(pts) - 1:
            if not left_route and done >= args.leave_at * 1000:
                left_route = True
                side = offset(pos, course + 90, 600)
                try:
                    pts = [pos] + [(c[1], c[0]) for c in mapbox_route([pos, side, (lat, lng)])['geometry']['coordinates']]
                    i = 0
                    print("\nLeaving Shotgun's route (via a point 600 m to the right).", flush=True)
                except Exception as e:  # keep driving the old route
                    print(f'\nCould not plan a way off the route: {e}', flush=True)
            target = pts[i + 1]
            seg = hav(pos, target)
            if seg <= step:
                pos, i = target, i + 1
                if seg < 1:
                    continue
                done += seg
            else:
                f = step / seg
                pos = (pos[0] + (target[0] - pos[0]) * f, pos[1] + (target[1] - pos[1]) * f)
                done += step
            if hav(pos, target) > 1:
                course = bearing(pos, target)
            send_fix(pos[0], pos[1], knots, course, use_nmea)
            left = max(0.0, route['distance'] - done)
            print(f'\r  {left / 1000:5.1f} km to go ', end='', flush=True)
            time.sleep(1)
        # Arrived: stop the car.
        send_fix(pos[0], pos[1], 0, course, use_nmea)
        print('\nArrived.', flush=True)
    except KeyboardInterrupt:
        send_fix(pos[0], pos[1], 0, course, use_nmea)
        print('\nStopped.', flush=True)


if __name__ == '__main__':
    main()
