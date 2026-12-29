"""Conservative original SDK call inventory using AST; not a success count."""
import ast
from pathlib import Path
from collections import defaultdict
root=Path(__file__).resolve().parents[3]
rows=defaultdict(set)
for p in sorted((root/'src/maapetit').rglob('*.py')):
    t=ast.parse(p.read_text())
    for x in ast.walk(t):
        if not isinstance(x,ast.Attribute):continue
        v=ast.unparse(x.value)
        if any(v.endswith('.'+s) or v==s for s in ('controller','_controller','context','_context','tasker','resource','_resource')):
            rows[(v.rsplit('.',1)[-1].lstrip('_'),x.attr)].add(str(p.relative_to(root)))
for (owner,attr),files in sorted(rows.items()):
    print(f'{owner}.{attr}\t{len(files)}\t{", ".join(sorted(files)[:4])}')
