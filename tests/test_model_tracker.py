"""Rules the Model updates page (models.html) relies on in the calendar and its settings.

The page works out the pending list from the Earnings events of tracked models, so each
of those events has to say which fiscal quarter it is. These checks do not depend on
today's date; scripts/model_tracker.cjs adds the reminders that do.
"""
import json
import re
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1]
PERIOD = re.compile(r'^FY(\d{4})-Q([1-4])$')


def period_order(value):
    match = PERIOD.match(value)
    return int(match.group(1)) * 4 + int(match.group(2))


def hong_kong_day(event):
    """The event's calendar day; a clock time is turned into its Hong Kong day (UTC+8, no DST)."""
    if event.get('startAt'):
        from datetime import datetime, timedelta, timezone
        moment = datetime.fromisoformat(event['startAt'].replace('Z', '+00:00'))
        return (moment.astimezone(timezone(timedelta(hours=8)))).date().isoformat()
    return event.get('date')


class ModelTrackerDataTests(unittest.TestCase):
    def setUp(self):
        self.data = json.loads((ROOT / 'data/events.json').read_text())
        self.settings = json.loads((ROOT / 'data/model-tracker.json').read_text())
        self.companies = {company['id']: company for company in self.data['companies']}
        coverage = [company['id'] for company in self.data['companies'] if company['coverage']]
        self.tracked = coverage + [model for model in self.settings['others'] if model not in coverage]
        self.earnings = [event for event in self.data['events'] if event['type'] == 'Earnings']

    def test_settings_name_the_team_the_second_group_and_the_storage(self):
        analysts = self.settings['analysts']
        self.assertTrue(analysts)
        self.assertEqual(len(analysts), len(set(analysts)))
        for name in analysts:
            self.assertIsInstance(name, str)
            self.assertEqual(name, name.strip())
            self.assertTrue(0 < len(name) <= 80)
        others = self.settings['others']
        self.assertEqual(len(others), len(set(others)))
        for model in others:
            with self.subTest(model=model):
                self.assertIn(model, self.companies, 'a model under "others" must be a company in data/events.json')
                self.assertFalse(self.companies[model]['coverage'], 'coverage companies are tracked already')
        storage = self.settings['storage']
        for field in ('owner', 'repo', 'branch', 'path'):
            self.assertTrue(isinstance(storage.get(field), str) and storage[field], field)
        self.assertNotIn(storage['branch'], ('main', 'master', 'claude/build-tech-finance-site-HRNbI'),
                         'saved updates live on their own branch, away from the published site')

    def test_every_fiscal_period_is_well_formed(self):
        for event in self.data['events']:
            if event.get('fiscalPeriod') is not None:
                with self.subTest(event=event['id']):
                    self.assertRegex(event['fiscalPeriod'], PERIOD)
                    self.assertEqual(event['type'], 'Earnings', 'only earnings events carry a fiscal quarter')

    def test_dated_earnings_of_tracked_models_name_their_quarter(self):
        for event in self.earnings:
            if not set(event['companies']) & set(self.tracked) or not hong_kong_day(event):
                continue
            with self.subTest(event=event['id']):
                self.assertRegex(event.get('fiscalPeriod') or '', PERIOD,
                                 'set fiscalPeriod (for example FY2027-Q3) from the company\'s own wording')

    def test_a_model_has_one_event_per_quarter_and_quarters_follow_the_dates(self):
        for model in self.tracked:
            own = [event for event in self.earnings if model in event['companies'] and event.get('fiscalPeriod')]
            periods = [event['fiscalPeriod'] for event in own]
            with self.subTest(model=model):
                self.assertEqual(len(periods), len(set(periods)), 'two earnings events for the same quarter')
                dated = sorted((event for event in own if hong_kong_day(event)), key=hong_kong_day)
                for earlier, later in zip(dated, dated[1:]):
                    self.assertLess(period_order(earlier['fiscalPeriod']), period_order(later['fiscalPeriod']),
                                    f"{later['id']} is dated after {earlier['id']} but is not a later quarter")

    def test_snapshot_file_is_a_readable_copy_of_the_saved_updates(self):
        snapshot = json.loads((ROOT / 'data/model-tracker-backup.json').read_text())
        self.assertEqual(set(snapshot), {'snapshotAt', 'source', 'state'})
        state = snapshot['state']
        self.assertEqual(state['schemaVersion'], 1)
        self.assertIsInstance(state['rev'], int)
        self.assertGreaterEqual(state['rev'], 0)
        self.assertIsInstance(state['records'], dict)
        for key, record in state['records'].items():
            with self.subTest(record=key):
                self.assertEqual(key, f"{record['model']}:{record['period']}")
                self.assertRegex(record['period'], PERIOD)
                self.assertIsInstance(record.get('log'), list)

    def test_site_build_publishes_the_page_and_what_it_loads(self):
        build = (ROOT / 'scripts/build_site.py').read_text()
        self.assertIn("'models.html'", build)
        page = (ROOT / 'models.html').read_text()
        for asset in ('css/events.css', 'css/models.css', 'js/calendar-utils.js', 'js/model-tracker.js', 'js/github-store.js', 'js/models.js'):
            with self.subTest(asset=asset):
                self.assertIn(asset, page)
                self.assertTrue((ROOT / asset).is_file())
        # One version tag on every style sheet and script, so a browser never pairs this page
        # with an older script from its cache.
        local = re.findall(r'(?:src|href)="((?:css|js)/[^"]+)"', page)
        self.assertEqual(len(local), 6)
        self.assertEqual(len({re.sub(r'^[^?]*', '', asset) for asset in local}), 1, local)
        self.assertTrue(all(re.search(r'\?v=\w+$', asset) for asset in local), local)
        # No inline code: the page's content security policy only allows its own files.
        self.assertNotRegex(page, r'<script(?![^>]*\bsrc=)')
        self.assertNotIn('<style', page)
        self.assertNotRegex(page, r'\son[a-z]+\s*=')
        self.assertNotRegex(page, r'\sstyle\s*=')
        self.assertIn('href="models.html"', (ROOT / 'index.html').read_text())


if __name__ == '__main__':
    unittest.main()
