# Builds assets/icon.png (256 px) and assets/icon.ico (16–256 px) from assets/icon-1024.png
# (rendered by scripts/render-art.js). Requires Pillow.
from pathlib import Path
from PIL import Image

assets = Path(__file__).resolve().parent.parent / "assets"
src = Image.open(assets / "icon-1024.png").convert("RGBA")
src.resize((256, 256), Image.LANCZOS).save(assets / "icon.png")
sizes = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
src.save(assets / "icon.ico", sizes=sizes)
print("corner alpha:", src.getpixel((2, 2))[3], "| wrote icon.png, icon.ico")
