import io
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

import publish


class PublishTest(unittest.TestCase):
    def test_lifecycle(self):
        pulls = [{'head': {'repo': {'full_name': publish.REPO}, 'sha': 'a'*40}, 'number': 12},
                 {'head': {'repo': {'full_name': 'fork/pebble'}}, 'number': 14}]

        def api(path):
            if path.startswith('pulls?'):
                return pulls
            if path == 'commits/dev':
                return {'sha': 'c'*40}
            if path.endswith('/artifacts'):
                return {'artifacts': [{'name': name, 'id': i, 'expired': False}
                                      for i, name in enumerate(['preview-12', 'verified-catalog'])]}
            return {'workflow_runs': [{'id': 1, 'head_sha': path.split('head_sha=')[1][:40],
                                       'path': '.github/workflows/' + ('ci.yml' if 'event=push' in path else 'review.yml'),
                                       'head_branch': 'dev', 'head_repository': {'full_name': publish.REPO}}]}

        def download(command, stdout, check):
            with ZipFile(stdout, 'w') as bundle:
                for base in ([''] if command[-1].endswith('/1/zip') else ['web/', 'mobile/', 'storybook/']):
                    bundle.writestr(base+'index.html', '<head></head>'+base)

        with tempfile.TemporaryDirectory() as tmp, patch.object(publish, 'ROOT', Path(tmp)), \
                patch.object(publish, 'api', api), patch.object(publish.subprocess, 'run', download):
            root = Path(tmp)
            publish.reconcile()
            self.assertFalse((root / '14').exists())
            self.assertNotIn('review.js', (root / 'design/index.html').read_text())
            self.assertIn('review.js', (root / '12/web/index.html').read_text())
            previous = (root / '12').resolve()
            pulls[0]['head']['sha'] = 'b'*40
            publish.reconcile()
            self.assertFalse(previous.exists())
            self.assertTrue((root / '12/mobile/index.html').exists())
            pulls.clear()
            publish.reconcile()
            self.assertFalse((root / '12').exists())
            self.assertTrue((root / 'design/index.html').is_file())

    def test_rejects_traversal(self):
        archive = io.BytesIO()
        with ZipFile(archive, 'w') as bundle:
            bundle.writestr('web/../bad', 'bad')
        with tempfile.TemporaryDirectory() as tmp, self.assertRaises(ValueError):
            publish.stage(archive, Path(tmp), False)


if __name__ == '__main__':
    unittest.main()
