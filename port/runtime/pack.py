"""Package original Python and resource files from the actual checkout, not prior ports."""
from pathlib import Path
import hashlib, json, shutil, zipfile, sys
root=Path(__file__).resolve().parents[2]
destination=Path(sys.argv[1]).resolve() if len(sys.argv)>1 else root/'port/runtime/assets'
destination.mkdir(parents=True,exist_ok=True)
manifest={'files':[],'models':{}}
with zipfile.ZipFile(destination/'python.zip','w',zipfile.ZIP_DEFLATED) as archive:
    for p in sorted((root/'src/maapetit').rglob('*')):
        if p.is_file() and '__pycache__' not in p.parts: archive.write(p,p.relative_to(root))
    for p in sorted((root/'port/runtime/python').rglob('*')):
        if p.is_file() and p.suffix=='.py': archive.write(p,'adapter/'+str(p.relative_to(root/'port/runtime/python')))
    archive.write(root/'port/audio/audio_platform.py','adapter/audio_platform.py')
    for path in ['interface.json','resource','tasks','options']:
        item=root/path
        for p in ([item] if item.is_file() else sorted(item.rglob('*'))):
            if not p.is_file(): continue
            name=p.relative_to(root).as_posix()
            archive.write(p,name)
            manifest['files'].append(name)
            if p.suffix=='.onnx': manifest['models'][hashlib.sha256(p.read_bytes()).hexdigest()]=name
(destination/'manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2))
print('Packaged',len(manifest['files']),'resource files;',len(manifest['models']),'original ONNX weights')
