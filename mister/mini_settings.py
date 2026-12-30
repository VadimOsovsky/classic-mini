"""Persistent menu preferences for one physical Mini USB session."""
import asyncio
import json
import subprocess

if __package__:
    from . import mini_usb, nes_pal
else:
    import mini_usb, nes_pal


LANGUAGES = {'nes': ('en', 'fr', 'de', 'it', 'es', 'nl', 'pt', 'ru'),
             'famicom': ('ja', 'en', 'ru')}
FIELDS = {'display', 'language', 'toggles', 'sort'}
ERRORS = (OSError, ValueError, RuntimeError, subprocess.SubprocessError)


def validate(model, options):
    if not isinstance(options, dict) or set(options) != FIELDS:
        raise ValueError('Unexpected settings fields')
    toggles = options['toggles']
    if (options['language'] not in LANGUAGES[model]
            or options['display'] not in ('rgb', 'av' if model == 'nes' else 'rf')
            or type(options['sort']) is not int or options['sort'] not in range(6)
            or not isinstance(toggles, list) or len(toggles) != 3
            or not all(type(value) is bool for value in toggles)):
        raise ValueError('Invalid menu settings')


def read(model, owner):
    path = f'{mini_usb.EXTRAS}/{model}/settings.json'
    raw = mini_usb.transfer(model, f'''test ! -L {path}
if test -e {path}; then
    test -f {path}
    printf '+'
    head -c 4097 {path}
fi''', owner=owner)
    if not raw:
        return None
    if not raw.startswith(b'+') or len(raw) > 4097:
        raise ValueError('Invalid settings file')
    data = json.loads(raw[1:])
    if not isinstance(data, dict) or type(data.get('version')) is not int or data.pop('version') != 1:
        raise ValueError('Unknown settings version')
    if data.get('region') not in nes_pal.REGIONS[model][1:]:
        raise ValueError('Invalid Mini region')
    # A legacy tablet can set the region before a new one imports its preferences.
    if set(data) != {'region'}:
        validate(model, {key: value for key, value in data.items() if key != 'region'})
    return data


def write(model, owner, values):
    data = (json.dumps(dict(version=1, **values), indent=2) + '\n').encode('ascii')
    # USB may disappear during stdin. Only publish a complete file on the same filesystem.
    mini_usb.transfer(model, f'''umask 077
cd {mini_usb.EXTRAS}/{model}
test ! -L settings.json
test ! -d settings.json
tmp=$(mktemp .settings.XXXXXX)
trap 'rm -f "$tmp"' EXIT
cat > "$tmp"
test "$(wc -c < "$tmp")" -eq {len(data)}
mv -f "$tmp" settings.json
sync''', data, owner=owner)


class Settings:
    def __init__(self, model):
        self.model = model
        self.owner = mini_usb.session(model)
        self.lock = asyncio.Lock()
        self.loaded = False
        self.values = None

    def connected(self):
        return mini_usb.session(self.model) == self.owner

    async def load(self, lib, launch):
        async with self.lock:
            if self.loaded:
                return
            data = await asyncio.to_thread(read, self.model, self.owner)
            if not self.connected():
                raise RuntimeError('Mini disconnected')
            region = nes_pal.region(lib, self.model)
            if data is not None and data['region'] != region:
                # Restarting tablet.py can recover a live core from another region.
                # Never change which save slots belong to a running game.
                if launch.mode() == 'menu' and not launch.point and not launch.saving:
                    launch.select_region(self.model, data['region'])
            self.values = data or {'region': region}
            self.loaded = True

    def payload(self):
        if not self.loaded:
            return 'error'
        if 'language' not in self.values:
            return '-'
        return json.dumps({key: self.values[key] for key in sorted(FIELDS)})

    async def save(self, changes, initial=False):
        # Caller holds the session lock across read-modify-write and region activation.
        if not self.loaded or not self.connected():
            raise RuntimeError('Mini settings unavailable')
        if initial and 'language' in self.values:
            return
        updated = {**self.values, **changes}
        if updated == self.values and 'language' in self.values:
            return
        await asyncio.to_thread(write, self.model, self.owner, updated)
        if not self.connected():
            raise RuntimeError('Mini disconnected')
        self.values = updated

    async def update(self, payload, initial):
        changes = json.loads(payload)
        if not isinstance(changes, dict) or not changes or not set(changes) <= FIELDS:
            raise ValueError('Invalid settings update')
        async with self.lock:
            options = {k: v for k, v in self.values.items() if k in FIELDS} if self.loaded else {}
            validate(self.model, changes if initial else {**options, **changes})
            await self.save(changes, initial)
