#!/usr/bin/env python3
"""Generate Motherboard's emoji catalog and per-locale keyword JSON files.

Data sources (Unicode-3.0 license):
- Unicode emoji-test.txt (https://www.unicode.org/Public/emoji/latest/emoji-test.txt)
- Unicode CLDR annotations (cldr-annotations-full & cldr-annotations-derived-full)

Usage:
    python3 scripts/generate-emoji-data.py
    python3 scripts/generate-emoji-data.py --emoji-test path/to/emoji-test.txt --cldr-dir path/to/cldr/package
"""

import argparse
import io
import json
import os
import tarfile
import tempfile
import urllib.request
from pathlib import Path

EMOJI_TEST_URL = 'https://www.unicode.org/Public/18.0.0/emoji/emoji-test.txt'
CLDR_FULL_URL = 'https://registry.npmjs.org/cldr-annotations-full/-/cldr-annotations-full-49.0.0.tgz'
CLDR_DERIVED_URL = (
    'https://registry.npmjs.org/cldr-annotations-derived-full/-/cldr-annotations-derived-full-49.0.0.tgz'
)

LOCALES = ['en', 'tr', 'de', 'fr', 'es', 'ja', 'pt', 'zh', 'ru', 'it', 'ko', 'pl', 'uk', 'nl', 'ar']

SKIN_TONES = {'1F3FB', '1F3FC', '1F3FD', '1F3FE', '1F3FF'}

GROUP_MAP = {
    'Smileys & Emotion': 'smileys',
    'People & Body': 'people',
    'Animals & Nature': 'animals',
    'Food & Drink': 'food',
    'Travel & Places': 'travel',
    'Activities': 'activities',
    'Objects': 'objects',
    'Symbols': 'symbols',
    'Flags': 'flags',
}


def download_bytes(url):
    with urllib.request.urlopen(url, timeout=60) as resp:
        return resp.read()


def parse_emoji_test(path):
    catalog = {cat: [] for cat in GROUP_MAP.values()}
    cur_group = None

    with open(path, encoding='utf-8') as f:
        for line in f:
            if line.startswith('# group: '):
                cur_group = GROUP_MAP.get(line[len('# group: '):].strip())
                continue
            if not cur_group or '; fully-qualified' not in line:
                continue

            cp_part, rest = line.split(';', 1)
            cps = cp_part.strip().split()
            if any(cp in SKIN_TONES for cp in cps):
                continue

            char = ''.join(chr(int(cp, 16)) for cp in cps)
            after_hash = rest.split('#', 1)[1].strip() if '#' in rest else ''
            parts = after_hash.split(' ', 2)
            name = parts[2].strip() if len(parts) >= 3 else after_hash
            catalog[cur_group].append([char, name])

    return catalog


def write_catalog_json(out_path, catalog):
    lines = ['{']
    group_items = list(catalog.items())
    for gi, (group, entries) in enumerate(group_items):
        lines.append(f'  {json.dumps(group, ensure_ascii=False)}: [')
        for ei, entry in enumerate(entries):
            comma = ',' if ei < len(entries) - 1 else ''
            lines.append(f'    {json.dumps(entry, ensure_ascii=False)}{comma}')
        gcomma = ',' if gi < len(group_items) - 1 else ''
        lines.append(f'  ]{gcomma}')
    lines.append('}\n')
    out_path.write_text('\n'.join(lines), encoding='utf-8')


def write_keywords_json(out_path, mapping):
    lines = ['{']
    items = list(mapping.items())
    for i, (char, text) in enumerate(items):
        comma = ',' if i < len(items) - 1 else ''
        lines.append(f'  {json.dumps(char, ensure_ascii=False)}: {json.dumps(text, ensure_ascii=False)}{comma}')
    lines.append('}\n')
    out_path.write_text('\n'.join(lines), encoding='utf-8')


def build_locale_keywords(cldr_dir, locale, ordered_chars):
    base_path = Path(cldr_dir) / 'annotations' / locale / 'annotations.json'
    derived_path = Path(cldr_dir) / 'annotationsDerived' / locale / 'annotations.json'

    base = json.loads(base_path.read_text(encoding='utf-8'))['annotations']['annotations']
    derived = {}
    if derived_path.exists():
        derived = json.loads(derived_path.read_text(encoding='utf-8'))['annotationsDerived']['annotations']

    out = {}
    missing = 0
    for ch in ordered_chars:
        stripped = ch.replace('\uFE0F', '')
        entry = base.get(ch) or derived.get(ch) or base.get(stripped) or derived.get(stripped)
        if not entry:
            missing += 1
            continue

        phrases = []
        seen = set()
        for phrase in list(entry.get('tts', [])) + list(entry.get('default', [])):
            cleaned = phrase.strip()
            key = cleaned.lower()
            if cleaned and key not in seen:
                seen.add(key)
                phrases.append(cleaned)
        out[ch] = ' '.join(phrases)

    if missing:
        raise RuntimeError(f'Locale {locale}: missing CLDR annotations for {missing} emojis')
    return out


def fetch_inputs(temp_dir):
    emoji_test = Path(temp_dir) / 'emoji-test.txt'
    print(f'Downloading {EMOJI_TEST_URL}...')
    emoji_test.write_bytes(download_bytes(EMOJI_TEST_URL))

    for url in (CLDR_FULL_URL, CLDR_DERIVED_URL):
        print(f'Downloading {url}...')
        raw = download_bytes(url)
        with tarfile.open(fileobj=io.BytesIO(raw), mode='r:gz') as tf:
            tf.extractall(temp_dir, filter='data')

    return emoji_test, Path(temp_dir) / 'package'


def main():
    parser = argparse.ArgumentParser(description='Generate emoji catalog and per-locale keyword JSON files.')
    parser.add_argument('--emoji-test', type=Path, help='Local path to Unicode emoji-test.txt')
    parser.add_argument('--cldr-dir', type=Path, help='Local path to extracted CLDR package directory')
    parser.add_argument('--out-dir', type=Path, default=Path('data'), help='Output directory (default: data)')
    args = parser.parse_args()

    if bool(args.emoji_test) != bool(args.cldr_dir):
        parser.error('Pass both --emoji-test and --cldr-dir, or neither to download them.')

    out_dir = args.out_dir
    kw_dir = out_dir / 'emoji-keywords'
    kw_dir.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory() as tmp:
        if args.emoji_test and args.cldr_dir:
            emoji_test_path = args.emoji_test
            cldr_dir = args.cldr_dir
        else:
            emoji_test_path, cldr_dir = fetch_inputs(tmp)

        catalog = parse_emoji_test(emoji_test_path)
        ordered_chars = [ch for entries in catalog.values() for ch, _ in entries]
        write_catalog_json(out_dir / 'emoji-catalog.json', catalog)
        print(f'Wrote {out_dir / "emoji-catalog.json"} ({len(ordered_chars)} emojis)')

        for locale in LOCALES:
            mapping = build_locale_keywords(cldr_dir, locale, ordered_chars)
            target = kw_dir / f'{locale}.json'
            write_keywords_json(target, mapping)
            size_kb = target.stat().st_size // 1024
            print(f'Wrote {target} ({len(mapping)} entries, {size_kb} KB)')


if __name__ == '__main__':
    main()
