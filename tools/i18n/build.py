#!/usr/bin/env python3
"""Assemble les lots de traduction en app/renderer/i18n/<langue>.js.

Usage : python3 tools/i18n/build.py en
Extraction (après une modification du code) :
  node tools/i18n/extract.mjs . <fichiers>   (voir la liste des fichiers dans l'historique du dépôt)
"""
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
lang = sys.argv[1] if len(sys.argv) > 1 else 'en'
here = os.path.join(ROOT, 'tools', 'i18n')


def unesc(s):
    return re.sub(r'\\(.)', lambda m: {'n': '\n', 't': '\t', '\\': '\\'}.get(m.group(1), m.group(0)), s)


src = {}
for line in open(os.path.join(here, 'source.tsv'), encoding='utf-8', newline='').read().split('\n'):
    if not line:
        continue
    i, kind, _loc, text = line.split('\t', 3)
    src[int(i)] = (kind, unesc(text))

tr = {}
d = os.path.join(here, lang)
for f in sorted(os.listdir(d)):
    if not f.endswith('.tsv'):
        continue
    for n, line in enumerate(open(os.path.join(d, f), encoding='utf-8', newline='').read().split('\n'), 1):
        line = line.rstrip('\r')
        if not line.strip() or line.startswith('#'):
            continue
        m = re.match(r'^(\d+)[\t|](.*)$', line)
        if not m:
            sys.exit(f'{f}:{n} : ligne illisible (attendu « id|traduction »)')
        i, t = m.group(1), m.group(2)
        tr[int(i)] = unesc(t)

out = {'exact': {}, 'tpl': {}}
missing, bad = [], []
for i, (kind, fr) in src.items():
    if i not in tr:
        missing.append(i)
        continue
    t = tr[i]
    key = fr.strip()
    val = key if t.strip() == '=' else t.strip()
    if val == key:
        continue
    if kind == 'tpl':
        if not set(re.findall(r'\{\d+\}', val)) <= set(re.findall(r'\{\d+\}', key)):
            bad.append((i, key, val))
            continue
    out[kind][key] = val

# Textes ajoutés à la main (hors extraction) : tools/i18n/<langue>-extra.tsv, lignes « texte français|traduction ».
extra = os.path.join(here, f'{lang}-extra.tsv')
if os.path.exists(extra):
    for n, line in enumerate(open(extra, encoding='utf-8', newline='').read().split('\n'), 1):
        line = line.rstrip('\r')
        if not line.strip() or line.startswith('#'):
            continue
        if '|' not in line:
            sys.exit(f'{extra}:{n} : attendu « français|traduction »')
        fr, t = line.split('|', 1)
        fr, t = unesc(fr).strip(), unesc(t).strip()
        out['tpl' if re.search(r'\{\d+\}', fr) else 'exact'][fr] = t

dest = os.path.join(ROOT, 'app', 'renderer', 'i18n')
os.makedirs(dest, exist_ok=True)
body = json.dumps(out, ensure_ascii=False, separators=(',', ':'))
with open(os.path.join(dest, f'{lang}.js'), 'w', encoding='utf-8') as fh:
    fh.write(f'// Généré par tools/i18n/build.py : ne pas modifier à la main.\n'
             f'(function (d) {{ if (typeof window !== "undefined" && window.I18N) window.I18N.add("{lang}", d); '
             f'if (typeof module !== "undefined") module.exports = d; }})({body});\n')
print(f'{lang}: {len(out["exact"])} textes, {len(out["tpl"])} modèles, {len(missing)} manquants, {len(bad)} variables incohérentes')
for b in bad[:20]:
    print('  variables :', b)


# Team Manager eSport Launcher : ses textes sont dans tools/i18n/launcher-<langue>.tsv (« français|traduction »).
lf = os.path.join(here, f'launcher-{lang}.tsv')
if os.path.exists(lf):
    lo = {'exact': {}, 'tpl': {}}
    for n, line in enumerate(open(lf, encoding='utf-8', newline='').read().split('\n'), 1):
        line = line.rstrip('\r')
        if not line.strip() or line.startswith('#'):
            continue
        fr, t = line.split('|', 1)
        fr, t = unesc(fr).strip(), unesc(t).strip()
        if fr != t:
            lo['tpl' if re.search(r'\{\d+\}', fr) else 'exact'][fr] = t
    ld = os.path.join(ROOT, 'launcher', 'i18n')
    os.makedirs(ld, exist_ok=True)
    with open(os.path.join(ld, f'{lang}.js'), 'w', encoding='utf-8') as fh:
        fh.write(f'// Généré par tools/i18n/build.py : ne pas modifier à la main.\n'
                 f'(function (d) {{ if (typeof window !== "undefined" && window.I18N) window.I18N.add("{lang}", d); '
                 f'if (typeof module !== "undefined") module.exports = d; }})({json.dumps(lo, ensure_ascii=False, separators=(",", ":"))});\n')
    print(f'launcher {lang}: {len(lo["exact"])} textes, {len(lo["tpl"])} modèles')
