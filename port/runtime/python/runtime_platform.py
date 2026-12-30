"""Browser-only implementations of native platform interfaces.
All project code is imported from the immutable upstream package.
"""
from contextlib import contextmanager
from pathlib import Path
import base64
import hashlib
import numpy as np
from runtime_adapter import Controller, call, receive_array


def install_platform():
    from maapetit.agent.navigation import controller as native
    old_factory = native.create_foreground_input

    class BrowserForeground(native.LinuxForegroundInput):
        def __init__(self, controller, stopped, ready=lambda:True, bindings=None):
            native.ForegroundInput.__init__(self, controller, stopped, ready=ready, bindings=bindings)
            self.platform_mode = 'browser'
            self.supports_background_window_messages = False
            self.capture_requires_foreground = False
            self._register_active_session()

        def foreground_window_info(self):
            return {'platform':'browser','connected':self.window_alive(),'foreground_window':'unavailable'}

        def mouse_down(self, button=0, *, verify_position=None):
            self.check()
            if verify_position is not None:
                verify_position()
            if not call('relativeButton', button=int(button), down=True):
                raise native.NavigationError('远程鼠标按下失败')
            self.buttons.add(button)

        def force_mouse_up(self, button):
            if call('relativeButton', button=int(button), down=False):
                self.buttons.discard(button)

        def release_mouse(self, button):
            if button in self.buttons:
                try:
                    self.force_mouse_up(button)
                finally:
                    self.buttons.discard(button)

    def factory(controller, stopped, ready=lambda: True, bindings=None):
        if isinstance(controller, Controller):
            return BrowserForeground(controller, stopped, ready, bindings)
        return old_factory(controller, stopped, ready, bindings)
    native.create_foreground_input = factory

    from maapetit.agent import file_io
    original_lock = file_io.process_file_lock
    original_write = file_io.write_json

    def workspace_path(path):
        p=Path(path).resolve()
        try:
            return p.relative_to('/workspace')
        except ValueError:
            return None

    @contextmanager
    def lock(path, *, marker=True, on_windows_error=None):
        rel = workspace_path(path)
        if rel is None:
            with original_lock(path,marker=marker,on_windows_error=on_windows_error):
                yield
            return
        # Exclusive whole-workspace WebLock is acquired before Python is loaded;
        # no independent native participant can access this worker's MEMFS.
        p=Path(path)
        p.parent.mkdir(parents=True,exist_ok=True)
        with p.open('a+b') as handle:
            if marker and handle.seek(0,2)==0:
                handle.write(b'0')
                handle.flush()
            yield

    def write(path,data):
        original_write(path,data)
        rel=workspace_path(path)
        if rel is not None:
            call('checkpoint',path=rel.as_posix(),data=base64.b64encode(Path(path).read_bytes()).decode('ascii'))
    file_io.process_file_lock = lock
    file_io.write_json = write

    # Reuse original model preprocessing and postprocessing: only replace the
    # unavailable native DLL session with a raw float32 runtime provider.
    from maapetit.agent import ort_ctypes as ort
    class BrowserOrtSession:
        def __init__(self,model_bytes,model_id):
            self.model_id=model_id
            self.digest=hashlib.sha256(model_bytes).hexdigest()
            self.meta=call('modelDescribe',digest=self.digest)
            self.ready=True
            self.backend_device=self.meta.get('provider','wasm')
        @property
        def execution_provider(self):
            return 'WebGpuExecutionProvider' if self.backend_device=='webgpu' else 'WasmExecutionProvider'
        def run(self,blob,*,record=True):
            if not self.ready:
                raise ort.OrtCtypesError('ORT session closed')
            arr=np.ascontiguousarray(blob,dtype=np.float32)
            data=call('modelInfer',digest=self.digest,shape=list(arr.shape),binary=arr)
            self.backend_device=data.get('provider',self.backend_device)
            return receive_array(data['shape'], np.float32)
        def close(self):
            self.ready=False
    def create(model_bytes,*,model_id='unattributed',**kwargs):
        try:
            return BrowserOrtSession(model_bytes,model_id)
        except Exception as error:
            ort._LOG.warning('Browser ORT %s unavailable: %s',model_id,error)
            return None
    ort.OrtCtypesSession=BrowserOrtSession
    ort.create_ort_session=create

    import audio_platform
    audio_platform.install()
    from maapetit.agent.daily.runtime import Runtime
    original_character=Runtime.input_character
    def character(self,char):
        if not isinstance(self.controller, Controller):
            return original_character(self,char)
        self._foreground_guard(require_foreground=True)
        return self.controller.post_input_text(char).wait().succeeded
    Runtime.input_character=character
    original_scroll_hovered=Runtime.scroll_hovered
    original_scroll_in_place=Runtime.scroll_in_place

    def scroll_hovered(self,x,y,*,dy):
        if not isinstance(self.controller,Controller):
            return original_scroll_hovered(self,x,y,dy=dy)
        self._foreground_guard(require_foreground=True)
        viewport=self._input_viewport()
        sx,sy=viewport.to_capture(x,y)
        logical_w,logical_h=viewport.frame_size
        raw_w,raw_h=self.controller.resolution
        if min(logical_w,logical_h,raw_w,raw_h)<=0:
            return False
        # Official remote absolute wheel event includes the intended coordinates.
        # Convert from native 720-short-side space to the actual last raw
        # capture basis exactly once; RemoteIO normalizes once for transmission.
        return bool(call('scroll',dx=0,dy=int(dy),x=round(sx*raw_w/logical_w),y=round(sy*raw_h/logical_h)))

    def scroll_in_place(self,x,y,*,dy,steps):
        if not isinstance(self.controller,Controller):
            return original_scroll_in_place(self,x,y,dy=dy,steps=steps)
        if self.stopped or not self.move(x,y):
            return False
        self.sleep(.1)
        for _ in range(steps):
            if not self.scroll_hovered(x,y,dy=dy):
                return False
            self.sleep(.075)
        return True
    Runtime.scroll_hovered=scroll_hovered
    Runtime.scroll_in_place=scroll_in_place


def install_executors():
    """Bind original native-thread uses to real worker jobs or local file IO."""
    from concurrent.futures import Future
    import concurrent.futures
    from dataclasses import asdict
    from types import SimpleNamespace
    from maapetit.agent.action import beachcombing, pond_six
    from maapetit.agent.beachcombing_ai import BeachDetectorAI, BeachDetection

    class WorkerFuture:
        def __init__(self,job):
            self.job=job
        def done(self):
            return call('computePoll',id=self.job,wait=0)['done']
        def cancel(self):
            return call('computeCancel',id=self.job)
        def result(self,timeout=None):
            response=call('computePoll',id=self.job,wait=timeout)
            if not response['done']:
                raise TimeoutError()
            if response.get('error'):
                raise RuntimeError(response['error'])
            return [BeachDetection(class_id=x['class_id'],confidence=x['confidence'],box=tuple(x['box']),warning_class_id=x.get('warning_class_id')) for x in response['result']]

    class VisualExecutor:
        def __init__(self,max_workers=1,thread_name_prefix=''):
            self.futures=[]
        def submit(self,fn,frame,*,confidence):
            if not isinstance(fn.__self__,BeachDetectorAI) or fn.__name__!='detect':
                raise TypeError('This pure visual platform worker only accepts original detector method')
            arr=np.ascontiguousarray(frame)
            f=WorkerFuture(call('computeSubmit',shape=list(arr.shape),dtype=str(arr.dtype),binary=arr,confidence=confidence))
            self.futures.append(f)
            return f
        def shutdown(self,wait=True,*,cancel_futures=False):
            for f in self.futures:
                if cancel_futures:
                    f.cancel()
                if wait:
                    try:f.result()
                    except Exception:pass
            self.futures.clear()

    def wait_visual(fs,timeout=None,return_when=None):
        # In the original task, waits are for exactly one inference in flight.
        fs=set(fs)
        if len(fs)!=1 or not all(isinstance(f,WorkerFuture) for f in fs):
            return concurrent.futures.wait(fs,timeout=timeout,return_when=return_when or concurrent.futures.ALL_COMPLETED)
        f=next(iter(fs))
        ready=call('computePoll',id=f.job,wait=timeout)['done']
        return SimpleNamespace(done={f} if ready else set(),not_done=set() if ready else {f})

    class LocalFileExecutor:
        """File writes run synchronously on the isolated MEMFS and return real completed futures."""
        def __init__(self,*args,**kwargs):pass
        def submit(self,fn,*args,**kwargs):
            f=Future()
            try:f.set_result(fn(*args,**kwargs))
            except BaseException as exc:f.set_exception(exc)
            return f
        def shutdown(self,*args,**kwargs):pass

    beachcombing.ThreadPoolExecutor=VisualExecutor
    beachcombing.wait=wait_visual
    pond_six.ThreadPoolExecutor=LocalFileExecutor


def compute_detection(payload):
    from dataclasses import asdict
    import json
    from maapetit.agent.beachcombing_ai import get_beach_detector
    p=json.loads(payload)
    if p['dtype'] != 'uint8':
        raise ValueError('Visual worker expects uint8 pixels')
    arr=receive_array(p['shape'], np.uint8)
    detector=get_beach_detector()
    if detector is None:
        raise RuntimeError('Original detector unavailable')
    return json.dumps([asdict(x) for x in detector.detect(arr,confidence=p['confidence'])])


def install_platform_actions():
    """Original hard native OS gates whose actual IO now has browser equivalents.

    Keep all original code validation, business logic, return/exception semantics.
    The only difference is admitting the browser's real connected controller.
    Native modules continue invoking their original entrypoints if applicable.
    """
    from maapetit.agent.action import auto_recovery, coastal_fishing, tree_chopping_orchard as orchard
    from maapetit.agent.task_control import active_session
    original_parse = auto_recovery.parse_recovery_star_code
    original_orchard = orchard.run_orchard

    def browser_active():
        session=active_session()
        return session is not None and isinstance(session.controller,Controller) and session.controller.connected

    def parse_recovery_star_code(params):
        # Reuse original validation for absent/disabled/malformed switches.
        if params.get('use_star_code',False) is not True or not browser_active():
            return original_parse(params)
        # The original gate rejects every non-Win/mac platform. Browser standard
        # keyboard protocol implements the same original downstream code entry;
        # its actual success is verified by that original image-driven workflow.
        code=auto_recovery.normalize_code(params.get('star_code'))
        if not code:
            raise ValueError('请填写有效的星空码，国际服请保留区服前缀。')
        return code

    def run_orchard(rt,params):
        if not isinstance(rt.controller,Controller):
            return original_orchard(rt,params)
        if not rt.controller.connected:
            rt.log('远程控制连接不可用，请重新连接后运行地图选树。')
            return False
        # The original native gate excludes all non-Win controllers, but the
        # actual original Orchard Controller uses the standard image/IO adapter.
        # Keep its original complete business code and exception handling.
        try:
            return orchard.Controller(rt,orchard.Options.parse(params)).run()
        except orchard.OrchardDepleted:
            return not rt.stopped
        except (orchard.FocusLost,orchard.OrchardError,OSError,orchard.json.JSONDecodeError,orchard.cv2.error) as error:
            if isinstance(error,orchard.FocusLost):
                orchard.record_task_metrics(orchard_pause_reason='focus_lost')
            if isinstance(error,PermissionError):
                rt.log('林区任务暂停，请检查配置目录的读取和写入权限，或关闭正在占用地图文件的程序。')
            else:
                rt.log(f'林区任务暂停，{error}')
            for note in getattr(error,'__notes__',()):
                rt.log(note,detail=True)
            return False

    auto_recovery.parse_recovery_star_code=parse_recovery_star_code
    # Coastal module imports this interface by name before platform init ends.
    coastal_fishing.parse_recovery_star_code=parse_recovery_star_code
    orchard.run_orchard=run_orchard
