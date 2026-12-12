/* Drive every view against recorded API responses, in JavaScriptCore.
   There is no browser on this machine and no build step in this project, so
   this is the substitute for clicking through: it proves each view renders
   without throwing and produces the markup it claims to.

   Run:  ./test_views.sh          (captures fresh fixtures, then runs this) */
'use strict';

const FIX = 'fixtures/';
let failures = 0, checks = 0;

// ------------------------------------------------------------- minimal DOM

function El(id) {
  return {
    id, innerHTML: '', textContent: '', value: '',
    classList: { toggle() {}, add() {}, remove() {} },
    addEventListener() {},
    getAttribute() { return null; },
  };
}
const elements = {};
const el = id => (elements[id] = elements[id] || El(id));

globalThis.document = {
  getElementById: el,
  querySelectorAll: () => [],
};
globalThis.window = { scrollTo() {}, addEventListener() {} };

/* Favourites are the one thing the app writes rather than reads, and jsc has
   no localStorage. This is enough of one to prove the views: a Map, and the
   same throw-on-nothing behaviour a browser has for a missing key. */
globalThis.localStorage = {
  m: new Map(),
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; },
  setItem(k, v) { this.m.set(k, String(v)); },
  removeItem(k) { this.m.delete(k); },
  clear() { this.m.clear(); },
};
globalThis.location = { hash: '#/games', replace(h) { this.hash = h; } };
globalThis.encodeURIComponent = globalThis.encodeURIComponent || (s => s);

// jsc has no URLSearchParams; the views only ever set, read and stringify.
globalThis.URLSearchParams = class {
  constructor(init) {
    this.m = new Map();
    if (typeof init === 'string') {
      init.replace(/^\?/, '').split('&').filter(Boolean).forEach(kv => {
        const [k, v] = kv.split('=');
        this.m.set(decodeURIComponent(k), decodeURIComponent(v || ''));
      });
    } else if (init) {
      Object.entries(init).forEach(([k, v]) => this.m.set(k, String(v)));
    }
  }
  get(k) { return this.m.has(k) ? this.m.get(k) : null; }
  set(k, v) { this.m.set(k, String(v)); }
  toString() {
    return [...this.m].map(([k, v]) =>
      encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&');
  }
};

globalThis.fetch = async function (url) {
  const name = url.replace(/^\/api\//, '').replace(/[\/?&=]/g, '_');
  let body;
  try {
    body = readFile(FIX + name + '.json');
  } catch (e) {
    throw new Error('no fixture for ' + url + ' (wanted ' + name + '.json)');
  }
  return { ok: true, json: async () => JSON.parse(body) };
};

// ------------------------------------------------------------------ harness

function check(label, cond, detail) {
  checks++;
  if (!cond) { failures++; print('  FAIL  ' + label + (detail ? ' — ' + detail : '')); }
  else print('  ok    ' + label);
}

function loadApp() {
  const src = readFile('static/app.js');
  // The file ends in a boot IIFE that fetches /meta and installs a hashchange
  // listener; strip it so the harness can drive the views directly.
  const cut = src.indexOf('// --------------------------------------------------------------------- boot');
  const body = src.slice(0, cut);
  return new Function(body + '\nreturn {viewGames, viewGame, viewPlayer, viewTeam, ' +
    'viewTeams, viewDay, viewPark, viewSearch, viewAbout, viewNotable, ' +
    'weekdayOf, monthsBetween, dayBucket, gamesHash, describePlay, playsHTML, ' +
    'viewFavorites, favToggle, favRead, favHas, ' +
    'setMeta: m => { META = m; }};')();
}

// tiny URLSearchParams stand-in for the query objects the router passes in
function Q(obj) {
  return { get: k => (k in obj ? String(obj[k]) : null) };
}

async function main() {
  const V = loadApp();

  /* Render a view and hand back its markup, the way the case loop does. */
  const render = async run => {
    ['app', 'gamelog', 'results'].forEach(id => { el(id).innerHTML = ''; });
    await run();
    drainMicrotasks();
    return (elements.app.innerHTML || '') + (elements.gamelog.innerHTML || '');
  };
  V.setMeta(JSON.parse(readFile(FIX + 'meta.json')));

  const cases = [
    /* The calendar with nothing picked. 1927 ran 12 April to 30 October, so
       the strip is seven months; April starts on a Friday, which puts five
       blanks before the 1st. Neither is asserted here beyond the month names
       -- the arithmetic is checked below, against Retrosheet's own dow. */
    ['games (1927) — calendar', () => V.viewGames([], Q({ season: 1927 })),
      // No day picked, so no game table at all -- the calendar is the page.
      h => h.includes('cal-month') && h.includes('April') && h.includes('October')
        && h.includes('1,275 games in 1927') && h.includes('190 days')
        && !h.includes('table-wrap')],
    /* Regular season is not a narrowing. It is 1,236 of 1927's 1,275 games --
       the rest being 35 Negro League games and a four-game World Series -- so
       it gets the same calendar-only treatment as Any. Listing it would be
       listing the season, which is what this tab was built to stop doing. */
    ['games (1927) — regular season only', () =>
      V.viewGames([], Q({ season: 1927, gametype: 'regular' })),
      h => h.includes('cal-month') && h.includes('1,242 games in 1927')
        && !h.includes('table-wrap')],
    /* A park narrows like a club does, and unlike a club it has no select,
       so the view has to name it and offer a way off it. */
    ['games (1927) — a park', () =>
      V.viewGames([], Q({ season: 1927, park: 'NYC16' })),
      h => h.includes('Yankee Stadium') && h.includes('class="parkfilter"')
        && h.includes('Remove the park filter') && h.includes('table-wrap')],
    /* The reported state, exactly: a park carried out of its own season.
       Bloomsburg Fair Grounds played host in 1926 and never again, so 1985
       matches nothing -- and the view has to name the park it could find no
       games for, say "0 games" once rather than twice, and offer the cross. */
    ['games (1985) — a park with no games that season', () =>
      V.viewGames([], Q({ season: 1985, team: 'BAL', park: 'BLO01' })),
      h => h.includes('Bloomsburg Fair Grounds') && h.includes('0 games in 1985')
        && h.includes('Remove the park filter')
        && (h.match(/No games match those filters/g) || []).length === 1],
    ['games (1927) — a day picked', () =>
      V.viewGames([], Q({ season: 1927, date: '1927-07-04' })),
      h => h.includes('July 4, 1927') && h.includes('16 games')
        && h.includes('New York Yankees') && h.includes('aria-current="date"')],
    /* A club turns the counts into results, and is narrow enough to list under
       the calendar. The 1927 Giants played 155 games over 27 doubleheader days
       and tied one, so this one fixture carries every branch of the result
       cell. The list keeps its Date column, because these rows span a season
       rather than an afternoon. */
    ['games (1927) — a club', () => V.viewGames([], Q({ season: 1927, team: 'NY1' })),
      h => h.includes('155 games in 1927') && h.includes('r-W') && h.includes('r-L')
        && h.includes('r-T') && h.includes(' dh') && h.includes('doubleheader')
        && h.includes('table-wrap') && h.includes('>Date<')
        // The date picks the day and keeps the club; the button opens the game.
        && h.includes('href="#/games?season=1927&team=NY1&date=1927-')
        && h.includes('<a class="pill" href="#/game/')],
    /* 1876-1894 have no box scores at all -- Retrosheet knows the game
       happened and who won, and nothing about who played. The button says so
       and stays a link, because that page still carries the result and the
       park. (This was 1871 until the December 2026 release brought the
       National Association's box scores.) */
    ['games (1880) — a day with no box scores', () =>
      V.viewGames([], Q({ season: 1880, date: '1880-05-01' })),
      h => h.includes('May 1, 1880')
        && h.includes('<a class="pill quiet" href="#/game/CL2188005010')
        && h.includes('>game</a>') && !h.includes('>box</a>')],
    /* A round other than the regular season is narrow too. 1927's was a sweep,
       so this is four rows -- and the type filter, unlike the club, leaves the
       calendar in count mode. */
    ['games (1927) — World Series', () =>
      V.viewGames([], Q({ season: 1927, gametype: 'worldseries' })),
      h => h.includes('4 games in 1927') && h.includes('table-wrap')
        && h.includes('Pittsburgh Pirates') && !h.includes('r-W')],
    /* A league is not a kind of game. 1933 had two competitions running at
       once, and the calendar used to blend them into the same day cells while
       Type offered "Negro Leagues" beside "World Series" as alternatives. */
    ['games (1933) — the league control appears', () =>
      V.viewGames([], Q({ season: 1933 })),
      h => h.includes('id="f-league"') && h.includes('Major Leagues')
        && h.includes('Negro National League II')],
    ['games (2024) — and stays away when there is one league', () =>
      V.viewGames([], Q({ season: 2024 })),
      h => !h.includes('id="f-league"')],
    /* 170 games, narrow enough to list -- and the Major Leagues are not a
       narrowing, being the season itself. */
    ['games (1933) — a Negro League is a narrowing', () =>
      V.viewGames([], Q({ season: 1933, league: 'NN2' })),
      h => h.includes('id="f-league"') && h.includes('table-wrap')],
    ['game — Larsen perfect game', () => V.viewGame(['NYA195610080']),
      h => h.includes('Don Larsen') && h.includes('linescore') && h.includes('Yankee Stadium')],
    /* The wind blew out to left field that day, and Retrosheet writes that
       "tolf". The page had been printing the code; before that the export was
       not carrying it at all. */
    ['game — the wind reads as English, not as a Retrosheet code',
      () => V.viewGame(['NYA195610080']),
      h => h.includes('out to left field') && !h.includes('tolf')],
    /* The ids were in the response all along -- `people` carried the names and
       `g` the men they belong to -- and the game info printed the names as
       text while the winning pitcher two lines below was a link. Stengel and
       Pinelli both have pages, and a name in a game file is the side of the
       biography disagreement that `roleGap` trusts, so these always land on a
       record rather than on the note saying there isn't one. */
    ['game — the managers and umpires reach their pages',
      () => V.viewGame(['NYA195610080']),
      h => h.includes('<a href="#/player/stenc101">Casey Stengel</a>')
        && h.includes('<a href="#/player/alstw101">Walter Alston</a>')
        && h.includes('HP: <a href="#/player/pineb101">Babe Pinelli</a>')],
    /* Maldonado hit two, in the 7th and the 9th. He is named once with the
       count and both accounts, not twice as though they were separate men --
       and the runners aboard appear at all, which they had never done. */
    ['game — two home runs by one man read as one entry', () =>
      V.viewGame(['LAN198610050']),
      h => h.includes('Maldonado 2 (7th off Hershiser, 3 on, 9th off Galvez, 1 on)')
        && h.includes('Melvin (8th off Galvez, 1 on)')],
    ['player — Ruth, no season', () => V.viewPlayer(['ruthb101'], Q({})),
      h => h.includes('Babe Ruth') && h.includes('Batting') && h.includes('Career')
        // He pitched, so the decisions have to reach the table: 94-46 lifetime.
        && h.includes('>OPS<') && h.includes('>SHO<')
        // 15 World Series home runs are his record too, and they used to be
        // filtered out of every table on the page.
        && h.includes('World Series')],
    /* The log is its own page now, reached from the picker under the bio. */
    ['player — Ruth, 1927 log', () => V.viewPlayer(['ruthb101', 'games'], Q({ season: 1927 })),
      h => h.includes('1927 game log') && h.includes('← Babe Ruth')
        && h.includes('href="#/player/ruthb101"')],
    /* A log row goes to its game through the box pill, and the date and the
       club beside it are plain cells. A linked date read as "show me that
       day", which is what a date does in the games tab, and went to one game
       instead. */
    ['player — a log row leads with the box pill, not a linked date',
      () => V.viewPlayer(['ruthb101', 'games'], Q({ season: 1927 })),
      h => h.includes('class="pill" href="#/game/NYA192704120"')
        && h.includes('<td class="l">April 12, 1927</td>')
        && h.includes('<td class="l">New York Yankees</td>')
        && !h.includes('>April 12, 1927</a>')],
    /* His 743 games used to be one bucket called "Negro Leagues", which was
       a league wearing a game type's clothes. Retrosheet says what each of
       them was: 514 regular-season games -- 686 hits, 136 home runs -- and
       then exhibitions, championship series and the East-West All-Star Game
       as sections of their own. */
    ['player — Josh Gibson, by the kind of game', () => V.viewPlayer(['gibsj101'], Q({})),
      h => h.includes('Josh Gibson') && h.includes('>686<') && h.includes('>136<')
        && h.includes('Exhibition') && h.includes('Championship series')
        && h.includes('All-Star Game') && !h.includes('Negro Leagues')],
    /* A pitcher's line is read for W-L-ERA before anything else, and none of
       the six are in Retrosheet's box score -- 1913 is 36-7, 36 GS, 29 CG,
       11 SHO. */
    ['player — Walter Johnson, decisions', () => V.viewPlayer(['johnw102'], Q({})),
      h => h.includes('Walter Johnson') && h.includes('>417<') && h.includes('>110<')],
    /* Which line leads. He batted 2,349 times across twenty-one seasons, which
       a cap on at-bats read as a hitting career and put above 417 wins. What
       he was there to do is in the share of games: he pitched in 808 of the
       943 he batted in. */
    ['player — Walter Johnson leads with his pitching',
      () => V.viewPlayer(['johnw102'], Q({})),
      h => h.indexOf('<h3>Pitching</h3>') > -1
        && h.indexOf('<h3>Pitching</h3>') < h.indexOf('<h3>Batting</h3>')],
    /* And the other way, on the man who is both: Ruth pitched 163 games and
       batted in 2,503, so the ratio reads him as the hitter he is remembered
       as without anyone having to name him. */
    ['player — Ruth leads with his batting', () => V.viewPlayer(['ruthb101'], Q({})),
      h => h.indexOf('<h3>Batting</h3>') > -1
        && h.indexOf('<h3>Batting</h3>') < h.indexOf('<h3>Pitching</h3>')],
    /* 2,709 people in the database never played a game, and their pages used
       to be a name and a birthplace. Lasorda pitched for three seasons and
       managed for twenty-one, so he gets both records and both game logs. */
    ['player — Lasorda, managing record', () => V.viewPlayer(['lasot101'], Q({})),
      // 1,598-1,437 with two ties, and the bio line for the years he coached.
      h => h.includes('Tom Lasorda') && h.includes('Managing')
        && h.includes('>1598<') && h.includes('>1437<') && h.includes('Coached')
        // He pitched in 1954-56, so the playing tables are there too.
        && h.includes('Pitching')],
    /* 162 regular-season games, four in the LCS and six in the World Series.
       Totalled together that is 103-69; split, the regular season reads the
       98-64 he is credited with. */
    ['player — Lasorda, 1977 managed log', () =>
      V.viewPlayer(['lasot101', 'games'], Q({ season: 1977 })),
      h => h.includes('172 games in 1977') && h.includes('98–64')
        && h.includes('World Series') && !h.includes('103–69')
        && h.includes('← Tom Lasorda')],
    ['player — Klem, umpiring record', () => V.viewPlayer(['klemb901'], Q({})),
      // 5,369 regular-season games, 3,544 of them behind the plate.
      h => h.includes('Bill Klem') && h.includes('Umpiring')
        && h.includes('Umpired') && h.includes('>5369<') && h.includes('>3544<')
        // Never played, so no batting, pitching or fielding table at all.
        && !h.includes('>AVG<') && !h.includes('>ERA<')],
    /* Crews were two men in 1905, so the plate and first base carry the
       season and second and third stay empty. */
    ['player — Klem, 1905 umpired log', () =>
      V.viewPlayer(['klemb901', 'games'], Q({ season: 1905 })),
      h => h.includes('151 games in 1905') && h.includes('>HP<')],
    /* The picker sits under the bio and above the season tables, and the old
       ?season= address still lands on the log rather than on a player page
       with the season quietly dropped. */
    ['player — the log picker leads the tables', () => V.viewPlayer(['ruthb101'], Q({})),
      h => h.indexOf('Game log') < h.indexOf('Batting')
        && h.includes('id="gl-season"')],
    ['team — 1927 Yankees', () => V.viewTeam(['NYA'], Q({ season: 1927 })),
      h => h.includes('Schedule') && h.includes('Roster') && h.includes('110')
        // The schedule reaches a game the same way every other table does.
        && h.includes('class="pill" href="#/game/NYA192704120"')
        && h.includes('<td class="l">April 12, 1927</td>')
        && !h.includes('>April 12, 1927</a>')],
    ['team — season list', () => V.viewTeam(['NYA'], Q({})), h => h.includes('Season')],
    ['teams — 1927', () => V.viewTeams([], Q({ season: 1927 })), h => h.includes('Clubs in 1927')],
    ['park — Yankee Stadium', () => V.viewPark(['NYC16']), h => h.includes('Games')],
    ['search — ruth', () => V.viewSearch([], Q({ q: 'ruth' })), h => h.includes('Babe Ruth')],
    /* The notable list defaults to the first kind, and every row reaches its
       game. Larsen's is the one everybody knows; it has to be in the perfect
       games and it has to be a link. */
    ['notable — defaults to the no-hitters', () => V.viewNotable([], Q({})),
      h => h.includes('Games worth reading') && h.includes('id="n-kind"')
        // Through the pill, and with the date left as data, like everywhere else.
        && h.includes('class="pill" href="#/game/')
        && !/>[A-Z][a-z]+ \d+, \d{4}<\/a>/.test(h)],
    ['notable — the perfect games are Larsen and 22 others',
      () => V.viewNotable([], Q({ kind: 'perfect' })),
      h => h.includes('Don Larsen') && h.includes('#/game/NYA195610080')
        /* Currie's is the one no official list carries, and the one with no
           play-by-play to check it against, so it is marked. */
        && h.includes('Reuben Curry') && h.includes('box score')],
    /* An unknown kind must not render an empty page: it falls back to the
       first, which is what a stale bookmark deserves. */
    ['notable — an unknown kind falls back', () => V.viewNotable([], Q({ kind: 'zzz' })),
      h => h.includes('Games worth reading') && h.includes('#/game/')],
    /* The About page says what the data can and can't say. What it must not
       say is the licence notice: index.html's footer stands under every view,
       so a copy in the body showed it twice on this one page. */
    ['about', () => V.viewAbout(),
      h => h.includes('Retrosheet') && !h.includes('obtained free of charge')],
  ];

  for (const [label, run, assert] of cases) {
    // Clear in place, never replace: app.js captures document.getElementById('app')
    // once at load, so swapping the object leaves the views writing to an orphan.
    ['app', 'gamelog', 'results'].forEach(id => { el(id).innerHTML = ''; });
    try {
      await run();
      drainMicrotasks();
      const html = (elements.app.innerHTML || '') + (elements.gamelog.innerHTML || '')
        + (elements.results.innerHTML || '');
      if (!html) check(label, false, 'rendered nothing');
      else if (!assert(html)) check(label, false, 'markup missing expected content');
      else check(label, true);
    } catch (e) {
      check(label, false, String(e) + (e.stack ? '\n        ' + e.stack.split('\n')[0] : ''));
    }
  }

  /* Favourites, the one thing this app writes. The star is on a player page
     and on a game page, it survives a redraw, and the list reads back what was
     put in it -- with the label, so the page draws without fetching 2.3 MB of
     names to find out who ruthb101 was. */
  localStorage.clear();
  check('favourites — nothing is kept to begin with', V.favRead().length === 0);
  check('favourites — a star on the player page',
    (await render(() => V.viewPlayer(['ruthb101'], Q({})))).includes('data-fav="player"'));
  check('favourites — a star on the game page',
    (await render(() => V.viewGame(['NYA195610080']))).includes('data-fav="game"'));

  V.favToggle('player', 'ruthb101', 'Babe Ruth', '1914–1935');
  V.favToggle('game', 'NYA195610080', 'Brooklyn Dodgers at New York Yankees',
              'October 8, 1956');
  check('favourites — both kinds are kept, newest first',
    V.favRead().length === 2 && V.favRead()[0].kind === 'game');
  check('favourites — the label is kept beside the id',
    V.favRead()[1].label === 'Babe Ruth' && V.favRead()[1].sub === '1914–1935');

  const kept = await render(() => V.viewFavorites());
  check('favourites — the list shows both, each linking where its star was',
    kept.includes('Babe Ruth') && kept.includes('href="#/player/ruthb101"')
      && kept.includes('href="#/game/NYA195610080"'));
  /* Storage is a browser, not an account: nothing about this list reaches
     another machine, and the page has to say so rather than let anyone assume
     their phone will have it. */
  check('favourites — the page says where the list lives',
    kept.includes('this browser'));

  check('favourites — pressing the star again takes it off',
    V.favToggle('player', 'ruthb101', 'Babe Ruth', '') === false
      && V.favRead().length === 1 && !V.favHas('player', 'ruthb101'));
  localStorage.clear();
  check('favourites — an empty list says how to fill it',
    (await render(() => V.viewFavorites())).includes('The star on a player'));

  /* The other half of that: dropping the notice from the view is only right
     while the footer still carries it. Retrosheet asks that it be displayed,
     so once is required and twice is the bug. */
  check('about — the licence notice is in the footer, exactly once',
    (readFile('static/index.html').match(/obtained free of charge/g) || []).length === 1);

  // --- the day view is a redirect now, so it renders nothing to assert on
  location.hash = '#/day/1956-10-08';
  await V.viewDay(['1956-10-08']);
  check('day — redirects into the games tab',
    location.hash === '#/games?season=1956&date=1956-10-08', location.hash);

  /* The log moved out of the player page and onto one of its own. The address
     it used to live at still reaches it, so a bookmark or an old link lands on
     the log rather than on a player page with the season quietly dropped. */
  location.hash = '#/player/ruthb101?season=1927';
  await V.viewPlayer(['ruthb101'], Q({ season: 1927 }));
  check('player — the old ?season= address redirects to the log page',
    location.hash === '#/player/ruthb101/games?season=1927', location.hash);

  /* Retrosheet's event notation, against plays from Larsen's perfect game and
     the ordinary run of things. The expectations are deliberately not written
     here: they are in spec/plays_english.json, because expanding a play is the
     one substantial thing a second front end has to reimplement rather than
     read out of the export, and a JavaScript array literal is not a contract a
     Swift port can be held to. This file runs the spec; the spec is the spec. */
  const spec = JSON.parse(readFile('spec/plays_english.json'));
  for (const c of spec.expanded) {
    const got = V.describePlay(c.event);
    check('play — ' + c.event, got.known && got.text === c.text,
      got.known ? got.text : 'unparsed');
  }
  /* And what it must refuse to translate. A gap has to read as shorthand on
     the page rather than as a confidently wrong sentence. */
  for (const c of spec.shorthand) {
    const got = V.describePlay(c.event);
    check('play — ' + c.event + ' stays shorthand',
      !got.known && got.raw === c.event, got.text || 'claimed to know it');
  }

  /* The last out of Larsen's perfect game was made by a pinch hitter. The row
     holding his place is an NP, and it read "No play" beside Sal Maglie -- the
     pitcher who had batted before him, and the one man on the page who did not
     make that out. It is the whole case for reading the sub records. */
  const larsen = JSON.parse(readFile(FIX + 'game_NYA195610080_plays.json'));
  const pbp = V.playsHTML(larsen.plays, ['Brooklyn', 'New York']);
  check('plays — the NP row names the man coming in, not the man before him',
    pbp.includes('Dale Mitchell') && pbp.includes('Pinch-hits.')
      && !pbp.includes('No play'),
    pbp.includes('No play') ? 'an NP row still reads "No play"' : 'no Mitchell');
  /* And the shorthand it came from stays on the row: NP is what Retrosheet
     wrote there, and the sentence is this build's reading of it. */
  check('plays — the substitution keeps its NP beside it',
    /Dale Mitchell[\s\S]{0,400}>NP</.test(pbp));

  /* A pitching change is made while the other club bats, so the half-inning
     heading above it names the wrong side. Galvez was a Dodger and came in
     during the top of the eighth, under a heading that says San Francisco. */
  const lan = JSON.parse(readFile(FIX + 'game_LAN198610050_plays.json'));
  const seventh = V.playsHTML(lan.plays, ['San Francisco', 'Los Angeles']);
  check('plays — a fielding change names its own club, not the batting one',
    seventh.includes('Comes in to pitch for Los Angeles.'));
  // The pinch hitter's side is the side batting, so his row says no such thing.
  check('plays — a pinch hitter is left to the heading',
    seventh.includes('Pinch-hits.') && !seventh.includes('Pinch-hits for'));

  /* Calendar arithmetic, checked against Retrosheet rather than against
     itself: game.dow is recorded per game in the database, and these are the
     values it holds. This is the guard on the one bug this code is most
     likely to grow -- new Date('1927-07-04') is UTC midnight, so a naive
     implementation puts the 4th of July 1927 on the Sunday. */
  const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  [['1871-05-04', 'Thu'], ['1927-04-12', 'Tue'], ['1927-07-04', 'Mon'],
   ['1956-10-08', 'Mon'], ['2025-11-01', 'Sat']].forEach(([iso, dow]) => {
    const [y, m, d] = iso.split('-').map(Number);
    check(`${iso} is a ${dow}`, DOW[V.weekdayOf(y, m, d)] === dow,
      DOW[V.weekdayOf(y, m, d)]);
  });

  /* The day and the park are season-scoped, and BLO01 is why. Bloomsburg
     Fair Grounds hosted three Negro League games, all of them in 1926, and
     has never held another. Carried out of 1926 -- as it was, silently, with
     no control naming it and no way to switch it off -- it answers every
     other year with "0 games" while Club and Type both read wide open. */
  const held = { season: 1926, park: 'BLO01', date: '1926-09-19' };
  check('a change of season drops the park and the day',
    V.gamesHash({ ...held, season: 1985, was: 1926 }) === '#/games?season=1985',
    V.gamesHash({ ...held, season: 1985, was: 1926 }));
  check('staying in the season keeps them',
    V.gamesHash({ ...held, was: 1926 })
      === '#/games?season=1926&park=BLO01&date=1926-09-19',
    V.gamesHash({ ...held, was: 1926 }));
  // The cross beside the park: the same query, minus the park.
  check('the park can be taken off',
    V.gamesHash({ season: 1926, date: '1926-09-19' })
      === '#/games?season=1926&date=1926-09-19');
  // No `was` means no change of season is in play -- a calendar click, say.
  check('a day can be set without the park being dropped',
    V.gamesHash({ season: 1926, park: 'BLO01', date: '1926-09-20' })
      === '#/games?season=1926&park=BLO01&date=1926-09-20');
  // A club survives a change of season; only the two season-scoped ones go.
  check('a club is not season-scoped',
    V.gamesHash({ season: 1985, team: 'BAL', park: 'BLO01', was: 1926 })
      === '#/games?season=1985&team=BAL');

  // 1926's Negro League clubs played winter ball, so its strip is twelve
  // months. A hardcoded April-to-October would drop both ends of it.
  check('1926 spans twelve months',
    V.monthsBetween('1926-01-01', '1926-12-26').length === 12,
    V.monthsBetween('1926-01-01', '1926-12-26').length);
  check('1927 spans seven months',
    V.monthsBetween('1927-04-12', '1927-10-30').length === 7,
    V.monthsBetween('1927-04-12', '1927-10-30').length);
  // 27 games on 18 July 1943 is the busiest day Retrosheet has.
  check('the ramp tops out at 12 and stays there',
    V.dayBucket(12) === 5 && V.dayBucket(27) === 5 && V.dayBucket(1) === 1);

  print('');
  print(failures ? `${failures} of ${checks} failed` : `all ${checks} checks pass`);
  if (failures) throw new Error('view tests failed');
}

main().catch(e => { print('HARNESS ERROR: ' + e); throw e; });
drainMicrotasks();
