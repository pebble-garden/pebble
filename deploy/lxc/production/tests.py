from pathlib import Path
import tempfile, subprocess, os
script=Path('deploy-prod.sh').read_text()
for case in ('failed-ci','stale','ok','bad-rollout','no-change','wrong-image','wrong-page','wrong-revision'):
 with tempfile.TemporaryDirectory() as d:
  root=Path(d)
  sha='a'*40
  (root/"providers.env").write_text("SMTP_URL=smtps://test.invalid")
  if case=="bad-rollout": (root/"deployed").write_text("old")
  if case=='no-change' : (root/'deployed').write_text(sha)
  tmp=script.replace('/opt/pebble-prod',d)
  tmp=tmp[:tmp.index('if ! python3')]+'if ! test "$CASE" != failed-ci; '+tmp[tmp.index('then\n  echo "No passing'):]
  for name,src in dict(git='''if [[ $1 == clone ]]; then mkdir -p "${!#}/frontend/public"; elif [[ $CASE == stale && $1 == -C ]]; then echo other; else echo "$SHA"; fi''',docker='''echo "$*" >>calls
if [[ $1 == image && $2 == inspect ]]; then echo id; fi
if [[ $1 == inspect ]]; then if [[ $CASE == wrong-image ]]; then echo stale; else echo id; fi; fi
if [[ $* == *pg_dump* ]]; then echo backup; fi
if [[ $* == *pg_restore* ]]; then cat >/dev/null; fi
if [[ $CASE == bad-rollout && $* == *"150 web" && ! -e fail ]]; then touch fail; exit 1; fi''',curl='''if [[ $* == *revision* ]]; then
  if [[ $CASE == wrong-revision ]]; then echo stale; else echo "$SHA"; fi
elif [[ $* == *:1908?/ ]]; then
  if [[ $CASE == wrong-page ]]; then echo wrong; else echo '<div id="root">'; fi
else echo '{"status":"ok"}'; fi''').items():
   f=root/name;f.write_text('#!/bin/bash\n'+src);f.chmod(0o755)
  p=subprocess.run(['bash','-c',tmp],env=dict(os.environ,CASE=case,SHA=sha,PATH=d+':'+os.environ['PATH']),capture_output=True,text=True)
  assert p.returncode==(1 if case=='bad-rollout' or case.startswith('wrong-') else 0),(case,p.stderr)
  assert (root/'deployed').exists()==(case in ('ok','no-change','bad-rollout'))
  if case=='bad-rollout': assert 'web:previous pebble-prod-web:latest' in (root/'calls').read_text()
  print(case,'PASS')
