import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '../../..');
const source = (relative: string) => fs.readFileSync(path.join(root, relative), 'utf8');

describe('Navigate mode feature flag', () => {
  const originalFlag = process.env.EXPO_PUBLIC_ENABLE_NAVIGATE;

  afterEach(() => {
    if (originalFlag === undefined) delete process.env.EXPO_PUBLIC_ENABLE_NAVIGATE;
    else process.env.EXPO_PUBLIC_ENABLE_NAVIGATE = originalFlag;
    jest.resetModules();
  });

  it('is off unless explicitly enabled', () => {
    delete process.env.EXPO_PUBLIC_ENABLE_NAVIGATE;
    jest.isolateModules(() => {
      expect(require('../featureFlags').NAVIGATE_MODE_ENABLED).toBe(false);
    });
  });

  it('can be turned back on for a dev build', () => {
    process.env.EXPO_PUBLIC_ENABLE_NAVIGATE = '1';
    jest.isolateModules(() => {
      expect(require('../featureFlags').NAVIGATE_MODE_ENABLED).toBe(true);
    });
  });

  it('gates every Navigate entry point and nav-only surface on the flag', () => {
    const app = source('App.tsx');
    const drive = source('src/screens/DriveScreen.tsx');

    // Stage 4: destination search is always available (Cruise hands off
    // to the driver's nav app). Only Navigate's own route options stay
    // behind the flag - with it off, a pick goes to onPick (handoff).
    expect(app).toContain('onOpenSearch={() => setShowNavigationSearch(true)}');
    expect(app).toMatch(/onPick=\{\s*NAVIGATE_MODE_ENABLED\s*\?\s*undefined/);
    expect(drive).toContain("state.status !== 'idle') && NAVIGATE_MODE_ENABLED");
    expect(drive).toMatch(/isNavigating =\s*NAVIGATE_MODE_ENABLED &&/);
    expect(drive).toMatch(/NAVIGATE_MODE_ENABLED \? \(\s*<View onLayout[\s\S]*?<NavigationStatusBar/);
  });
});
