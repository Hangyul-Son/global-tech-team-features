#!/usr/bin/env python3
"""Look after data/broker-picks.json, the dataset behind broker-picks.html.

  check        test the dataset against the page's evidence rules
  log          compare with an earlier version and write what the brokers changed into the change log
  private-copy build the page and its dataset as a folder, for the private copy on claude.ai

No dependencies and no network access: the research itself is done by a person or by Claude.
"""
import argparse
from datetime import date
import json
from pathlib import Path
import re
import subprocess
import sys
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / 'data/broker-picks.json'
SITE = 'https://hangyul-son.github.io/global-tech-team-features/'

SECTORS = {'chips', 'memory', 'equipment', 'hardware', 'software', 'internet', 'tech', 'all'}
ORDERS = {'stated', 'first', 'none'}
STRENGTHS = {'strong', 'single', 'weak'}
KINDS = {'sector', 'house', 'single'}
SOURCE_TYPES = {'broker', 'press', 'aggregator', 'social'}
CURRENCIES = {'USD', 'TWD', 'KRW', 'HKD', 'JPY', 'EUR', 'CNY', 'GBP', 'INR', 'CHF', 'DKK', 'CAD'}
# What a share trades in, by the exchange code at the end of its ticker. A target in another currency is a typing slip.
HOME_CURRENCY = {
    'TW': 'TWD', 'TWO': 'TWD', 'KS': 'KRW', 'KQ': 'KRW', 'HK': 'HKD', 'T': 'JPY', 'SS': 'CNY', 'SZ': 'CNY', 'NS': 'INR', 'BO': 'INR',
    'L': 'GBP', 'SW': 'CHF', 'CO': 'DKK', 'TO': 'CAD',
    'DE': 'EUR', 'PA': 'EUR', 'AS': 'EUR', 'MI': 'EUR', 'MC': 'EUR', 'BR': 'EUR', 'HE': 'EUR', 'VI': 'EUR', 'IR': 'EUR', 'LS': 'EUR',
}
CHANGE_TYPES = {'pick-added', 'pick-removed', 'new-first', 'rank', 'target-raised', 'target-cut', 'upgrade', 'downgrade', 'started', 'list-new'}
SYMBOL = {'USD': '$', 'TWD': 'NT$', 'KRW': '₩', 'HKD': 'HK$', 'JPY': '¥', 'EUR': '€', 'CNY': 'RMB ', 'GBP': '£', 'INR': '₹'}
# One company, several listings. Keep in step with SAME_COMPANY in js/broker-picks-core.js.
SAME_COMPANY = {
    '2330.TW': 'TSM', 'GOOG': 'GOOGL', '9988.HK': 'BABA', '9888.HK': 'BIDU', '9961.HK': 'TCOM',
    'TCEHY': '0700.HK', 'NTES': '9999.HK', 'ASML.AS': 'ASML', 'SAP.DE': 'SAP', '3308.HK': '300308.SZ', '3750.HK': '300750.SZ',
    'FOX': 'FOXA',
}
# Outlets whose own report is enough on its own to call a list well sourced.
MAJOR_HOSTS = ('cnbc.com', 'reuters.com', 'bloomberg.com', 'barrons.com', 'marketwatch.com', 'wsj.com', 'ft.com', 'nikkei.com', 'yna.co.kr', 'businessinsider.com')
# Their terms forbid automated collection, so they are never a source here.
BARRED_HOSTS = ('stockanalysis.com',)
REASON_WORDS = 45
JOINT_FIRSTS = 3   # a broker can name two or three joint first choices
# Words about how the page was made, and 'he' or 'she' in a cell that names nobody.
WORKING_NOTE = re.compile(r'\b(?:I|[Ww]e|[Oo]ur|[Hh]e|[Ss]he|[Hh]is|[Hh]er)\b|search (?:index|results?|tool|engine)|could be read|age stamp')


def company(ticker):
    return SAME_COMPANY.get(ticker, ticker)


def money(value, currency):
    text = f'{value:,.0f}' if float(value).is_integer() else f'{value:,.2f}'
    return f"{SYMBOL.get(currency, (currency or '') + ' ')}{text}"


def host_is(url, hosts):
    host = (urlsplit(url).hostname or '').lower()
    return any(host == h or host.endswith('.' + h) for h in hosts)


def is_day(value):
    if not isinstance(value, str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}', value):
        return False
    try:
        date.fromisoformat(value)
    except ValueError:
        return False
    return True


# ---- check ----
def source_problems(sources, where, latest):
    found = []
    if not isinstance(sources, list) or not sources:
        return [f'{where}: needs at least one source']
    for source in sources:
        url = source.get('url') or ''
        if urlsplit(url).scheme != 'https' or not urlsplit(url).hostname:
            found.append(f'{where}: source link is not https: {url!r}')
        if host_is(url, BARRED_HOSTS):
            found.append(f'{where}: {urlsplit(url).hostname} does not allow automated collection')
        if not source.get('label'):
            found.append(f'{where}: source without a name')
        if source.get('type') not in SOURCE_TYPES:
            found.append(f"{where}: unknown source type {source.get('type')!r}")
        if source.get('date') is not None and not (is_day(source['date']) and source['date'] <= latest):
            found.append(f"{where}: bad source date {source.get('date')!r}")
    return found


def publisher(source):
    """Who wrote a report. 'Seeking Alpha via TradingView' is Seeking Alpha's, wherever it is read."""
    return (source.get('label') or '').split(' via ')[0].strip().lower()


def earned_strength(sources):
    """How well a set of sources supports a list: strong, single or weak. Copies of one report count once."""
    solid = [s for s in sources if s.get('type') in ('broker', 'press')]
    if any(s.get('type') == 'broker' or host_is(s['url'], MAJOR_HOSTS) for s in solid) or len({publisher(s) for s in solid}) >= 2:
        return 'strong'
    return 'single' if solid else 'weak'


def about_problems(entry, where, key):
    # The page prints "about 20 Oct" when the reports show no exact day.
    return [f'{where}: {key} is true or left out, not {entry[key]!r}'] if key in entry and entry[key] is not True else []


def target_problems(entry, where, latest, day_key):
    found = about_problems(entry, where, 'targetAbout' if day_key == 'targetDate' else 'about')
    target, currency = entry.get('target'), entry.get('currency')
    if target is None:
        if entry.get('previousTarget') is not None:
            found.append(f'{where}: an earlier target without a current one')
        return found
    if isinstance(target, bool) or not isinstance(target, (int, float)) or target <= 0:
        found.append(f'{where}: bad target {target!r}')
    if currency not in CURRENCIES:
        found.append(f'{where}: bad currency {currency!r}')
    home = HOME_CURRENCY.get((entry.get('ticker') or '').rpartition('.')[2]) if '.' in (entry.get('ticker') or '') else None
    if home and currency in CURRENCIES and currency != home:
        found.append(f'{where}: a target in {currency} for a share that trades in {home}')
    if not is_day(entry.get(day_key)) or entry[day_key] > latest:
        found.append(f'{where}: a target needs the date it was set or repeated, not {entry.get(day_key)!r}')
    previous = entry.get('previousTarget')
    if previous is not None and (isinstance(previous, bool) or not isinstance(previous, (int, float)) or previous <= 0):
        found.append(f'{where}: bad earlier target {previous!r}')
    return found


def wording_problems(text, where):
    hit = WORKING_NOTE.search(text or '')
    return [f'{where}: write this for the reader, without "{hit[0]}"'] if hit else []


def problems(data, coverage=None):
    """Every way the dataset breaks the page's rules, in plain words."""
    found = []
    if data.get('schemaVersion') != 1:
        found.append('schemaVersion must be 1')
    latest = data.get('checkedAt')
    if not is_day(latest):
        return found + ['checkedAt must be a day such as 2026-12-29']
    if not isinstance(data.get('year'), int):
        found.append('year must be a number')
    if coverage is not None and set(data.get('coverage', [])) != set(coverage):
        found.append(f"coverage differs from the calendar: {sorted(set(data.get('coverage', [])) ^ set(coverage))}")

    brokers = {}
    for broker in data.get('brokers', []):
        if broker['id'] in brokers:
            found.append(f"broker {broker['id']} is listed twice")
        brokers[broker['id']] = broker
        if not broker.get('name') or not broker.get('short'):
            found.append(f"broker {broker['id']} needs a name and a short name")
        if 'clsa' in (broker['id'] + broker.get('name', '')).lower():
            found.append('CLSA is the house broker and is not tracked here')
        if broker.get('checkedAt') is not None and not (is_day(broker['checkedAt']) and broker['checkedAt'] <= latest):
            found.append(f"broker {broker['id']}: bad checkedAt")

    list_ids = set()
    for entry in data.get('lists', []):
        where = f"list {entry.get('id')}"
        if entry.get('id') in list_ids:
            found.append(f'{where} appears twice')
        list_ids.add(entry.get('id'))
        if entry.get('broker') not in brokers:
            found.append(f'{where}: unknown broker')
        if not entry.get('title'):
            found.append(f'{where}: needs a title')
        for key, allowed in (('sector', SECTORS), ('order', ORDERS), ('strength', STRENGTHS), ('kind', KINDS)):
            if entry.get(key) not in allowed:
                found.append(f'{where}: bad {key} {entry.get(key)!r}')
        if not is_day(entry.get('date')) or entry['date'] > latest:
            found.append(f"{where}: bad date {entry.get('date')!r}")
        found += about_problems(entry, where, 'about') + source_problems(entry.get('sources'), where, latest)
        for key in ('view', 'orderNote', 'conflict'):
            found += wording_problems(entry.get(key), f'{where}, {key}')
        for left in entry.get('leftOut') or []:
            spot = f"{where}, left out {left.get('ticker')}"
            found += wording_problems(left.get('note'), spot)
            if not re.match(r'[^a-z].*\.$', left.get('note') or '', re.S):
                found.append(f'{spot}: the note needs a capital letter and a period')
        picks = entry.get('picks') or []
        if not picks:
            found.append(f'{where}: has no stocks')
        seen, ranks = set(), []
        for pick in picks:
            spot = f"{where}, {pick.get('ticker')}"
            if not pick.get('ticker') or not pick.get('company'):
                found.append(f'{spot}: needs a ticker and a company name')
            if company(pick.get('ticker')) in seen:
                found.append(f'{spot}: listed twice')
            seen.add(company(pick.get('ticker')))
            if pick.get('rank') is not None:
                ranks.append(pick['rank'])
            if pick.get('firstIn') is not None and not (isinstance(pick['firstIn'], str) and 0 < len(pick['firstIn']) <= 32):
                found.append(f"{spot}: firstIn names one part of the list in a few words, not {pick['firstIn']!r}")
            if pick.get('since') is not None and not (is_day(pick['since']) and pick['since'] <= latest):
                found.append(f"{spot}: bad date for when it was named, {pick['since']!r}")
            found += target_problems(pick, spot, latest, 'targetDate')
            if pick.get('reason') and len(pick['reason'].split()) > REASON_WORDS:
                found.append(f"{spot}: reason is longer than {REASON_WORDS} words")
            found += wording_problems(pick.get('reason'), f'{spot}, reason')
            if pick.get('sources'):
                found += source_problems(pick['sources'], spot, latest)
        # A number on the page is a claim about the broker's own order.
        if entry.get('order') == 'none' and ranks:
            found.append(f'{where}: no order was given, so no stock may carry a number')
        if entry.get('order') == 'first' and not (set(ranks) == {1} and len(ranks) <= JOINT_FIRSTS):
            found.append(f'{where}: one first choice expected, or up to {JOINT_FIRSTS} joint ones, found {ranks}')
        if entry.get('order') == 'stated' and (len(ranks) < 2 or sorted(ranks) != list(range(1, len(ranks) + 1))):
            found.append(f'{where}: a stated order must run 1, 2, 3…, found {sorted(ranks)}')
        if entry.get('sources') and entry.get('strength') in STRENGTHS:
            every = entry['sources'] + [s for p in picks for s in p.get('sources') or []]
            allowed = {'strong': ('strong', 'single', 'weak'), 'single': ('single', 'weak'), 'weak': ('weak',)}[earned_strength(every)]
            if entry['strength'] not in allowed:
                found.append(f"{where}: marked {entry['strength']} but its sources only support {earned_strength(every)}")
        if entry.get('partial') and entry.get('size') is not None and entry['size'] <= len(picks):
            found.append(f'{where}: marked as part of a list but holds all {len(picks)} names')

    seen = set()
    on_list = {(e.get('broker'), company(p.get('ticker')), p.get('currency')): e.get('id')
               for e in data.get('lists', []) for p in e.get('picks') or [] if p.get('target') is not None}
    for entry in data.get('targets', []):
        where = f"target {entry.get('broker')} {entry.get('ticker')}"
        key = (entry.get('broker'), company(entry.get('ticker')), entry.get('currency'))
        if key in seen:
            found.append(f'{where}: listed twice')
        seen.add(key)
        # Two copies drift apart: one gets the next move and the other does not.
        if key in on_list:
            found.append(f'{where}: list {on_list[key]} already holds this number, so keep it there')
        if entry.get('broker') not in brokers:
            found.append(f'{where}: unknown broker')
        if entry.get('target') is None:
            found.append(f'{where}: has no target')
        found += target_problems(entry, where, latest, 'date')
        found += source_problems(entry.get('sources'), where, latest)

    days = []
    for change in data.get('changes', []):
        where = f"change {change.get('date')} {change.get('broker')} {change.get('ticker') or ''}".strip()
        if change.get('broker') not in brokers:
            found.append(f'{where}: unknown broker')
        if change.get('type') not in CHANGE_TYPES:
            found.append(f"{where}: unknown type {change.get('type')!r}")
        if not is_day(change.get('date')) or change['date'] > latest:
            found.append(f'{where}: bad date')
        else:
            days.append(change['date'])
        if not change.get('detail'):
            found.append(f'{where}: needs a sentence')
        found += wording_problems(change.get('detail'), where)
        # Without one it would show under every sector filter.
        if change.get('sector') not in SECTORS and change.get('list') not in list_ids:
            found.append(f'{where}: needs a sector, or the list it belongs to')
        found += source_problems(change.get('sources'), where, latest)
    if days != sorted(days, reverse=True):
        found.append('changes must run from newest to oldest')
    return found


def calendar_coverage():
    """The calendar's starred companies, as tickers."""
    events = json.loads((ROOT / 'data/events.json').read_text(encoding='utf-8'))
    ids = []
    for entry in events['companies']:
        if entry['coverage']:
            named = re.search(r'\(([A-Z]{1,5})\)$', entry['name'])
            ids.append(entry['id'] if re.fullmatch(r'[A-Z]{1,5}', entry['id']) or not named else named.group(1))
    return ids


# ---- log ----
def newest_target(entry):
    return entry.get('targetDate') or entry.get('date')


def home_sector(data, ticker):
    """The sector most lists put a stock in, leaving out house and mixed lists; 'all' when no technology list has it."""
    held = [entry['sector'] for entry in data['lists'] for pick in entry['picks'] if company(pick['ticker']) == company(ticker)]
    single = [s for s in held if s not in ('tech', 'all')]
    return max(sorted(set(single)), key=single.count) if single else 'tech' if 'tech' in held else 'all'


def changes_between(old, new):
    """What the brokers changed between two versions of the dataset, as change-log entries."""
    names = {b['id']: b['name'] for b in new['brokers']}
    before = {entry['id']: entry for entry in old.get('lists', [])}
    after = {entry['id']: entry for entry in new.get('lists', [])}
    made = []

    def add(kind, entry, stock, detail, when, sources, was=None, now=None):
        made.append({'date': when, 'broker': entry['broker'], 'list': entry.get('id'), 'sector': entry['sector'], 'type': kind,
                     'ticker': stock and stock['ticker'], 'company': stock and stock['company'],
                     'from': was, 'to': now, 'detail': detail, 'sources': sources})

    def compare_target(entry, was, now, sources):
        if was.get('target') is None or now.get('target') is None or was.get('currency') != now.get('currency') or was['target'] == now['target']:
            return
        raised = now['target'] > was['target']
        a, b = money(was['target'], was['currency']), money(now['target'], now['currency'])
        add('target-raised' if raised else 'target-cut', entry, now,
            f"{names[entry['broker']]} {'raised' if raised else 'cut'} its {now['company']} target to {b} from {a}.",
            newest_target(now), sources, a, b)

    for list_id, entry in after.items():
        broker = names[entry['broker']]
        if list_id not in before:
            stocks = ', '.join(p['company'] for p in entry['picks'][:4]) + (' and others' if len(entry['picks']) > 4 else '')
            add('list-new', entry, None, f"{broker} published a new list, {entry['title']}: {stocks}.", entry['date'], entry['sources'])
            continue
        was_picks = {company(p['ticker']): p for p in before[list_id]['picks']}
        now_picks = {company(p['ticker']): p for p in entry['picks']}
        firsts_was = {key: p for key, p in was_picks.items() if p.get('rank') == 1}
        firsts_now = {key: p for key, p in now_picks.items() if p.get('rank') == 1}
        new_firsts = {key: p for key, p in firsts_now.items() if key not in firsts_was}
        former = ' and '.join(p['company'] for p in firsts_was.values()) or None
        for pick in new_firsts.values():
            joint = len(firsts_now) > 1
            add('new-first', entry, pick, f"{broker} made {pick['company']} {'a joint' if joint else 'its'} first choice in {entry['title']}" + (f', in place of {former}.' if former and not joint else '.'),
                entry['date'], pick.get('sources') or entry['sources'], former, pick['company'])
        for key, pick in now_picks.items():
            sources = pick.get('sources') or entry['sources']
            if key not in was_picks:
                if key not in new_firsts:
                    add('pick-added', entry, pick, f"{broker} added {pick['company']} to {entry['title']}.", entry['date'], sources)
                continue
            was = was_picks[key]
            compare_target(entry, was, pick, sources)
            if was.get('rank') != pick.get('rank') and not (new_firsts and (key in new_firsts or key in firsts_was)):
                place = lambda p: f"number {p['rank']}" if p.get('rank') else 'no stated place'
                add('rank', entry, pick, f"{broker} moved {pick['company']} from {place(was)} to {place(pick)} in {entry['title']}.", entry['date'], sources, place(was), place(pick))
        for key, pick in was_picks.items():
            if key not in now_picks:
                add('pick-removed', entry, pick, f"{broker} took {pick['company']} off {entry['title']}.", entry['date'], entry['sources'])

    old_targets = {(t['broker'], t['ticker'], t['currency']): t for t in old.get('targets', [])}
    for target in new.get('targets', []):
        was = old_targets.get((target['broker'], target['ticker'], target['currency']))
        if was:
            compare_target({'broker': target['broker'], 'id': None, 'sector': home_sector(new, target['ticker'])}, was, target, target['sources'])

    known = {(c['broker'], c.get('ticker'), c['type'], c.get('to'), c['date']) for c in new.get('changes', [])}
    unique = {}
    for change in made:
        key = (change['broker'], change['ticker'], change['type'], change['to'], change['date'])
        # The same target move can show on two lists of one broker: log it once.
        if key not in known or change['type'] in ('pick-added', 'pick-removed', 'list-new'):
            unique.setdefault(key + ((change['list'],) if change['type'] in ('pick-added', 'pick-removed', 'list-new', 'rank') else ()), change)
    return list(unique.values())


def committed(revision, path='data/broker-picks.json'):
    shown = subprocess.run(['git', 'show', f'{revision}:{path}'], cwd=ROOT, capture_output=True, text=True, encoding='utf-8')
    if shown.returncode:
        raise SystemExit(f'No {path} at {revision}: {shown.stderr.strip()}')
    return json.loads(shown.stdout)


def save(data, path=DATA):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=1) + '\n', encoding='utf-8')


# ---- private copy ----
def private_page(html, css, js, site=SITE):
    """The page with its styles and scripts inside and links to the rest of the site made absolute. The dataset stays a file beside it."""
    page = re.sub(r'<meta http-equiv="Content-Security-Policy"[^>]*>\n?', '', html)
    page = re.sub(r'<link rel="stylesheet"[^>]*>\n?', '', page)
    page = re.sub(r'<script src="[^"]*" defer></script>\n?', '', page)
    page = page.replace('</title>', '</title>\n<meta name="claude:search" content="Broker top picks tracker. Lists the stocks each major broker prefers for the year, in the order the broker gave, with its target price, its reason, the date and the source. Switch between by broker, by stock and a dated change log; filter by sector, broker or coverage. White tables with a dark side list of brokers. Also: pecking order, conviction list, best ideas, analyst top picks.">', 1)
    page = page.replace('</head>', '<style>\n' + css.replace('</', '<\\/') + '\n</style>\n</head>', 1)
    for name in ('index.html', 'models.html'):
        page = page.replace(f'href="{name}"', f'href="{site}{name}" target="_blank" rel="noopener"')
    page = page.replace('href="broker-picks.html"', 'href="#brokers"')
    page = re.sub(r'<a href="data/broker-picks\.json">Public dataset ↗</a>', '', page)
    page = re.sub(r'<noscript>.*?</noscript>', '', page, flags=re.S)
    return page.replace('</body>', ''.join(f'<script>\n{part}\n</script>\n' for part in js) + '</body>', 1)


def write_private_copy(folder):
    """index.html and data/broker-picks.json, ready to be published together."""
    read = lambda name: (ROOT / name).read_text(encoding='utf-8')
    page = private_page(read('broker-picks.html'), read('css/events.css') + read('css/broker-picks.css'), [read('js/broker-picks-core.js'), read('js/broker-picks.js')])
    (folder / 'data').mkdir(parents=True, exist_ok=True)
    (folder / 'index.html').write_text(page, encoding='utf-8')
    (folder / 'data/broker-picks.json').write_text(read('data/broker-picks.json'), encoding='utf-8')
    return [folder / 'index.html', folder / 'data/broker-picks.json']


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest='command', required=True)
    commands.add_parser('check', help='test the dataset')
    log = commands.add_parser('log', help='write what changed since a committed version into the change log')
    log.add_argument('--since', default='HEAD', help='git revision to compare with (default: HEAD)')
    log.add_argument('--dry-run', action='store_true', help='print the entries without saving them')
    copy = commands.add_parser('private-copy', help='build the page and its dataset as a folder')
    copy.add_argument('--out', type=Path, required=True, help='folder to write')
    args = parser.parse_args(argv)

    if args.command == 'private-copy':
        for path in write_private_copy(args.out):
            print(f'Wrote {path} ({path.stat().st_size:,} bytes).')
        return 0
    data = json.loads(DATA.read_text(encoding='utf-8'))
    if args.command == 'log':
        entries = changes_between(committed(args.since), data)
        for change in entries:
            print(f"{change['date']}  {change['detail']}")
        if not entries:
            print(f'No broker changed anything since {args.since}.')
        elif not args.dry_run:
            data['changes'] = sorted(entries + data['changes'], key=lambda c: c['date'], reverse=True)
            save(data)
        return 0
    found = problems(data, calendar_coverage())
    for problem in found:
        print('PROBLEM', problem)
    picks = sum(len(entry['picks']) for entry in data['lists'])
    print(f"{len(data['brokers'])} brokers, {len(data['lists'])} lists, {picks} picks, {len(data.get('targets', []))} further targets, {len(data['changes'])} changes; {len(found)} problems.")
    return 1 if found else 0


if __name__ == '__main__':
    sys.exit(main())
