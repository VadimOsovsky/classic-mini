"""Install extra games and covers, then optionally retire verified MiSTer copies."""
import argparse
import json
from pathlib import Path

if __package__:
    from . import import_games as stock, mini_assets, mini_usb, nes_pal
else:
    import import_games as stock, mini_assets, mini_usb, nes_pal


def verified_copies(model, lib=stock.LIB, root=stock.ROOT):
    """Verify all sources first. Never enumerate the user's general NES library."""
    stock.install(stock.read_console(model), lib, model=model)
    entries = json.loads((lib / (model + '.json')).read_text())
    copies = {}
    for item in entries.values():
        copies[root / stock.MODELS[model][1] / item['file']] = item['sha256']
        copies[lib / 'originals' / model / item['source']] = item['original']
    extras = {'world.nes': mini_usb.WORLD_SHA}
    if model == 'nes' and (lib / nes_pal.MANIFEST).exists():
        for key in nes_pal.EUROPE:
            name, _, digest = mini_usb.entry(model, 'CLV-P-' + key, True, lib)
            copies[root / nes_pal.FOLDER / name] = digest
            extras[f'CLV-P-{key}.nes'] = digest
    command = f'cd {mini_usb.EXTRAS}/{model}; sha256sum ' + ' '.join(extras)
    lines = mini_usb.transfer(model, command, timeout=30).decode().splitlines()
    if {name: digest for digest, name in (line.split() for line in lines)} != extras:
        raise ValueError('Extra games on Mini differ')
    manifest = json.loads((lib / f'assets-{model}.json').read_text())
    mini_assets.read_covers(model, manifest)
    for path, digest in manifest.items():
        copies[lib / 'web/mini' / path] = digest
    existing = {}
    for path, digest in copies.items():
        if path.exists():
            if path.is_symlink() or stock.sha(path.read_bytes()) != digest:
                raise ValueError(f'Unexpected local copy: {path}')
            existing[path] = digest
    return existing


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('model', choices=stock.MODELS)
    parser.add_argument('--remove-copies', action='store_true',
                        help='Verify the installed Mini and remove only matching local copies')
    args = parser.parse_args()
    model = args.model
    owner = mini_usb.session(model)
    if not args.remove_copies:
        stock.install(stock.read_console(model), model=model)
        mini_usb.install_extras(model)
        mini_assets.install(model)
        return
    files = verified_copies(model)
    if (Path('/tmp/CORENAME').read_text().strip() != 'MENU'
            or (mini_usb.RAM.parent / 'launching').exists() or mini_usb.session(model) != owner):
        raise RuntimeError('Return to MENU with the same Mini connected')
    for path, digest in files.items():
        if stock.sha(path.read_bytes()) != digest:
            raise ValueError(f'Local copy changed: {path}')
        path.unlink()
    print(f'Removed {len(files)} verified copies for {model}')


if __name__ == '__main__':
    main()
