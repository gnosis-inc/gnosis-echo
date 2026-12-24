"""Convert the approved artwork to platform icons (requires Pillow).

Run from any directory: python3 apps/desktop/scripts/generate-icons.py
Generated files are committed; ordinary builds do not require Python/Pillow.
"""

from pathlib import Path

from PIL import Image, ImageDraw, ImageOps


DESKTOP = Path(__file__).resolve().parents[1]
SOURCE = DESKTOP.parents[1] / "design/echo-icon/echo-daylight-v1.png"
OUTPUT = DESKTOP / "build"


def tile(source: Image.Image, inset: int) -> Image.Image:
    # Supersample the platform mask so small icon edges remain smooth.
    scale = 2
    side = (1024 - inset * 2) * scale
    artwork = source.resize((side, side), Image.Resampling.LANCZOS)
    mask = Image.new("L", (side, side), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        (0, 0, side - 1, side - 1), radius=side * 0.225, fill=255
    )
    artwork.putalpha(mask)
    canvas = Image.new("RGBA", (1024 * scale, 1024 * scale))
    canvas.alpha_composite(artwork, (inset * scale, inset * scale))
    return canvas.resize((1024, 1024), Image.Resampling.LANCZOS)


def monochrome(icon: Image.Image) -> Image.Image:
    # Development builds use a black-and-white copy so they never look like the installed app.
    gray = ImageOps.grayscale(icon).convert("RGBA")
    gray.putalpha(icon.getchannel("A"))
    return gray


def main() -> None:
    OUTPUT.mkdir(parents=True, exist_ok=True)
    with Image.open(SOURCE) as image:
        source = image.convert("RGBA")
    if source.width != source.height:
        raise ValueError("The approved icon artwork must be square")

    icon = tile(source, inset=32)
    icon.save(OUTPUT / "icon.png")
    icon.save(
        OUTPUT / "icon.ico",
        sizes=[(size, size) for size in (16, 24, 32, 48, 64, 128, 256)],
    )

    # macOS ICNS does not apply a mask automatically. Match the Dock's inset.
    mac_icon = tile(source, inset=100)
    mac_icon.save(OUTPUT / "icon-mac.png")
    mac_icon.save(OUTPUT / "icon.icns")

    linux_icons = OUTPUT / "icons"
    linux_icons.mkdir(exist_ok=True)
    for size in (16, 32, 48, 64, 128, 256, 512, 1024):
        icon.resize((size, size), Image.Resampling.LANCZOS).save(
            linux_icons / f"{size}x{size}.png"
        )
    dev = OUTPUT / "dev"
    dev.mkdir(exist_ok=True)
    monochrome(icon).save(dev / "icon.png")
    monochrome(mac_icon).save(dev / "icon-mac.png")
    print(f"Generated platform icons in {OUTPUT}")


if __name__ == "__main__":
    main()
