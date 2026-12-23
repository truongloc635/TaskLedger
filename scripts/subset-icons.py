"""Cắt gọn font icon Material Symbols chỉ còn các icon giao diện đang dùng (giao diện 2.0).

Chạy lại MỖI KHI thêm icon mới vào code (test client/test/components/icons.test.js sẽ báo nếu quên):
    pip install fonttools brotli     (một lần)
    python scripts/subset-icons.py

Vì sao phải làm: font đầy đủ (npm material-symbols) nặng khoảng 4 MB, chứa hơn 3000 icon, trong khi giao
diện chỉ dùng vài chục. Ai mở trang lần đầu cũng phải tải đủ 4 MB.

Vì sao không cắt kiểu thường (giữ ký tự a-z): font vẽ icon bằng LIGATURE, gõ chữ "lock" thì hiện ổ khóa.
Giữ a-z là giữ luôn mọi tổ hợp chữ, tức là giữ cả 3000 icon. Nên script:
  1. đọc bảng ligature (GSUB) để biết tên icon nào ra hình (glyph) nào, rồi tra mã Unicode riêng của
     hình đó (mỗi icon có một mã trong vùng dùng riêng, ví dụ lock = U+E897);
  2. chỉ giữ các mã của icon đang dùng, BỎ hẳn ligature; component Icon hiện icon bằng mã Unicode;
  3. ghim độ đậm 400, độ dày GRAD 0, cỡ quang học 24 (giao diện chỉ dùng mức này), nhưng GIỮ trục FILL
     vì lớp icon-fill (icon tô đặc) dùng font-variation-settings 'FILL' 1.

Ra hai file (đều commit vào repo):
  client/src/assets/material-symbols-subset.woff2   font đã cắt
  client/src/components/iconCodepoints.json          tên icon -> mã Unicode
"""
import json
import re
import sys
from pathlib import Path

from fontTools.subset import Options, Subsetter
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

ROOT = Path(__file__).resolve().parent.parent
SOURCE_FONT = ROOT / "node_modules" / "material-symbols" / "material-symbols-outlined.woff2"
OUTPUT_FONT = ROOT / "client" / "src" / "assets" / "material-symbols-subset.woff2"
OUTPUT_MAP = ROOT / "client" / "src" / "components" / "iconCodepoints.json"
CLIENT_SOURCE = ROOT / "client" / "src"

# Mọi chuỗi trong nháy đơn hay kép dạng tên icon (chữ thường, số, gạch dưới). Bắt thừa vài chữ thường
# như 'ok', 'bad' cũng không sao: chỉ giữ những chuỗi TRÙNG tên một icon có thật trong font.
STRING_LITERAL = re.compile(r"""['"]([a-z][a-z0-9_]*)['"]""")


def ligature_name_to_glyph(font):
    """Đọc bảng GSUB: tên icon (ghép từ các ký tự) -> tên glyph hình icon."""
    char_of_glyph = {glyph: chr(code) for code, glyph in font.getBestCmap().items()}
    name_to_glyph = {}
    for lookup in font["GSUB"].table.LookupList.Lookup:
        for subtable in lookup.SubTable:
            # LookupType 7 là "extension": bảng thật nằm bên trong ExtSubTable.
            if lookup.LookupType == 7:
                subtable = subtable.ExtSubTable
            if subtable.LookupType != 4:  # 4 = ligature substitution
                continue
            for first_glyph, ligatures in subtable.ligatures.items():
                for ligature in ligatures:
                    glyphs = [first_glyph, *ligature.Component]
                    if all(glyph in char_of_glyph for glyph in glyphs):
                        name = "".join(char_of_glyph[glyph] for glyph in glyphs)
                        name_to_glyph[name] = ligature.LigGlyph
    return name_to_glyph


def used_icon_candidates():
    names = set()
    for source_file in CLIENT_SOURCE.rglob("*"):
        if source_file.suffix in (".js", ".jsx"):
            names.update(STRING_LITERAL.findall(source_file.read_text(encoding="utf-8")))
    return names


def main():
    # Terminal Windows mặc định không in được tiếng Việt (cp1252): ép stdout sang UTF-8.
    sys.stdout.reconfigure(encoding="utf-8")
    font = TTFont(SOURCE_FONT)
    name_to_glyph = ligature_name_to_glyph(font)
    code_of_glyph = {}
    for code, glyph in font.getBestCmap().items():
        if code >= 0xE000:  # chỉ lấy mã vùng dùng riêng của icon, bỏ qua ký tự chữ thường
            code_of_glyph.setdefault(glyph, code)

    used_names = sorted(name for name in used_icon_candidates() if name in name_to_glyph)
    codepoints = {}
    for name in used_names:
        glyph = name_to_glyph[name]
        if glyph not in code_of_glyph:
            sys.exit(f"Icon {name} không có mã Unicode riêng trong font")
        codepoints[name] = code_of_glyph[glyph]

    # Cắt trước rồi mới ghim trục: font nhỏ đi thì bước ghim trục chạy nhanh hơn nhiều.
    options = Options()
    options.flavor = "woff2"
    options.layout_features = []  # bỏ ligature: không còn cần, giữ lại thì lại kéo theo mọi icon
    options.notdef_outline = True
    subsetter = Subsetter(options=options)
    subsetter.populate(unicodes=sorted(set(codepoints.values())))
    subsetter.subset(font)
    font = instantiateVariableFont(font, {"wght": 400, "GRAD": 0, "opsz": 24})
    font.flavor = "woff2"

    OUTPUT_FONT.parent.mkdir(parents=True, exist_ok=True)
    font.save(OUTPUT_FONT)
    OUTPUT_MAP.write_text(
        json.dumps({name: f"{code:x}" for name, code in codepoints.items()}, indent=2) + "\n",
        encoding="utf-8",
    )
    size_kb = OUTPUT_FONT.stat().st_size / 1024
    print(f"Giữ {len(codepoints)} icon, font còn {size_kb:.1f} KB -> {OUTPUT_FONT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
