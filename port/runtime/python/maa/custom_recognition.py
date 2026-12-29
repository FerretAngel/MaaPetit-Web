from dataclasses import dataclass

class CustomRecognition:
    class AnalyzeArg:
        pass

    @dataclass
    class AnalyzeResult:
        box: object = None
        detail: object = None
