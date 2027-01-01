"""Turn the two build outputs into portable static fixtures on a hosted runner."""
from pathlib import Path
import shutil


def prepare(root):
    for surface in ('web', 'mobile'):
        target = root / surface
        index = target / 'index.html'
        html = index.read_text()
        if '<head>' not in html:
            raise ValueError('Missing head')
        index.write_text(html.replace('<head>', '<head><script src="/review.js"></script>', 1))
        shutil.copyfile(Path(__file__).with_name('fixtures.js'), target / 'review.js')


if __name__ == '__main__':
    prepare(Path('frontend/dist'))
