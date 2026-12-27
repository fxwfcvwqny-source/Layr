# Builds the file type icons: the unchanged Layr symbol (build/icon-transparent.ico / .png) with a type tag bottom right.
# Writes build/file-{pdf,md,docx}.ico (16..256) and the Store logos build/appx/File{Pdf,Md,Docx}*.png.
# Usage: python3 build/make-file-icons.py [preview.png]   (needs Pillow and the Inter ExtraBold font)
import io, struct, sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).resolve().parent
SRC = Image.open(HERE / 'icon-transparent.png').convert('RGBA')
ICO = Image.open(HERE / 'icon-transparent.ico')
FONT = '/usr/share/fonts/opentype/inter/Inter-ExtraBold.otf'
SIZES = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]
TYPES = {'pdf': ('PDF', 'P', (200, 32, 38)), 'md': ('MD', 'M', (8, 112, 104)), 'docx': ('DOCX', 'W', (28, 78, 190))}
WHITE = (255, 255, 255, 255)
S = 8  # supersampling of the tag
# 5x7 pixel letters for the small sizes
GLYPHS = {'P': '11110 10001 10001 11110 10000 10000 10000', 'D': '11110 10001 10001 10001 10001 10001 11110',
          'F': '11111 10000 10000 11110 10000 10000 10000', 'M': '10001 11011 10101 10101 10001 10001 10001',
          'O': '01110 10001 10001 10001 10001 10001 01110', 'C': '01110 10001 10000 10000 10000 10001 01110',
          'X': '10001 01010 01010 00100 01010 01010 10001', 'W': '10001 10001 10001 10101 10101 11011 10001'}


def symbol(n):  # the original artwork: the hand-tuned ico frame where there is one
    if (n, n) in ICO.info['sizes']:
        ICO.size = (n, n)
        return ICO.copy().convert('RGBA')
    return SRC.resize((n, n), Image.LANCZOS)


def rect(im, x0, y0, x1, y1, r, fill):
    layer = Image.new('RGBA', (im.width * S, im.height * S))
    ImageDraw.Draw(layer).rounded_rectangle([x0 * S, y0 * S, x1 * S - 1, y1 * S - 1], r * S, fill=fill)
    im.alpha_composite(layer.resize(im.size, Image.BOX))


def pixels(im, text, x, y, bold):
    for ch in text:
        for j, row in enumerate(GLYPHS[ch].split()):
            for i, bit in enumerate(row):
                if bit == '1':
                    im.putpixel((x + i, y + j), WHITE)
                    if bold:
                        im.putpixel((x + i + 1, y + j), WHITE)
        x += 6 + bold


def icon(kind, n):
    label, letter, color = TYPES[kind]
    im = symbol(n)
    if n <= 24:  # one letter
        side = {16: 9, 20: 11, 24: 13}[n]
        o = n - side
        rect(im, o - 1, o - 1, n, n, 2, WHITE)
        rect(im, o, o, n, n, 1.5, color)
        pixels(im, letter, o + (side - 5) // 2, o + (side - 7) // 2, False)
    elif n <= 48:  # pixel letters
        k, r, th = {32: (1, 2, 13), 40: (1, 2, 13), 44: (1, 2, 13), 48: (1, 3, 15)}[n]
        bold = n == 48 and kind != 'docx'
        width = len(label) * (6 + bold) - 1
        tw = {48: {'pdf': 31, 'md': 27, 'docx': 38}}.get(n, {'pdf': 23, 'md': 21, 'docx': 28})[kind]
        e = n - k
        rect(im, e - tw - k, e - th - k, n, n, r + k, WHITE)
        rect(im, e - tw, e - th, e, e, r, color)
        pixels(im, label, e - tw + (tw - width) // 2, e - th + (th - 7) // 2, bold)
    else:  # outline font, proportions of the 256 px design
        f = n / 256
        tw, th, k, r = {'pdf': 148, 'md': 124, 'docx': 186}[kind] * f, 80 * f, 8 * f, 18 * f
        e = n - k
        rect(im, e - tw - k, e - th - k, n, n, r + k, WHITE)
        rect(im, e - tw, e - th, e, e, r, color)
        layer = Image.new('RGBA', (n * S, n * S))
        d = ImageDraw.Draw(layer)
        font = ImageFont.truetype(FONT, int(56 * f * S))
        b = d.textbbox((0, 0), label, font=font)
        d.text(((e - tw / 2) * S - (b[0] + b[2]) / 2, (e - th / 2) * S - (b[1] + b[3]) / 2), label, font=font, fill=WHITE)
        im.alpha_composite(layer.resize((n, n), Image.LANCZOS))
    return im


def png(im):
    buf = io.BytesIO()
    im.save(buf, 'PNG', optimize=True)
    return buf.getvalue()


for kind in TYPES:  # ico with PNG-compressed entries, like icon-transparent.ico
    frames = [png(icon(kind, n)) for n in SIZES]
    head, offset = struct.pack('<HHH', 0, 1, len(frames)), 6 + 16 * len(frames)
    for n, data in zip(SIZES, frames):
        head += struct.pack('<BBBBHHII', n % 256, n % 256, 0, 0, 1, 32, len(data), offset)
        offset += len(data)
    (HERE / f'file-{kind}.ico').write_bytes(head + b''.join(frames))

for kind, name in (('pdf', 'FilePdf'), ('md', 'FileMd'), ('docx', 'FileDocx')):  # Store (PDF: added to the manifest by appx-manifest.cjs)
    (HERE / 'appx' / f'{name}.png').write_bytes(png(icon(kind, 44)))
    for n in (16, 24, 32, 48, 256):
        for suffix in ('', '_altform-unplated'):
            (HERE / 'appx' / f'{name}.targetsize-{n}{suffix}.png').write_bytes(png(icon(kind, n)))

if len(sys.argv) > 1:  # preview: all sizes on light and dark, small ones also enlarged
    small = [16, 20, 24, 32]
    width = max(sum(SIZES) + 12 * len(SIZES) + 12, 3 * (sum(n * 5 + 8 for n in small) + 16) + 12)
    row, zoom = 280, 32 * 5 + 24
    sheet = Image.new('RGB', (width, (row * 3 + zoom) * 2), 'white')
    for half, bg in enumerate(((255, 255, 255), (26, 26, 26))):
        top = half * (row * 3 + zoom)
        sheet.paste(bg, (0, top, width, top + row * 3 + zoom))
        for i, kind in enumerate(TYPES):
            x = 12
            for n in SIZES:
                im = icon(kind, n)
                sheet.paste(im, (x, top + i * row + 12 + 256 - n), im)
                x += n + 12
        x = 12
        for kind in TYPES:
            for n in small:
                im = icon(kind, n).resize((n * 5, n * 5), Image.NEAREST)
                sheet.paste(im, (x, top + 3 * row + 12), im)
                x += n * 5 + 8
            x += 16
    sheet.save(sys.argv[1])
print('wrote file icons')
