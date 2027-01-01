from io import BytesIO
import json
import unittest
from unittest.mock import patch
from zipfile import ZipFile

import publish


def archive(extra=None):
    result = BytesIO()
    with ZipFile(result, 'w') as bundle:
        for surface in publish.SURFACES:
            bundle.writestr(surface + '/index.html', surface)
            bundle.writestr(surface + '/review.js', '// test')
        if extra:
            bundle.writestr(extra, 'unexpected')
    return result.getvalue()


class PublishTest(unittest.TestCase):
    def test_lifecycle(self):
        pulls = [{'head': {'repo': {'full_name': publish.REPO}, 'sha': 'a'*40}, 'number': 12},
                 {'head': {'repo': {'full_name': 'fork/pebble'}}, 'number': 14}]
        sites = {'unrelated': 'team', 'pr-7-web-peb': 'other'}
        revisions = {}
        uploads = []

        def api(path, method='GET', data=None):
            if path == 'accounts/test':
                return {'id': 'team'}
            if path.startswith('sites?'):
                return [{'name': name, 'id': name, 'account_id': team} for name, team in sites.items()]
            if method == 'POST':
                sites[data['name']] = 'team'
                return {'id': data['name']}
            site = path.split('/')[1]
            if method == 'DELETE':
                del sites[site]
            elif method == 'GET':
                return revisions.get(site, {})
            elif path.endswith('/metadata'):
                revisions[site] = data
            else:
                with ZipFile(BytesIO(data)) as bundle:
                    self.assertEqual(bundle.read('index.html').decode(), site.split('-')[2])
                    uploads.append(bundle.read('revision.txt').decode())

        with patch.object(publish, 'github', side_effect=lambda _: json.dumps(pulls)), \
                patch.object(publish, 'api', api), \
                patch.object(publish, 'artifact', side_effect=lambda n, sha: publish.bundles(archive(), sha)):
            publish.reconcile('test', 'peb')
            publish.reconcile('test', 'peb')
            self.assertEqual(uploads, ['a'*40]*2)
            pulls[0]['head']['sha'] = 'b'*40
            publish.reconcile('test', 'peb')
            self.assertEqual(uploads[2:], ['b'*40]*2)
            pulls.clear()
            publish.reconcile('test', 'peb')
            self.assertEqual(sites, {'unrelated': 'team', 'pr-7-web-peb': 'other'})

    def test_rejects_unsafe_names(self):
        for name in ('web/../bad', 'mobile/_redirects', 'web/netlify.toml', 'mobile/.env'):
            with self.assertRaises(ValueError):
                publish.bundles(archive(name), 'a'*40)


if __name__ == '__main__':
    unittest.main()
