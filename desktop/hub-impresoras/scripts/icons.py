"""
Los íconos de HUB Impresoras, a partir del logo de HUB (public/hub-logo.png). Se corre a mano cuando cambian
(los archivos que salen quedan en assets/, en el repo):

    python3 desktop/hub-impresoras/scripts/icons.py

Necesita Pillow. Dibuja en grande (1024 px) y achica, para que los bordes salgan suaves.
"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

HERE = Path(__file__).resolve().parent
APP = HERE.parent
ROOT = APP.parent.parent
OUT = APP / "assets"
OUT.mkdir(exist_ok=True)

FOREST = (32, 71, 58, 255)
FOREST_DARK = (22, 50, 40, 255)
FOREST_LIGHT = (49, 92, 75, 255)
CREAM = (245, 237, 215, 255)
PAPER = (255, 253, 247, 255)
SLOT = (9, 24, 18, 255)
RED = (229, 72, 52, 255)


def wordmark() -> Image.Image:
    """La palabra HUB! del logo, sin el «COFFEE & BAR» de arriba."""
    logo = Image.open(ROOT / "public" / "hub-logo.png").convert("RGBA")
    crop = logo.crop((0, 140, 968, logo.height))
    return crop.crop(crop.getbbox())


def tinted(image: Image.Image, color) -> Image.Image:
    solid = Image.new("RGBA", image.size, color)
    solid.putalpha(image.split()[3])
    return solid


def rounded(size, box, radius, fill):
    layer = Image.new("RGBA", size, (0, 0, 0, 0))
    ImageDraw.Draw(layer).rounded_rectangle(box, radius=radius, fill=fill)
    return layer


def vertical_gradient(size, top, bottom):
    w, h = size
    grad = Image.new("RGBA", size)
    draw = ImageDraw.Draw(grad)
    for y in range(h):
        t = y / max(1, h - 1)
        draw.line([(0, y), (w, y)], fill=tuple(int(top[i] + (bottom[i] - top[i]) * t) for i in range(4)))
    return grad


def app_icon() -> Image.Image:
    S = 1024
    canvas = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    # El fondo: crema, cuadrado redondeado.
    bg_mask = rounded((S, S), (40, 40, S - 40, S - 40), 210, (255, 255, 255, 255)).split()[3]
    bg = vertical_gradient((S, S), (247, 240, 222, 255), (236, 226, 200, 255))
    canvas.paste(bg, (0, 0), bg_mask)

    # El papel, saliendo de la ranura, con HUB! impreso.
    paper_box = (262, 150, S - 262, 700)
    shadow = rounded((S, S), (paper_box[0] + 6, paper_box[1] + 18, paper_box[2] + 6, paper_box[3] + 18), 14, (60, 45, 15, 90))
    canvas.alpha_composite(shadow.filter(ImageFilter.GaussianBlur(18)))
    teeth = 14
    width = paper_box[2] - paper_box[0]
    step = width / teeth
    # Borde cortado arriba: los dientes recortan el papel.
    cut = Image.new("L", (S, S), 0)
    ImageDraw.Draw(cut).rectangle(paper_box, fill=255)
    cut_draw = ImageDraw.Draw(cut)
    for i in range(teeth):
        x0 = paper_box[0] + i * step
        cut_draw.polygon(
            [(x0, paper_box[1] - 1), (x0 + step / 2, paper_box[1] + 22), (x0 + step, paper_box[1] - 1)],
            fill=0,
        )
    paper = Image.new("RGBA", (S, S), PAPER)
    paper.putalpha(cut)
    canvas.alpha_composite(paper)

    # HUB! en el papel.
    mark = tinted(wordmark(), FOREST)
    target_w = width - 96
    mark = mark.resize((target_w, round(mark.height * target_w / mark.width)), Image.LANCZOS)
    canvas.alpha_composite(mark, (paper_box[0] + 48, 252))
    # Renglones del tique.
    lines = ImageDraw.Draw(canvas)
    for index, (y, frac) in enumerate([(470, 0.78), (520, 0.56), (570, 0.68)]):
        w = (width - 120) * frac
        x0 = paper_box[0] + 60
        lines.rounded_rectangle((x0, y, x0 + w, y + 18), radius=9, fill=(32, 71, 58, 70 if index else 110))

    # La impresora.
    body_box = (150, 610, S - 150, 900)
    body_shadow = rounded((S, S), (body_box[0] + 10, body_box[1] + 30, body_box[2] - 10, body_box[3] + 26), 70, (18, 35, 28, 150))
    canvas.alpha_composite(body_shadow.filter(ImageFilter.GaussianBlur(26)))
    body_mask = rounded((S, S), body_box, 64, (255, 255, 255, 255)).split()[3]
    body = vertical_gradient((S, S), (53, 96, 78, 255), (24, 52, 41, 255))
    canvas.paste(body, (0, 0), body_mask)
    hl = ImageDraw.Draw(canvas)
    # Ranura.
    hl.rounded_rectangle((230, 640, S - 230, 672), radius=16, fill=SLOT)
    # Luz verde.
    glow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(glow).ellipse((728, 790, 788, 850), fill=(116, 224, 156, 160))
    canvas.alpha_composite(glow.filter(ImageFilter.GaussianBlur(16)))
    hl.ellipse((738, 800, 778, 840), fill=(116, 224, 156, 255))
    # Botón.
    hl.rounded_rectangle((246, 806, 396, 834), radius=14, fill=(255, 255, 255, 30))
    return canvas


def tray_icon(alert: bool) -> Image.Image:
    S = 256
    canvas = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    mask = rounded((S, S), (8, 8, S - 8, S - 8), 56, (255, 255, 255, 255)).split()[3]
    canvas.paste(vertical_gradient((S, S), (49, 96, 76, 255), (26, 58, 45, 255)), (0, 0), mask)
    draw = ImageDraw.Draw(canvas)
    # El tique: papel con dientes abajo y dos renglones.
    left, top, right, bottom = 70, 44, S - 70, 206
    cut = Image.new("L", (S, S), 0)
    cd = ImageDraw.Draw(cut)
    cd.rectangle((left, top, right, bottom), fill=255)
    teeth = 5
    step = (right - left) / teeth
    for i in range(teeth):
        x0 = left + i * step
        cd.polygon([(x0, bottom + 1), (x0 + step / 2, bottom - 20), (x0 + step, bottom + 1)], fill=0)
    paper = Image.new("RGBA", (S, S), CREAM)
    paper.putalpha(cut)
    canvas.alpha_composite(paper)
    draw.rounded_rectangle((left + 22, 78, right - 22, 100), radius=11, fill=FOREST)
    draw.rounded_rectangle((left + 22, 120, right - 44, 138), radius=9, fill=(32, 71, 58, 150))
    draw.rounded_rectangle((left + 22, 152, right - 32, 170), radius=9, fill=(32, 71, 58, 150))
    if alert:
        draw.ellipse((150, 2, 254, 106), fill=(255, 255, 255, 255))
        draw.ellipse((164, 16, 240, 92), fill=RED)
    return canvas


def tray_template(alert: bool) -> Image.Image:
    """Para la barra de la Mac (solo desarrollo): negro con transparencia."""
    S = 64
    canvas = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    draw = ImageDraw.Draw(canvas)
    draw.rounded_rectangle((14, 6, 50, 54), radius=4, fill=(0, 0, 0, 255))
    draw.rectangle((20, 16, 44, 20), fill=(0, 0, 0, 0))
    draw.rectangle((20, 26, 38, 29), fill=(0, 0, 0, 0))
    draw.rectangle((20, 34, 42, 37), fill=(0, 0, 0, 0))
    if alert:
        draw.ellipse((40, 0, 62, 22), fill=(0, 0, 0, 255))
    return canvas


def main():
    icon = app_icon()
    icon.resize((512, 512), Image.LANCZOS).save(OUT / "icon.png")
    icon.resize((256, 256), Image.LANCZOS).save(
        OUT / "icon.ico", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
    )
    for alert, name in ((False, "tray"), (True, "tray-alert")):
        tray = tray_icon(alert)
        tray.resize((64, 64), Image.LANCZOS).save(
            OUT / f"{name}.ico", sizes=[(16, 16), (20, 20), (24, 24), (32, 32), (40, 40), (48, 48), (64, 64)]
        )
        tray.resize((64, 64), Image.LANCZOS).save(OUT / f"{name}.png")
    for alert, name in ((False, "trayTemplate"), (True, "trayAlertTemplate")):
        big = tray_template(alert)
        big.resize((32, 32), Image.LANCZOS).save(OUT / f"{name}@2x.png")
        big.resize((16, 16), Image.LANCZOS).save(OUT / f"{name}.png")
    mark = wordmark()
    mark.resize((round(mark.width * 96 / mark.height), 96), Image.LANCZOS).save(OUT / "hub-wordmark.png")
    print("Listo:", ", ".join(sorted(p.name for p in OUT.iterdir())))


if __name__ == "__main__":
    main()
