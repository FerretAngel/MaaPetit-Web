"""Build stable browser assets without publishing a partially written Python bundle."""
import hashlib
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import zipfile

root = Path(__file__).resolve().parents[2]
destination = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else root / 'port/runtime/assets'
destination.mkdir(parents=True, exist_ok=True)
manifest = {'files': [], 'models': {}}

# Keep paths, permissions and timestamps independent of the checkout. The
# service worker can reuse unchanged package bytes across deployment builds.
sources = {}
for path in sorted((root / 'src/maapetit').rglob('*')):
    if path.is_file() and '__pycache__' not in path.parts:
        sources[path.relative_to(root).as_posix()] = path
adapter = root / 'port/runtime/python'
for path in sorted(adapter.rglob('*.py')):
    if path.is_file():
        sources['adapter/' + path.relative_to(adapter).as_posix()] = path
sources['adapter/audio_platform.py'] = root / 'port/audio/audio_platform.py'
for relative in ('interface.json', 'resource', 'tasks', 'options'):
    source = root / relative
    for path in ([source] if source.is_file() else sorted(source.rglob('*'))):
        if path.is_file():
            name = path.relative_to(root).as_posix()
            sources[name] = path
            manifest['files'].append(name)

with TemporaryDirectory(dir=destination) as temporary:
    bundle = Path(temporary) / 'python.zip'
    with zipfile.ZipFile(bundle, 'w') as archive:
        for name, path in sources.items():
            data = path.read_bytes()
            if path.suffix == '.onnx':
                manifest['models'][hashlib.sha256(data).hexdigest()] = name
            entry = zipfile.ZipInfo(name)
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, data, compress_type=zipfile.ZIP_DEFLATED)
    index = Path(temporary) / 'manifest.json'
    index.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding='utf-8')
    bundle.replace(destination / bundle.name)
    index.replace(destination / index.name)

print('Packaged', len(manifest['files']), 'resource files;', len(manifest['models']), 'original ONNX weights')
