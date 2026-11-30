"""Renders every Shotgun logo asset from the radar-ping geometry in
design-reference/brand/shotgun-icon.svg (1024 box: navy tile rx 228, rings
r300 @0.45 and r186 @0.72 stroke 44, teal dot r88, amber dot r62 at 726,300).

Dev-only tool (Pillow). Run from the repo root:
    python scripts/brand/render_brand_assets.py
Outputs go to assets/brand/ (app) and assets/store/ (store listings).
"""
import os
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
BRAND = os.path.join(ROOT, 'assets', 'brand')
STORE = os.path.join(ROOT, 'assets', 'store')
FONTS = os.path.join(ROOT, 'node_modules', '@expo-google-fonts', 'plus-jakarta-sans')

BASE = (0x0B, 0x12, 0x20)
SURFACE = (0x15, 0x1E, 0x2E)
TEXT = (0xF4, 0xF7, 0xFA)
TAGLINE = (0x9A, 0xA8, 0xBC)
TEAL = (0x00, 0xE5, 0xD6)
AMBER = (0xFF, 0xB5, 0x47)
SS = 4  # supersample factor


def blend(rgb, a, under):
    return tuple(round(c * a + u * (1 - a)) for c, u in zip(rgb, under))


def ping(size, *, tile=None, tile_radius=True, scale=1.0, mono=None):
    """The mark in a size x size canvas. tile: background RGB (None =
    transparent). scale shrinks the mark about the centre (adaptive-icon
    safe zone). mono: draw everything in this one RGBA colour."""
    n = size * SS
    k = n / 1024.0
    im = Image.new('RGBA', (n, n), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    if tile is not None:
        if tile_radius:
            d.rounded_rectangle([0, 0, n - 1, n - 1], radius=228 * k, fill=tile + (255,))
        else:
            d.rectangle([0, 0, n, n], fill=tile + (255,))
    c = n / 2
    s = k * scale

    def P(x, y):
        return c + (x - 512) * s, c + (y - 512) * s

    def ring(r, opacity):
        if mono is not None:
            col = mono
        elif tile is not None:
            col = blend(TEAL, opacity, tile) + (255,)
        else:
            col = TEAL + (round(255 * opacity),)
        w = 44 * s
        x, y = P(512, 512)
        d.ellipse([x - r * s - w / 2, y - r * s - w / 2, x + r * s + w / 2, y + r * s + w / 2], outline=col, width=round(w))

    def dot(cx, cy, r, rgb):
        col = mono if mono is not None else rgb + (255,)
        x, y = P(cx, cy)
        d.ellipse([x - r * s, y - r * s, x + r * s, y + r * s], fill=col)

    ring(300, 0.45)
    ring(186, 0.72)
    dot(512, 512, 88, TEAL)
    if mono is not None:
        # Knock a gap around the alert dot so it still reads as its own dot
        # in a one-colour silhouette.
        x, y = P(726, 300)
        g = 62 * s + 22 * s
        d.ellipse([x - g, y - g, x + g, y + g], fill=(0, 0, 0, 0))
    dot(726, 300, 62, AMBER)
    return im.resize((size, size), Image.LANCZOS)


def font(weight_dir, file, px):
    return ImageFont.truetype(os.path.join(FONTS, weight_dir, file), px)


def save(im, folder, name, opaque=False):
    os.makedirs(folder, exist_ok=True)
    if opaque:
        im = im.convert('RGB')
    im.save(os.path.join(folder, name), optimize=True)
    print('wrote', os.path.relpath(os.path.join(folder, name), ROOT), im.size)


def feature_graphic():
    w, h = 1024, 500
    im = Image.new('RGB', (w * SS, h * SS), BASE)
    icon = ping(300 * SS, tile=SURFACE)
    im.paste(icon, (90 * SS, 100 * SS), icon)
    d = ImageDraw.Draw(im)
    d.text((440 * SS, 150 * SS), 'shotgun', font=font('800ExtraBold', 'PlusJakartaSans_800ExtraBold.ttf', 128 * SS), fill=TEXT)
    d.text((446 * SS, 300 * SS), 'Always in your sights', font=font('500Medium', 'PlusJakartaSans_500Medium.ttf', 40 * SS), fill=TAGLINE)
    return im.resize((w, h), Image.LANCZOS)


if __name__ == '__main__':
    # App icon: iOS wants a full-bleed opaque square (iOS rounds it).
    save(ping(1024, tile=SURFACE, tile_radius=False), BRAND, 'app-icon.png', opaque=True)
    # Android adaptive: mark only, shrunk into the 66dp safe zone; the
    # #151E2E background is set as a colour in app.config.js.
    save(ping(1024, scale=0.86), BRAND, 'adaptive-foreground.png')
    save(ping(1024, scale=0.86, mono=(255, 255, 255, 255)), BRAND, 'adaptive-monochrome.png')
    # Splash: the bare mark on #0B1220 (set in app.config.js). Android 12+
    # crops splash icons to a circle, which cut the tile's corners, so no
    # tile - scaled to sit inside that circle.
    save(ping(1024, scale=0.85), BRAND, 'splash-icon.png')
    # Android status-bar icon: plain white silhouette (Android tints it).
    save(ping(96, scale=1.45, mono=(255, 255, 255, 255)), BRAND, 'notification-icon.png')
    # Web favicon / admin pages.
    save(ping(48, tile=SURFACE), BRAND, 'favicon.png')
    # Colour mark with no tile: in-app use, Live Activity compact icon,
    # Android "Riding shotgun" bubble.
    save(ping(256, scale=1.45), BRAND, 'ping-mark.png')
    # Store listings.
    save(ping(1024, tile=SURFACE, tile_radius=False), STORE, 'app-store-icon-1024.png', opaque=True)
    save(ping(512, tile=SURFACE, tile_radius=False), STORE, 'play-icon-512.png', opaque=True)
    save(feature_graphic(), STORE, 'play-feature-graphic-1024x500.png', opaque=True)
