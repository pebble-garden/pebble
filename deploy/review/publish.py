"""Trusted publisher. Read data from GitHub without running any PR code."""
from io import BytesIO
import json
import os
import re
import subprocess
from urllib.request import Request, urlopen
from zipfile import ZIP_DEFLATED, ZipFile

REPO = 'pebble-garden/pebble'
SURFACES = ('web', 'mobile')
HEADERS = """/*
  X-Robots-Tag: noindex
  Referrer-Policy: no-referrer
  Cache-Control: no-store
  X-Content-Type-Options: nosniff
  Permissions-Policy: camera=(), microphone=(), geolocation=()
  Content-Security-Policy: default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; worker-src 'none'; object-src 'none'
"""


def github(path):
    return subprocess.check_output(['gh', 'api', f'repos/{REPO}/{path}'])


def api(path, method='GET', data=None):
    binary = isinstance(data, bytes)
    if data is not None and not binary:
        data = json.dumps(data).encode()
    request = Request('https://api.netlify.com/api/v1/' + path, data=data, method=method, headers={
        'Authorization': 'Bearer ' + os.environ['NETLIFY_AUTH_TOKEN'],
        'Content-Type': 'application/zip' if binary else 'application/json',
    })
    with urlopen(request, timeout=45) as result:
        return json.loads(result.read() or b'null')


def pages(fetch, path):
    page = 1
    while True:
        rows = fetch(f"{path}{'&' if '?' in path else '?'}per_page=100&page={page}")
        yield from rows
        if len(rows) < 100:
            return
        page += 1


def bundles(archive, sha):
    # Repack in memory. Never extract PR-controlled paths or publish provider config.
    result = {}
    with ZipFile(BytesIO(archive)) as source:
        entries = source.infolist()
        if len(entries) > 8000 or sum(f.file_size for f in entries) > 120_000_000:
            raise ValueError('Oversized preview')
        for surface in SURFACES:
            output = BytesIO()
            with ZipFile(output, 'w', compression=ZIP_DEFLATED) as target:
                for entry in entries:
                    if entry.is_dir() or not entry.filename.startswith(surface + '/'):
                        continue
                    path = entry.filename.split('/', 1)[1]
                    if not all(re.fullmatch(r'[a-zA-Z0-9_@+-][a-zA-Z0-9_@+. -]*', part) for part in path.split('/')):
                        raise ValueError('Unsafe asset name')
                    if path.lower() in ('netlify.toml', 'revision.txt', '_redirects', '_headers') or path in target.namelist():
                        raise ValueError('Reserved asset name')
                    target.writestr(path, source.read(entry))
                if not {'index.html', 'review.js'}.issubset(target.namelist()):
                    raise ValueError('Missing preview files')
                target.writestr('revision.txt', sha)
                target.writestr('_headers', HEADERS)
                target.writestr('_redirects', '/api/* /404.html 404!\n/* /index.html 200\n')
            result[surface] = output.getvalue()
    return result


def artifact(number, sha):
    runs = json.loads(github(f'actions/runs?event=pull_request&head_sha={sha}&status=success'))
    for run in runs['workflow_runs']:
        if run['path'] != '.github/workflows/review.yml' or run['head_sha'] != sha:
            continue
        if (run['head_repository'] or {}).get('full_name') != REPO:
            continue
        items = json.loads(github(f"actions/runs/{int(run['id'])}/artifacts"))['artifacts']
        for item in items:
            if item['name'] == f'preview-{number}' and not item['expired']:
                if item['size_in_bytes'] > 80_000_000:
                    raise ValueError('Oversized artifact')
                return bundles(github(f"actions/artifacts/{int(item['id'])}/zip"), sha)


def reconcile(team, prefix):
    if not all(re.fullmatch('[a-z0-9-]{3,32}', value) for value in (team, prefix)):
        raise ValueError('Invalid preview namespace')
    account = api(f'accounts/{team}')['id']
    active = {str(int(pr['number'])): pr['head']['sha']
              for pr in pages(lambda path: json.loads(github(path)), 'pulls?state=open&base=dev')
              if (pr['head']['repo'] or {}).get('full_name') == REPO}
    sites = {}
    for site in list(pages(api, 'sites')):
        match = re.fullmatch(r'pr-([1-9][0-9]*)-(web|mobile)-' + prefix, site['name'])
        if not match or site.get('account_id') != account:
            continue
        if match[1] not in active:
            api('sites/' + site['id'], 'DELETE')
        else:
            sites[site['name']] = site['id']
    for number, sha in active.items():
        build = None
        for surface in SURFACES:
            name = f'pr-{number}-{surface}-{prefix}'
            site = sites.get(name)
            if site and api(f'sites/{site}/metadata').get('preview_sha') == sha:
                continue
            if build is None:
                build = artifact(number, sha)
                if not build:
                    break
            if not site:
                site = api(f'{team}/sites/', 'POST', {'name': name})['id']
            api(f'sites/{site}', 'PUT', build[surface])
            api(f'sites/{site}/metadata', 'PUT', {'preview_sha': sha})
            print(f'https://{name}.netlify.app  {sha}')


if __name__ == '__main__':
    reconcile(os.environ['PREVIEW_TEAM'], os.environ['PREVIEW_PREFIX'])
