from runtime_adapter import Controller

class _NativeControllerUnavailable:
    def __init__(self, *args, **kwargs):
        raise NotImplementedError('Native desktop process/window controller is unavailable in browser')

Win32Controller = _NativeControllerUnavailable
MacOSController = _NativeControllerUnavailable
