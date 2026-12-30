"""Build the Mini variant in an isolated tree, preserving the local NES fork."""
import argparse
import hashlib
from pathlib import Path
import shutil
import subprocess

HERE = Path(__file__).resolve().parent
PROJECT = HERE.parent
DEFAULT = PROJECT / '.import' / 'mini-core'


def palette(source, dest):
    rgb = source.read_bytes()
    if hashlib.sha256(rgb).hexdigest() != '7aac8d63d25dacf445266c020b048dd961139ed15b29e50b943e3a4877f103a8':
        raise ValueError('Expected the 192-byte NES Classic.pal from MiSTer')
    colors = ["24'h" + rgb[n:n+3].hex() for n in range(0, 192, 3)]
    dest.write_text("wire [23:0] pal_classic_lut[64] = '{\n" +
                    ',\n'.join('    ' + ', '.join(colors[n:n+8]) for n in range(0, 64, 8)) +
                    '\n};\n', encoding='ascii')


def prepare(root, pal, out):
    if out.exists():
        raise FileExistsError('Choose an empty build location: ' + str(out))
    if not (root / 'NES.qpf').exists() or root in out.parents:
        raise ValueError('Expected a separate NES_MiSTer source directory')
    out.mkdir(parents=True)
    for folder in ('rtl', 'sys', 'tests'):
        shutil.copytree(root / folder, out / folder)
    for name in ('NES.qpf', 'NES.qsf', 'NES.sdc', 'NES.srf', 'NES.sv', 'files.qip', 'COPYING'):
        shutil.copy2(root / name, out / name)
    # Normalize only the touched files before applying the source changes.
    for name in ('NES.sv', 'rtl/nes.v', 'rtl/ppu.sv', 'rtl/video.sv', 'rtl/composite_board.sv', 'files.qip', 'sys/osd.v',
                 'sys/sys_top.v'):
        path = out / name
        path.write_bytes(path.read_bytes().replace(b'\r\n', b'\n'))
    subprocess.run(['git', 'apply', '--whitespace=nowarn', str(HERE / 'classic-mini.patch')],
                   cwd=out, check=True)
    shutil.copy2(HERE / 'mini_frame.sv', out / 'rtl')
    shutil.copy2(HERE / 'mini_video.sv', out / 'rtl')
    palette(pal, out / 'mini_palette.svh')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('palette', type=Path)
    parser.add_argument('--out', default=DEFAULT, type=Path)
    args = parser.parse_args()
    prepare(args.source.resolve(), args.palette, args.out.resolve())
