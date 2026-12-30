"""Actual Maa SDK platform facade; no business task selection or test-value policy."""
from __future__ import annotations
import json
import os
from pathlib import Path
from types import SimpleNamespace
from contextvars import ContextVar
import cv2
import numpy as np
from maa.define import RecognitionDetail, OCRResult, Rect

_rpc = None
_copy = None
_callback = ContextVar('browser_maa_callback')
_tasker = None


def call(op, *, binary=None, **args):
    if _rpc is None:
        raise RuntimeError('Browser Maa host not installed')
    message = {'op': op, **args}
    token = _callback.get(None)
    if token is not None:
        message['callbackId'] = token
    metadata = json.dumps(message, ensure_ascii=False)
    return json.loads(_rpc(metadata) if binary is None else _rpc(metadata, binary))


def receive_array(shape, dtype):
    """Copy exactly one binary result before its shared slot is reused."""
    import math
    if not shape or any(type(v) is not int or v <= 0 for v in shape):
        raise ValueError('Invalid binary shape')
    if math.prod(shape) * np.dtype(dtype).itemsize > 48 * 1024 * 1024:
        raise ValueError('Binary result too large')
    result = np.empty(shape, dtype=dtype)
    _copy(result)
    return result


class Job:
    def __init__(self, succeeded, data=None):
        self.succeeded = bool(succeeded)
        self.data = data
    def wait(self):
        return self
    def get(self):
        return self.data if self.succeeded else None


class Controller:
    @property
    def info(self):
        return {'type': 'custom', 'platform': 'browser', 'capture': 'remote-screen'}
    @property
    def connected(self):
        return bool(call('connected'))
    def __init__(self):
        self.cached_image = None
    @property
    def resolution(self):
        raw=call('resolution')
        return (int(raw[0]),int(raw[1]))
    @property
    def frame_size(self):
        if self.cached_image is not None:
            h,w=self.cached_image.shape[:2]
            return (int(w),int(h))
        w,h=self.resolution
        if min(w,h)<=0:
            return (0,0)
        scale=720/min(w,h)
        return (round(w*scale),round(h*scale))
    def set_screenshot_use_raw_size(self,enabled):
        return bool(call('rawSize',enabled=bool(enabled)))
    def release_all(self):
        return bool(call('releaseAll'))
    def post_screencap(self):
        self.cached_image = None
        frame = call('capture')
        if frame:
            self.cached_image = receive_array((frame['height'], frame['width'], 3), np.uint8)
        return Job(self.cached_image is not None,self.cached_image)
    def _input(self, kind, **kwargs):
        return Job(call('input', kind=kind, args=kwargs))
    def post_click(self,x,y,contact=0,pressure=1):
        return self._input('Click',x=int(x),y=int(y),contact=contact,pressure=pressure)
    def post_touch_down(self,x,y,contact=0,pressure=1):
        return self._input('TouchDown',x=int(x),y=int(y),contact=contact,pressure=pressure)
    def post_touch_move(self,x,y,contact=0,pressure=1):
        return self._input('TouchMove',x=int(x),y=int(y),contact=contact,pressure=pressure)
    def post_touch_up(self,contact=0):
        return self._input('TouchUp',contact=contact)
    def post_swipe(self,x1,y1,x2,y2,duration,contact=0,pressure=1):
        return self._input('Swipe',x=int(x1),y=int(y1),x2=int(x2),y2=int(y2),duration=int(duration),contact=contact,pressure=pressure)
    def post_key_down(self,key):
        return self._input('KeyDown',key=int(key))
    def post_key_up(self,key):
        return self._input('KeyUp',key=int(key))
    def post_click_key(self,key):
        return self._input('ClickKey',key=int(key))
    def post_scroll(self,dx,dy):
        return Job(call('scroll',dx=int(dx),dy=int(dy)))
    def post_relative_move(self,dx,dy):
        return self._input('RelativeMove',dx=int(dx),dy=int(dy))
    def post_input_text(self,text):
        return self._input('InputText',text=str(text))


class Tasker:
    def __init__(self, controller=None):
        self.controller = controller or Controller()
    @property
    def stopping(self):
        return bool(call('stopping'))
    def post_stop(self):
        return Job(call('stop'))
    @classmethod
    def set_log_dir(cls,path):
        return call('setLogDirectory',path=str(path))


def _recognize(op, entry, image, override):
    """Match the previous IMREAD_COLOR contract for grayscale and BGRA crops."""
    args = dict(entry=entry, override=override or {})
    if image is None:
        return recognition_detail(call(op, **args))
    if image.ndim == 2 or image.shape[2] == 1:
        image = cv2.cvtColor(image, cv2.COLOR_GRAY2BGR)
    elif image.shape[2] == 4:
        image = cv2.cvtColor(image, cv2.COLOR_BGRA2BGR)
    if image.dtype != np.uint8 or image.shape[2] != 3:
        raise ValueError('Recognition requires an 8-bit image')
    height, width = image.shape[:2]
    return recognition_detail(call(op, binary=np.ascontiguousarray(image), width=width, height=height, **args))


def _rect(data):
    return Rect(*data) if isinstance(data,(list,tuple)) and len(data)==4 else None


def recognition_detail(data):
    if not isinstance(data,dict) or data.get('ok') is False:
        return None
    raw = data.get('raw_detail') or {}
    if isinstance(raw,str):
        raw = json.loads(raw)
    def parse_item(item):
        if isinstance(item,dict) and isinstance(item.get('text'),str):
            box = _rect(item.get('box'))
            if box is not None:
                return OCRResult(item['text'],box,float(item.get('score',0)))
        return item
    buckets = {key:[parse_item(x) for x in raw.get(key,[])] if isinstance(raw.get(key,[]),list) else [] for key in ('all','filtered')}
    best = raw.get('best')
    if isinstance(best,list):
        best=best[0] if best else None
    return RecognitionDetail(raw,buckets['all'],buckets['filtered'],parse_item(best),bool(data.get('hit')),_rect(data.get('box')),data.get('name',''),data.get('algorithm',''))


class Context:
    def __init__(self,task_id=0):
        global _tasker
        if _tasker is None:
            _tasker = Tasker()
        self.tasker = _tasker
        self.task_id = int(task_id)
    def get_node_data(self,name):
        data = call('nodeData',entry=name)
        return json.loads(data['data']) if data and data.get('ok') and data.get('data') else None
    def override_pipeline(self,pipeline_override):
        return bool(call('overridePipeline',override=pipeline_override))
    def run_task(self,entry,pipeline_override=None):
        return call('runTask',entry=entry,override=pipeline_override or {})
    def run_recognition(self,entry,image,pipeline_override=None):
        return _recognize('recognition', entry, image, pipeline_override)
    def run_recognition_direct(self,entry,image,pipeline_override=None):
        return _recognize('recognitionDirect', entry, image, pipeline_override)
    def run_action(self,entry,box,pipeline_override=None):
        return call('runAction',entry=entry,override=pipeline_override or {},box=list(box))
    def run_action_direct(self,entry,box,pipeline_override=None):
        return call('actionDirect',entry=entry,override=pipeline_override or {},box=list(box))
    def get_task_id(self):
        return self.task_id


def install(rpc, copy_binary=None):
    global _rpc, _copy
    _rpc = rpc
    _copy = copy_binary
    os.environ['MAAPETIT_ROOT']='/app'
    os.environ['MAAPETIT_DATA_DIR']='/workspace'
    # Browser host owns task execution, not the native AgentServer socket or
    # external usage telemetry. No desktop/platform identity is invented.
    os.environ['PI_MAAPETIT_USAGE_TELEMETRY']='0'
    from runtime_platform import install_platform
    install_platform()
    from maapetit.agent import main  # original registration imports, unchanged
    from runtime_platform import install_executors, install_platform_actions
    install_executors()
    install_platform_actions()
    from maa.agent.agent_server import AgentServer
    return json.dumps({'actions': sorted(AgentServer.actions),'recognitions': sorted(AgentServer.recognitions)})


def dispatch(payload_json):
    from maa.agent.agent_server import AgentServer
    from maa.custom_recognition import CustomRecognition
    p = json.loads(payload_json)
    token = _callback.set(p['id'])
    try:
        context = Context(p['taskId'])
        if 'customRecognitionName' in p:
            image = receive_array((p['height'], p['width'], 3), np.uint8)
            arg = SimpleNamespace(node_name=p['nodeName'],custom_recognition_param=p['customRecognitionParam'],image=image,roi=p.get('roi'),task_detail=SimpleNamespace(task_id=int(p['taskId'])))
            value = AgentServer.recognitions[p['customRecognitionName']]().analyze(context,arg)
            if value is None: return json.dumps({'box':None,'detail':{}})
            box = value.box if isinstance(value,CustomRecognition.AnalyzeResult) else value
            if isinstance(box,Rect): box=[box.x,box.y,box.w,box.h]
            if box is not None: box=[int(x) for x in box]
            detail = value.detail if isinstance(value,CustomRecognition.AnalyzeResult) else {}
            return json.dumps({'box':box,'detail':detail or {}},ensure_ascii=False)
        arg = SimpleNamespace(node_name=p['nodeName'],custom_action_param=p['customActionParam'],task_detail=SimpleNamespace(task_id=int(p['taskId'])),recognition_id=p.get('recognitionId'),box=p.get('box'))
        result=AgentServer.actions[p['customActionName']]().run(context,arg)
        return json.dumps(bool(result))
    finally:
        _callback.reset(token)
