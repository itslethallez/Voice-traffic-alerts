import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '../../../..');
const source = fs.readFileSync(path.join(root, 'src/screens/radar/RadarMap.tsx'), 'utf8');
const webSource = fs.readFileSync(path.join(root, 'src/screens/radar/RadarMap.web.tsx'), 'utf8');

describe('RadarMap interaction and marker contract', () => {
  it('puts a plus/minus glyph and an accessible name on both circular zoom controls', () => {
    // Stage 8: round chrome buttons with Plus / Minus glyphs (the old
    // "+ IN" / "- OUT" text labels went with the all-caps chrome).
    expect(source).toContain('accessibilityLabel="Zoom in"');
    expect(source).toContain('accessibilityLabel="Zoom out"');
    expect(source).toMatch(/<Plus size=/);
    expect(source).toMatch(/<Minus size=/);
  });

  it('renders and visibly selects a SHOW ON MAP target even when it is outside the current marker set', () => {
    expect(source).toContain('const mapRenderableAlerts =');
    expect(source).toContain('mapRenderableAlerts.map((alert)');
    expect(source).toContain('setSelectedAlert(focusedAlert);');
    expect(source).toContain('accessibilityState={{ selected: isSelected }}');
    expect(source).toContain('isSelected && styles.selectedMarker');
  });

  it('fits the driver and focused target before zooming into the target', () => {
    const fitIndex = source.indexOf('cameraRef.current.fitBounds(');
    const zoomIndex = source.indexOf('cameraRef.current?.setCamera({', fitIndex);

    expect(fitIndex).toBeGreaterThan(-1);
    expect(zoomIndex).toBeGreaterThan(fitIndex);
    expect(source).toContain('setTimeout(() => {');
  });

  it('clears report details when the map presentation changes', () => {
    expect(source).toMatch(
      /useEffect\(\(\) => \{\s*setSelectedAlert\(null\);\s*setSettledFocusKey\(null\);\s*\}, \[mapPresentation\]\);/
    );
  });

  it('keeps the web adapter aligned for focus sequencing, labels, and flat range mode', () => {
    expect(webSource).toContain('const mapRenderableAlerts =');
    expect(webSource).toContain('map.fitBounds(');
    expect(webSource.indexOf('map.fitBounds(')).toBeLessThan(webSource.indexOf('map.flyTo('));
    expect(webSource).toMatch(/zoomButtonLabel}>IN<\/Text>/);
    expect(webSource).toMatch(/zoomButtonLabel}>OUT<\/Text>/);
    expect(webSource).toContain('NAVIGATING_PITCH = 62');
    expect(webSource).toContain('CRUISING_PITCH = 50');
    expect(webSource).toContain('pitch: NAVIGATING_PITCH');
    expect(webSource).toContain('pitch: isNavigating ? NAVIGATING_PITCH : CRUISING_PITCH');
    expect(webSource).not.toContain('pitch: 0');
    expect(webSource).toContain("bearing: 0");
    expect(webSource).toContain('NOTIFICATION AREA');
    expect(webSource).not.toContain('styles.radarRange');
  });

  it('uses squared flashing-light marks for police and camera glyphs for fixed cameras', () => {
    expect(source).toMatch(/policeSquare:[\s\S]*?borderRadius: radii\.sm,/);
    expect(source).toContain('Camera as CameraIcon');
    expect(source).toContain('<CameraIcon size={20}');
    expect(source).toMatch(/cameraSquare:[\s\S]*?borderRadius: radii\.sm,/);
    expect(webSource).toContain('Fixed speed camera');
    expect(webSource).toContain('cameraLens');
  });
});
