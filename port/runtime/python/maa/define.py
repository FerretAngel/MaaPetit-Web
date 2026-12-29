from dataclasses import dataclass

@dataclass
class Rect:
    x: int
    y: int
    w: int
    h: int

@dataclass
class OCRResult:
    text: str
    box: Rect
    score: float

@dataclass
class RecognitionDetail:
    raw_detail: dict
    all_results: list
    filtered_results: list
    best_result: object | None
    hit: bool
    box: Rect | None = None
    name: str = ''
    algorithm: str = ''
