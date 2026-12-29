const fs=require('node:fs'),path=require('node:path');
const here=__dirname,project=path.resolve(here,'../../..');
(async()=>{
 const base=process.env.PYODIDE_BASE||path.join(project,'.local/pyodide');
 const {loadPyodide}=require(path.join(base,'pyodide.js')),py=await loadPyodide({indexURL:base+'/'});
 await py.loadPackage('numpy');
 py.FS.mkdirTree('/app/maapetit/agent');
 for(const name of ['maapetit/__init__.py','maapetit/agent/__init__.py','maapetit/agent/fishing_audio.py','maapetit/agent/game_audio.py']){
  py.FS.writeFile('/app/'+name,fs.readFileSync(path.join(project,'src',name)));
 }
 py.FS.writeFile('/app/audio_platform.py',fs.readFileSync(path.join(here,'../audio_platform.py')));
 py.FS.writeFile('/original_test.py',fs.readFileSync(path.join(project,'tests/test_fishing_audio.py')));
 console.log(py.runPython(`
import sys, ast, types, json, time, base64, numpy as np
from unittest.mock import patch
sys.path.insert(0,'/app')
from maapetit.agent import fishing_audio as fa
from audio_platform import install
# Original upstream synthetic test signal helpers, not a captured game sound.
tree=ast.parse(open('/original_test.py').read())
exec(compile(ast.Module(body=[n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name in ('_band_noise','_knock_signal')],type_ignores=[]),'original-test','exec'))
blocks=[]
state={'available':True}
def rpc(op, **args):
    if op=='audioStart': return {'ok':True,'source':'remote-mix'}
    if op=='audioStop': state['available']=False; return True
    if op=='audioDrain':
        xs=blocks[:]; blocks.clear()
        return {'ok':state['available'],'blocks':xs,'reason':'synthetic loss'}
    raise ValueError(op)
adapter=types.ModuleType('runtime_adapter'); adapter.call=rpc;sys.modules['runtime_adapter']=adapter
install()
sample_rate=48000
signal=(np.random.default_rng(1).standard_normal(sample_rate*3)*.001).astype(np.float32)
knock=_knock_signal(sample_rate);signal[sample_rate:sample_rate+knock.size]+=knock
direct=fa.KnockDetector(sample_rate)
m=fa.KnockMonitor();m.start()
now=[100.]
clock=lambda:now[0]
direct_indices=[]
with patch.object(time,'perf_counter',clock):
    gate=fa.KnockGate(m);gate.arm(now[0])
    for offset in range(0,signal.size,960):
        chunk=signal[offset:offset+960]
        direct_indices+=direct.feed(chunk)
        now[0]=100+(offset+960)/sample_rate
        blocks.append({'position':offset,'age':0.0,'pcm':base64.b64encode(chunk.tobytes()).decode()})
        assert m.running
    events=m.events()
    assert direct_indices and len(events)==len(direct_indices)
    assert all(abs(t-100-i/sample_rate)<1e-8 for t,i in zip(events,direct_indices))
    assert gate.available and gate.knocks()==len(direct_indices)
    state['available']=False
    assert not gate.available and not m.running
# Silent PCM is not an audible signal.
state['available']=True;m2=fa.KnockMonitor();m2.start()
blocks.append({'position':0,'age':0.,'pcm':base64.b64encode(np.zeros(960,dtype=np.float32).tobytes()).decode()})
assert m2.running and m2.signal_age() is None
m2.stop()
# Negative frequency example built from original test helper.
state['available']=True;m3=fa.KnockMonitor();m3.start()
negative=np.zeros(sample_rate*2,dtype=np.float32)
burst=_band_noise(sample_rate,.05,low=100.,high=800.,seed=3)*.8
negative[sample_rate//2:sample_rate//2+burst.size]+=burst
for off in range(0,len(negative),960):
    blocks.append({'position':off,'age':0.,'pcm':base64.b64encode(negative[off:off+960].tobytes()).decode()})
    assert m3.running
assert m3.events()==[]
m3.stop()
json.dumps({'scope':'original Pyodide detector/gate via audio_platform, synthetic PCM RPC', 'eventIndices':direct_indices,'matchesOriginal':True,'fallbackOnLoss':True,'silentNotAudible':True,'negativeNoKnocks':True})
`));
})().catch(e=>{console.error(String(e));process.exitCode=1});
