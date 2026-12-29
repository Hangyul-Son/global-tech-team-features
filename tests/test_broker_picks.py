"""Rules behind the Broker picks page (broker-picks.html) and its dataset.

A number next to a stock says "the broker put it in this place", and a target says "this broker
published this price on this day". These tests keep the dataset from claiming more than that.
None of them depends on today's date or on the network.
"""
import copy
import importlib.util
import json
from pathlib import Path
import re
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('broker_picks', ROOT / 'scripts/broker_picks.py')
broker_picks = importlib.util.module_from_spec(spec)
spec.loader.exec_module(broker_picks)


def source(label='CNBC', url='https://www.cnbc.com/2026/12/17/example.html', kind='press', when='2026-12-17'):
    return {'label': label, 'title': 'Example report', 'url': url, 'date': when, 'type': kind}


def pick(ticker, company, rank=None, target=None, **extra):
    return {'rank': rank, 'ticker': ticker, 'company': company, 'rating': 'Buy', 'target': target, 'currency': 'USD' if target else None,
            'previousTarget': None, 'targetDate': '2026-12-17' if target else None, 'analyst': None, 'reason': 'Growing faster than its rivals.', 'sources': [], **extra}


def example():
    """A small dataset that passes every rule."""
    return {
        'schemaVersion': 1, 'year': 2027, 'checkedAt': '2026-12-29', 'coverage': ['NVDA', 'AVGO', 'TSM'],
        'brokers': [{'id': 'AAA', 'name': 'Alpha Securities', 'short': 'Alpha', 'aliases': [], 'checkedAt': '2026-12-29'},
                    {'id': 'BBB', 'name': 'Beta Bank', 'short': 'Beta', 'aliases': [], 'checkedAt': '2026-12-29'}],
        'lists': [
            {'id': 'aaa-chips', 'broker': 'AAA', 'title': 'US chips', 'sector': 'chips', 'region': 'US', 'kind': 'sector', 'order': 'stated', 'orderNote': None, 'analysts': ['Ann Lee'],
             'date': '2026-12-17', 'dateBasis': 'article', 'view': None, 'partial': False, 'size': None, 'strength': 'strong', 'conflict': None, 'sources': [source()],
             'picks': [pick('AVGO', 'Broadcom', 1, 500), pick('NVDA', 'Nvidia', 2, 280), pick('AMD', 'AMD', 3)], 'leftOut': []},
            {'id': 'bbb-chips', 'broker': 'BBB', 'title': 'Semiconductors', 'sector': 'chips', 'region': 'US', 'kind': 'sector', 'order': 'none', 'orderNote': None, 'analysts': [],
             'date': '2026-12-10', 'dateBasis': 'article', 'view': None, 'partial': False, 'size': None, 'strength': 'strong', 'conflict': None, 'sources': [source()],
             'picks': [pick('NVDA', 'Nvidia', None, 300), pick('TSM', 'TSMC')], 'leftOut': []},
        ],
        'targets': [{'ticker': 'TSM', 'company': 'TSMC', 'broker': 'AAA', 'analyst': None, 'rating': 'Buy', 'target': 520, 'currency': 'USD', 'previousTarget': None, 'date': '2026-12-01', 'sources': [source(when='2026-12-01')]}],
        'changes': [{'date': '2026-12-17', 'broker': 'AAA', 'list': 'aaa-chips', 'type': 'new-first', 'ticker': 'AVGO', 'company': 'Broadcom', 'from': 'Nvidia', 'to': 'Broadcom',
                     'detail': 'Alpha Securities made Broadcom its first choice, in place of Nvidia.', 'sources': [source()]}],
    }


class PublishedDatasetTests(unittest.TestCase):
    def setUp(self):
        self.data = json.loads((ROOT / 'data/broker-picks.json').read_text(encoding='utf-8'))

    def test_the_dataset_follows_every_rule(self):
        self.assertEqual(broker_picks.problems(self.data, broker_picks.calendar_coverage()), [])

    def test_the_brokers_the_owner_named_are_there(self):
        listed = {entry['broker'] for entry in self.data['lists']}
        self.assertTrue({'GS', 'JPM', 'BAC', 'CITI', 'BERN'} <= listed, listed)

    def test_every_pick_can_be_traced_to_a_public_report(self):
        for entry in self.data['lists']:
            for stock in entry['picks']:
                with self.subTest(list=entry['id'], stock=stock['ticker']):
                    sources = stock.get('sources') or entry['sources']
                    self.assertTrue(all(s['url'].startswith('https://') and s['label'] for s in sources))


class RuleTests(unittest.TestCase):
    def problems(self, edit):
        data = example()
        edit(data)
        return '\n'.join(broker_picks.problems(data))

    def test_the_example_itself_is_clean(self):
        self.assertEqual(broker_picks.problems(example(), ['NVDA', 'AVGO', 'TSM']), [])

    def test_a_number_needs_an_order_from_the_broker(self):
        self.assertIn('no stock may carry a number', self.problems(lambda d: d['lists'][1]['picks'][0].update(rank=1)))
        self.assertIn('must run 1, 2, 3', self.problems(lambda d: d['lists'][0]['picks'][2].update(rank=4)))
        self.assertIn('must run 1, 2, 3', self.problems(lambda d: d['lists'][0]['picks'][2].update(rank=2)))
        self.assertIn('one first choice expected', self.problems(lambda d: d['lists'][0].update(order='first')))

        def leading_two(d):
            d['lists'][0]['picks'][2]['rank'] = None  # "1, 2, then the rest" is a stated order too
        self.assertEqual(self.problems(leading_two), '')

    def test_a_target_needs_a_currency_and_a_day(self):
        self.assertIn('bad currency', self.problems(lambda d: d['lists'][0]['picks'][0].update(currency=None)))
        self.assertIn('needs the date', self.problems(lambda d: d['lists'][0]['picks'][0].update(targetDate=None)))
        self.assertIn('needs the date', self.problems(lambda d: d['lists'][0]['picks'][0].update(targetDate='2027-01-05')))
        self.assertIn('bad target', self.problems(lambda d: d['lists'][0]['picks'][0].update(target='500')))
        self.assertIn('earlier target without', self.problems(lambda d: d['lists'][0]['picks'][2].update(previousTarget=200)))

    def test_a_target_is_in_the_currency_the_share_trades_in(self):
        self.assertIn('trades in EUR', self.problems(lambda d: d['lists'][0]['picks'][0].update(ticker='AG1.DE', company='Auto1')))
        self.assertNotIn('trades in', self.problems(lambda d: d['lists'][0]['picks'][0].update(ticker='AG1.DE', company='Auto1', currency='EUR')))
        self.assertNotIn('trades in', self.problems(lambda d: d['lists'][0]['picks'][0].update(ticker='ASML', company='ASML', currency='EUR')))  # brokers quote the US line in euros too

    def test_every_list_needs_an_https_source_from_an_allowed_site(self):
        self.assertIn('at least one source', self.problems(lambda d: d['lists'][0].update(sources=[])))
        self.assertIn('not https', self.problems(lambda d: d['lists'][0].update(sources=[source(url='http://example.com/a')])))
        self.assertIn('does not allow automated collection', self.problems(lambda d: d['lists'][0].update(sources=[source(url='https://stockanalysis.com/stocks/nvda/ratings/')])))

    def test_the_strength_label_has_to_be_earned(self):
        def rumour(d):
            d['lists'][0]['sources'] = [source('A blog', 'https://blog.example.com/a', 'social')]
        self.assertIn('only support weak', self.problems(rumour))

        def one_paper(d):
            d['lists'][0]['sources'] = [source('A paper', 'https://paper.example.com/a')]
        self.assertIn('only support single', self.problems(one_paper))

        def two_papers(d):
            d['lists'][0]['sources'] = [source('A paper', 'https://paper.example.com/a'), source('Another', 'https://other.example.org/b')]
        self.assertEqual(self.problems(two_papers), '')

    def test_copies_of_one_report_count_once(self):
        original = source('Seeking Alpha', 'https://seekingalpha.com/news/1')
        copy_of_it = source('Seeking Alpha via TradingView', 'https://www.tradingview.com/news/1')
        self.assertEqual(broker_picks.earned_strength([original, copy_of_it]), 'single')
        self.assertEqual(broker_picks.earned_strength([original, source('AASTOCKS', 'https://www.aastocks.com/1')]), 'strong')

    def test_a_first_choice_in_part_of_a_list_is_named_briefly(self):
        self.assertEqual(self.problems(lambda d: d['lists'][1]['picks'][0].update(firstIn='analog')), '')
        self.assertIn('firstIn names one part', self.problems(lambda d: d['lists'][1]['picks'][0].update(firstIn='')))
        self.assertIn('firstIn names one part', self.problems(lambda d: d['lists'][1]['picks'][0].update(firstIn=True)))

    def test_a_broker_can_name_joint_first_choices(self):
        def ranks(*numbers):
            def edit(d):
                d['lists'][0]['order'] = 'first'
                for stock, number in zip(d['lists'][0]['picks'], numbers):
                    stock['rank'] = number
            return self.problems(edit)
        self.assertEqual(ranks(1, None, None), '')
        self.assertEqual(ranks(1, 1, None), '')
        self.assertIn('one first choice expected', ranks(None, None, None))
        self.assertIn('one first choice expected', ranks(1, 2, None))

    def test_one_company_is_counted_once_per_list(self):
        self.assertIn('listed twice', self.problems(lambda d: d['lists'][1]['picks'].append(pick('2330.TW', 'TSMC'))))

    def test_nothing_is_dated_after_the_last_check(self):
        self.assertIn('bad date', self.problems(lambda d: d['lists'][0].update(date='2026-12-30')))
        self.assertIn('bad date', self.problems(lambda d: d['changes'][0].update(date='2026-12-30')))
        self.assertIn('bad date for when it was named', self.problems(lambda d: d['lists'][0]['picks'][0].update(since='2026-12-30')))
        self.assertEqual(self.problems(lambda d: d['lists'][0]['picks'][0].update(since='2026-11-30')), '')

    def test_an_estimated_day_is_marked(self):
        self.assertEqual(self.problems(lambda d: d['lists'][0].update(about=True)), '')
        self.assertEqual(self.problems(lambda d: d['lists'][0]['picks'][0].update(targetAbout=True)), '')
        self.assertIn('about is true or left out', self.problems(lambda d: d['lists'][0].update(about='roughly')))
        self.assertIn('targetAbout is true or left out', self.problems(lambda d: d['lists'][0]['picks'][0].update(targetAbout=False)))

    def test_a_target_is_kept_in_one_place(self):
        data = example()
        data['targets'].append({**data['targets'][0], 'ticker': 'NVDA', 'company': 'Nvidia', 'broker': 'BBB', 'target': 300})
        self.assertTrue(any('list bbb-chips already holds this number' in p for p in broker_picks.problems(data)))
        data['targets'][-1]['currency'] = 'EUR'  # another currency is another number
        self.assertEqual(broker_picks.problems(data), [])

    def test_the_words_are_written_for_the_reader(self):
        self.assertIn('without "search index"', self.problems(lambda d: d['lists'][0].update(conflict='The day comes from the search index.')))
        self.assertIn('without "He"', self.problems(lambda d: d['lists'][0]['picks'][0].update(reason='He expects more orders.')))
        self.assertIn('without "we"', self.problems(lambda d: d['changes'][0].update(detail='No target that we could see.')))
        self.assertIn('a capital letter and a period', self.problems(lambda d: d['lists'][0].update(leftOut=[{'ticker': 'MU', 'company': 'Micron', 'note': 'dropped in December'}])))
        self.assertEqual(self.problems(lambda d: d['lists'][0].update(view='Hims & Hers and other US names, i.e. consumer health.')), '')

    def test_changes_run_from_newest_to_oldest(self):
        def add_newer_at_the_end(d):
            d['changes'].append({**d['changes'][0], 'date': '2026-12-20'})
        self.assertIn('newest to oldest', self.problems(add_newer_at_the_end))

    def test_every_log_entry_belongs_to_a_sector(self):
        self.assertEqual(self.problems(lambda d: d['changes'][0].update(list=None, sector='chips')), '')
        self.assertIn('needs a sector', self.problems(lambda d: d['changes'][0].update(list=None)))
        self.assertIn('needs a sector', self.problems(lambda d: d['changes'][0].update(list='gone')))

    def test_the_house_broker_is_not_tracked(self):
        self.assertIn('CLSA', self.problems(lambda d: d['brokers'].append({'id': 'CLSA', 'name': 'CLSA', 'short': 'CLSA'})))

    def test_the_stars_match_the_calendar(self):
        self.assertIn('coverage differs', '\n'.join(broker_picks.problems(example(), ['NVDA'])))


class ChangeLogTests(unittest.TestCase):
    def changes(self, edit):
        new = example()
        edit(new)
        return [(c['type'], c['ticker'], c['from'], c['to'], c['date']) for c in broker_picks.changes_between(example(), new)]

    def test_no_change_means_no_entry(self):
        self.assertEqual(self.changes(lambda d: d.update(checkedAt='2026-12-31')), [])
        self.assertEqual(self.changes(lambda d: d['lists'][0]['picks'][0].update(reason='Reworded.')), [])

    def test_a_new_first_choice_is_one_entry(self):
        def swap(d):
            d['lists'][0]['date'] = '2026-12-28'
            d['lists'][0]['picks'][0]['rank'], d['lists'][0]['picks'][1]['rank'] = 2, 1
        self.assertEqual(self.changes(swap), [('new-first', 'NVDA', 'Broadcom', 'Nvidia', '2026-12-28')])

    def test_a_joint_first_choice_is_worded_as_one(self):
        old = example()
        old['lists'][0].update(order='first', date='2026-12-20')
        for stock, number in zip(old['lists'][0]['picks'], (1, None, None)):
            stock['rank'] = number
        joint = copy.deepcopy(old)
        joint['lists'][0]['picks'][2]['rank'] = 1
        made = broker_picks.changes_between(old, joint)
        self.assertEqual([(c['type'], c['ticker'], c['detail']) for c in made], [('new-first', 'AMD', 'Alpha Securities made AMD a joint first choice in US chips.')])
        alone = broker_picks.changes_between(joint, old)
        self.assertEqual([(c['type'], c['ticker'], c['to']) for c in alone], [('rank', 'AMD', 'no stated place')])

    def test_added_removed_and_moved_stocks(self):
        def edit(d):
            chips = d['lists'][0]
            chips['date'] = '2026-12-28'
            chips['picks'] = [chips['picks'][0], pick('MRVL', 'Marvell', 2), {**chips['picks'][1], 'rank': 3}]
        self.assertEqual(self.changes(edit), [
            ('pick-added', 'MRVL', None, None, '2026-12-28'),
            ('rank', 'NVDA', 'number 2', 'number 3', '2026-12-28'),
            ('pick-removed', 'AMD', None, None, '2026-12-28')])

    def test_a_target_move_uses_the_day_of_the_target(self):
        def cut(d):
            d['lists'][0]['picks'][0].update(target=470, previousTarget=500, targetDate='2026-12-22')
            d['targets'][0].update(target=560, previousTarget=520, date='2026-12-23')
        self.assertEqual(self.changes(cut), [
            ('target-cut', 'AVGO', '$500', '$470', '2026-12-22'),
            ('target-raised', 'TSM', '$520', '$560', '2026-12-23')])

    def test_an_entry_carries_the_sector_of_its_stock(self):
        new = example()
        new['lists'][0]['picks'][0].update(target=470, previousTarget=500, targetDate='2026-12-22')
        new['targets'][0].update(target=560, previousTarget=520, date='2026-12-23')
        made = {c['ticker']: c['sector'] for c in broker_picks.changes_between(example(), new)}
        self.assertEqual(made, {'AVGO': 'chips', 'TSM': broker_picks.home_sector(new, 'TSM')})
        house = {'lists': [{'sector': 'all', 'picks': [pick('KO', 'Coca-Cola'), pick('NVDA', 'Nvidia')]}, {'sector': 'tech', 'picks': [pick('NVDA', 'Nvidia'), pick('ECHO', 'EchoStar')]}, {'sector': 'chips', 'picks': [pick('NVDA', 'Nvidia'), pick('2330.TW', 'TSMC')]}]}
        self.assertEqual([broker_picks.home_sector(house, t) for t in ('KO', 'NVDA', 'ECHO', 'TSM', 'XYZ')], ['all', 'chips', 'tech', 'chips', 'all'])

    def test_a_target_found_for_the_first_time_is_not_a_change(self):
        self.assertEqual(self.changes(lambda d: d['lists'][0]['picks'][2].update(target=250, currency='USD', targetDate='2026-12-20')), [])

    def test_the_same_move_on_two_lists_is_logged_once(self):
        old = example()
        old['lists'].append({**copy.deepcopy(old['lists'][0]), 'id': 'aaa-house', 'title': 'Best ideas'})
        new = copy.deepcopy(old)
        for entry in (new['lists'][0], new['lists'][2]):
            entry['picks'][0].update(target=470, previousTarget=500, targetDate='2026-12-22')
        self.assertEqual([c['type'] for c in broker_picks.changes_between(old, new)], ['target-cut'])

    def test_a_change_already_written_by_hand_is_not_repeated(self):
        def edit(d):
            d['lists'][0]['picks'][0].update(target=470, previousTarget=500, targetDate='2026-12-22')
            d['changes'].insert(0, {'date': '2026-12-22', 'broker': 'AAA', 'type': 'target-cut', 'ticker': 'AVGO', 'to': '$470'})
        self.assertEqual(self.changes(edit), [])

    def test_a_new_list_is_one_entry(self):
        def edit(d):
            d['lists'].append({**copy.deepcopy(d['lists'][1]), 'id': 'bbb-software', 'title': 'Software', 'date': '2026-12-28'})
        self.assertEqual(self.changes(edit), [('list-new', None, None, None, '2026-12-28')])


class PageTests(unittest.TestCase):
    def setUp(self):
        self.html = (ROOT / 'broker-picks.html').read_text(encoding='utf-8')

    def test_every_page_links_to_the_others(self):
        for page in ('index.html', 'models.html', 'broker-picks.html'):
            nav = re.search(r'<nav class="side-nav".*?</nav>', (ROOT / page).read_text(encoding='utf-8'), re.S).group(0)
            self.assertEqual(re.findall(r'href="([^"]+)"', nav), ['index.html', 'models.html', 'broker-picks.html'], page)
            self.assertIn(f'<a href="{page}" aria-current="page">', nav)

    def test_assets_share_one_version_tag_and_exist(self):
        assets = re.findall(r'(?:href|src)="((?:css|js)/[^"]+)"', self.html)
        self.assertEqual(len(assets), 4)
        self.assertEqual(len({a.split('?v=')[1] for a in assets}), 1)
        for asset in assets:
            self.assertTrue((ROOT / asset.split('?')[0]).is_file(), asset)

    def test_the_page_runs_no_inline_code(self):
        self.assertIn("script-src 'self'", self.html)
        self.assertNotRegex(self.html, r'<script(?![^>]*\bsrc=)')
        self.assertNotRegex(self.html, r'\son\w+=|\sstyle=|<style')

    def test_the_build_publishes_the_page(self):
        self.assertIn("'broker-picks.html'", (ROOT / 'scripts/build_site.py').read_text(encoding='utf-8'))

    def test_company_aliases_match_the_page(self):
        core = (ROOT / 'js/broker-picks-core.js').read_text(encoding='utf-8')
        block = re.search(r'const SAME_COMPANY = \{(.*?)\};', core, re.S).group(1)
        self.assertEqual(dict(re.findall(r"'([^']+)': '([^']+)'", block)), broker_picks.SAME_COMPANY)

    def test_the_private_copy_needs_only_the_dataset(self):
        page = broker_picks.private_page(self.html, 'body{color:red}', ['/*core*/', '/*page*/'])
        self.assertNotRegex(page, r'<link|<script src|Content-Security-Policy|<noscript')
        self.assertNotRegex(page, r'(?:href|src)="(?!https://|#)')
        self.assertEqual(page.count('</script>'), 2)
        self.assertLess(page.index('</title>'), page.index('claude:search'))
        with tempfile.TemporaryDirectory() as folder:
            written = broker_picks.write_private_copy(Path(folder))
            self.assertEqual([str(p.relative_to(folder)) for p in written], ['index.html', 'data/broker-picks.json'])
            self.assertEqual(json.loads(written[1].read_text(encoding='utf-8')), json.loads(broker_picks.DATA.read_text(encoding='utf-8')))

    def test_page_data_is_tracked_by_git_not_ignored(self):
        ignored = subprocess.run(['git', 'check-ignore', 'data/broker-picks.json', 'broker-picks.html'], cwd=ROOT, capture_output=True, text=True)
        self.assertEqual(ignored.stdout, '')


if __name__ == '__main__':
    unittest.main()
