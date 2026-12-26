#!/usr/bin/env python3
"""把已公开的 GitHub Release 镜像到 CNB (langgpt/LightRead), 国内下载的首选源。说明见 docs/cnb-mirror.md。

需要 Python 3.11+、gh、curl 和已登录的 cnb CLI (或环境变量 CNB_TOKEN), 权限 repo-release:rw。
默认只读校验; 加 --publish 才会建草稿 / 接着传 / 公开。可以重复执行。

  python3 scripts/mirror-cnb-cli.py app-v2.25.0
  python3 scripts/mirror-cnb-cli.py v2.25.0 --publish
"""
import argparse
import concurrent.futures
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time
from urllib.parse import urlsplit, unquote

REPO = 'langgpt/LightRead'
ORIGIN = 'yzfly/LightRead'
ROOT = f'https://cnb.cool/{REPO}/-/releases'


def check(ok, detail):
    if not ok:
        raise RuntimeError(detail)


def cnb(command, *args):
    env = dict(os.environ, CNB_API_ENDPOINT='https://api.cnb.cool')
    p = subprocess.run(['cnb', 'releases', command, '--repo', REPO, '-v', *args],
                       capture_output=True, env=env)
    try:
        result = json.loads(p.stdout)
    except ValueError:
        raise RuntimeError(f'{command}: CLI returned no valid JSON. Check cnb status.') from None
    status = result.get('status')
    check(status in (200, 201, 204),
          f'CNB {command}: HTTP {status}. Check personal CNB_TOKEN and repo-release:rw access.')
    return result['data']


def digest(path):
    with path.open('rb') as f:
        return 'sha256:' + hashlib.file_digest(f, 'sha256').hexdigest()


def download(url, dest, asset):
    for attempt in range(3):
        if attempt:
            time.sleep(2 ** attempt)
        p = subprocess.run(['curl', '-q', '-fsSL', '--proto', '=https', '--max-time', '480',
                            '--connect-timeout', '15', '--max-filesize', str(asset['size']),
                            '-o', str(dest), url], capture_output=True)
        if not p.returncode and dest.stat().st_size == asset['size']:
            check(digest(dest) == asset['digest'], f"Digest mismatch: {asset['name']}")
            return
    raise RuntimeError(f"Download failed: {asset['name']}")


def get_original(tag):
    r = json.loads(subprocess.check_output(['gh', 'api', '--hostname', 'github.com',
                                           f'repos/{ORIGIN}/releases/tags/{tag}']))
    check(r['tag_name'] == tag and r['published_at'] and not r['draft'] and not r['prerelease'],
          'Only public stable releases can be mirrored')
    assets = {}
    for a in r['assets']:
        name = a['name']
        check(name not in assets and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]*', name)
              and a['state'] == 'uploaded' and a['size'] > 0
              and re.fullmatch(r'sha256:[0-9a-f]{64}', a.get('digest') or '')
              and a['browser_download_url'] ==
              f'https://github.com/{ORIGIN}/releases/download/{tag}/{name}', 'Invalid GitHub asset')
        assets[name] = a
    check('SHA256SUMS' in assets, 'Missing SHA256SUMS')
    return r, assets


def check_sums(folder, tag, assets):
    seen = set()
    for line in (folder/'SHA256SUMS').read_text().splitlines():
        if not line.strip():
            continue
        h, name = line.split(maxsplit=1)
        name = name.removeprefix('*')
        check(name in assets and name not in seen and assets[name]['digest'] == 'sha256:' + h,
              'Invalid SHA256SUMS entry')
        seen.add(name)
    if tag.startswith('ios-'):
        ipa = f'LightRead_{tag[5:]}_ios_resign.ipa'
        check(seen == {ipa} and set(assets) == {ipa, 'SHA256SUMS'}, 'Unexpected iOS release')
    elif tag.startswith('app-'):
        apk = f'LightRead_{tag}_android_arm64.apk'
        check(seen == {apk} and set(assets) ==
              {apk, apk+'.json', apk+'.build.json', apk+'.sha256', 'SHA256SUMS'}, 'Incomplete app release')
    else:
        check(seen == set(assets)-{'SHA256SUMS'} and
              all(any(n.endswith(suffix) for n in seen) for suffix in
                  ['_x64-setup.exe', '_arm64-installer.exe', '_aarch64.dmg', '_x64.dmg',
                   '_amd64.AppImage', '_aarch64.appimage', '_amd64.deb', '_arm64.deb',
                   '.x86_64.rpm', '-aarch64.rpm']), 'Incomplete desktop release')


def lookup(tag):
    page = 1
    while True:
        rows = cnb('list-releases', '--page-size', '100', '--page', str(page))
        for item in rows:
            if item['tag_name'] == tag:
                return cnb('get-release-by-id', '--release-id', str(item['id']))
        if len(rows) < 100:
            return None
        page += 1


def missing(r, tag, assets):
    check(r['tag_name'] == tag and not r['prerelease'], 'Unexpected release')
    have = set()
    for a in r['assets'] or []:  # 刚建的草稿没有附件, CNB 返回 null
        name = a['name']
        check(name in assets and name not in have and not a['expired_at']
              and a['size'] == assets[name]['size']
              and a['hash_algo'] + ':' + a['hash_value'] == assets[name]['digest'],
              f'Unexpected attachment, refusing to overwrite: {name}')
        have.add(name)
    return set(assets)-have


def upload(rid, path):
    opt = ['--release-id', rid, '--ttl', '0']
    cap = cnb('post-release-asset-upload-url', *opt, '--asset-name', path.name,
              '--size', str(path.stat().st_size))
    url = cap['upload_url']
    verify = urlsplit(cap['verify_url'])
    prefix = f'/{REPO}/-/releases/{rid}/asset-upload-confirmation/'
    check(re.fullmatch(r'https://asset\.cnb\.cool/assets/[-a-zA-Z0-9_/]+', url)
          and verify.scheme == 'https' and verify.netloc == 'api.cnb.cool'
          and verify.path.lower().startswith(prefix.lower()), 'Invalid CNB upload URL')
    token, asset = verify.path[len(prefix):].split('/')
    check(token == urlsplit(url).path.split('/')[-1], 'CNB confirmation mismatch')
    p = subprocess.run(['curl', '-q', '-fsS', '--max-time', '600', '--connect-timeout', '20',
                        '-H', 'Content-Type: application/octet-stream', '--upload-file', str(path),
                        '--output', os.devnull, '--write-out', '%{http_code}', '--config', '-'],
                       input=f'url = "{url}"\n', capture_output=True, text=True)
    check(p.returncode == 0 and p.stdout == '200', f'Upload failed: {path.name}. Rerun to resume.')
    cnb('post-release-asset-upload-confirmation', *opt, '--upload-token', token,
        '--asset-path', unquote(asset))
    print('Uploaded', path.name, flush=True)


LINKS = [('Windows', [('Intel / AMD（x64）', '_x64-setup.exe'), ('ARM64', '_arm64-installer.exe')]),
         ('macOS', [('Apple 芯片（M 系列）', '_aarch64.dmg'), ('Intel', '_x64.dmg')]),
         ('Linux x64', [('AppImage', '_amd64.AppImage'), ('deb', '_amd64.deb'), ('rpm', '.x86_64.rpm')]),
         ('Linux ARM64', [('AppImage', '_aarch64.appimage'), ('deb', '_arm64.deb'), ('rpm', '-aarch64.rpm')]),
         ('iOS / iPadOS', [('下载 IPA（需自行签名）', '_ios_resign.ipa')]),
         ('安卓', [('安装包（ARM64）', '_android_arm64.apk')])]


def direct_links(tag, names):
    """发布页开头直接列各系统的下载链接, 读者不用在附件里找文件名。"""
    lines = []
    for system, kinds in LINKS:
        found = [f'[{label}]({ROOT}/download/{tag}/{name})' for label, suffix in kinds
                 for name in names if name.endswith(suffix)]
        if found:
            lines.append(f"**{system}**　{' · '.join(found)}")
    return '\n\n'.join(lines)


def run(tag, publish, folder):
    original, assets = get_original(tag)
    r = lookup(tag)
    if not r or r['draft']:
        check(publish, 'No public CNB release. Add --publish to create or resume.')
        with concurrent.futures.ThreadPoolExecutor(4) as pool:
            list(pool.map(lambda a: download(a['browser_download_url'], folder/a['name'], a), assets.values()))
        check_sums(folder, tag, assets)
        app = tag.startswith('app-')
        ios = tag.startswith('ios-')
        if not r:
            line = 'iOS IPA（需自行签名）' if ios else 'Android' if app else '桌面版（Windows / macOS / Linux）'
            data = dict(tag_name=tag, target_commitish='main', draft=True, make_latest='false',
                        name=f"轻阅 LightRead {tag.split('v')[-1]} · {line}",
                        body=direct_links(tag, assets) + f'\n\n[安装指南](https://code.jiangshu.ai/LightRead/docs/installation.html) · '
                             f'[完整源码与构建脚本](https://github.com/{ORIGIN}/tree/{tag}) · '
                             f'[正式发布](https://github.com/{ORIGIN}/releases/tag/{tag})\n\n'
                             + original['body'])
            r = cnb('post-release', '--data', json.dumps(data, ensure_ascii=False))
        check(r['draft'] and f'github.com/{ORIGIN}/tree/{tag}' in r['body'], 'Unexpected draft')
        rid = str(r['id'])
        todo = missing(r, tag, assets)
        with concurrent.futures.ThreadPoolExecutor(4) as pool:
            list(pool.map(lambda name: upload(rid, folder/name),
                          sorted(todo-{'SHA256SUMS'}, key=lambda n: -assets[n]['size'])))
        r = cnb('get-release-by-id', '--release-id', rid)
        check(r['draft'] and not (missing(r, tag, assets)-{'SHA256SUMS'}), 'Draft changed or incomplete')
        if 'SHA256SUMS' in todo:
            upload(rid, folder/'SHA256SUMS')
        r = cnb('get-release-by-id', '--release-id', rid)
        check(r['draft'] and not missing(r, tag, assets), 'Incomplete draft')
        cnb('patch-release', '--release-id', rid, '--data',
            json.dumps(dict(draft=False, make_latest='false' if app or ios else 'true')))
        r = cnb('get-release-by-id', '--release-id', rid)
    check(not r['draft'] and not missing(r, tag, assets), 'Public release incomplete')
    def verify(name):
        download(f'{ROOT}/download/{tag}/{name}', folder/name, assets[name])
        print('Verified', name, flush=True)
    with concurrent.futures.ThreadPoolExecutor(4) as pool:
        list(pool.map(verify, assets))
    check_sums(folder, tag, assets)
    print(f'{ROOT}/tag/{tag}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('tag')
    parser.add_argument('--publish', action='store_true')
    args = parser.parse_args()
    if not re.fullmatch(r'(app-|ios-)?v[0-9]+\.[0-9]+\.[0-9]+', args.tag):
        parser.error('Expected vX.Y.Z, app-vX.Y.Z or ios-vX.Y.Z')
    with tempfile.TemporaryDirectory(prefix='lr-cnb-') as d:
        run(args.tag, args.publish, Path(d))
