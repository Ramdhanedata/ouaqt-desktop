#!/bin/sh
# Diwan's icons, made from the Diwan logo on ouaqt.com (components/product-logo.tsx),
# the same way as Mizan's, so the two apps look like one family.
#   sh build/logo/make-icons.sh      (needs rsvg-convert and ImageMagick)
set -e
cd "$(dirname "$0")/.."
SVG=logo/diwan.svg
T=$(mktemp -d)
# macOS: the tile sits inside Apple's grid (824 of 1024) with a soft shadow, like the Dock's other icons.
rsvg-convert -w 824 -h 824 "$SVG" -o $T/824.png
convert -size 1024x1024 xc:none \( $T/824.png -background "#0B2540" -shadow 40x12+0+10 \) -geometry +80+86 -composite $T/824.png -geometry +100+90 -composite icon.png
# Windows: the tile fills its square, as Windows icons do.
for s in 16 24 32 48 64 128 256; do rsvg-convert -w $s -h $s "$SVG" -o $T/$s.png; done
convert $T/16.png $T/24.png $T/32.png $T/48.png $T/64.png $T/128.png $T/256.png icon.ico
# The same pair for the running app (window, taskbar, Dock, shortcuts): electron/icon.ts.
cp icon.png trade-icons/diwan.png
cp icon.ico trade-icons/diwan.ico
rm -rf $T
echo "icons made"
# The phone app (web/phone): a full square, because the phone cuts its own
# rounded corners (iPhone) or circle (Android) out of it.
for s in 180 192 512; do rsvg-convert -w $s -h $s logo/diwan-square.svg -o ../web/phone/public/icons/diwan-$s.png; done
echo "phone icons made"
