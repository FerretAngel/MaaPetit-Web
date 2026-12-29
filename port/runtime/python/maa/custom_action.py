from dataclasses import dataclass

class CustomAction:
    class RunArg:
        pass

    @dataclass
    class RunResult:
        success: bool

        def __bool__(self):
            return self.success
