"""Overlay crisp Impact-font meme captions (top and/or bottom) onto a PNG image."""
import io
import os
import sys
import textwrap
from PIL import Image, ImageDraw, ImageFont


def load_font(size: int):
    for candidate in (
        r"C:\Windows\Fonts\impact.ttf",
        r"C:\Windows\Fonts\arialbd.ttf",
        r"C:\Windows\Fonts\segoeui.ttf",
    ):
        if os.path.exists(candidate):
            try:
                return ImageFont.truetype(candidate, size=size)
            except Exception:
                pass
    return ImageFont.load_default()


def draw_block(draw: ImageDraw.ImageDraw, img_w: int, img_h: int, text: str, position: str):
    clean = " ".join(text.strip().split()).upper()
    if not clean:
        return

    font_size = max(28, int(img_w / 12.5))
    if len(clean) > 36:
        font_size = max(24, int(img_w / 15.5))
    font = load_font(font_size)

    # Estimate max chars per line so wrapped text stays comfortably inside margins
    avg_char_w = max(10, font_size * 0.54)
    max_chars = max(12, int((img_w * 0.9) / avg_char_w))
    lines = textwrap.wrap(clean, width=max_chars) or [clean]

    stroke = max(3, int(font_size / 11))
    line_heights = []
    line_widths = []
    for line in lines:
        bbox = draw.textbbox((0, 0), line, font=font, stroke_width=stroke)
        line_widths.append(bbox[2] - bbox[0])
        line_heights.append((bbox[3] - bbox[1]) + int(font_size * 0.18))

    total_h = sum(line_heights)
    margin_y = max(18, int(img_h * 0.035))
    y = margin_y if position == "top" else max(margin_y, img_h - total_h - margin_y)

    for line, lw, lh in zip(lines, line_widths, line_heights):
        x = max(10, int((img_w - lw) / 2))
        draw.text(
            (x, y),
            line,
            font=font,
            fill=(255, 255, 255, 255),
            stroke_width=stroke,
            stroke_fill=(0, 0, 0, 255),
        )
        y += lh


def main():
    top = sys.argv[1] if len(sys.argv) > 1 else ""
    bottom = sys.argv[2] if len(sys.argv) > 2 else ""
    raw = sys.stdin.buffer.read()
    with Image.open(io.BytesIO(raw)).convert("RGBA") as img:
        draw = ImageDraw.Draw(img)
        if top.strip():
            draw_block(draw, img.width, img.height, top, "top")
        if bottom.strip():
            draw_block(draw, img.width, img.height, bottom, "bottom")
        out = io.BytesIO()
        img.convert("RGB").save(out, format="PNG")
        sys.stdout.buffer.write(out.getvalue())


if __name__ == "__main__":
    main()
