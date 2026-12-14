"""Render the bilingual Markdown tables into the static Pages archive."""
from html import escape
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]


def render():
    entries = []
    versions = set()
    for line in (ROOT / 'CHANGELOG.md').read_text(encoding='utf8').splitlines():
        if line.startswith('## '):
            section = line[3:].split(' · ')
        if not line.startswith('| 0.'):
            continue
        fields = [escape(x.strip()) for x in line.strip('|').split('|')]
        assert len(fields) in (3, 5) and all(fields), line
        version = fields[0]
        assert re.fullmatch(r'0\.\d+\.\d+', version)
        if len(fields) == 5:
            assert version not in versions
            versions.add(version)
            meta = f'Quiz {fields[1]} · Recite {fields[2]}'
            anchor = f'id="v{version}"'
        else:
            assert version in versions
            meta = ''
            anchor = ''
        zh, en = fields[-2:]
        entries.append(f'''<article {anchor}>
<div><strong>{version}</strong><small>{meta}</small></div>
<div><small lang="zh-CN">{section[0]}</small><small lang="en">{section[1]}</small>
<p lang="zh-CN">{zh}</p><p lang="en">{en}</p></div></article>''')
    assert versions
    template = (ROOT / 'tools/history.template.html').read_text(encoding='utf8')
    return template.replace('<!-- entries -->', '\n'.join(entries))


if __name__ == '__main__':
    (ROOT / 'docs/history.html').write_text(render(), encoding='utf8')
