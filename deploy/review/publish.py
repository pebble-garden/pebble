"""Run from a trusted installation with read-only GitHub Actions access."""
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from zipfile import ZipFile

REPO = 'pebble-garden/pebble'
ROOT = Path(os.environ.get('REVIEW_ROOT', '/srv/reviews')).absolute()
SURFACES = ('web', 'mobile', 'storybook')


def api(path):
    return json.loads(subprocess.check_output(['gh', 'api', f'repos/{REPO}/{path}']))


def stage(archive, directory, catalog):
    # Never preserve permissions, links, hidden files or server configuration.
    with ZipFile(archive) as bundle:
        files = bundle.infolist()
        if len(files) > 8000 or sum(f.file_size for f in files) > 180_000_000:
            raise ValueError('Oversized build')
        for entry in files:
            if entry.is_dir():
                continue
            parts = entry.filename.split('/')
            if not all(re.fullmatch(r'[a-zA-Z0-9_@+-][a-zA-Z0-9_@+. -]*', part) for part in parts):
                raise ValueError('Unsafe asset name')
            if not catalog and parts[0] not in SURFACES:
                raise ValueError('Unexpected surface')
            target = directory.joinpath(*parts)
            target.parent.mkdir(parents=True, exist_ok=True)
            with bundle.open(entry) as src, target.open('xb') as dst:
                shutil.copyfileobj(src, dst)
    for surface in ([''] if catalog else SURFACES):
        if not (directory / surface / 'index.html').is_file():
            raise ValueError('Incomplete build')
        if not catalog:
            index = directory / surface / 'index.html'
            page = index.read_text()
            if '<head>' not in page:
                raise ValueError('Missing preview insertion point')
            index.write_text(page.replace('<head>', '<head><script src="/review.js"></script>', 1))
            shutil.copyfile(Path(__file__).with_name('fixtures.js'), index.parent / 'review.js')


def publish(slot, sha, artifact):
    if not re.fullmatch(r'[a-f0-9]{40}', sha):
        raise ValueError('Invalid revision')
    current = ROOT / slot
    release = ROOT / f'{slot}-{sha}'
    if not release.exists():
        with tempfile.TemporaryDirectory(dir=ROOT) as tmp:
            path = Path(tmp)
            archive = path / 'bundle.zip'
            with archive.open('wb') as output:
                subprocess.run(['gh', 'api', f'repos/{REPO}/actions/artifacts/{int(artifact)}/zip'],
                               stdout=output, check=True)
            stage(archive, path / 'site', slot == 'design')
            (path / 'site' / 'revision.txt').write_text(sha)
            (path / 'site').rename(release)
    link = ROOT / f'.next-{slot}'
    link.unlink(missing_ok=True)
    link.symlink_to(release.name)
    link.replace(current)
    if slot != 'design':
        for old in ROOT.glob(slot + '-*'):
            if old != release:
                shutil.rmtree(old)


def refresh(slot, sha, workflow, event, name):
    if (ROOT / slot).resolve().name == f'{slot}-{sha}':
        return
    runs = api(f'actions/runs?event={event}&head_sha={sha}&status=success')
    for run in runs['workflow_runs']:
        if run['path'] != f'.github/workflows/{workflow}':
            continue
        if run['head_repository']['full_name'] != REPO or run['head_sha'] != sha:
            continue
        if slot == 'design' and run['head_branch'] != 'dev':
            continue
        for item in api(f"actions/runs/{run['id']}/artifacts")['artifacts']:
            if item['name'] == name and not item['expired']:
                publish(slot, sha, item['id'])
                return


def reconcile():
    active = {}
    page = 1
    while True:
        pulls = api(f'pulls?state=open&base=dev&per_page=100&page={page}')
        for pr in pulls:
            if (pr['head']['repo'] or {}).get('full_name') == REPO:
                active[str(int(pr['number']))] = pr['head']['sha']
        if len(pulls) < 100:
            break
        page += 1
    for path in ROOT.iterdir():
        if re.fullmatch(r'\d+(-[a-f0-9]{40})?', path.name) and path.name.split('-')[0] not in active:
            if path.is_symlink():
                path.unlink()
            else:
                shutil.rmtree(path)
    failures = []
    if not (ROOT / 'hold-design').exists():
        active['design'] = api('commits/dev')['sha']
    for slot, sha in active.items():
        try:
            if slot == 'design':
                refresh(slot, sha, 'ci.yml', 'push', 'verified-catalog')
            else:
                refresh(slot, sha, 'review.yml', 'pull_request', f'preview-{slot}')
        except Exception as error:
            failures.append(error)
    if failures:
        raise ExceptionGroup('Publishing errors', failures)


if __name__ == '__main__':
    with (ROOT / '.lock').open('w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        reconcile()
