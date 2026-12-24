# echo icon — Curious / Daylight

Selected direction: Fold refinement 03 (Curious), color study 05 (Daylight).

Source artwork: `echo-daylight-v1.png`. Generated with the built-in image generation tool using the selected color study as reference.

## Application integration

`apps/desktop/build/` contains committed ICNS (macOS), ICO (Windows), PNG sizes (Linux), and runtime PNG icons. The main process imports runtime icons through electron-vite's `?asset` handling so they are included in both development and packaged builds. macOS development uses the padded PNG in the Dock; packaged macOS uses ICNS.

Regenerate from the source artwork with Python and Pillow:

```sh
python3 -m venv /tmp/echo-icon-tools
/tmp/echo-icon-tools/bin/pip install Pillow==12.3.0
/tmp/echo-icon-tools/bin/python apps/desktop/scripts/generate-icons.py
```

Ordinary builds do not need Pillow. The conversion preserves the artwork and applies rounded corners and platform padding. Generated files are committed so every platform can package directly.

Palette targets (generated shading is not color-calibrated):

| Role | Color |
| --- | --- |
| Background | `#EDEAF5` |
| Hood | `#414064` |
| Echo | `#B7AAD8` |
| Face aperture | `#171625` |
| Eyes | `#FFFDF7` |

Keep the tilted folded hood, two light oval eyes within the dark opening, zigzag ribbon body, and single faceless trailing echo.

The square background is opaque and extends to the edges so platform masks can be applied during icon packaging.

## Generation prompt

Use case: logo-brand.
Asset type: final standalone square app icon artwork for echo.
Edit/reference input: use ONLY the bottom-middle tile labeled "05 / Daylight" in the most recent color studies contact sheet. The user has selected this exact design and palette. Extract and faithfully finish that icon as a SINGLE large square image, no contact sheet, labels or typography.
Preserve exactly the selected character: the Curious slightly tilted folded hood, dark indigo face aperture with two white oval eyes, soft angular zigzag ribbon body ending in one tapered lower point, and one faceless lavender offset echo to the upper right. Preserve the shape, proportions, placement of eyes, pose, number and geometry of folds, and echo position from that bottom-middle tile. No redesign. The echo has no eyes.
Palette: pale lavender background base #EDEAF5; foreground hood and folded body muted dark indigo base #414064 with restrained soft violet shading on folded surfaces; rear echo soft lavender #B7AAD8; face aperture deepest indigo #171625; eyes warm white #FFFDF7. Smooth clean surfaces, beautiful subtle paper-fold shading, crisp edges, readable silhouette.
Composition: square high resolution 1024x1024 or larger. The pale lavender BACKGROUND FILLS THE ENTIRE SQUARE EDGE TO EDGE, opaque with square canvas corners (platform mask applied later). No outer margin, no ivory board, no existing rounded tile border. Keep the foreground spirit and its echo comfortably within the central 78 percent of canvas, centered together as one visual unit, matching the reference. No outlines, metal, additional decoration, grain, text, digits, swatches, watermark, new appendages, scalloped ghost hem, terminal symbols. Make the single selected icon ready to be used as source artwork.
