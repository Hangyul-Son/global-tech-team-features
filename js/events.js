'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const date = iso => new Date(`${iso}T12:00:00Z`);
  const Cal=GlobalTechCalendar;
  const browserZone=Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  let zonePreference=Cal.DEFAULT_ZONE;
  try{zonePreference=localStorage.getItem('globalTech.timezone') || Cal.DEFAULT_ZONE;}catch{}
  if(zonePreference!=='browser' && !Cal.validZone(zonePreference))zonePreference=Cal.DEFAULT_ZONE;
  let zone=zonePreference==='browser'?browserZone:zonePreference;
  let today=Cal.dateKeyAt(new Date(),zone);
  const selected=new Set();
  let selecting=false, visibleEvents=[];
  let showWeekends=false;
  try{showWeekends=localStorage.getItem('globalTech.weekends')==='show';}catch{}
  const monthKey = d => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2,'0')}`;
  const dayKey = d => `${monthKey(d)}-${String(d.getUTCDate()).padStart(2,'0')}`;
  const prettyDay = iso => date(iso).toLocaleDateString('en-GB', {day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
  const prettyMonth = key => date(`${key}-01`).toLocaleDateString('en-GB',{month:'long',year:'numeric',timeZone:'UTC'});
  const labels = {confirmed:'Confirmed', estimated:'Estimated date', reported:'Reported date', unannounced:'Date unannounced'};
  let data, companies, view = 'calendar', month = date(`${today.slice(0,7)}-01`);
  const priority = e => e.companies.some(id => companies.get(id)?.coverage);
  const dateStatus = e => e.timingWindow ? (e.status==='reported'?'Reported window':'Estimated window') : labels[e.status];
  const rangeStart = e => Cal.eventDate(e,zone);
  const rangeEnd = e => Cal.eventEndDate(e,zone);
  const timingLabel = e => e.timingWindow ? e.timingWindow.label : rangeStart(e) ? prettyDay(rangeStart(e))+(rangeEnd(e)!==rangeStart(e)?' – '+prettyDay(rangeEnd(e)):'') : 'Timing not yet sourced';
  const certaintyClass = e => e.status==='confirmed'?'confirmed-event':'unconfirmed';
  const stale = e => ['confirmed','estimated','reported'].includes(e.status) && (!e.sourceCheckedAt || Date.now()-Date.parse(e.sourceCheckedAt)>14*86400000);
  const lifecycle = e => !rangeStart(e) ? 'Timing unknown' : rangeEnd(e) < today ? (e.timingWindow?'Past window':'Past date') : rangeStart(e) > today ? (e.timingWindow?'Future window':'Upcoming') : e.timingWindow ? 'Current window' : rangeStart(e)===today && rangeEnd(e)===today ? 'Today' : 'Current date range';
  const badge = e => `<span class="badge ${escape(e.status)}">${dateStatus(e)}${stale(e)?' · recheck':''}</span>`;
  const coverage = e => priority(e) ? '<span class="coverage-tag" role="img" aria-label="Coverage company" title="Coverage company">★</span>' : '';
  const sourceURL = url => {try {const u = new URL(url); return u.protocol === 'https:' ? u.href : null;} catch {return null;}};
  const eventKind = e => 'kind-' + e.type.toLowerCase().replaceAll(' ', '-') + ' cat-' + Cal.category(e);
  const temporalClass = e => !rangeStart(e) ? '' : rangeStart(e) > today ? 'upcoming' : rangeEnd(e) < today ? 'past' : 'current';
  function evidence(e) {
    const entries = [{url:e.sourceUrl,label:e.sourceLabel},...(e.sources || [])], seen = new Set();
    return entries.filter(item => {const url=sourceURL(item.url);if(!url || seen.has(url))return false;seen.add(url);return true;});
  }
  const sourceLinks = e => `<div class="event-sources">${evidence(e).map(item=>`<a href="${escape(sourceURL(item.url))}" target="_blank" rel="noopener noreferrer">${escape(item.label)} ↗</a>`).join('')}</div>`;
  function renderWatchlist(events) {
    const grouped=new Map();
    for(const event of events) {
      const owners=event.companies.length ? [...new Set(event.companies)].map(id=>companies.get(id)).filter(Boolean) : [{id:`organizer:${event.organizer || 'Industry events'}`,name:event.organizer || 'Industry events',coverage:false}];
      for(const owner of owners) {
        if(!grouped.has(owner.id))grouped.set(owner.id,{owner,events:[]});
        grouped.get(owner.id).events.push(event);
      }
    }
    const groups=[...grouped.values()].sort((a,b)=>a.owner.name.localeCompare(b.owner.name) || a.owner.id.localeCompare(b.owner.id));
    $('radar-count').textContent=`${groups.length} ${groups.length===1?'company':'companies'}`;
    $('radar').innerHTML=groups.map(({owner,events:topics})=>`<article class="radar-card company-watch unconfirmed" data-watch-company="${escape(owner.id)}"><div class="radar-top"><h3 class="watch-company-name">${escape(owner.name)}</h3>${owner.coverage?'<span class="coverage-tag" role="img" aria-label="Coverage company" title="Coverage company">★</span>':''}</div><details class="watch-topics"><summary>${topics.length} ${topics.length===1?'topic':'topics'} · details & sources</summary><div class="watch-topic-list">${topics.sort((a,b)=>a.title.localeCompare(b.title)).map(e=>`<div class="watch-topic ${eventKind(e)}" data-event-id="${escape(e.id)}"><button class="event-name" data-event="${escape(e.id)}">${escape(e.title)}</button><span class="watch-topic-type">${escape(e.type)}</span>${sourceLinks(e)}</div>`).join('')}</div></details></article>`).join('');
  }
  function selectionControl(e,detail=false) {
    if(!selecting && !detail)return '';
    return `<label class="${detail?'detail-export':'event-select'}"><input type="checkbox" data-select-event="${escape(e.id)}" aria-label="Select ${escape(e.title)}" ${selected.has(e.id)?'checked':''} ${Cal.canExport(e)?'':'disabled title="No sourced date or timing window"'}>${detail?' Select for Outlook export':''}</label>`;
  }
  function updateSelection() {
    $('selection-bar').hidden=!selecting && selected.size===0;
    $('selection-count').textContent=`${selected.size} selected across all dates`;
    $('download-ics').disabled=selected.size===0;
    $('download-ics').textContent=selected.size?`Download .ics (${selected.size})`:'Download .ics';
    $('select-events').setAttribute('aria-pressed',String(selecting));
    $('select-events').textContent=selecting?'Done selecting':'Select events';
    document.querySelectorAll('[data-select-event]').forEach(input=>{input.checked=selected.has(input.dataset.selectEvent);});
    document.querySelectorAll('[data-event-id]').forEach(el=>el.classList.toggle('selected',selected.has(el.dataset.eventId)));
  }
  function updateDateLabel() {
    $('today-label').textContent=prettyDay(today)+' · '+zone;
  }
  function matches(e) {
    const query = $('search').value.trim().toLowerCase();
    const haystack = [e.title,e.type,e.importance,e.organizer,e.timingWindow?.label,...e.companies.flatMap(id => [id,companies.get(id)?.name])].join(' ').toLowerCase();
    return (!query || haystack.includes(query)) &&
      ($('type').value === 'all' || Cal.category(e) === $('type').value || e.type === $('type').value) &&
      ($('status').value === 'all' || e.status === $('status').value) &&
      ($('universe').value === 'all' || ($('universe').value === 'coverage' ? priority(e) : !priority(e)));
  }
  function inMonth(e) {
    if (!rangeStart(e)) return false;
    const end = new Date(Date.UTC(month.getUTCFullYear(),month.getUTCMonth()+1,0));
    return rangeStart(e) <= dayKey(end) && rangeEnd(e) >= dayKey(month);
  }
  function jumpToToday() {
    const panel=$('list-panel'), marker=$('timeline-today');
    if(!marker || view!=='list') return;
    const heading=panel.querySelector('thead')?.getBoundingClientRect().height || 0;
    panel.scrollTop=Math.max(0,panel.scrollTop+marker.getBoundingClientRect().top-panel.getBoundingClientRect().top-heading);
  }
  function render({centerTimeline=false}={}) {
    const previousScroll=$('list-panel').scrollTop;
    const filtered = data.events.filter(matches).sort((a,b)=>Cal.orderKey(a,zone).localeCompare(Cal.orderKey(b,zone)) || Number(priority(b))-Number(priority(a)) || a.title.localeCompare(b.title));
    const scheduled = filtered.filter(inMonth);
    visibleEvents=view==='list'?filtered:scheduled;
    const undated = filtered.filter(e => !rangeStart(e));
    $('month-label').textContent = view==='list'?'All events':prettyMonth(monthKey(month));
    const past=filtered.filter(e=>rangeEnd(e) && rangeEnd(e)<today).length;
    $('results-count').textContent = view==='list' ? `${filtered.length} events · ${past} past · scroll for all dates` : `${scheduled.length} events this month · ${undated.length} without timing`;
    $('calendar-panel').hidden = view !== 'calendar';
    $('list-panel').hidden = view !== 'list';
    $('timeline-hint').hidden=view!=='list';
    $('prev-month').hidden=view==='list';
    $('next-month').hidden=view==='list';
    $('today-button').textContent=view==='list'?'Jump to today':'This month';
    $('weekend-toggle').hidden=view!=='calendar';
    $('calendar-view').setAttribute('aria-pressed', String(view === 'calendar'));
    $('list-view').setAttribute('aria-pressed', String(view === 'list'));
    renderCalendar(scheduled);
    renderList(filtered);
    document.querySelector('.watch-section').hidden=view==='list' || undated.length===0;
    renderWatchlist(undated);
    updateSelection();
    if(centerTimeline && view==='list') requestAnimationFrame(jumpToToday);
    else if(view==='list') $('list-panel').scrollTop=previousScroll;
  }
  function renderCalendar(events) {
    // Weekends are hidden by default (Mon–Fri grid); events that fall only on a hidden
    // Saturday/Sunday are counted in a small chip on Friday that reveals them.
    const cols=showWeekends?7:5;
    $('calendar').style.setProperty('--calendar-columns',cols);
    $('calendar').classList.toggle('weekdays-only',!showWeekends);
    const rank=e=>Cal.dayRank(e,priority(e));
    let html = ['MON','TUE','WED','THU','FRI','SAT','SUN'].slice(0,cols).map(d => `<div class="weekday">${d}</div>`).join('');
    const offset = (month.getUTCDay()+6)%7;
    const days = new Date(Date.UTC(month.getUTCFullYear(),month.getUTCMonth()+1,0)).getUTCDate();
    const cells = Math.ceil((offset+days)/7)*7;
    const monthStart=dayKey(month), monthEnd=dayKey(new Date(Date.UTC(month.getUTCFullYear(),month.getUTCMonth()+1,0)));
    for (let week=0; week<cells/7; week++) {
      const dates=Array.from({length:7},(_,column)=>new Date(Date.UTC(month.getUTCFullYear(),month.getUTCMonth(),1-offset+week*7+column)));
      const keys=dates.map(dayKey), first=keys[0]>monthStart?keys[0]:monthStart, last=keys[cols-1]<monthEnd?keys[cols-1]:monthEnd;
      const shown=e=>!e.timingWindow && rangeStart(e)<=last && rangeEnd(e)>=first;
      const weekendStart=keys[5]>monthStart?keys[5]:monthStart, weekendEnd=keys[6]<monthEnd?keys[6]:monthEnd;
      const hidden=showWeekends || weekendStart>weekendEnd ? [] : events.filter(e=>!e.timingWindow && rangeStart(e)<=weekendEnd && rangeEnd(e)>=weekendStart && !shown(e));
      if(!showWeekends && !hidden.length && dates.slice(0,5).every(d=>monthKey(d)!==monthKey(month))) continue;
      const segments=events.filter(shown).map(e=>{
        const start=rangeStart(e)>first?rangeStart(e):first, end=rangeEnd(e)<last?rangeEnd(e):last;
        return {event:e,start,end,column:keys.indexOf(start),span:keys.indexOf(end)-keys.indexOf(start)+1,multiday:rangeStart(e)!==rangeEnd(e)};
      }).sort((a,b)=>Number(b.multiday)-Number(a.multiday) || a.start.localeCompare(b.start) || rank(a.event)-rank(b.event) || Cal.orderKey(a.event,zone).localeCompare(Cal.orderKey(b.event,zone)) || a.event.title.localeCompare(b.event.title));
      const lanes=[];
      for (const segment of segments) {
        const mask=((1<<segment.span)-1)<<segment.column;
        let lane=lanes.findIndex(used=>(used & mask)===0);
        if(lane===-1)lane=lanes.length;
        lanes[lane]=(lanes[lane] || 0) | mask;
        segment.lane=lane;
      }
      const fridayBit=1<<(cols-1);
      let chipLane=hidden.length?lanes.findIndex(used=>(used & fridayBit)===0):-1;
      if(hidden.length && chipLane===-1)chipLane=lanes.length;
      html+=`<div class="calendar-week" role="group" aria-label="Week of ${escape(prettyDay(keys[0]))}" style="--event-rows:${Math.max(1,lanes.length,chipLane+1)}">`;
      html+=dates.slice(0,cols).map((d,column)=>{
        const key=keys[column], outside=monthKey(d)!==monthKey(month);
        return `<div class="day ${outside?'outside':''} ${key===today?'today':''} ${column>=5?'weekend':''} ${column===cols-1?'last-column':''}" style="grid-column:${column+1}" data-date="${key}"><time class="day-number" datetime="${key}" ${key===today?'aria-current="date"':''}>${d.getUTCDate()}</time></div>`;
      }).join('');
      html+=segments.map(({event:e,start,end,column,span,lane,multiday})=>{
        const before=rangeStart(e)<start, after=rangeEnd(e)>end;
        const title=e.type==='Earnings'?`${e.companies.join(' / ')} earnings`:e.title;
        const continuation=(before?' Continued from the previous week or month.':'')+(after?' Continues into the next week or month.':'');
        const description=`${priority(e)?'Coverage: ':''}${e.title}. ${timingLabel(e)}. ${dateStatus(e)}.${e.startAt?' '+Cal.eventTime(e,zone):' Time not verified.'}${continuation} Open event details.`;
        return `<div class="calendar-entry ${eventKind(e)} ${priority(e)?'coverage-event':''} ${temporalClass(e)} ${certaintyClass(e)} ${multiday?'multi-day':''} ${before?'continues-before':''} ${after?'continues-after':''} ${selecting?'selecting':''}" data-event-id="${escape(e.id)}" data-start-date="${start}" data-end-date="${end}" style="grid-column:${column+1} / span ${span};grid-row:${lane+2}">${selectionControl(e)}<button class="calendar-event ${escape(e.status)}" data-event="${escape(e.id)}" title="${escape(e.title)}" aria-label="${escape(description)}">${before?'<span class="continuation-arrow" aria-hidden="true">←</span>':''}<span class="calendar-event-label">${priority(e)?'<b class="event-star" aria-hidden="true">★</b> ':''}${e.startAt?`<time class="calendar-time" datetime="${escape(e.startAt)}">${escape(Cal.shortTime(e,zone))}</time> `:''}${escape(title)}</span>${after?'<span class="continuation-arrow" aria-hidden="true">→</span>':''}</button></div>`;
      }).join('');
      if(hidden.length){
        const names=hidden.map(e=>`${prettyDay(rangeStart(e))}: ${e.title}`).join('\n');
        const starred=hidden.some(priority);
        html+=`<button class="weekend-more" data-show-weekends style="grid-column:${cols};grid-row:${chipLane+2}" title="${escape(names)}" aria-label="${hidden.length} weekend event${hidden.length>1?'s':''} hidden. Show weekends.">${starred?'<b class="event-star" aria-hidden="true">★</b> ':''}+${hidden.length} on Sat–Sun</button>`;
      }
      html+='</div>';
    }
    $('calendar').innerHTML = html;
    const windows=events.filter(e=>e.timingWindow);
    $('timing-windows').hidden=windows.length===0;
    $('timing-windows').innerHTML=windows.length ? `<h3>Approximate timing windows</h3><div class="window-grid">${windows.map(e=>`<article class="timing-window ${eventKind(e)} ${certaintyClass(e)} ${selecting?'selecting':''}" data-event-id="${escape(e.id)}">${selectionControl(e)}<button class="event-name" data-event="${escape(e.id)}">${priority(e)?'<span class="event-star" aria-label="Coverage">★</span> ':''}${escape(e.title)}</button><span class="window-label">${escape(e.timingWindow.label)}</span></article>`).join('')}</div>` : '';

  }
  function renderList(events) {
    if(!events.length) {
      $('list-panel').innerHTML='<p class="empty">No events match these filters. Try another search or reset filters.</p>';
      return;
    }
    let marked=false;
    const marker=()=>`<tr class="timeline-today" id="timeline-today"><td colspan="5">Today · ${escape(prettyDay(today))} <span>↑ Scroll up for past events · Scroll down for what’s next ↓</span></td></tr>`;
    let rows='';
    for(const e of events) {
      if(!marked && (!rangeStart(e) || rangeStart(e)>=today)) {rows+=marker();marked=true;}
      rows+=`<tr class="${temporalClass(e)} ${eventKind(e)} ${certaintyClass(e)} ${selecting?'selecting':''}" data-event-id="${escape(e.id)}"><td>${escape(timingLabel(e))}<small>${escape(lifecycle(e))}${e.timingWindow?' · window only':e.status==='estimated'?' · estimate, not confirmed':''}</small><small>${escape(e.timingWindow?'No exact day or time announced':Cal.eventTime(e,zone))}</small>${!e.startAt && e.date?'<small>Source date · time unverified</small>':''}</td><td>${selectionControl(e)}<button class="event-name" data-event="${escape(e.id)}">${priority(e)?'<b class="event-star" aria-label="Coverage">★</b> ':''}${escape(e.title)}</button><small>${escape(e.companies.length?e.companies.join(' · '):e.organizer || 'Industry event')}</small></td><td><span class="type-tag">${escape(e.type)}</span></td><td>${badge(e)}${e.dateConflict?'<small>Source discrepancy · see brief</small>':''}</td><td>${sourceLinks(e)}</td></tr>`;
    }
    if(!marked)rows+=marker();
    $('list-panel').innerHTML=`<table class="list-table"><caption class="sr-only">All events, chronological from past to future; starts near today</caption><thead><tr><th scope="col">Date / timing window</th><th scope="col">Event</th><th scope="col">Type</th><th scope="col">Date status</th><th scope="col">Sources / event links</th></tr></thead><tbody>${rows}</tbody></table>`;
  }
  function showEvent(id) {
    const e = data.events.find(e => e.id === id);
    if (!e) return;
    const url = sourceURL(e.sourceUrl);
    $('event-detail').innerHTML = `${badge(e)} <span>${coverage(e)}</span><p class="event-lifecycle">${escape(lifecycle(e))}</p><h2>${escape(e.title)}</h2><p>${escape(e.importance)}</p>${stale(e)?'<p class="detail-note">Source check is more than 14 days old or unavailable. Recheck for schedule changes.</p>':''}<dl><dt>Companies</dt><dd>${escape(e.companies.length?e.companies.map(id=>`${companies.get(id).name} (${id})`).join(', '):e.organizer || 'Industry event')}</dd><dt>Date / window</dt><dd>${escape(timingLabel(e))}</dd><dt>Time (${escape(zone)})</dt><dd>${escape(Cal.eventTime(e,zone))}${e.endAt?' – '+escape(Cal.eventTime({...e,startAt:e.endAt},zone)):''}</dd><dt>Published source</dt><dd>${escape(e.date || e.timingWindow?.label || '')}${e.time?' · '+escape(e.time):''}${e.sourceTimeZone?' · '+escape(e.sourceTimeZone):''}</dd><dt>Source checked</dt><dd>${e.sourceCheckedAt?escape(new Date(e.sourceCheckedAt).toLocaleString('en-GB',{timeZone:'UTC'}))+' UTC':'Not checked'}</dd><dt>Official status</dt><dd>${e.status==='confirmed'?'Official announcement or participant schedule verified':e.status==='estimated'?(e.timingWindow?'Unconfirmed timing window · not a scheduled listing':'Unconfirmed estimate · source checked, date not announced'):e.status==='reported'?'Media-reported date · primary confirmation not verified':'No date announced'}</dd><dt>Source</dt><dd>${escape(e.sourceLabel)}</dd></dl>${e.dateConflict?`<p class="conflict-note"><strong>Source discrepancy:</strong> ${escape(e.dateConflict)}</p>`:''}<p class="detail-note">${escape(e.basis)}</p><ul class="source-list">${(e.sources || []).map(src=>{const href=sourceURL(src.url);return href?`<li><a href="${escape(href)}" target="_blank" rel="noopener noreferrer">${escape(src.label)} ↗</a> <small>${escape(src.kind)}</small></li>`:'';}).join('')}</ul>${url?`<a class="source-link" href="${escape(url)}" target="_blank" rel="noopener noreferrer">Open source evidence ↗</a>`:''}${selectionControl(e,true)}<p>Events are maintained by the research team through Codex. Public visitors cannot add, edit or delete entries.</p>`;
    $('event-dialog').showModal();
  }
  document.addEventListener('click', event => {
    const trigger = event.target.closest('[data-event]');
    if (trigger) showEvent(trigger.dataset.event);
    if (event.target.closest('[data-show-weekends]')) setWeekends(true);
    if (event.target.closest('.close-dialog')) event.target.closest('dialog').close();
  });
  for (const id of ['methodology-button','footer-methodology']) $(id).addEventListener('click', ()=>$('methodology-dialog').showModal());
  for (const id of ['search','universe','type','status']) $(id).addEventListener(id==='search'?'input':'change',()=>{if(data) render({centerTimeline:view==='list'});});
  for (const mode of ['calendar','list']) $(`${mode}-view`).addEventListener('click',()=>{view=mode;if(data)render({centerTimeline:mode==='list'});});
  for (const [id,delta] of [['prev-month',-1],['next-month',1]]) $(id).addEventListener('click',()=>{month=new Date(Date.UTC(month.getUTCFullYear(),month.getUTCMonth()+delta,1));if(data)render();});
  $('today-button').addEventListener('click',()=>{if(view==='list'){jumpToToday();return;}month=date(`${today.slice(0,7)}-01`);if(data)render();});
  $('clear-filters').addEventListener('click',()=>{$('search').value='';for(const id of ['universe','type','status'])$(id).value='all';if(data)render({centerTimeline:view==='list'});});
  function setWeekends(show){showWeekends=show;$('show-weekends').checked=show;try{localStorage.setItem('globalTech.weekends',show?'show':'hide');}catch{}if(data)render();}
  $('show-weekends').checked=showWeekends;
  $('show-weekends').addEventListener('change',()=>setWeekends($('show-weekends').checked));
  $('select-events').addEventListener('click',()=>{selecting=!selecting;if(data)render();});
  $('select-shown').addEventListener('click',()=>{visibleEvents.filter(Cal.canExport).forEach(e=>selected.add(e.id));updateSelection();});
  $('clear-selection').addEventListener('click',()=>{selected.clear();updateSelection();});
  document.addEventListener('change',event=>{
    const input=event.target.closest('[data-select-event]');
    if(!input)return;
    if(input.checked)selected.add(input.dataset.selectEvent);else selected.delete(input.dataset.selectEvent);
    updateSelection();
  });
  $('download-ics').addEventListener('click',()=>{
    if(!data || !selected.size)return;
    const content=Cal.toICS(data.events.filter(e=>selected.has(e.id)));
    const url=URL.createObjectURL(new Blob([content],{type:'text/calendar;charset=utf-8'}));
    const link=document.createElement('a');link.href=url;link.download=`global-tech-events-${today}.ics`;document.body.append(link);link.click();link.remove();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  });
  $('timezone').addEventListener('change',()=>{
    const wasCurrent=monthKey(month)===today.slice(0,7);
    zonePreference=$('timezone').value;
    zone=zonePreference==='browser'?browserZone:zonePreference;
    if(!Cal.validZone(zone)){zone=Cal.DEFAULT_ZONE;zonePreference=zone;$('timezone').value=zone;}
    try{localStorage.setItem('globalTech.timezone',zonePreference);}catch{}
    today=Cal.dateKeyAt(new Date(),zone);
    if(wasCurrent)month=date(`${today.slice(0,7)}-01`);
    updateDateLabel();if(data)render({centerTimeline:view==='list'});
  });
  $('timezone').querySelector('[value="browser"]').textContent=`Browser (${browserZone})`;
  if(![...$('timezone').options].some(o=>o.value===zonePreference))$('timezone').add(new Option(zonePreference,zonePreference));
  $('timezone').value=zonePreference;
  const mobile=window.matchMedia('(max-width: 800px)');
  function setDrawer(open, returnFocus=false) {
    $('sidebar').classList.toggle('open',open);
    $('sidebar').inert=mobile.matches && !open;
    $('open-universe').setAttribute('aria-expanded',String(open));
    if(open) $('close-universe').focus();
    else if(returnFocus) $('open-universe').focus();
  }
  $('open-universe').addEventListener('click',()=>setDrawer(true));
  $('close-universe').addEventListener('click',()=>setDrawer(false,true));
  document.addEventListener('keydown',event=>{if(event.key==='Escape' && $('sidebar').classList.contains('open'))setDrawer(false,true);});
  document.addEventListener('click',event=>{if(mobile.matches && !event.target.closest('#sidebar, #open-universe') && $('sidebar').classList.contains('open'))setDrawer(false);});
  mobile.addEventListener('change',()=>setDrawer(false));
  setDrawer(false);
  async function init() {
    try {
      const response = await fetch('data/events.json',{cache:'no-cache'});
      if(!response.ok) throw new Error('Dataset could not be loaded.');
      data=await response.json();
      companies=new Map(data.companies.map(c=>[c.id,c]));
      updateDateLabel();
      $('universe-count').textContent=data.companies.length;
      const covered=data.companies.filter(c=>c.coverage), wider=data.companies.filter(c=>!c.coverage);
      $('coverage-count').textContent=covered.length;
      $('ecosystem-count').textContent=wider.length;
      const listed=c=>{const m=/^(.*\S)\s*\(([A-Z]{1,5})\)$/.exec(c.name||'');return !/^[A-Z]{1,5}$/.test(c.id)&&m?{ticker:m[2],name:m[1]}:{ticker:c.id,name:c.name};};
      const companyRow=(c,covered)=>{const l=listed(c);return `<div class="${covered?'coverage-company':'universe-company'}" title="${escape(c.name)}"><span class="ticker">${escape(l.ticker)}</span><span class="company-name">${escape(l.name)}</span>${covered?'<span class="coverage-star" aria-label="Coverage">★</span>':''}</div>`;};
      $('coverage-list').innerHTML=covered.map(c=>companyRow(c,true)).join('');
      $('ecosystem-list').innerHTML=wider.map(c=>companyRow(c,false)).join('');
      $('freshness').textContent=`Dataset reviewed: ${prettyDay(data.asOf)}. ${data.lastSuccessfulRefresh?'Last source review: '+prettyDay(data.lastSuccessfulRefresh.slice(0,10))+'.':'No successful source check yet.'} ${data.lastPartialReview?'Latest targeted additions checked: '+prettyDay(data.lastPartialReview.slice(0,10))+'.':''} Published estimates are not company-confirmed.`;
      render();
    } catch(error) {
      $('calendar').innerHTML='<p class="loading-error">Unable to load events. Please reload or check the public dataset link below.</p>';
      $('freshness').textContent='Event data unavailable. No events have been verified by this session.';
      console.error(error);
    }
  }
  init();
})();
