"""Compare actual full and only_rec JSON from two native/WASM execution logs."""
import json,sys
from pathlib import Path
base=Path(__file__).resolve().parent
browser=Path(sys.argv[1]) if len(sys.argv)>1 else base.parent/"build/ocr-original.log"
native=Path(sys.argv[2]) if len(sys.argv)>2 else base/"native-reference.txt"
a=browser.read_text().splitlines();b=native.read_text().splitlines()
for label in ('OCR_FULL','OCR_LINE'):
    x=json.loads(json.loads(next(l[len(label)+1:] for l in a if l.startswith(label+' ')))['raw_detail'])
    y=json.loads(next(l[len(label)+1:] for l in b if l.startswith(label+' ')))
    assert len(x['all'])==len(y['all'])
    diffs=[abs(p['score']-q['score']) for p,q in zip(x['all'],y['all'])]
    out={'label':label,'count':len(x['all']),'identicalText':sum(p['text']==q['text'] for p,q in zip(x['all'],y['all'])),'identicalBox':sum(p['box']==q['box'] for p,q in zip(x['all'],y['all'])),'maxScoreAbs':max(diffs),'meanScoreAbs':sum(diffs)/len(diffs)}
    print(json.dumps(out,ensure_ascii=False))
    assert out['identicalText']==out['count'] and out['identicalBox']==out['count'] and out['maxScoreAbs']<=1e-5
