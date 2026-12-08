import contextlib
from datetime import date
import importlib.util
import io
import json
import re
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location('daily_brief', ROOT / 'scripts/daily_brief.py')
brief = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(brief)


def event(event_id, companies, day=None, **extra):
    base = {'id': event_id, 'companies': companies, 'title': event_id.replace('-', ' '), 'type': 'Earnings',
            'status': 'confirmed', 'window': None, 'date': day, 'endDate': None, 'time': None,
            'sourceUrl': f'https://example.com/{event_id}', 'sourceLabel': 'Company IR', 'basis': 'b', 'importance': 'i',
            'sources': [{'label': 'Company IR', 'url': f'https://example.com/{event_id}', 'kind': 'official'}]}
    base.update(extra)
    return base


DATA = {
    'companies': [
        {'id': 'NVDA', 'name': 'NVIDIA', 'coverage': True},
        {'id': 'MU', 'name': 'Micron', 'coverage': False},
    ],
    'events': [
        # 13:30 PST on Nov 24 is 05:30 HKT on Nov 25: it belongs to "today" in Hong Kong.
        event('nvda-call', ['NVDA'], '2026-11-24', startAt='2026-11-24T21:30:00Z', sourceTimeZone='America/Los_Angeles',
              time='13:30 PST', timeCertainty='verified'),
        event('mu-week', ['MU'], '2026-11-27'),
        event('mu-day-seven', ['MU'], '2026-12-02'),
        event('nvda-day-eight', ['NVDA'], '2026-12-03'),
        event('nvda-conference', ['NVDA'], '2026-11-30', endDate='2026-12-04', type='Conference'),
        event('mu-day-thirty', ['MU'], '2026-12-25'),
        event('mu-day-thirty-one', ['MU'], '2026-12-26'),
        event('mu-yesterday', ['MU'], '2026-11-24'),
        event('nvda-estimate', ['NVDA'], '2026-12-10', status='estimated', verifiedAt=None),
        event('mu-time-unverified', ['MU'], '2026-12-17', time='14:30 MST'),
        event('watch', ['MU'], None, status='unannounced'),
        event('<script>alert(1)</script>', ['NVDA'], '2026-12-05', sourceUrl='javascript:alert(1)'),
        event('nvda-barclays', ['NVDA'], '2026-11-28', type='Conference',
              title='NVIDIA CFO at Barclays 24th Annual Global Technology Conference · fireside chat',
              startAt='2026-11-28T16:00:00Z', sourceTimeZone='America/Los_Angeles', timeCertainty='verified'),
        event('mu-barclays', ['MU'], '2026-11-28', type='Conference',
              title='Micron at Barclays 2026 Global Technology Conference'),
        event('mu-sales', ['MU'], '2026-12-08', type='Operating update',
              title='Micron monthly sales · provider date (company release pending)'),
    ],
}
TODAY = date(2026, 11, 25)


class SectionTests(unittest.TestCase):
    def sections(self):
        return {key: [r['id'] for r in rows] for key, _l, _f, _t, rows in brief.build_rows(DATA, TODAY)}

    def test_windows_use_hong_kong_dates_and_do_not_overlap(self):
        sections = self.sections()
        self.assertEqual(sections['today'], ['nvda-call'])
        self.assertIn('mu-week', sections['week'])
        self.assertIn('mu-day-seven', sections['week'])
        self.assertIn('nvda-day-eight', sections['month'])
        self.assertIn('mu-day-thirty', sections['month'])
        flat = [i for ids in sections.values() for i in ids]
        self.assertEqual(len(flat), len(set(flat)), 'An event must appear in only one section')
        for excluded in ['mu-day-thirty-one', 'mu-yesterday', 'watch']:
            self.assertNotIn(excluded, flat)

    def test_multi_day_event_listed_once_in_earliest_window(self):
        sections = self.sections()
        self.assertIn('nvda-conference', sections['week'])
        self.assertNotIn('nvda-conference', sections['month'])

    def test_coverage_is_starred_and_others_are_not(self):
        rows = {r['id']: r for *_x, rs in brief.build_rows(DATA, TODAY) for r in rs}
        self.assertTrue(rows['nvda-call']['starred'])
        self.assertTrue(rows['nvda-estimate']['starred'])
        self.assertFalse(rows['mu-week']['starred'])

    def test_times_are_hong_kong_and_never_invented(self):
        rows = {r['id']: r for *_x, rs in brief.build_rows(DATA, TODAY) for r in rs}
        self.assertTrue(rows['nvda-call']['time'].startswith('05:30 HKT'))
        self.assertIn('13:30 PST', rows['nvda-call']['time'])
        self.assertEqual(rows['mu-week']['time'], 'Time not announced')
        self.assertEqual(rows['mu-time-unverified']['time'], 'Source time: 14:30 MST')
        self.assertEqual(rows['nvda-estimate']['statusLabel'], 'Estimate')


class ComposeTests(unittest.TestCase):
    def test_subject_counts_and_highlighting(self):
        subject, text, html = brief.compose(DATA, TODAY, 'unchanged', {}, brief.DEFAULT_SITE)
        self.assertIn('Wed 25 Nov 2026', subject)
        self.assertIn('Today 1', subject)
        self.assertIn('★', text)
        self.assertIn('TODAY — Wed 25 Nov', text)
        self.assertIn('NEXT 7 DAYS — Thu 26 Nov – Wed 2 Dec', text)
        self.assertIn('Thu 3 Dec – Fri 25 Dec', text)
        self.assertIn(brief.HIGHLIGHT_BG, html)
        for group in ['Earnings', 'Conferences & keynotes', 'Other companies']:
            self.assertIn(group, text)
            self.assertIn(group.replace('&', '&amp;'), html)

    def test_html_is_escaped_and_unsafe_links_dropped(self):
        _subject, text, html = brief.compose(DATA, TODAY, 'unchanged', {}, brief.DEFAULT_SITE)
        self.assertNotIn('<script>', html)
        self.assertIn('&lt;script&gt;', html)
        self.assertNotIn('javascript:', html)
        self.assertNotIn('javascript:', text)

    def test_report_sections_and_failure_wording(self):
        report = {'summary': 'Checked sources.', 'warnings': ['Adobe IR blocked.'],
                  'developments': [{'title': 'NVIDIA news', 'companies': ['NVDA'], 'sourceUrl': 'https://example.com/n'}],
                  'added': [{'title': 'New event', 'date': '2026-12-03', 'sourceUrl': 'https://example.com/a'}],
                  'to': ['attacker@example.com'], 'html': '<b>x</b>'}
        subject, text, html = brief.compose(DATA, TODAY, 'failed', report, brief.DEFAULT_SITE)
        self.assertIn('FAILED', subject)
        self.assertIn('calendar not updated', text)
        self.assertIn('★ NVIDIA news', text)
        self.assertIn('Adobe IR blocked.', html)
        self.assertIn('Added: New event', text)
        self.assertNotIn('attacker@example.com', text + html)
        _s, text, _h = brief.compose(DATA, TODAY, 'published', report, brief.DEFAULT_SITE)
        self.assertIn('with exceptions', text)

    def test_rejects_unknown_result_and_unsafe_site(self):
        with self.assertRaises(brief.BriefError):
            brief.compose(DATA, TODAY, 'great', {}, brief.DEFAULT_SITE)
        with self.assertRaises(brief.BriefError):
            brief.compose(DATA, TODAY, 'unchanged', {}, 'http://example.com')

    def test_readable_type_sizes(self):
        _subject, _text, html = brief.compose(DATA, TODAY, 'unchanged', {}, brief.DEFAULT_SITE)
        sizes = [int(x) for x in re.findall(r'font-size:(\d+)px', html) if x != '0']
        lines = [int(x) for x in re.findall(r'line-height:(\d+)px', html) if x != '0']
        self.assertIn(16, sizes, 'event titles use 16px text')
        self.assertGreaterEqual(min(sizes), 13)
        self.assertGreaterEqual(min(lines), 20)
        self.assertNotIn('font-size:11px', html)
        self.assertNotIn('font-size:12px', html)

    def test_conference_appearances_are_grouped(self):
        _subject, text, html = brief.compose(DATA, TODAY, 'unchanged', {}, brief.DEFAULT_SITE)
        self.assertEqual(text.count('Barclays Global Technology Conference'), 1)
        self.assertEqual(html.count('Barclays Global Technology Conference'), 1)
        self.assertIn('00:00 NVDA', text)  # 16:00 UTC Nov 28 = 00:00 HKT Nov 29
        self.assertIn('Also: MU', text)

    def test_other_companies_are_condensed(self):
        _subject, text, html = brief.compose(DATA, TODAY, 'unchanged', {}, brief.DEFAULT_SITE)
        self.assertIn('Micron monthly sales', text)
        self.assertNotIn('provider date', text + html)

    def test_long_report_is_trimmed(self):
        report = {'summary': 'Summary.',
                  'developments': [{'title': f'Story {i}', 'companies': ['MU'],
                                    'detail': f'First sentence about the U.S. market {i}. Second sentence that is cut.'}
                                   for i in range(10)],
                  'added': [f'Added item {i} · extra detail' for i in range(9)],
                  'warnings': [f'Warning {i}. With more detail.' for i in range(6)]}
        _subject, text, html = brief.compose(DATA, TODAY, 'published', report, brief.DEFAULT_SITE)
        self.assertIn('Story 3', html)
        self.assertNotIn('Story 4', html + text)
        self.assertIn('First sentence about the U.S. market 0.', html)
        self.assertNotIn('Second sentence', html + text)
        self.assertNotIn('extra detail', html + text)
        self.assertIn('(+5 more)', text)
        self.assertIn('Warning 2.', html)
        self.assertNotIn('Warning 3', html + text)
        self.assertIn('+ 3 more', html)

    def test_conflict_flag_only_for_unconfirmed_dates(self):
        data = {'companies': DATA['companies'], 'events': [
            event('nvda-old-conflict', ['NVDA'], '2026-11-27', dateConflict='Superseded provider estimate.'),
            event('nvda-open-conflict', ['NVDA'], '2026-11-28', status='estimated', verifiedAt=None,
                  dateConflict='Providers disagree.')]}
        _subject, _text, html = brief.compose(data, TODAY, 'unchanged', {}, brief.DEFAULT_SITE)
        self.assertEqual(html.count('dates differ by source'), 1)

    def test_short_labels(self):
        self.assertEqual(brief.short_title('Oracle Q2 FY2027 earnings · Dec 14 provider date (Oracle date release pending)'),
                         'Oracle Q2 FY2027 earnings')
        self.assertEqual(brief.short_title('NVIDIA Q3 FY2027 10-Q extension period ends (media-calculated Dec 9)'),
                         'NVIDIA Q3 FY2027 10-Q extension period ends')
        self.assertEqual(brief.short_title('FAA Starship PEIS · revised public-comment deadline'),
                         'FAA Starship PEIS · revised public-comment deadline')
        self.assertEqual(brief.short_time({'time': 'After the U.S. close on Dec 8 (lock-up runs until the close)'}),
                         'After the U.S. close on Dec 8')
        self.assertEqual(brief.short_time({'startAt': '2026-11-24T21:30:00Z'}), '05:30 HKT')
        self.assertEqual(brief.short_time({}), '')
        self.assertEqual(brief.first_sentence('Shares fell in U.S. trading. More text.'), 'Shares fell in U.S. trading.')
        self.assertEqual(brief.first_sentence('The call is at 4:00 p.m. CT on Monday. More.'), 'The call is at 4:00 p.m. CT on Monday.')
        self.assertTrue(brief.clip('word ' * 50, 40).endswith('…'))
        listed = {'ANTHROPIC': {'name': 'Anthropic (ANT)'}, 'SPACEX': {'name': 'SpaceX (SPCX)'},
                  '005930.KS': {'name': 'Samsung Electronics'}}
        self.assertEqual(brief.company_label('ANTHROPIC', listed), 'ANT')
        self.assertEqual(brief.company_label('SPACEX', listed), 'SPCX')
        self.assertEqual(brief.company_label('005930.KS', listed), 'Samsung Electronics')
        self.assertEqual(brief.company_label('NVDA', listed), 'NVDA')

    def test_real_dataset_composes(self):
        data = json.loads((ROOT / 'data/events.json').read_text())
        subject, text, html = brief.compose(data, TODAY, 'unchanged', {}, brief.DEFAULT_SITE)
        self.assertTrue(subject and text and html)


class Response:
    status = 200

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def read(self, size):
        return b'{"id":"accepted-message-id"}'


class DeliveryTests(unittest.TestCase):
    def run_main(self, environ):
        with tempfile.TemporaryDirectory() as directory:
            dataset = Path(directory) / 'events.json'
            dataset.write_text(json.dumps(DATA))
            with patch.object(brief, 'urlopen', return_value=Response()) as request, \
                    contextlib.redirect_stdout(io.StringIO()):
                code = brief.main(['--result', 'published', '--dataset', str(dataset), '--date', '2026-11-25'], environ)
        return code, request.call_args.args[0]

    def test_fixed_recipient_html_and_text(self):
        code, sent = self.run_main({'RESEND_API_KEY': 'secret-key', 'GLOBAL_TECH_EMAIL_FROM': 'Global Tech <brief@example.com>'})
        self.assertEqual(code, 0)
        payload = json.loads(sent.data)
        self.assertEqual(sent.full_url, 'https://api.resend.com/emails')
        self.assertEqual(payload['to'], ['hangyul.son@clsa.com'])
        self.assertEqual(payload['from'], 'Global Tech <brief@example.com>')
        self.assertIn('html', payload)
        self.assertIn('text', payload)
        self.assertNotIn('secret-key', payload['text'] + payload['html'])
        self.assertEqual(sent.get_header('Authorization'), 'Bearer secret-key')
        self.assertTrue(sent.get_header('Idempotency-key').startswith('global-tech-daily-'))

    def test_proxy_placeholder_when_key_is_injected_by_session(self):
        code, sent = self.run_main({})
        self.assertEqual(code, 0)
        self.assertEqual(sent.get_header('Authorization'), 'Bearer ' + brief.PROXY_PLACEHOLDER_KEY)
        self.assertEqual(json.loads(sent.data)['from'], 'Global Tech <onboarding@resend.dev>')

    def test_payload_export_for_gmail_connector_does_not_send(self):
        with tempfile.TemporaryDirectory() as directory:
            dataset = Path(directory) / 'events.json'
            dataset.write_text(json.dumps(DATA))
            out = Path(directory) / 'payload.json'
            with patch.object(brief, 'urlopen') as request, contextlib.redirect_stdout(io.StringIO()):
                code = brief.main(['--result', 'unchanged', '--dataset', str(dataset), '--date', '2026-11-25',
                                   '--dry-run', '--payload-out', str(out)], {})
            payload = json.loads(out.read_text())
        self.assertEqual(code, 0)
        request.assert_not_called()
        self.assertEqual(payload['to'], ['hangyul.son@clsa.com'])
        self.assertTrue(payload['subject'].startswith('Global Tech daily brief'))
        self.assertIn(brief.HIGHLIGHT_BG, payload['html'])
        self.assertIn('TODAY', payload['text'])

    def test_idempotency_is_per_day(self):
        self.assertEqual(brief.idempotency_key(TODAY, 'published'), brief.idempotency_key(TODAY, 'published'))
        self.assertNotEqual(brief.idempotency_key(TODAY, 'published'), brief.idempotency_key(date(2026, 11, 26), 'published'))
        self.assertNotEqual(brief.idempotency_key(TODAY, 'published'), brief.idempotency_key(TODAY, 'published', 'retry'))


if __name__ == '__main__':
    unittest.main()
