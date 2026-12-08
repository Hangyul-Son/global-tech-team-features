#!/usr/bin/env python3
"""Compose and send the Global Tech daily brief to the fixed team recipient.

The brief is built only from the reviewed dataset (data/events.json) plus an
optional run report written by the daily routine. It lists, in Hong Kong time:

* Today
* Next 7 days (the following seven calendar days)
* Next 30 days (days 8-30, so nothing is repeated from the 7-day section)

Events involving a coverage company (data/events.json "coverage": true) carry a star and are
highlighted, exactly as on the website. The email is deliberately short:
large type, grouped sections and condensed non-coverage items; the website
keeps the full detail. The daily routine delivers it through
the Gmail connector (render with --dry-run --payload-out); this script can also
send directly through the Resend HTTPS API.
RESEND_API_KEY may be absent inside a Claude cloud session: the session's
network proxy injects the saved credential for api.resend.com, so a
placeholder bearer token is sent and replaced in transit.
"""

import argparse
from datetime import date, datetime, timedelta, timezone
from email.utils import formataddr, getaddresses, parseaddr
import hashlib
import html
import json
import os
from pathlib import Path
import re
import sys
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo


ROOT = Path(__file__).resolve().parents[1]
DATASET = ROOT / 'data/events.json'
RECIPIENT = 'hangyul.son@clsa.com'
ENDPOINT = 'https://api.resend.com/emails'
DEFAULT_SITE = 'https://hangyul-son.github.io/global-tech-team-features/'
DEFAULT_SENDER = 'Global Tech <onboarding@resend.dev>'
PROXY_PLACEHOLDER_KEY = 're_injected_by_session_proxy'
HKT = ZoneInfo('Asia/Hong_Kong')
RESULTS = {
    'published': 'Calendar updated and published',
    'unchanged': 'Research completed · no calendar changes',
    'unpublished': 'Calendar changes committed · live site not yet verified',
    'failed': 'Research run FAILED · calendar not updated',
    'blocked': 'Research run BLOCKED · calendar not updated',
}
STATUS_LABELS = {
    'confirmed': 'Confirmed',
    'estimated': 'Estimate',
    'reported': 'Media-reported',
    'unannounced': 'Not announced',
}
HIGHLIGHT_BG = '#fff4d6'
HIGHLIGHT_BORDER = '#d9a21b'
STAR_COLOR = '#967016'
MAX_REPORT_BYTES = 1_000_000
MAX_LIST = 40


class BriefError(Exception):
    """An actionable failure without remote response contents."""


# --------------------------------------------------------------------------
# Small helpers
# --------------------------------------------------------------------------

def clean_text(value, limit=1000):
    if not isinstance(value, str):
        return ''
    text = ''.join(c if ord(c) >= 32 and ord(c) != 127 else ' ' for c in value)
    return re.sub(r'\s+', ' ', text).strip()[:limit]


def clip(value, limit):
    """Shorten at a word boundary with an ellipsis."""
    text = clean_text(value, 3000)
    if len(text) <= limit:
        return text
    cut = text[:limit - 1].rsplit(' ', 1)[0].rstrip(' ,;:·—–-(')
    return cut + '…'


_ABBREVIATION = re.compile(r'(?:\b[A-Za-z]\.|\b(?:Inc|Corp|Co|Ltd|No|vs|approx|Mr|Ms|Dr|St|Jan|Feb|Mar|Apr|Jun|Jul|Aug|'
                           r'Sep|Sept|Oct|Nov|Dec|e\.g|i\.e)\.)$')


def first_sentence(value, limit=180):
    """The first sentence (skipping abbreviations such as U.S. or Dec.), capped at limit."""
    text = clean_text(value, 3000)
    for match in re.finditer(r'[.!?]["”’)]*(?=\s+["“(]?[A-Z0-9$])', text):
        if _ABBREVIATION.search(text[:match.start() + 1]):
            continue
        return clip(text[:match.end()], limit)
    return clip(text, limit)


def safe_url(value):
    if not isinstance(value, str) or len(value) > 1000 or any(ord(c) <= 32 or ord(c) == 127 for c in value):
        return None
    try:
        url = urlsplit(value)
        if url.scheme != 'https' or not url.hostname or url.username or url.password:
            return None
        _ = url.port
    except ValueError:
        return None
    return value


def esc(value):
    return html.escape(str(value), quote=True)


def parse_instant(value):
    return datetime.fromisoformat(value.replace('Z', '+00:00'))


def day_label(day):
    return f"{day.strftime('%a')} {day.day} {day.strftime('%b')}"


def long_day(day):
    return f"{day.strftime('%A')}, {day.day} {day.strftime('%B %Y')}"


def range_label(start, end):
    if start == end:
        return day_label(start)
    return f'{day_label(start)} – {day_label(end)}'


def validate_sender(value):
    if not isinstance(value, str) or not value or len(value) > 320 or any(ord(c) < 32 or ord(c) == 127 for c in value):
        raise BriefError('GLOBAL_TECH_EMAIL_FROM must contain one valid email sender without control characters.')
    name, address = parseaddr(value)
    addresses = getaddresses([value])
    if len(addresses) != 1 or addresses[0] != (name, address) or not re.fullmatch(
            r"[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,63}", address):
        raise BriefError('GLOBAL_TECH_EMAIL_FROM must contain one valid email sender.')
    return formataddr((name, address))


# --------------------------------------------------------------------------
# Dataset -> brief rows
# --------------------------------------------------------------------------

def event_span(event):
    """Return (start, end) Hong Kong calendar dates, or None when undated.

    Mirrors js/calendar-utils.js: verified instants are converted to Hong Kong
    time; date-only events keep their published source date; timing windows
    use their uncertainty boundaries.
    """
    if event.get('startAt'):
        start = parse_instant(event['startAt']).astimezone(HKT).date()
        end = start
        if event.get('endAt'):
            end = (parse_instant(event['endAt']) - timedelta(seconds=1)).astimezone(HKT).date()
            end = max(end, start)
        return start, end
    if event.get('date'):
        start = date.fromisoformat(event['date'])
        end = date.fromisoformat(event['endDate']) if event.get('endDate') else start
        return start, max(start, end)
    window = event.get('timingWindow')
    if window and window.get('start'):
        start = date.fromisoformat(window['start'])
        end = date.fromisoformat(window.get('end') or window['start'])
        return start, max(start, end)
    return None


def time_label(event):
    """Hong Kong time for verified instants; never invents a clock time."""
    if event.get('startAt'):
        start = parse_instant(event['startAt'])
        local = start.astimezone(HKT)
        text = f"{local:%H:%M} HKT"
        source_zone = event.get('sourceTimeZone')
        if source_zone and source_zone != 'Asia/Hong_Kong':
            try:
                source = start.astimezone(ZoneInfo(source_zone))
                text += f" · {day_label(source.date())} {source:%H:%M} {source.tzname()}"
            except (KeyError, ValueError):
                pass
        if event.get('timeCertainty') == 'reported':
            text += ' (reported)'
        return text
    if event.get('timingWindow'):
        return 'Timing window · no exact day'
    if event.get('time'):
        # Published wording exists but was not normalized to a verified instant.
        return 'Source time: ' + clean_text(event['time'], 120)
    return 'Time not announced'


def short_time(event):
    """Compact time for the email: HKT for verified instants, else the published wording's first clause."""
    if event.get('startAt'):
        text = f"{parse_instant(event['startAt']).astimezone(HKT):%H:%M} HKT"
        return text + (' (reported)' if event.get('timeCertainty') == 'reported' else '')
    if event.get('timingWindow'):
        return 'Timing window'
    if event.get('time'):
        return clip(re.split(r'\s*[(;]', clean_text(event['time'], 200), maxsplit=1)[0], 44)
    return ''


def company_label(company_id, companies):
    """Ticker when it is one (NVDA), otherwise the company name (SpaceX, Samsung Electronics)."""
    if re.fullmatch(r'[A-Z]{1,5}', company_id) or company_id not in companies:
        return company_id
    name = clean_text(companies[company_id].get('name'), 60)
    listed = re.search(r'\(([A-Z]{1,5})\)$', name)  # 'SpaceX (SPCX)' -> 'SPCX'
    return listed.group(1) if listed else name or company_id


def build_rows(data, today):
    companies = {c['id']: c for c in data.get('companies', [])}
    coverage = {cid for cid, c in companies.items() if c.get('coverage')}
    sections = [
        ('today', 'Today', today, today),
        ('week', 'Next 7 days', today + timedelta(days=1), today + timedelta(days=7)),
        ('month', 'Next 30 days (days 8–30)', today + timedelta(days=8), today + timedelta(days=30)),
    ]
    out = {key: [] for key, *_ in sections}
    for event in data.get('events', []):
        span = event_span(event)
        if not span:
            continue
        start, end = span
        for key, _label, first, last in sections:
            if start <= last and end >= first:
                starred = bool(set(event.get('companies') or []) & coverage)
                tickers = list(dict.fromkeys(event.get('companies') or []))
                names = [companies[t]['name'] for t in tickers if t in companies]
                out[key].append({
                    'id': event['id'],
                    'title': clean_text(event.get('title'), 300),
                    'type': clean_text(event.get('type'), 60),
                    'status': event.get('status', ''),
                    'statusLabel': STATUS_LABELS.get(event.get('status'), clean_text(event.get('status'), 40)),
                    'start': start,
                    'end': end,
                    'ongoing': start < first,
                    'window': (event.get('timingWindow') or {}).get('label'),
                    'time': time_label(event),
                    'timeShort': short_time(event),
                    'sortTime': event.get('startAt') or '',
                    'starred': starred,
                    'tickers': tickers,
                    'names': names or ([event['organizer']] if event.get('organizer') else []),
                    'coverageNames': [companies[t]['name'] for t in tickers if t in coverage],
                    'labels': [company_label(t, companies) for t in tickers] or [clean_text(n, 60) for n in names[:1]],
                    'importance': clean_text(event.get('importance'), 300),
                    'source': safe_url(event.get('sourceUrl')),
                    'sourceLabel': clean_text(event.get('sourceLabel'), 120) or 'Source',
                    'conflict': bool(event.get('dateConflict')),
                })
                break  # each event appears once, in the earliest section it touches
    for rows in out.values():
        rows.sort(key=lambda r: (r['start'], r['sortTime'] or '~', not r['starred'], r['title']))
    return [(key, label, first, last, out[key]) for key, label, first, last in sections]


# --------------------------------------------------------------------------
# Run report
# --------------------------------------------------------------------------

def load_report(path):
    if path is None:
        return {}
    try:
        if path.stat().st_size > MAX_REPORT_BYTES:
            raise BriefError('Run report exceeds the size limit.')
        report = json.loads(path.read_text(encoding='utf-8'))
    except (OSError, UnicodeError, ValueError):
        raise BriefError('Run report could not be read as JSON.') from None
    if not isinstance(report, dict):
        raise BriefError('Run report must be a JSON object.')
    return report


def report_items(report, field):
    items = report.get(field, [])
    if not isinstance(items, list):
        return []
    rows = []
    for item in items[:MAX_LIST]:
        if isinstance(item, str):
            item = {'title': item}
        if not isinstance(item, dict):
            continue
        title = clean_text(item.get('title') or item.get('headline'), 300)
        if not title:
            continue
        companies = item.get('companies') if isinstance(item.get('companies'), list) else []
        rows.append({
            'title': title,
            'detail': clean_text(item.get('detail') or item.get('change'), 600),
            'date': clean_text(item.get('date'), 60),
            'source': safe_url(item.get('sourceUrl') or item.get('url')),
            'companies': [clean_text(c, 20) for c in companies if isinstance(c, str)],
        })
    return rows


# --------------------------------------------------------------------------
# Rendering
# --------------------------------------------------------------------------
# Written to be read on a phone or in Outlook: one column, 16px body text on
# 24-26px lines, inline styles only (Outlook and some Gmail views drop <style>
# blocks) and far less detail than the website. Each window is grouped into
# Earnings / Conferences & keynotes / Coverage company events / Other
# companies. Coverage events are starred and highlighted; conference
# appearances are folded into one row per conference; other companies'
# non-earnings items are condensed to one line each. Full detail stays on the
# website, which every brief links to.

FONT = 'Segoe UI,Helvetica,Arial,sans-serif'
INK = '#1b2431'
BODY = '#334155'
MUTED = '#5a6676'
NAVY = '#14213d'
RULE = '#e3e8ef'
LINK = '#1e53b5'
WARN = '#925b10'
MAX_STORIES = 4
MAX_OPEN_ITEMS = 3
MAX_CHANGES = 4
MAX_OTHERS = 8
CATEGORIES = (
    ('earnings', 'Earnings'),
    ('conferences', 'Conferences & keynotes'),
    ('company', 'Coverage company events'),
    ('others', 'Other companies'),
)
WINDOW_TITLES = {'today': 'Today', 'week': 'Next 7 days', 'month': 'Next 30 days'}
STATUS_TAGS = {'estimated': 'Estimate', 'reported': 'Media report', 'unannounced': 'Not announced'}
PHONE_CSS = ('@media (max-width:480px){.o{padding:0!important}.px{padding:0 14px 8px 14px!important}'
             '.ph{padding-left:16px!important;padding-right:16px!important}'
             '.dc{width:84px!important;padding-left:8px!important}}')


def short_title(title, limit=80):
    """Headline part of a dataset title: drop qualifiers the email shows elsewhere."""
    parts = [p.strip() for p in clean_text(title, 400).split(' · ') if p.strip()]
    parts = [p for p in parts if not re.search(r'(?i)media[- ]reported|estimate|provider date|not announced', p)]
    if not parts:
        return clip(title, limit)
    text = parts[0]
    if len(text) < 30 and len(parts) > 1:
        text += ' · ' + parts[1]
    text = re.sub(r'\s+[—–]\s+.*$', '', text)
    if len(text) > 50:
        text = re.sub(r'\s*\([^()]*\)$', '', text)
    return clip(text, limit)


def change_label(item):
    return clip(re.split(r' · | → | \(', item['title'], maxsplit=1)[0], 70)


def conference_name(row):
    """'AMD at Barclays 24th Annual Global Technology Conference' -> 'Barclays Global Technology Conference'."""
    if row['type'] not in ('Conference', 'Keynote'):
        return None
    match = re.search(r'\bat (?:the )?(.+)$', row['title'].split(' · ')[0])
    if not match:
        return None
    name = re.sub(r'\([^)]*\)|\b\d+(?:st|nd|rd|th)\b|\bAnnual\b|\b20\d\d\b', ' ', match.group(1))
    return re.sub(r'\s+', ' ', name).strip(' ,-') or None


def group_rows(rows):
    """Split one window into the email's categories (see module comment)."""
    groups = {key: [] for key, _label in CATEGORIES}
    conferences = {}
    for r in rows:
        name = conference_name(r)
        if name:
            conferences.setdefault(name, []).append(r)
    for r in rows:
        name = conference_name(r)
        if r['type'] == 'Earnings':
            groups['earnings'].append(('event', r))
        elif name and len(conferences[name]) > 1:
            if conferences[name][0] is r:
                groups['conferences'].append(('conference', name, conferences[name]))
        elif r['starred']:
            groups['conferences' if r['type'] in ('Conference', 'Keynote') else 'company'].append(('event', r))
        else:
            groups['others'].append(('event', r))
    return groups


def short_day(day):
    return f"{day.strftime('%a')} {day.day}"


def short_range(start, end):
    if start == end:
        return day_label(start)
    if (start.year, start.month) == (end.year, end.month):
        return f"{short_day(start)} – {short_day(end)} {end.strftime('%b')}"
    return f'{day_label(start)} – {day_label(end)}'


def when_label(r, section_key):
    if r['window']:
        return clip(r['window'], 40)
    if r['ongoing']:
        return f"Ongoing to {day_label(r['end'])}"
    if section_key == 'today':
        return r['timeShort'] or 'Time TBA'
    return short_range(r['start'], r['end'])


def conference_lines(rows):
    """[(day, 'HH:MM TICKER', ...)] for coverage appearances, plus 'also' labels."""
    by_day, also = {}, []
    for r in rows:
        who = ' / '.join(r['labels'][:2]) or 'TBA'
        if r['starred']:
            clock = r['timeShort'].replace(' HKT', '') if r['timeShort'].endswith('HKT') else ''
            by_day.setdefault(r['start'], []).append(f'{clock}\u00a0{who}' if clock else who)
        else:
            also.append(who)
    return list(by_day.items()), list(dict.fromkeys(also))


def st(size=16, line=26, color=INK, weight=400, extra=''):
    bold = 'font-weight:700;' if weight == 700 else 'font-weight:600;' if weight == 600 else ''
    return (f'font-family:{FONT};font-size:{size}px;line-height:{line}px;mso-line-height-rule:exactly;'
            f'color:{color};{bold}{extra}')


def star_html():
    return f'<span style="color:{STAR_COLOR}">★</span>&nbsp;'


def link_html(url, label='Source'):
    return f'<a href="{esc(url)}" style="color:{LINK};text-decoration:underline">{esc(label)}</a>'


def heading_html(title, sub=''):
    return (f'<tr><td colspan="3" style="padding:30px 0 10px 0;border-bottom:2px solid {NAVY}">'
            f'<div style="{st(21, 28, NAVY, 700)}">{esc(title)}</div>'
            + (f'<div style="{st(15, 22, MUTED)}">{sub}</div>' if sub else '') + '</td></tr>')


def subheading_html(title, count):
    return (f'<tr><td colspan="3" style="padding:20px 0 6px 0;{st(17, 24, NAVY, 700)}">{esc(title)}'
            f' <span style="{st(15, 24, MUTED)}">· {count}</span></td></tr>')


def row_html(starred, left, right):
    """Three cells: gold bar, date/time column, main text. Highlight survives without CSS."""
    bg = HIGHLIGHT_BG if starred else '#ffffff'
    bar = HIGHLIGHT_BORDER if starred else '#ffffff'
    border = f'border-top:1px solid {RULE};'
    return (f'<tr><td width="5" bgcolor="{bar}" style="background:{bar};{border}font-size:0;line-height:0">&nbsp;</td>'
            f'<td width="104" class="dc" valign="top" bgcolor="{bg}" style="background:{bg};{border}padding:12px 8px 12px 12px">{left}</td>'
            f'<td valign="top" bgcolor="{bg}" style="background:{bg};{border}padding:12px 12px 12px 6px">{right}</td></tr>')


def event_html(r, section_key):
    when = when_label(r, section_key)
    left = f'<div style="{st(15, 22, NAVY, 700)}">{esc(when)}</div>'
    if section_key != 'today' and r['timeShort'] and not r['ongoing']:
        left += f'<div style="{st(14, 22, MUTED)}">{esc(r["timeShort"])}</div>'
    meta = []
    if r['labels']:
        meta.append(esc(' · '.join(r['labels'][:3])))
    if r['status'] in STATUS_TAGS:
        meta.append(f'<span style="color:{WARN};font-style:italic">{STATUS_TAGS[r["status"]]}</span>')
    if r['conflict'] and r['status'] != 'confirmed':  # once confirmed, the note is only history
        meta.append(f'<span style="color:{WARN}">dates differ by source</span>')
    if section_key == 'today' and r['ongoing'] and r['timeShort']:
        meta.append(esc(r['timeShort']))
    if r['source']:
        meta.append(link_html(r['source']))
    right = (f'<div style="{st(16, 24, INK, 600)}">' + (star_html() if r['starred'] else '')
             + f'{esc(short_title(r["title"]))}</div>'
             + f'<div style="{st(14, 22, MUTED)}">' + ' &nbsp;·&nbsp; '.join(meta) + '</div>')
    return row_html(r['starred'], left, right)


def conference_html(name, rows):
    starred = any(r['starred'] for r in rows)
    days, also = conference_lines(rows)
    start, end = min(r['start'] for r in rows), max(r['end'] for r in rows)
    left = f'<div style="{st(15, 22, NAVY, 700)}">{esc(short_range(start, end))}</div>'
    right = f'<div style="{st(16, 24, INK, 600)}">' + (star_html() if starred else '') + f'{esc(name)}</div>'
    for day, items in days:
        right += (f'<div style="{st(15, 24, BODY)}"><b>{esc(short_day(day))}</b>&nbsp; '
                  + ' &nbsp;·&nbsp; '.join(esc(i) for i in items) + '</div>')
    if also:
        right += f'<div style="{st(14, 22, MUTED)}">Also: {esc(" · ".join(also))}</div>'
    if starred:
        right += f'<div style="{st(13, 20, MUTED)}">Times HKT</div>'
    return row_html(starred, left, right)


def compact_html(items, site_url, prefix=''):
    """Non-coverage items, one short line each (capped)."""
    lines = []
    for r in items[:MAX_OTHERS]:
        tag = f' <span style="color:{WARN};font-style:italic">· {STATUS_TAGS[r["status"]]}</span>' if r['status'] in STATUS_TAGS else ''
        lines.append(f'<div style="{st(15, 24, BODY, 400, "padding:2px 0")}"><b style="color:{NAVY}">{esc(day_label(r["start"]))}</b>&nbsp; '
                     f'{esc(short_title(r["title"], 70))}{tag}</div>')
    if len(items) > MAX_OTHERS:
        lines.append(f'<div style="{st(14, 22, MUTED)}">+ {len(items) - MAX_OTHERS} more on the {link_html(site_url, "calendar")}</div>')
    return (f'<tr><td colspan="3" style="padding:6px 0 4px 12px;border-top:1px solid {RULE}">'
            + (f'<div style="{st(15, 24, MUTED)}">{esc(prefix)}</div>' if prefix else '') + ''.join(lines) + '</td></tr>')


def window_html(key, label, first, last, rows, site_url):
    stars = sum(r['starred'] for r in rows)
    span = day_label(first) if key == 'today' else range_label(first, last)
    if key == 'month':
        span = 'Days 8–30 · ' + span
    if stars:
        count = f' &nbsp;·&nbsp; <span style="color:{STAR_COLOR}">★ {stars}</span> coverage of {len(rows)}'
    else:
        count = f' &nbsp;·&nbsp; {len(rows)} event' + ('s' if len(rows) != 1 else '') if rows else ''
    sub = esc(span) + count
    out = [heading_html(WINDOW_TITLES[key], sub)]
    if not rows:
        out.append(f'<tr><td colspan="3" style="padding:12px 0;{st(16, 24, MUTED)}">No tracked events.</td></tr>')
        return out
    if key == 'today':
        out += [event_html(r, key) for r in rows]
        return out
    for cat, title in CATEGORIES:
        entries = group_rows(rows)[cat]
        if cat == 'earnings' and key == 'month':
            others = [e[1] for e in entries if not e[1]['starred']]
            entries = [e for e in entries if e[1]['starred']]
            if not entries and others:
                out.append(subheading_html(title, len(others)))
                out.append(compact_html(others, site_url))
                continue
        else:
            others = []
        if not entries and not others:
            continue
        out.append(subheading_html(title, len(entries) + len(others)))
        if cat == 'others':
            out.append(compact_html([e[1] for e in entries], site_url))
            continue
        for entry in entries:
            out.append(conference_html(entry[1], entry[2]) if entry[0] == 'conference' else event_html(entry[1], key))
        if others:
            out.append(compact_html(others, site_url, 'Also reporting:'))
    return out


def compose(data, today, result, report, site_url, generated_at=None):
    if result not in RESULTS:
        raise BriefError('Unknown run result.')
    if not safe_url(site_url):
        raise BriefError('Site link must be a valid HTTPS URL without credentials.')
    generated_at = generated_at or datetime.now(timezone.utc)
    sections = build_rows(data, today)
    coverage = {c['id'] for c in data.get('companies', []) if c.get('coverage')}
    company_map = {c['id']: c for c in data.get('companies', [])}
    coverage_ids = ', '.join(company_label(c['id'], company_map) for c in data.get('companies', []) if c.get('coverage'))
    developments = report_items(report, 'developments')[:MAX_STORIES]
    added = report_items(report, 'added')
    updated = report_items(report, 'updated')
    warnings = [clean_text(w, 600) for w in report.get('warnings', []) if isinstance(w, str) and clean_text(w)] \
        if isinstance(report.get('warnings'), list) else []
    summary = clean_text(report.get('summary'), 1500)
    counts = {key: (len(rows), sum(r['starred'] for r in rows)) for key, _l, _f, _t, rows in sections}

    status_label = RESULTS[result]
    if result == 'published' and warnings:
        status_label = 'Calendar updated and published · with exceptions'
    subject = (f"Global Tech daily brief · {day_label(today)} {today.year} · "
               f"Today {counts['today'][0]} · 7d ★{counts['week'][1]}/{counts['week'][0]} · "
               f"30d ★{counts['month'][1]}/{counts['month'][0]}")
    if result in ('failed', 'blocked'):
        subject += f' · {result.upper()}'
    glance = (f"Today {counts['today'][0]} · Next 7 days {counts['week'][0]} (★ {counts['week'][1]}) · "
              f"Days 8–30 {counts['month'][0]} (★ {counts['month'][1]})")
    open_items = [first_sentence(w, 170) for w in warnings[:MAX_OPEN_ITEMS]]
    lead = '' if developments else first_sentence(summary, 300) if summary else ''

    def changes_line(items):
        labels = [change_label(i) for i in items[:MAX_CHANGES]]
        more = f' (+{len(items) - MAX_CHANGES} more)' if len(items) > MAX_CHANGES else ''
        return '; '.join(labels) + more

    # ---------------- plain text (mirrors the HTML) ----------------
    t = ['GLOBAL TECH DAILY BRIEF', f'{long_day(today)} (Hong Kong time)',
         f'Run: {status_label}', glance, f'Calendar: {site_url}', '']
    if lead:
        t += [lead, '']
    if developments:
        t.append('TOP STORIES')
        for d in developments:
            t.append(('★ ' if set(d['companies']) & coverage else '- ') + clip(d['title'], 120))
            if d['detail']:
                t.append('  ' + first_sentence(d['detail'], 200))
            if d['source']:
                t.append('  ' + d['source'])
        t.append('')
    for key, label, first, last, rows in sections:
        heading = f'{label.upper()} — {range_label(first, last)}'
        t += [heading, '-' * len(heading)]
        if not rows:
            t += ['No tracked events.', '']
            continue
        if key == 'today':
            for r in rows:
                t.append(('★ ' if r['starred'] else '- ') + f"{when_label(r, key)} · {short_title(r['title'])}"
                         + (f" ({', '.join(r['labels'][:3])})" if r['labels'] else '')
                         + (f" [{STATUS_TAGS[r['status']]}]" if r['status'] in STATUS_TAGS else ''))
            t.append('')
            continue
        groups = group_rows(rows)
        for cat, title in CATEGORIES:
            if not groups[cat]:
                continue
            t.append(title)
            for entry in groups[cat]:
                if entry[0] == 'conference':
                    name, conf_rows = entry[1], entry[2]
                    days, also = conference_lines(conf_rows)
                    start, end = min(r['start'] for r in conf_rows), max(r['end'] for r in conf_rows)
                    t.append(('  ★ ' if days else '  - ') + f'{name} · {short_range(start, end)}')
                    t += [f"      {short_day(day)}: {', '.join(items).replace(chr(160), ' ')} (HKT)" for day, items in days]
                    if also:
                        t.append(f"      Also: {', '.join(also)}")
                    continue
                r = entry[1]
                when = short_range(r['start'], r['end']) + (f", {r['timeShort']}" if r['timeShort'] else '')
                t.append(('  ★ ' if r['starred'] else '  - ') + f"{when} · {short_title(r['title'])}"
                         + (f" ({', '.join(r['labels'][:3])})" if r['labels'] and cat != 'others' else '')
                         + (f" [{STATUS_TAGS[r['status']]}]" if r['status'] in STATUS_TAGS else ''))
        t.append('')
    if added or updated or open_items:
        t.append('CALENDAR NOTES')
        if added:
            t.append('Added: ' + changes_line(added))
        if updated:
            t.append('Updated: ' + changes_line(updated))
        if open_items:
            t.append('Open items:')
            t += [f'- {w}' for w in open_items]
            if len(warnings) > MAX_OPEN_ITEMS:
                t.append(f'  (+{len(warnings) - MAX_OPEN_ITEMS} more)')
        t.append('')
    t += [f'★ = coverage company ({coverage_ids}). Times are Hong Kong time.',
          'Estimates and media reports are not company confirmations.',
          f"Generated {generated_at.astimezone(HKT):%Y-%m-%d %H:%M} HKT from the reviewed calendar dataset."]
    text = '\n'.join(t) + '\n'

    # ---------------- HTML ----------------
    run_color = '#9e3939' if result in ('failed', 'blocked') else (WARN if warnings or result == 'unpublished' else '#116b60')
    h = ['<!doctype html><html><head><meta charset="utf-8">'
         '<meta name="viewport" content="width=device-width,initial-scale=1">'
         '<meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light">'
         f'<title>{esc(subject)}</title><style>{PHONE_CSS}</style></head>'
         '<body style="margin:0;padding:0;background:#eef1f5">'
         '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#eef1f5">'
         '<tr><td align="center" class="o" style="padding:16px 8px">'
         '<!--[if mso]><table role="presentation" width="640" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->'
         '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" '
         f'style="max-width:640px;width:100%;background:#ffffff;border:1px solid {RULE}">'
         f'<tr><td bgcolor="{NAVY}" class="ph" style="background:{NAVY};padding:26px 24px 22px 24px">'
         f'<div style="{st(13, 20, "#aebfd6", 700, "letter-spacing:1px;text-transform:uppercase;")}">Global Tech</div>'
         f'<div style="{st(26, 34, "#ffffff", 700)}">Daily brief</div>'
         f'<div style="{st(16, 24, "#d7e1ee")}">{esc(long_day(today))} · Hong Kong time</div></td></tr>'
         f'<tr><td class="ph" style="padding:16px 24px;border-bottom:1px solid {RULE}">'
         f'<div style="{st(15, 24, run_color, 700)}">{esc(status_label)}</div>'
         f'<div style="{st(15, 24, BODY)}">{esc(glance)}</div>'
         f'<div style="{st(15, 24, BODY)}">{link_html(site_url, "Open the full calendar →")}</div></td></tr>'
         '<tr><td class="px" style="padding:0 24px 8px 24px">'
         '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">']
    if lead:
        h.append(f'<tr><td colspan="3" style="padding:22px 0 0 0;{st(17, 27, INK)}">{esc(lead)}</td></tr>')
    if developments:
        h.append(heading_html('Top stories', 'Overnight developments'))
        for d in developments:
            starred = bool(set(d['companies']) & coverage)
            body = (f'<div style="{st(17, 25, INK, 700)}">' + (star_html() if starred else '') + f'{esc(clip(d["title"], 120))}</div>'
                    + (f'<div style="{st(15, 24, BODY, 400, "padding-top:4px;")}">{esc(first_sentence(d["detail"], 200))}'
                       + (f' &nbsp;{link_html(d["source"])}' if d['source'] else '') + '</div>'
                       if d['detail'] else (f'<div style="{st(15, 24)}">{link_html(d["source"])}</div>' if d['source'] else '')))
            bg = HIGHLIGHT_BG if starred else '#ffffff'
            bar = HIGHLIGHT_BORDER if starred else '#ffffff'
            h.append(f'<tr><td width="5" bgcolor="{bar}" style="background:{bar};border-top:1px solid {RULE};font-size:0;line-height:0">&nbsp;</td>'
                     f'<td colspan="2" bgcolor="{bg}" style="background:{bg};border-top:1px solid {RULE};padding:14px 14px 14px 12px">{body}</td></tr>')
    for key, label, first, last, rows in sections:
        h += window_html(key, label, first, last, rows, site_url)
    if added or updated or open_items:
        h.append(heading_html('Calendar notes'))
        notes = []
        if added:
            notes.append(f'<div style="{st(15, 24, BODY, 400, "padding-top:10px;")}"><b style="color:{NAVY}">Added:</b> {esc(changes_line(added))}</div>')
        if updated:
            notes.append(f'<div style="{st(15, 24, BODY, 400, "padding-top:10px;")}"><b style="color:{NAVY}">Updated:</b> {esc(changes_line(updated))}</div>')
        if open_items:
            notes.append(f'<div style="{st(15, 24, NAVY, 700, "padding-top:10px;")}">Open items</div>')
            notes += [f'<div style="{st(15, 24, BODY, 400, "padding:2px 0 2px 14px;")}">• {esc(w)}</div>' for w in open_items]
            if len(warnings) > MAX_OPEN_ITEMS:
                notes.append(f'<div style="{st(14, 22, MUTED, 400, "padding-left:14px;")}">+ {len(warnings) - MAX_OPEN_ITEMS} more</div>')
        h.append('<tr><td colspan="3">' + ''.join(notes) + '</td></tr>')
    h.append('</table></td></tr>'
             f'<tr><td class="ph" style="padding:22px 24px 24px 24px;border-top:1px solid {RULE};{st(14, 22, MUTED)}">'
             f'<span style="color:{STAR_COLOR}">★</span> Coverage companies: {esc(coverage_ids)}. '
             'Times are Hong Kong time; no clock time is invented for date-only events. '
             'Estimates and media reports are not company confirmations.<br>'
             f'Generated {generated_at.astimezone(HKT):%Y-%m-%d %H:%M} HKT · {link_html(site_url, "Open the full calendar")}</td></tr>'
             '</table><!--[if mso]></td></tr></table><![endif]--></td></tr></table></body></html>')
    return subject, text, ''.join(h)


# --------------------------------------------------------------------------
# Delivery
# --------------------------------------------------------------------------

def idempotency_key(today, result, nonce=''):
    digest = hashlib.sha256(f'{today.isoformat()}:{result}:{RECIPIENT}:{nonce}'.encode('utf-8')).hexdigest()[:48]
    return 'global-tech-daily-' + digest


def send(payload, api_key, key, attempts=3):
    encoded = json.dumps(payload, ensure_ascii=False).encode('utf-8')
    for attempt in range(attempts):
        request = Request(ENDPOINT, data=encoded, method='POST', headers={
            'Authorization': 'Bearer ' + api_key,
            'Content-Type': 'application/json',
            'Idempotency-Key': key,
            'User-Agent': 'GlobalTechDailyBrief/1.0',
        })
        try:
            with urlopen(request, timeout=30) as response:
                if not 200 <= response.status < 300:
                    raise BriefError('Email provider did not accept the brief.')
                raw = response.read(65537)
            try:
                result = json.loads(raw)
            except (ValueError, UnicodeError):
                raise BriefError('Email provider returned an invalid response.') from None
            if not isinstance(result, dict) or not isinstance(result.get('id'), str) or not result['id']:
                raise BriefError('Email provider did not return a message identifier.')
            return result['id']
        except HTTPError as error:
            if error.code in (401, 403):
                raise BriefError(f'Email provider rejected the credential (HTTP {error.code}). '
                                 'Save a Resend API key for api.resend.com in the session environment.') from None
            retry = error.code == 429 or 500 <= error.code <= 599
            if not retry or attempt == attempts - 1:
                raise BriefError(f'Email provider rejected the brief (HTTP {error.code}).') from None
        except (URLError, TimeoutError, OSError):
            if attempt == attempts - 1:
                raise BriefError('Email provider could not be reached (is api.resend.com allowed for this session?).') from None
        if attempt < attempts - 1:
            time.sleep(attempt + 1)
    raise BriefError('Email brief was not accepted.')


def main(argv=None, environ=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--result', required=True, choices=RESULTS)
    parser.add_argument('--report', type=Path, help='Optional run report JSON (summary, developments, added, updated, warnings).')
    parser.add_argument('--dataset', type=Path, default=DATASET)
    parser.add_argument('--date', help='Hong Kong brief date YYYY-MM-DD (default: today in Hong Kong).')
    parser.add_argument('--site-url', default=DEFAULT_SITE)
    parser.add_argument('--html-out', type=Path, help='Also write the rendered HTML to this path.')
    parser.add_argument('--payload-out', type=Path,
                        help='Write {to, subject, text, html} JSON for delivery through an email connector (e.g. Gmail).')
    parser.add_argument('--dry-run', action='store_true', help='Print the text version without contacting the email service.')
    parser.add_argument('--resend-nonce', default='', help='Change to deliberately send a second brief for the same day.')
    args = parser.parse_args(argv)
    environ = os.environ if environ is None else environ
    try:
        today = date.fromisoformat(args.date) if args.date else datetime.now(HKT).date()
        try:
            data = json.loads(args.dataset.read_text(encoding='utf-8'))
        except (OSError, UnicodeError, ValueError):
            raise BriefError('Calendar dataset could not be read.') from None
        report = load_report(args.report)
        subject, text, body_html = compose(data, today, args.result, report, args.site_url)
        if args.html_out:
            args.html_out.parent.mkdir(parents=True, exist_ok=True)
            args.html_out.write_text(body_html, encoding='utf-8')
        if args.payload_out:
            args.payload_out.parent.mkdir(parents=True, exist_ok=True)
            fallback = f'Global Tech daily brief ({today.isoformat()}, Hong Kong). Open in an HTML-capable mail view or see {args.site_url}'
            args.payload_out.write_text(json.dumps({'to': [RECIPIENT], 'subject': subject, 'fallback': fallback,
                                                    'text': text, 'html': body_html},
                                                   ensure_ascii=False, indent=1), encoding='utf-8')
        if args.dry_run:
            print(f'To: {RECIPIENT}\nSubject: {subject}\n\n{text}', end='')
            return 0
        api_key = environ.get('RESEND_API_KEY', '').strip() or PROXY_PLACEHOLDER_KEY
        if any(ord(c) < 33 or ord(c) == 127 for c in api_key):
            raise BriefError('RESEND_API_KEY contains invalid characters.')
        sender = validate_sender(environ.get('GLOBAL_TECH_EMAIL_FROM', '').strip() or DEFAULT_SENDER)
        payload = {'from': sender, 'to': [RECIPIENT], 'subject': subject, 'text': text, 'html': body_html}
        message_id = send(payload, api_key, idempotency_key(today, args.result, args.resend_nonce))
        print(f'Daily brief accepted by the email provider for {RECIPIENT} (message id {message_id}).')
        return 0
    except BriefError as error:
        print(f'Daily brief failed: {error}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
