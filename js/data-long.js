// All rules numbers of the long game ("Endless"). Loaded right after data.js, which holds the short game and FT.useMode.
// y = yields: f food, p production, g gold, s science, c culture. Whole numbers only.
//
// How to read it: things say WHAT they do with a small set of effect keys (EFFECTS below), and the rules apply every
// key in one place, wherever it comes from. Nothing outside this file knows a wonder or a policy by name.
(function (root) {
  'use strict';
  const FT = root.FT = root.FT || {};
  const SHORT = FT.DATA;

  // ---------- Pace: what an ordinary thing of each era costs. `size` below is % of that. ----------
  //              Ancient Classical Medieval Renaissance Industrial Modern Atomic Information
  const TECH_COST = [20,    80,       200,     450,       1150,      2200,  3450,  4800];   // about 3 turns of science, later 4
  const PROD_COST = [22,    48,       100,     190,        340,       560,   820,  1100];   // about 4 turns of one good city
  const scaled = (table, era, size) => Math.round(table[era] * size / 100);

  // ---------- Words ----------

  const YNAME = { f: 'food', p: 'production', g: 'gold', s: 'science', c: 'culture' };
  const signed = n => (n > 0 ? '+' : '-') + Math.abs(n);
  const list = (a, or) => a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + (or ? ' or ' : ' and ') + a[a.length - 1];
  const yWords = (y, unit) => list(Object.keys(YNAME).filter(k => y[k]).map(k => signed(y[k]) + (unit || '') + ' ' + YNAME[k]));
  const nameOf = id => {
    const extra = { any: 'every district', city: 'the city centre', unit: 'units', military: 'military units', building: 'buildings', wonder: 'wonders', district: 'districts',
      project: 'projects', land: 'land units', sea: 'ships', air: 'aircraft', embarked: 'embarked units', melee: 'melee units', antimounted: 'anti-cavalry units',
      mounted: 'mounted units', ranged: 'ranged units', siege: 'siege units', recon: 'scouts', naval: 'melee ships', navalranged: 'ranged ships', settler: 'settlers', builder: 'builders' };
    if (extra[id]) return extra[id];
    for (const set of ['DISTRICTS', 'BUILDINGS', 'IMPROVEMENTS', 'FEATURES', 'RESOURCES', 'TERRAIN', 'UNITS', 'PROJECTS', 'WONDERS']) {
      if (Object.prototype.hasOwnProperty.call(LONG[set], id)) return LONG[set][id].name.toLowerCase();
    }
    return id;
  };
  const each = (o, f) => list(Object.keys(o).map(k => f(k, o[k])));
  const MANY = { mountain: 'mountains', farm: 'farms', mine: 'mines', pasture: 'pastures', camp: 'hunting camps', quarry: 'quarries', plantation: 'plantations',
    lumbermill: 'lumber mills', oilwell: 'oil wells' };
  const idsIn = on => [].concat(on.terrain || [], on.feature || [], on.resource || [], on.imp || [], on.district || []);
  const onWords = on => (on.flat ? 'flat ' : '') + list(idsIn(on).map(id => MANY[id] || nameOf(id)));
  // "each mountain", "every 2 hills": for what stands next to a district.
  const nextWords = (on, per) => {
    const any = on.district && on.district[0] === 'any';
    if (per) return `every ${per} ${any ? 'districts or city centres' : list(idsIn(on).map(id => MANY[id] || nameOf(id)), true) + (on.terrain || on.feature && !on.feature.includes('hills') ? ' tiles' : '')}`;
    return on.district && on.district[0] === 'city' ? 'the city centre' : 'each ' + list(idsIn(on).map(nameOf), true);
  };
  const STR_WORDS = { attack: ' when attacking', defend: ' when defending', home: ' inside your borders', abroad: ' outside your borders', city: ' against cities', wild: ' against barbarians' };

  // ---------- Effects ----------
  // The same keys everywhere. WHERE they stand decides whom they help:
  //   - directly on a building, or directly on a wonder: only the city it stands in ('city' in `at`);
  //   - inside `empire: {...}`: everything the player owns ('empire' in `at`).
  // Sources of `empire`: known TECHS, own WONDERS, adopted POLICIES, finished POLICY_TREES, city-state bonuses
  // (CITY_STATE_TYPES[type].bonuses[k] once the player has that many envoys), CITY_STATES[id] for its suzerain, CIVS.
  // Numbers from several sources add up. `once: {...}` is given a single time, when the thing is learned, built or
  // adopted (ONCE below), and never again when a city changes hands.
  //
  // Words used by several keys:
  //   on    = { terrain: [ids], feature: [ids], resource: [ids], imp: [ids], district: [ids], flat: true }: all keys given
  //           must match the tile. flat = no feature. A resource counts only when the player can see it (reveal).
  //           district: ['any'] = any district or city centre, 'city' = a city centre (only used for adjacency).
  //   kinds = an item id, a unit class (cls), a domain ('land', 'sea', 'air'), or 'unit' (all units), 'military' (all but
  //           civilians), 'building', 'wonder', 'district', 'project'. Several that fit add up.
  // say(v, all) makes the text; all = it stands in `empire`.
  const inAll = all => all ? ' in every city' : '';
  const EFFECTS = {
    // --- may stand in both places
    y:           { at: 'city empire', doc: 'yields: flat, per city', say: (v, all) => yWords(v) + inAll(all) },
    pct:         { at: 'city empire', doc: 'yields: % on that yield of the city; all percentages add up; for food only on the surplus', say: (v, all) => yWords(v, '%') + inAll(all) },
    growth:      { at: 'city empire', doc: 'n: % less food needed to grow', say: (v, all) => `${all ? 'Cities grow' : 'Grows'} with ${v}% less food` },
    boost:       { at: 'city empire', doc: '[{ on, y }]: each worked tile that matches gives y more', say: (v, all) => list(v.map(b => `${yWords(b.y)} on ${onWords(b.on)}`)) + (all ? '' : ' worked by this city') },
    buildingY:   { at: 'city empire', doc: '{ buildingId: yields }: each such building gives more', say: v => each(v, (k, y) => `${yWords(y)} from every ${nameOf(k)}`) },
    districtY:   { at: 'city empire', doc: "{ districtId | 'any': yields }: each such district gives more, flat (not adjacency)", say: v => each(v, (k, y) => `${yWords(y)} from ${k === 'any' ? '' : 'every '}${nameOf(k)}`) },
    adjPct:      { at: 'city empire', doc: "{ districtId | 'any': n }: % on the adjacency yields of that district, floor per yield", say: v => each(v, (k, n) => `${signed(n)}% from the neighbours of ${k === 'any' ? '' : 'every '}${nameOf(k)}`) },
    popPct:      { at: 'city empire', doc: 'yields in hundredths per citizen: floor(pop * n / 100) per city', say: (v, all) => list(Object.keys(YNAME).filter(k => v[k]).map(k => `+${v[k] / 100} ${YNAME[k]}`)) + ' per citizen' + inAll(all) },
    perWonder:   { at: 'city empire', doc: 'yields per wonder that stands in the city', say: v => `${yWords(v)} for each wonder, in its city` },
    prodPct:     { at: 'city empire', doc: '{ kind: n }: % more production towards such items', say: v => each(v, (k, n) => `${signed(n)}% production towards ${nameOf(k)}`) },
    unitRank:    { at: 'city empire', doc: 'n: new military units start with that many ranks', say: (v, all) => `New military units start with ${v} rank${v > 1 ? 's' : ''}${all ? '' : ' here'}` },
    heal:        { at: 'city empire', doc: 'n: resting units heal that much more per turn; on a building: inside the borders of its city', say: (v, all) => `Units heal ${v} more per turn${all ? '' : ' inside the borders of this city'}` },
    // --- only on a building (its own city)
    def:         { at: 'city', doc: 'n: city strength', say: v => `+${v} city strength` },
    hp:          { at: 'city', doc: 'n: city health', say: v => `+${v} city health` },
    strike:      { at: 'city', doc: 'true: the city shoots at one enemy within CITY.strikeRange each turn', say: () => 'The city shoots at one enemy near it each turn' },
    aa:          { at: 'city', doc: 'n: strength with which the city hits back at aircraft that attack within AIR.aaRange', say: v => `Hits back at aircraft with strength ${v}` },
    // --- only in `empire`
    capitalY:    { at: 'empire', doc: 'yields: flat, in the capital', say: v => `${yWords(v)} in the capital` },
    capitalPct:  { at: 'empire', doc: 'yields: % in the capital', say: v => `${yWords(v, '%')} in the capital` },
    lowCityPct:  { at: 'empire', doc: 'n: the bonus for few cities is n% larger: floor(bonus * (100 + n) / 100)', say: v => `The bonus for few cities is ${v}% larger` },
    buyPct:      { at: 'empire', doc: 'n: % cheaper buying', say: v => `Buying is ${v}% cheaper` },
    upgradePct:  { at: 'empire', doc: 'n: % cheaper unit upgrades', say: v => `Upgrades are ${v}% cheaper` },
    knownPct:    { at: 'empire', doc: 'n: added to TECH_KNOWN_DISCOUNT', say: v => `Technologies the other player knows cost another ${v}% less` },
    policyPct:   { at: 'empire', doc: 'n: % cheaper policies', say: v => `Policies cost ${v}% less` },
    envoyPct:    { at: 'empire', doc: 'n: free envoys come n% faster (see ENVOY)', say: v => `Free envoys come ${v}% faster` },
    suzerainY:   { at: 'empire', doc: 'yields in the capital for each city-state the player is suzerain of', say: v => `${yWords(v)} for each city-state you are suzerain of` },
    killY:       { at: 'empire', doc: 'yields at once for each enemy unit killed, barbarians too (g, s, c only)', say: v => `${yWords(v)} for each enemy unit killed` },
    pillagePct:  { at: 'empire', doc: 'n: % more gold from pillaging and from barbarian camps', say: v => `${signed(v)}% gold from pillaging and camps` },
    unitStr:     { at: 'empire', doc: 'n: strength of all units, always', say: v => `+${v} strength for all units` },
    str:         { at: 'empire', doc: "{ when: n }: strength if it applies. when = 'attack' (attacks or shoots), 'defend', 'home' (stands inside own borders), 'abroad' (does not), 'city' (against a city), 'wild' (against barbarians), or a unit class or domain", say: v => each(v, (k, n) => k in STR_WORDS ? `+${n} strength${STR_WORDS[k]}` : `+${n} strength for ${nameOf(k)}`) },
    move:        { at: 'empire', doc: "{ kind: n }: moves. kind = a unit class, a domain, or 'embarked'", say: v => each(v, (k, n) => `+${n} move${n > 1 ? 's' : ''} for ${nameOf(k)}`) },
    moveOwn:     { at: 'empire', doc: 'n: moves of land units that start the turn on own land', say: v => `+${v} move on your own land` },
    sight:       { at: 'empire', doc: 'n: all units see n tiles further', say: v => `Units see ${v} tile${v > 1 ? 's' : ''} further` },
    cityDef:     { at: 'empire', doc: 'n: strength of all own cities', say: v => `+${v} strength for your cities` },
    cityHp:      { at: 'empire', doc: 'n: health of all own cities', say: v => `+${v} health for your cities` },
    upkeepFree:  { at: 'empire', doc: 'n: that many more units without upkeep', say: v => `${v} more units without upkeep` },
    upkeepPct:   { at: 'empire', doc: 'n: % less upkeep, rounded up', say: v => `Unit upkeep is ${v}% lower` },
    charges:     { at: 'empire', doc: 'n: new builders have that many more charges', say: v => `Builders can build ${v} more time${v > 1 ? 's' : ''}` },
    borderPop:   { at: 'empire', doc: 'n: borders grow at n population less (never below 2)', say: v => `Borders grow ${v} citizen${v > 1 ? 's' : ''} earlier` },
    newCityPop:  { at: 'empire', doc: 'n: new cities start with that many more citizens', say: v => `New cities start with ${v} more citizen${v > 1 ? 's' : ''}` },
    districtSlots: { at: 'empire', doc: 'n: that many more districts allowed in each city', say: v => `${v} more district${v > 1 ? 's' : ''} in every city` },
    embark:      { at: 'empire', doc: 'true: land units may enter coast', say: () => 'Land units can cross coastal water' },
    ocean:       { at: 'empire', doc: 'true: ships and embarked units may enter ocean', say: () => 'Ships and embarked units can cross the ocean' },
  };
  const ONCE = {
    envoys:    { doc: 'n: free envoys', say: v => `${v} free envoy${v > 1 ? 's' : ''}` },
    policies:  { doc: 'n: free policies (player.freePolicies); era gates and needs still count, the price of later ones does rise', say: v => `${v} free polic${v > 1 ? 'ies' : 'y'}` },
    techs:     { doc: 'n: free technologies: the current research first, else the cheapest that can be researched (ties: order in TECHS)', say: v => `${v} free technolog${v > 1 ? 'ies' : 'y'}` },
    gold:      { doc: 'n: gold now', say: v => `${v} gold at once` },
    culture:   { doc: 'n: culture now', say: v => `${v} culture at once` },
    science:   { doc: 'n: science now (into overflow)', say: v => `${v} science at once` },
    pop:       { doc: 'n: citizens in the city that built it, else in the capital', say: v => `${v} new citizen${v > 1 ? 's' : ''}` },
    units:     { doc: '[unitIds]: appear in the city that built it, else in the capital', say: v => 'A free ' + list(v.map(id => LONG.UNITS[id].name.toLowerCase())) },
    reveal:    { doc: 'true: the whole map becomes explored', say: () => 'Shows the whole map' },
  };

  // Everything the effects on `thing` do, as short sentences. Made from the numbers, so it can't go stale.
  function effectTexts(thing) {
    const out = [];
    for (const k of Object.keys(EFFECTS)) if (k in thing && EFFECTS[k].at !== 'empire') out.push(EFFECTS[k].say(thing[k], false));
    for (const k of Object.keys(EFFECTS)) if (thing.empire && k in thing.empire) out.push(EFFECTS[k].say(thing.empire[k], true));
    for (const k of Object.keys(ONCE)) if (thing.once && k in thing.once) out.push(ONCE[k].say(thing.once[k]));
    return out.map(s => s[0].toUpperCase() + s.slice(1));
  }

  // ---------- Technologies ----------
  // { name, era, cost, needs: [techIds, same or earlier era], row, boost?, empire?, once?, text }
  // boost at the top level of a tech works like empire.boost (as in the short game).
  // row 0-4: where it stands in the tree. Columns come from `needs` inside the era, as in the short game;
  // no two techs share a column and a row. What a tech unlocks is whatever names it in `tech` or `reveal`.
  const LUXURY = ['gems', 'goldore', 'wine', 'silk', 'spices', 'pearls', 'whales'];
  const TECHS = {};
  const tech = (id, name, era, row, size, needs, more) => {
    TECHS[id] = Object.assign({ name, era, cost: scaled(TECH_COST, era, size), needs, row }, more);
  };
  const farm = y => ({ on: { imp: ['farm'] }, y }), mine = y => ({ on: { imp: ['mine'] }, y });

  tech('husbandry',   'Animal Husbandry',   0, 0,  80, []);
  tech('archery',     'Archery',            0, 1,  80, []);
  tech('mining',      'Mining',             0, 2,  80, []);
  tech('pottery',     'Pottery',            0, 3,  85, []);
  tech('farming',     'Farming',            0, 4,  75, []);
  tech('bronze',      'Bronze Working',     0, 2, 120, ['mining']);
  tech('writing',     'Writing',            0, 3, 120, ['pottery']);
  tech('calendar',    'Calendar',           0, 4, 110, ['farming']);
  tech('sailing',     'Sailing',            0, 1, 110, ['archery'], { empire: { embark: true } });

  tech('riding',      'Riding',             1, 0,  95, ['husbandry']);
  tech('iron',        'Iron Working',       1, 1, 100, ['bronze']);
  tech('masonry',     'Masonry',            1, 2,  85, ['mining']);
  tech('currency',    'Currency',           1, 3, 100, ['writing']);
  tech('wheel',       'The Wheel',          1, 4,  85, ['calendar']);
  tech('shipbuilding','Shipbuilding',       1, 0, 105, ['sailing', 'iron']);
  tech('mathematics', 'Mathematics',        1, 2, 110, ['masonry', 'currency']);
  tech('drama',       'Drama and Philosophy', 1, 4, 110, ['currency', 'wheel'],           { once: { envoys: 1 } });

  tech('feudalism',   'Feudalism',          2, 1,  90, ['iron', 'wheel'],            { boost: [farm({ f: 1 })], empire: { charges: 1 } });
  tech('engineering', 'Engineering',        2, 2,  95, ['mathematics']);
  tech('apprentice',  'Apprenticeship',     2, 3,  95, ['currency', 'iron'],         { boost: [mine({ p: 1 })] });
  tech('theology',    'Theology',           2, 4,  95, ['drama'],                    { empire: { buildingY: { monument: { c: 1 } } } });
  tech('chivalry',    'Chivalry',           2, 0, 105, ['riding', 'feudalism']);
  tech('machinery',   'Machinery',          2, 2, 105, ['engineering', 'archery'],   { boost: [{ on: { imp: ['quarry'] }, y: { p: 1 } }] });
  tech('guilds',      'Guilds',             2, 3, 105, ['apprentice'],               { boost: [{ on: { imp: ['plantation', 'camp'] }, y: { g: 1 } }, { on: { resource: ['goldore', 'gems'] }, y: { g: 2 } }] });
  tech('education',   'Education',          2, 4, 110, ['theology', 'mathematics']);

  tech('cartography', 'Cartography',        3, 0,  90, ['shipbuilding', 'guilds'],   { empire: { ocean: true, move: { embarked: 1 } } });
  tech('gunpowder',   'Gunpowder',          3, 1, 100, ['machinery', 'feudalism']);
  tech('printing',    'Printing',           3, 2,  95, ['machinery', 'education'],   { empire: { districtY: { theatre: { c: 2 } } }, once: { envoys: 1 } });
  tech('banking',     'Banking',            3, 3,  95, ['guilds', 'education']);
  tech('astronomy',   'Astronomy',          3, 4, 100, ['education']);
  tech('squarerig',   'Square Rigging',     3, 0, 105, ['cartography', 'gunpowder'], { boost: [{ on: { imp: ['boats'] }, y: { g: 1 } }] });
  tech('tactics',     'Military Tactics',   3, 1, 105, ['gunpowder', 'chivalry']);
  tech('metallurgy',  'Metallurgy',         3, 2, 110, ['gunpowder', 'printing'],    { boost: [mine({ p: 1 })] });

  tech('rifling',     'Rifling',            4, 1, 100, ['metallurgy', 'tactics']);
  tech('industrial',  'Industrialization',  4, 2, 105, ['metallurgy', 'banking'],    { boost: [{ on: { imp: ['lumbermill', 'quarry'] }, y: { p: 1 } }] });
  tech('economics',   'Economics',          4, 3,  95, ['banking'],                  { empire: { buildingY: { market: { g: 2 }, bank: { g: 2 } } }, once: { envoys: 1 } });
  tech('science',     'Scientific Method',  4, 4, 100, ['astronomy', 'banking'],     { empire: { districtY: { campus: { s: 2 } } } });
  tech('militaryscience', 'Military Science', 4, 0, 105, ['rifling']);
  tech('ballistics',  'Ballistics',         4, 1, 105, ['rifling']);
  tech('steam',       'Steam Power',        4, 2, 110, ['industrial', 'squarerig'],    { empire: { moveOwn: 1 } });
  tech('sanitation',  'Sanitation',         4, 4, 100, ['science'],                  { empire: { growth: 10 } });

  tech('flight',      'Flight',             5, 0, 100, ['steam', 'militaryscience']);
  tech('mass',        'Mass Production',    5, 1, 100, ['ballistics', 'steam'],      { empire: { prodPct: { military: 10 } } });
  tech('steel',       'Steel',              5, 2, 100, ['steam'],                    { boost: [mine({ p: 1 })] });
  tech('electricity', 'Electricity',        5, 3, 100, ['steam', 'economics']);
  tech('chemistry',   'Chemistry',          5, 4, 100, ['sanitation'],               { boost: [farm({ f: 1 })] });
  tech('dreadnought', 'Dreadnoughts',       5, 1, 105, ['steel']);
  tech('combustion',  'Combustion',         5, 2, 110, ['steel', 'electricity']);
  tech('radio',       'Radio',              5, 3, 105, ['electricity'],              { empire: { pct: { c: 5 } } });

  tech('combinedarms','Combined Arms',      6, 1, 100, ['combustion', 'dreadnought']);
  tech('advflight',   'Advanced Flight',    6, 0, 100, ['flight', 'radio']);
  tech('plastics',    'Plastics',           6, 2, 100, ['combustion', 'chemistry'],  { boost: [{ on: { imp: ['oilwell'] }, y: { p: 2, g: 2 } }] });
  tech('fission',     'Nuclear Fission',    6, 3, 105, ['chemistry', 'electricity'], { empire: { buildingY: { powerplant: { p: 4 } } } });
  tech('telecom',     'Telecommunications', 6, 4,  95, ['radio'],                    { empire: { buildingY: { broadcast: { c: 3, g: 2 } } }, once: { envoys: 1 } });
  tech('rocketry',    'Rocketry',           6, 2, 110, ['plastics', 'fission']);
  tech('computers',   'Computers',          6, 4, 110, ['telecom'],                  { empire: { pct: { s: 8, c: 8 } } });

  tech('guidance',    'Guidance Systems',   7, 0,  95, ['advflight', 'rocketry']);
  tech('composites',  'Composites',         7, 1,  95, ['combinedarms', 'plastics']);
  tech('satellites',  'Satellites',         7, 2, 100, ['rocketry'],                 { empire: { sight: 1 } });
  tech('fusion',      'Nuclear Fusion',     7, 3, 100, ['fission'],                  { empire: { buildingY: { powerplant: { p: 6 } }, prodPct: { project: 10 } } });
  tech('internet',    'The Internet',       7, 4,  95, ['computers'],                { empire: { pct: { s: 8, g: 8, c: 8 } } });
  tech('stealth',     'Stealth Technology', 7, 0, 105, ['guidance', 'composites']);
  tech('robotics',    'Robotics',           7, 1, 110, ['composites', 'computers'],  { boost: [mine({ p: 1 }), farm({ f: 1 })] });
  tech('nanotech',    'Nanotechnology',     7, 2, 110, ['satellites', 'fusion']);

  // ---------- Units ----------
  // { name, cls, domain, era, cost, str, rstr?, rng?, mv, sight, tech, up?, text? }. A unit with rng shoots (rstr), others
  // strike from next to the target, except civilians and scouts. Era = era of its tech. About +10 strength per era.
  // Further keys: flies: every tile costs 1 move. rough: hills, forest and so on cost 1 move. charges: what a builder can do.
  //   perTech: costs that much more for every tech the owner knows. aa: strength against aircraft, for itself and
  //   everything within AIR.aaRange. att: strength when it attacks. vsCity: strength against cities (on top of COMBAT).
  //   vs: { cls or unit id: n } strength against those, attacking or defending (on top of CLASS_BONUS).
  // Aircraft: str = defence against aa and fighters, rstr = attack, rng = how far it strikes, mv = how far it can rebase.
  const UNITS = {};
  const unit = (id, name, cls, tech, size, nums, more) => {
    const era = tech ? TECHS[tech].era : 0;
    const domain = cls === 'air' ? 'air' : cls === 'naval' || cls === 'navalranged' ? 'sea' : 'land';
    UNITS[id] = Object.assign({ name, cls, domain, era, cost: scaled(PROD_COST, era, size) }, nums, { tech }, more);
  };
  const melee = (str, mv, sight) => ({ str, mv: mv || 2, sight: sight || 2 });
  const shoots = (str, rstr, rng, mv, sight) => ({ str, rstr, rng, mv: mv || 2, sight: sight || 2 });

  unit('settler',   'Settler',        'civilian', null, 145, melee(0), { perTech: 1 });
  unit('builder',   'Builder',        'civilian', null, 110, melee(0), { perTech: 1, charges: 3 });

  unit('scout',     'Scout',          'recon', null, 65, melee(10, 3, 3), { up: 'ranger' });
  unit('ranger',    'Ranger',         'recon', 'rifling', 80, shoots(48, 58, 1, 3, 3), { up: 'specops', rough: true });
  unit('specops',   'Special Forces', 'recon', 'plastics', 85, shoots(68, 76, 2, 4, 4), { rough: true });
  unit('balloon',   'Balloon',        'recon', 'science', 55, melee(35, 5, 4), { flies: true });

  unit('warrior',   'Warrior',        'melee', null, 85, melee(20), { up: 'swordsman' });
  unit('swordsman', 'Swordsman',      'melee', 'iron', 95, melee(36), { up: 'musketman' });
  unit('musketman', 'Musketman',      'melee', 'gunpowder', 100, melee(55), { up: 'rifleman' });
  unit('rifleman',  'Rifleman',       'melee', 'rifling', 100, melee(65), { up: 'infantry' });
  unit('infantry',  'Infantry',       'melee', 'mass', 100, melee(75), { up: 'mechinf' });
  unit('mechinf',   'Mechanized Infantry', 'melee', 'composites', 105, melee(95, 3), { aa: 85 });

  unit('spearman',  'Spearman',       'antimounted', 'bronze', 110, melee(25), { up: 'pikeman' });
  unit('pikeman',   'Pikeman',        'antimounted', 'feudalism', 90, melee(43), { up: 'pikeshot' });
  unit('pikeshot',  'Pike and Shot',  'antimounted', 'tactics', 95, melee(55), { up: 'antitank' });
  unit('antitank',  'Anti-tank Crew', 'antimounted', 'chemistry', 95, melee(75) );

  unit('chariot',   'Chariot',        'mounted', 'wheel', 80, melee(31, 3), { up: 'knight' });
  unit('horseman',  'Horseman',       'mounted', 'riding', 100, melee(36, 4), { up: 'cavalry' });
  unit('knight',    'Knight',         'mounted', 'chivalry', 120, melee(50, 4), { up: 'landship' });
  unit('cavalry',   'Cavalry',        'mounted', 'militaryscience', 115, melee(66, 5), { up: 'helicopter' });
  unit('landship',  'Landship',       'mounted', 'combustion', 120, melee(80, 4), { up: 'tank' });
  unit('tank',      'Tank',           'mounted', 'combinedarms', 120, melee(90, 4), { up: 'modernarmor' });
  unit('helicopter','Helicopter',     'mounted', 'advflight', 115, melee(88, 5, 3), { flies: true });
  unit('modernarmor','Modern Armour', 'mounted', 'composites', 120, melee(101, 5));

  unit('slinger',   'Slinger',        'ranged', null, 80, shoots(8, 16, 1), { up: 'archer' });
  unit('archer',    'Archer',         'ranged', 'archery', 115, shoots(15, 25, 2), { up: 'crossbow' });
  unit('crossbow',  'Crossbowman',    'ranged', 'machinery', 105, shoots(32, 43, 2), { up: 'fieldgun' });
  unit('fieldgun',  'Field Gun',      'ranged', 'ballistics', 105, shoots(54, 65, 2), { up: 'machinegun' });
  unit('machinegun','Machine Gun',    'ranged', 'mass', 110, shoots(68, 76, 2), { aa: 68 });

  unit('catapult',  'Catapult',       'siege', 'mathematics', 115, shoots(25, 35, 2), { up: 'trebuchet' });
  unit('trebuchet', 'Trebuchet',      'siege', 'engineering', 110, shoots(36, 46, 2), { up: 'cannon' });
  unit('cannon',    'Cannon',         'siege', 'metallurgy', 110, shoots(46, 57, 2), { up: 'artillery' });
  unit('artillery', 'Artillery',      'siege', 'steel', 110, shoots(62, 78, 3), { up: 'rocketart' });
  unit('rocketart', 'Rocket Artillery','siege', 'rocketry', 115, shoots(74, 90, 3, 3));

  unit('galley',    'Galley',         'naval', 'sailing', 130, melee(28, 3), { up: 'caravel' });
  unit('caravel',   'Caravel',        'naval', 'cartography', 100, melee(54, 4, 3), { up: 'ironclad' });
  unit('ironclad',  'Ironclad',       'naval', 'steam', 105, melee(66, 5), { up: 'destroyer' });
  unit('destroyer', 'Destroyer',      'naval', 'combinedarms', 105, melee(86, 5, 3), { aa: 80, vs: { submarine: 10 } });
  unit('submarine', 'Submarine',      'naval', 'dreadnought', 100, melee(66, 4), { att: 16 });

  unit('quadrireme','Quadrireme',     'navalranged', 'shipbuilding', 100, shoots(25, 31, 1, 3), { up: 'frigate' });
  unit('frigate',   'Frigate',        'navalranged', 'squarerig', 110, shoots(48, 57, 2, 4), { up: 'battleship' });
  unit('battleship','Battleship',     'navalranged', 'dreadnought', 120, shoots(68, 78, 3, 5), { up: 'missilecruiser' });
  unit('missilecruiser', 'Missile Cruiser', 'navalranged', 'guidance', 115, shoots(86, 98, 3, 5), { aa: 100 });

  unit('biplane',   'Biplane',        'air', 'flight', 95, shoots(76, 70, 4, 6, 4), { up: 'fighter', aa: 76, vsCity: -12 });
  unit('fighter',   'Fighter',        'air', 'advflight', 105, shoots(92, 84, 5, 9, 4), { up: 'jetfighter', aa: 92, vsCity: -12 });
  unit('jetfighter','Jet Fighter',    'air', 'guidance', 110, shoots(108, 98, 7, 12, 5), { aa: 108, vsCity: -12 });
  unit('bomber',    'Bomber',         'air', 'advflight', 125, shoots(74, 90, 8, 12, 3), { up: 'jetbomber', vsCity: 6 });
  unit('jetbomber', 'Stealth Bomber', 'air', 'stealth', 130, shoots(92, 106, 12, 15, 3), { vsCity: 6 });

  unit('deathrobot','Giant Death Robot', 'titan', 'robotics', 190, melee(125, 4, 3), { aa: 100, rough: true });

  // ---------- Improvements ----------
  // { name, tech, on: [alternatives, see `on` above], y }. The list order is the order of preference where no resource decides:
  // an improvement whose `on` names the (visible) resource of the tile comes first. No district, city or camp on the tile.
  const IMPROVEMENTS = {
    farm:       { name: 'Farm',          tech: 'farming',    y: { f: 1 }, on: [{ resource: ['wheat'] }, { terrain: ['grass', 'plains'], flat: true }, { feature: ['marsh'] }] },
    mine:       { name: 'Mine',          tech: 'mining',     y: { p: 1 }, on: [{ resource: ['iron', 'goldore', 'gems', 'coal', 'uranium'] }, { feature: ['hills'] }] },
    pasture:    { name: 'Pasture',       tech: 'husbandry',  y: { f: 1, p: 1 }, on: [{ resource: ['cattle', 'horses'] }] },
    camp:       { name: 'Hunting Camp',  tech: 'archery',    y: { f: 1, g: 1 }, on: [{ resource: ['deer'] }] },
    quarry:     { name: 'Quarry',        tech: 'masonry',    y: { p: 2 }, on: [{ resource: ['stone'] }] },
    plantation: { name: 'Plantation',    tech: 'calendar',   y: { f: 1, g: 2 }, on: [{ resource: ['wine', 'silk', 'spices'] }] },
    lumbermill: { name: 'Lumber Mill',   tech: 'machinery',  y: { p: 1 }, on: [{ feature: ['forest', 'jungle'] }] },
    boats:      { name: 'Fishing Boats', tech: 'sailing',    y: { f: 1, g: 1 }, on: [{ resource: ['fish', 'whales', 'pearls'] }] },
    oilwell:    { name: 'Oil Well',      tech: 'combustion', y: { p: 3, g: 1 }, on: [{ resource: ['oil'] }] },
  };

  // ---------- Districts ----------
  // { name, tech, cost, perTech (as for units), y: flat, adj: [{ on, y, per? }], place, perWonder?, growth?, strike?, air?, text }
  // adj: count the neighbouring tiles that match `on`, divide by `per` (default 1, rounded down), times y.
  // place: { terrain: [ids] (default: any land one can walk on), flat: true, notByCity: true (not next to a city centre),
  //          byLand: true (next to land) }. An improvement on the tile is replaced, features in DISTRICT.clears are removed.
  //          Never on a city, a camp, another district, a resource the player can see, or a feature in DISTRICT.notOn.
  // damage: { turns, lose }: an enemy can pillage it. Then nothing that needs it is worked on for so many turns, and projects
  //          that need it lose lose % of their cost. Other districts can't be pillaged.
  // perWonder, growth, strike mean the same as on a building. strike: the district shoots like a city with walls.
  // air: the tile is a base for aircraft (AIR.slots).
  const district = (name, tech, size, y, more) => Object.assign({ name, tech, cost: Math.round(34 * size / 100), perTech: 4, y }, more);
  const DISTRICTS = {
    campus:     district('Campus', 'writing', 100, { s: 2 }, { adj: [
      { on: { terrain: ['mountain'] }, y: { s: 1 } }, { on: { feature: ['geyser', 'reef', 'volcano'] }, y: { s: 2 } },
      { on: { feature: ['jungle'] }, per: 2, y: { s: 1 } }, { on: { district: ['any'] }, per: 2, y: { s: 1 } }] }),
    commerce:   district('Market Square', 'currency', 100, { g: 3 }, { adj: [
      { on: { district: ['docks'] }, y: { g: 2 } }, { on: { terrain: ['water', 'ocean'] }, per: 2, y: { g: 1 } }, { on: { resource: LUXURY }, y: { g: 1 } },
      { on: { district: ['any'] }, per: 2, y: { g: 1 } }] }),
    industry:   district('Industrial Zone', 'apprentice', 105, { p: 2 }, { adj: [
      { on: { imp: ['mine', 'quarry'] }, y: { p: 1 } }, { on: { imp: ['lumbermill'] }, per: 2, y: { p: 1 } }, { on: { feature: ['hills'] }, per: 2, y: { p: 1 } },
      { on: { district: ['any'] }, per: 2, y: { p: 1 } }] }),
    theatre:    district('Theatre Square', 'drama', 100, { c: 2 }, { perWonder: { c: 1 }, adj: [
      { on: { feature: ['volcano', 'geyser', 'monolith'] }, y: { c: 2 } }, { on: { feature: ['oasis'] }, y: { c: 1 } },
      { on: { district: ['any'] }, per: 2, y: { c: 1 } }] }),
    encampment: district('Encampment', 'bronze', 95, { p: 1 }, { adj: [], strike: true, place: { notByCity: true } }),
    docks:      district('Harbour', 'shipbuilding', 95, { f: 1, g: 2 }, { place: { terrain: ['water'], byLand: true }, adj: [
      { on: { resource: ['fish', 'whales', 'pearls'] }, y: { f: 1, g: 1 } }, { on: { district: ['city'] }, y: { g: 2 } }, { on: { district: ['any'] }, per: 2, y: { g: 1 } }] }),
    airfield:   district('Airfield', 'flight', 110, { p: 2 }, { adj: [], air: true, place: { flat: true } }),
    suburb:     district('Suburb', 'sanitation', 110, { f: 4, g: 2 }, { growth: 10, adj: [
      { on: { feature: ['forest', 'oasis'] }, y: { c: 1 } }, { on: { terrain: ['water'] }, per: 2, y: { c: 1 } }] }),
    spaceport:  district('Spaceport', 'rocketry', 260, { s: 5 }, { adj: [], place: { flat: true }, damage: { turns: 5, lose: 25 } }),
  };

  // ---------- Buildings ----------
  // { name, tech, cost, district?: needs that district in the city, needs?: needs that building, needsWater?: water inside
  //   its borders, effects..., text }
  const BUILDINGS = {};
  const building = (id, name, tech, era, size, effects, more) => {
    BUILDINGS[id] = Object.assign({ name, era, cost: scaled(PROD_COST, era, size), tech }, more, effects);
  };
  building('monument',    'Monument',     null,          0, 100, { y: { c: 2 } });
  building('granary',     'Granary',      'pottery',     0, 130, { y: { f: 2 }, growth: 10 });
  building('watermill',   'Watermill',    'wheel',       1,  85, { y: { f: 1, p: 2 } }, { needsWater: true });
  building('walls',       'Walls',        'masonry',     1,  90, { def: 6, hp: 80, strike: true });
  building('castle',      'Castle',       'chivalry',    2,  95, { def: 5, hp: 90, y: { c: 1 } }, { needs: 'walls' });
  building('bastion',     'Bastion',      'tactics',     3, 100, { def: 6, hp: 100, aa: 70 }, { needs: 'castle' });
  building('aqueduct',    'Aqueduct',     'engineering', 2,  95, { y: { f: 3 }, growth: 15 });
  building('sewer',       'Sewer',        'sanitation',  4,  95, { y: { f: 3 }, growth: 15 }, { needs: 'aqueduct' });
  building('hospital',    'Hospital',     'chemistry',   5,  95, { y: { f: 4 }, growth: 15, heal: 10 }, { needs: 'sewer' });

  building('library',     'Library',      'writing',     0, 150, { y: { s: 3 }, pct: { s: 8 } }, { district: 'campus' });
  building('university',  'University',   'education',   2, 120, { y: { s: 5 }, pct: { s: 12 } }, { district: 'campus', needs: 'library' });
  building('observatory', 'Observatory',  'astronomy',   3, 105, { y: { s: 4 }, adjPct: { campus: 50 } }, { district: 'campus', needs: 'library' });
  building('laboratory',  'Laboratory',   'chemistry',   5, 120, { y: { s: 9 }, pct: { s: 18 } }, { district: 'campus', needs: 'university' });

  building('market',      'Market',       'currency',    1, 100, { y: { g: 4 }, pct: { g: 6 } }, { district: 'commerce' });
  building('bank',        'Bank',         'banking',     3, 105, { y: { g: 5 }, pct: { g: 8 } }, { district: 'commerce', needs: 'market' });
  building('stockexchange', 'Stock Exchange', 'economics', 4, 110, { y: { g: 7 }, pct: { g: 12 } }, { district: 'commerce', needs: 'bank' });

  building('workshop',    'Workshop',     'apprentice',  2, 100, { y: { p: 3 }, pct: { p: 8 } }, { district: 'industry' });
  building('factory',     'Factory',      'industrial',   4, 110, { y: { p: 6 }, pct: { p: 10 } }, { district: 'industry', needs: 'workshop' });
  building('powerplant',  'Power Plant',  'electricity', 5, 110, { y: { p: 8 }, pct: { p: 12 } }, { district: 'industry', needs: 'factory' });

  building('amphitheatre','Amphitheatre', 'drama',       1, 110, { y: { c: 3 } }, { district: 'theatre' });
  building('museum',      'Museum',       'printing',    3, 110, { y: { c: 5 }, pct: { c: 10 } }, { district: 'theatre', needs: 'amphitheatre' });
  building('broadcast',   'Broadcast Centre', 'radio',   5, 110, { y: { c: 9 }, pct: { c: 15 } }, { district: 'theatre', needs: 'museum' });

  building('barracks',    'Barracks',     'bronze',      0, 140, { unitRank: 1, y: { p: 1 } }, { district: 'encampment' });
  building('armory',      'Armoury',      'machinery',   2, 110, { y: { p: 2 }, prodPct: { military: 15 } }, { district: 'encampment', needs: 'barracks' });
  building('academy',     'Military Academy', 'militaryscience', 4, 105, { unitRank: 1, y: { p: 4 }, prodPct: { military: 15 } }, { district: 'encampment', needs: 'armory' });

  building('lighthouse',  'Lighthouse',   'shipbuilding', 1, 90, { y: { g: 1 }, boost: [{ on: { terrain: ['water', 'ocean'] }, y: { f: 1 } }] }, { district: 'docks' });
  building('shipyard',    'Shipyard',     'squarerig',   3,  95, { y: { p: 4 }, prodPct: { sea: 25 } }, { district: 'docks', needs: 'lighthouse' });
  building('seaport',     'Seaport',      'dreadnought', 5, 100, { y: { g: 4 }, boost: [{ on: { terrain: ['water', 'ocean'] }, y: { g: 1, p: 1 } }] }, { district: 'docks', needs: 'shipyard' });

  building('hangar',      'Hangar',       'flight',      5,  90, { y: { p: 4 }, prodPct: { air: 20 } }, { district: 'airfield' });
  building('airport',     'Airport',      'advflight',   6, 100, { y: { g: 10, c: 3 }, pct: { g: 8 }, prodPct: { air: 20 } }, { district: 'airfield', needs: 'hangar' });
  building('mall',        'Shopping Mall','plastics',    6,  90, { y: { g: 8, c: 4 }, pct: { g: 8 } }, { district: 'suburb' });

  // ---------- Wonders ----------
  // One of each in the world, never for gold. Same fields as buildings (district, effects for its own city), plus
  // near: [on, ...]: at least one tile within DISTRICT.wonderNear of the city matches one of them (nearText says so).
  const WONDERS = {};
  const wonder = (id, name, tech, size, effects, more) => {
    const era = TECHS[tech].era;
    WONDERS[id] = Object.assign({ name, era, cost: scaled(PROD_COST, era, size), tech }, more, effects);
  };
  const COAST = { near: [{ terrain: ['water'] }], nearText: 'Needs water near the city' };
  wonder('stonehenge', 'Stonehenge',        'calendar', 290, { y: { c: 2 }, once: { policies: 1 } });
  wonder('gardens',    'Hanging Gardens',   'pottery', 300, { y: { f: 3 }, empire: { growth: 15 } });
  wonder('oracle',     'Oracle',            'writing', 320, { y: { c: 1, s: 2 }, empire: { policyPct: 8 } });
  wonder('pyramids',   'Pyramids',          'masonry', 280, { y: { p: 2, c: 1 }, empire: { charges: 1 }, once: { units: ['builder'] } });
  wonder('petra',      'Petra',             'currency', 290, { boost: [{ on: { terrain: ['desert'] }, y: { f: 2, p: 1, g: 2 } }], y: { c: 2 } }, { near: [{ terrain: ['desert'] }], nearText: 'Needs desert near the city' });
  wonder('terracotta', 'Terracotta Army',   'iron', 300, { y: { c: 1 }, empire: { unitStr: 2 } });
  wonder('colosseum',  'Colosseum',         'mathematics', 320, { y: { c: 2 }, empire: { y: { c: 1 }, popPct: { c: 10 } } });
  wonder('greatlib',   'Great Library',     'drama', 310, { y: { s: 4, c: 1 }, empire: { knownPct: 15 }, once: { techs: 1 } }, { district: 'campus' });
  wonder('pharos',     'Great Lighthouse',  'shipbuilding', 280, { y: { g: 3 }, empire: { move: { sea: 1, embarked: 1 }, str: { sea: 3 } } }, COAST);
  wonder('colossus',   'Colossus',          'shipbuilding', 300, { y: { g: 5 }, boost: [{ on: { terrain: ['water'] }, y: { g: 1 } }], once: { envoys: 1 } }, COAST);
  wonder('greatwall',  'Great Wall',        'engineering', 290, { y: { c: 2 }, empire: { cityDef: 6, str: { home: 3 } } });
  wonder('alhambra',   'Alhambra',          'chivalry', 300, { y: { c: 2 }, empire: { unitRank: 1 }, once: { policies: 1 } }, { near: [{ feature: ['hills'] }], nearText: 'Needs hills near the city' });
  wonder('cathedral',  'Grand Cathedral',   'theology', 320, { y: { c: 4 }, empire: { buildingY: { monument: { g: 2, c: 1 } } } });
  wonder('venetian',   'Venetian Arsenal',  'cartography', 290, { y: { p: 4, g: 4 }, empire: { prodPct: { sea: 30 }, upgradePct: 20 } }, COAST);
  wonder('forbidden',  'Forbidden City',    'printing', 340, { y: { c: 4 }, empire: { districtSlots: 1 } });
  wonder('taj',        'Taj Mahal',         'banking', 330, { y: { c: 4, g: 4 }, empire: { envoyPct: 20 }, once: { policies: 1, envoys: 2 } });
  wonder('bigben',     'Clock Tower',       'economics', 320, { y: { g: 8 }, empire: { pct: { g: 8 }, buyPct: 10 } }, { district: 'commerce' });
  wonder('ruhr',       'Ruhr Valley',       'industrial', 330, { y: { p: 6 }, pct: { p: 15 }, boost: [{ on: { imp: ['mine', 'quarry'] }, y: { p: 1 } }] }, { district: 'industry' });
  wonder('eiffel',     'Eiffel Tower',      'steel', 320, { y: { c: 8 }, empire: { pct: { c: 12 } } });
  wonder('liberty',    'Statue of Liberty', 'electricity', 320, { y: { c: 4 }, empire: { popPct: { c: 15, p: 10 } }, once: { pop: 2 } }, COAST);
  wonder('broadway',   'Broadway',          'radio', 310, { y: { c: 8 }, empire: { buildingY: { amphitheatre: { c: 2, g: 2 }, museum: { c: 2 } } } }, { district: 'theatre' });
  wonder('goldengate', 'Golden Gate Bridge','combustion', 310, { y: { g: 8, c: 4 }, empire: { move: { land: 1 } } }, COAST);
  wonder('cristo',     'Cristo Redentor',   'telecom', 290, { y: { c: 8 }, empire: { districtY: { any: { c: 1 } } } });
  wonder('opera',      'Opera House',       'computers', 310, { y: { c: 12 }, pct: { c: 20 }, perWonder: { c: 3 } }, COAST);
  wonder('pentagon',   'Pentagon',          'combinedarms', 310, { y: { p: 8 }, empire: { str: { attack: 3 }, upkeepPct: 50, prodPct: { military: 15 } } }, { district: 'encampment' });
  wonder('hubble',     'Hubble Telescope',  'satellites', 300, { y: { s: 15 }, empire: { pct: { s: 10 }, prodPct: { project: 15 } }, once: { reveal: true } });

  // ---------- Projects ----------
  // Items each player can build once: { name, cost, tech?, district?, needsProject?, wins?: winType, once?, empire?, text }. Not for gold.
  // The other player hears about every step.
  // With `endless` it is never finished and has no cost: as long as a city works on it, every `per` production become these yields.
  const PROJECTS = {
    satellite:   { name: 'Launch a satellite', tech: 'rocketry',   district: 'spaceport', cost: 1700,  once: { reveal: true }, empire: { sight: 1 } },
    moonlanding: { name: 'Land on the Moon',   tech: 'satellites', district: 'spaceport', cost: 2500, needsProject: 'satellite', once: { culture: 400 } },
    marscolony:  { name: 'Colony on Mars',     tech: 'nanotech',   district: 'spaceport', cost: 3700, needsProject: 'moonlanding', wins: 'space' },
    wealth:      { name: 'Wealth',             tech: 'currency',   endless: { g: 1 }, per: 4 },
    research:    { name: 'Research',           tech: 'education',  endless: { s: 1 }, per: 4 },
  };

  // ---------- Policies ----------
  // POLICY_TREES: { name, era: earliest era of the player, items: [ids in order], text and empire / once: bonus for a finished tree }
  // POLICIES: { name, tree, needs: [policyIds], empire?, once?, text }
  const POLICY_TREES = {}, POLICIES = {};
  // items: [name, needs (numbers inside the tree), effects]
  const tree = (id, name, era, finish, items) => {
    POLICY_TREES[id] = Object.assign({ name, era, items: items.map((_, k) => id + (k + 1)) }, finish);
    items.forEach(([name, needs, effects], k) => { POLICIES[id + (k + 1)] = Object.assign({ name, tree: id, needs: needs.map(n => id + n) }, effects); });
  };
  const boostLuxury = y => [{ on: { resource: LUXURY }, y }];
  tree('tradition', 'Tradition', 0, { empire: { growth: 15, lowCityPct: 20 } }, [
    ['Royal Court',      [],  { empire: { capitalY: { c: 3 } } }],
    ['City Guard',       [1], { empire: { cityDef: 5, upkeepFree: 3 } }],
    ['Landed Nobles',    [1], { empire: { capitalY: { f: 3 }, growth: 10 } }],
    ['Master Builders',  [2], { empire: { prodPct: { wonder: 15 } } }],
    ['Crown Lands',      [3], { empire: { capitalPct: { p: 10, g: 10 } } }],
  ]);
  tree('expansion', 'Expansion', 0, { empire: { y: { f: 1, p: 1, g: 1 } } }, [
    ['Pioneers',         [],  { empire: { y: { c: 1 } } }],
    ['New Horizons',     [1], { empire: { prodPct: { settler: 50 } }, once: { units: ['settler'] } }],
    ['Free Labour',      [1], { empire: { charges: 1 }, once: { units: ['builder'] } }],
    ['Frontier Towns',   [2], { empire: { newCityPop: 1, borderPop: 1 } }],
    ['Public Works',     [3], { empire: { prodPct: { district: 20 } } }],
  ]);
  tree('honour', 'Honour', 0, { empire: { killY: { g: 20 }, heal: 5 } }, [
    ['Warrior Code',     [],  { empire: { str: { wild: 5 }, killY: { c: 6 } } }],
    ['Shield Wall',      [1], { empire: { str: { defend: 2 } } }],
    ['Standing Army',    [1], { empire: { prodPct: { military: 15 }, upgradePct: 25 } }],
    ['Veterans',         [3], { empire: { unitRank: 1 } }],
    ['Conquest',         [2, 4], { empire: { str: { abroad: 3 }, pillagePct: 50 } }],
  ]);
  tree('statecraft', 'Statecraft', 1, { empire: { pct: { c: 10 } }, once: { envoys: 3 } }, [
    ['Diplomats',        [],  { empire: { envoyPct: 30 }, once: { envoys: 1 } }],
    ['Festivals',        [1], { empire: { buildingY: { monument: { c: 1 }, amphitheatre: { c: 2 } } } }],
    ['Alliances',        [1], { empire: { suzerainY: { g: 3, c: 2 } } }],
    ['Patrons of Art',   [2], { empire: { perWonder: { c: 2 } } }],
    ['Statesmen',        [3], { empire: { policyPct: 10 } }],
  ]);
  tree('trade', 'Trade', 2, { empire: { pct: { g: 8, p: 4 } } }, [
    ['Merchant Guilds',  [],  { empire: { districtY: { commerce: { g: 3 } } } }],
    ['Sea Lanes',        [1], { empire: { districtY: { docks: { g: 2, p: 2 } }, move: { sea: 1 } } }],
    ['Open Markets',     [1], { empire: { buyPct: 10 } }],
    ['Luxury Goods',     [2], { empire: { boost: boostLuxury({ g: 2, c: 1 }) } }],
    ['Trading Houses',   [3], { empire: { buildingY: { market: { g: 1 }, bank: { g: 2 }, stockexchange: { g: 3 } } } }],
  ]);
  tree('learning', 'Learning', 3, { empire: { pct: { s: 8 } }, once: { techs: 1 } }, [
    ['Scholars',         [],  { empire: { districtY: { campus: { s: 3 } } } }],
    ['Free Inquiry',     [1], { empire: { buildingY: { library: { s: 2 }, university: { s: 3 } } } }],
    ['Learned Societies',[1], { empire: { knownPct: 15 } }],
    ['Public Schools',   [2], { empire: { popPct: { s: 15 } } }],
    ['State Research',   [4], { empire: { buildingY: { observatory: { s: 3 }, laboratory: { s: 5 } } } }],
  ]);

  // ---------- City-states ----------
  // CITY_STATE_TYPES: { name, bonuses: [{ at: envoys needed, empire, text }] } (all reached ones add up)
  // CITY_STATES: { name, type, empire, text }: `empire` only for the suzerain. Names are unique: a neutral city is found here
  // by its name. Two per type, so a mirrored pair on the map can be the two of one type: fair, and not the same.
  const bonus = (...sets) => [1, 3, 6].map((at, k) => ({ at, empire: sets[k] }));
  const CITY_STATE_TYPES = {
    scientific:   { name: 'Scientific',   bonuses: bonus({ capitalY: { s: 2 } }, { districtY: { campus: { s: 2 } } }, { buildingY: { library: { s: 2 }, university: { s: 2 } } }) },
    industrial:   { name: 'Industrial',   bonuses: bonus({ capitalY: { p: 2 } }, { districtY: { industry: { p: 2 } } }, { buildingY: { workshop: { p: 2 }, factory: { p: 2 } } }) },
    trade:        { name: 'Trade',        bonuses: bonus({ capitalY: { g: 4 } }, { districtY: { commerce: { g: 4 } } }, { buildingY: { market: { g: 3 }, bank: { g: 4 } } }) },
    cultural:     { name: 'Cultural',     bonuses: bonus({ capitalY: { c: 2 } }, { districtY: { theatre: { c: 2 } } }, { buildingY: { amphitheatre: { c: 2 }, museum: { c: 2 } } }) },
    militaristic: { name: 'Militaristic', bonuses: bonus({ prodPct: { military: 8 } }, { districtY: { encampment: { p: 3 } }, upkeepFree: 2 }, { unitStr: 2 }) },
    maritime:     { name: 'Maritime',     bonuses: bonus({ capitalY: { f: 2 } }, { y: { f: 1 } }, { y: { f: 1, g: 1 }, districtY: { docks: { f: 2 } } }) },
  };
  const CITY_STATES = {
    heidelberg: { name: 'Heidelberg', type: 'scientific',   empire: { buildingY: { university: { s: 3 } } } },
    samarkand:  { name: 'Samarkand',  type: 'scientific',   empire: { adjPct: { campus: 50 } } },
    toledo:     { name: 'Toledo',     type: 'industrial',   empire: { prodPct: { military: 10, building: 5 } } },
    dresden:    { name: 'Dresden',    type: 'industrial',   empire: { adjPct: { industry: 50 } } },
    malacca:    { name: 'Malacca',    type: 'trade',        empire: { boost: boostLuxury({ g: 2 }) } },
    lubeck:     { name: 'Lubeck',     type: 'trade',        empire: { buyPct: 8 } },
    florence:   { name: 'Florence',   type: 'cultural',     empire: { perWonder: { c: 2 } } },
    kyoto:      { name: 'Kyoto',      type: 'cultural',     empire: { policyPct: 8 } },
    sparta:     { name: 'Sparta',     type: 'militaristic', empire: { unitRank: 1 } },
    valletta:   { name: 'Valletta',   type: 'militaristic', empire: { cityDef: 6, heal: 5 } },
    tyre:       { name: 'Tyre',       type: 'maritime',     empire: { boost: [{ on: { imp: ['boats'] }, y: { f: 1, g: 2 } }] } },
    bergen:     { name: 'Bergen',     type: 'maritime',     empire: { growth: 10, move: { embarked: 1 } } },
  };

  // ---------- The whole set ----------

  const LONG = {
    VERSION: SHORT.VERSION,
    YIELDS: ['f', 'p', 'g', 's', 'c'],
    W: 34, H: 22,                 // H must be even: tile i mirrors to tile W*H-1-i
    MAX_TURNS: 0,                 // no limit
    TURN_SECONDS: { first: 60, from: 20, to: 90, until: 100 }, // turn 1, turn 2, from turn `until` on; even growth between

    // Fewer cities = bonus % on every yield. Flatter and longer than in the short game.
    LOW_CITY_BONUS: [0, 60, 44, 32, 22, 14, 8, 3, 0],
    HANDICAP_STEP: 4,
    TECH_KNOWN_DISCOUNT: 25,

    START: { gold: 30, units: ['settler', 'warrior', 'scout'] },

    CITY: {
      minDistance: 4,
      centerMin: { f: 2, p: 2, g: 1, s: 1, c: 0 },
      capital: { f: 0, p: 2, g: 3, s: 2, c: 2 },
      perPop: { f: 0, p: 0, g: 0, s: 0, c: 0 },
      popPct: { s: 60, c: 20 },   // the same as the effect popPct
      unemployed: { f: 0, p: 1, g: 1, s: 0, c: 0 },
      eatPerPop: 2,
      growBase: 9, growPerPop: 5, growQuad: 45, // food needed = growBase + growPerPop*n + floor(growQuad*n*n/100), n = pop-1
      borders: [1, 4, 9],         // population for radius 1, 2, 3
      borderPop: 4,               // = borders[1]
      workRadius: 3,
      hp: 200, heal: 15,
      strBase: 18, strPerPop: 1, strPopMax: 9, strPerEra: 5, strGarrison: 5,
      strikeRange: 2,
      captureSetsHp: 40,
      captureLoses: ['walls', 'castle', 'bastion', 'barracks', 'armory', 'academy'], // gone when a city changes hands
      sight: 3,
    },
    SETTLER: { extraCostPerCity: 14, minPop: 2 },

    BUY: { num: 5, den: 2 },
    UPGRADE: { base: 15, num: 5, den: 4 },
    UPKEEP: { freeBase: 4, freePerCity: 1, gold: 1 },

    COMBAT: {
      baseDamage: 30, stepNum: 104, stepDen: 100, maxDiff: 50, minDamage: 3, maxDamage: 100,
      fortify: [0, 4, 6],
      flank: 2, flankMax: 3,
      woundPer10: 1,
      rank: 3, maxRank: 4,
      heal: { neutral: 10, own: 15, city: 25 },
      // Shooting only: <cls>VsUnit and <cls>VsCity, 0 where missing.
      siegeVsUnit: -12, siegeVsCity: 12, rangedVsCity: -10, navalrangedVsCity: 2, reconVsCity: -15,
      civilianBounty: 25,
    },
    EMBARK: {                     // land units at sea
      str: [10, 15, 22, 32, 42, 52, 62, 72], // by era of the owner
      mv: [2, 2, 3, 3, 4, 4, 5, 5],          // moves at sea, by era
      landing: -8,                // strength of a melee unit attacking from the water
      sight: 2,
    },
    AIR: { slots: 3, aaRange: 1 },  // aircraft per city or airfield; how far aa reaches
    PILLAGE: { gold: 20, goldPerEra: 8, heal: 25 },

    DISTRICT: {
      base: 1, popPer: 3,         // allowed in a city = base + floor(pop / popPer)
      notOn: ['oasis', 'reef', 'volcano', 'geyser', 'monolith'],
      clears: ['forest', 'jungle', 'marsh'],
      wonderNear: 2,              // radius for `near` of wonders
      sight: 2,
    },

    // Price of the next policy with n owned and k cities: base + lin*n + floor(quad*n*n/100), then + perCity % for each city after the first.
    // Once all policies are adopted, culture per turn is added to science.
    POLICY: { base: 20, lin: 10, quad: 220, perCity: 5 },
    // envoyProgress grows by 100 + envoyPct a turn, from the turn `from`; at every*100 it is one free envoy. suzerain = envoys needed.
    ENVOY: { from: 10, every: 9, levels: [1, 3, 6], suzerain: 3 },
    VICTORY: { holdTurns: 8 },

    // Neutral cities. strength = str + floor(strPer100 * turn / 100), like a city with walls.
    CITY_STATE: {
      pairs: 3, minStart: 6, minApart: 5,
      str: 22, strPer100: 42, hp: 260, heal: 15, strikeRange: 2, strike: -4,   // strike: strength of its shots against its defence
      pop: 3, growEvery: 18, popMax: 12, anger: 5,                            // anger: turns it shoots at whoever attacked it
      buildings: ['monument', 'walls'],
    },
    BARBARIANS: {
      pairs: 3, minStart: 7, minApart: 5,
      first: 6, every: 11,        // a camp sends its first unit on turn `first`, then one every so many turns
      perCamp: 2,                 // at most so many alive from one camp, its guard included
      cap: [[1, 4], [30, 6], [70, 8], [120, 10]],   // [from turn, at most so many on the map]
      raid: 9,                    // goes for things of a player within that many tiles of its camp
      str: -4,                    // weaker than the same unit of a player
      cityDamage: 50,             // % of normal damage to cities; they never fall
      gold: 40, goldPerEra: 15, culture: 12,   // for clearing a camp
      newEvery: 14, newUntil: 80, // a new pair of camps now and then, where nobody sees it
      units: [                    // [from turn, what a camp can send]
        [1, ['warrior', 'slinger']], [18, ['warrior', 'archer', 'spearman']], [38, ['swordsman', 'archer', 'horseman']],
        [62, ['pikeman', 'crossbow', 'horseman']], [88, ['musketman', 'crossbow', 'knight']], [115, ['rifleman', 'fieldgun', 'cavalry']], [145, ['infantry', 'machinegun']],
      ],
    },

    SCORE: { pop: 1, city: 6, tech: 4, wonder: 15, kill: 1, building: 2, district: 3, policy: 4, project: 30 },

    // impassable = no land unit walks there (embarked ones may). sea = water: ships and embarked units. deep = needs the effect `ocean`.
    TERRAIN: {
      grass:    { name: 'Grassland', y: { f: 2 }, move: 1, def: 0 },
      plains:   { name: 'Plains',    y: { f: 1, p: 1 }, move: 1, def: 0 },
      desert:   { name: 'Desert',    y: { g: 1 }, move: 1, def: 0 },
      tundra:   { name: 'Tundra',    y: { f: 1 }, move: 1, def: 0 },
      snow:     { name: 'Snow',      y: {}, move: 1, def: 0 },
      water:    { name: 'Coast',     y: { f: 1, g: 1 }, move: 1, def: 0, impassable: true, sea: true },
      ocean:    { name: 'Ocean',     y: { f: 1 }, move: 1, def: 0, impassable: true, sea: true, deep: true },
      mountain: { name: 'Mountain',  y: {}, move: 0, def: 0, impassable: true, unworkable: true },
    },
    // on = terrain it appears on. natural = natural wonder, one tile. impassable here overrules the terrain.
    FEATURES: {
      hills:    { name: 'Hills',    y: { p: 1 }, move: 2, def: 4, on: ['grass', 'plains', 'desert', 'tundra', 'snow'] },
      forest:   { name: 'Forest',   y: { p: 1 }, move: 2, def: 4, on: ['grass', 'plains', 'tundra'] },
      jungle:   { name: 'Jungle',   y: { f: 1 }, move: 2, def: 4, on: ['grass', 'plains'] },
      marsh:    { name: 'Marsh',    y: { f: 1 }, move: 2, def: -3, on: ['grass'] },
      oasis:    { name: 'Oasis',    y: { f: 3, g: 1 }, move: 1, def: 0, on: ['desert'] },
      reef:     { name: 'Reef',     y: { f: 1, p: 1 }, move: 2, def: 3, on: ['water'] },
      volcano:  { name: 'Great Volcano',    y: { p: 4, s: 2, c: 1 }, move: 0, def: 0, on: ['grass', 'plains'], natural: true, impassable: true },
      geyser:   { name: 'Singing Geyser',   y: { s: 4, g: 2 }, move: 1, def: 0, on: ['plains', 'tundra', 'grass'], natural: true },
      monolith: { name: 'Monolith',         y: { c: 4, p: 2 }, move: 1, def: 4, on: ['desert', 'plains'], natural: true },
    },
    // on = terrain, with = features it may stand on (null = none). kind: bonus | luxury | strategic.
    // reveal: nobody sees it or gets its yield before that tech.
    RESOURCES: {
      wheat:   { name: 'Wheat',   kind: 'bonus',     y: { f: 1 }, on: ['grass', 'plains'], with: [null] },
      cattle:  { name: 'Cattle',  kind: 'bonus',     y: { f: 1 }, on: ['grass'], with: [null] },
      deer:    { name: 'Deer',    kind: 'bonus',     y: { f: 1 }, on: ['grass', 'plains', 'tundra'], with: ['forest'] },
      stone:   { name: 'Stone',   kind: 'bonus',     y: { p: 1 }, on: ['grass', 'plains', 'desert', 'tundra'], with: [null, 'hills'] },
      fish:    { name: 'Fish',    kind: 'bonus',     y: { f: 2 }, on: ['water'], with: [null, 'reef'] },
      goldore: { name: 'Gold',    kind: 'luxury',    y: { g: 3 }, on: ['desert', 'plains', 'tundra'], with: [null, 'hills'] },
      gems:    { name: 'Gems',    kind: 'luxury',    y: { g: 2, s: 1 }, on: ['grass', 'desert', 'plains'], with: [null, 'hills', 'jungle'] },
      wine:    { name: 'Wine',    kind: 'luxury',    y: { g: 1, c: 1 }, on: ['grass', 'plains'], with: [null] },
      silk:    { name: 'Silk',    kind: 'luxury',    y: { g: 1, c: 1 }, on: ['grass', 'plains'], with: ['forest'] },
      spices:  { name: 'Spices',  kind: 'luxury',    y: { f: 1, g: 1 }, on: ['grass', 'plains'], with: ['jungle'] },
      pearls:  { name: 'Pearls',  kind: 'luxury',    y: { g: 2, c: 1 }, on: ['water'], with: [null, 'reef'] },
      whales:  { name: 'Whales',  kind: 'luxury',    y: { p: 1, g: 2 }, on: ['water', 'ocean'], with: [null] },
      horses:  { name: 'Horses',  kind: 'strategic', y: { p: 1 }, on: ['grass', 'plains'], with: [null] },
      iron:    { name: 'Iron',    kind: 'strategic', y: { p: 2 }, on: ['grass', 'plains', 'desert', 'tundra'], with: [null, 'hills'], reveal: 'bronze' },
      coal:    { name: 'Coal',    kind: 'strategic', y: { p: 3 }, on: ['grass', 'plains', 'tundra'], with: ['hills', 'forest'], reveal: 'industrial' },
      oil:     { name: 'Oil',     kind: 'strategic', y: { p: 3, g: 1 }, on: ['desert', 'tundra', 'snow', 'grass'], with: [null, 'marsh'], reveal: 'combustion' },
      uranium: { name: 'Uranium', kind: 'strategic', y: { p: 3, s: 2 }, on: ['desert', 'tundra', 'snow', 'plains'], with: [null, 'hills'], reveal: 'fission' },
    },
    HUTS: {
      gold:    { name: 'Hidden coins',   gold: 40 },
      science: { name: 'Old scrolls',    science: 15 },
      culture: { name: 'Painted cave',   culture: 15 },
      pop:     { name: 'Friendly tribe', pop: 1 },
      scout:   { name: 'Lost explorer',  unit: 'scout' },
      builder: { name: 'Wandering masons', unit: 'builder' },
    },

    ERAS: ['Ancient', 'Classical', 'Medieval', 'Renaissance', 'Industrial', 'Modern', 'Atomic', 'Information'],
    EFFECTS, ONCE,
    TECHS, UNITS,
    CLASS_BONUS: {
      antimounted: { mounted: 10 }, mounted: { ranged: 4, siege: 6 }, melee: { antimounted: 5 },
      naval: { navalranged: 5 }, titan: {},
    },
    IMPROVEMENTS, DISTRICTS, BUILDINGS, WONDERS, PROJECTS, POLICY_TREES, POLICIES, CITY_STATE_TYPES, CITY_STATES,

    // As in the short game: cityY, attackAbroad, mountain, mountainCityDef. New: mountainPct = % on yields of a city for each
    // mountain inside its borders, `max` mountains count. `empire` works as everywhere.
    CIVS: {
      valoria: Object.assign({}, SHORT.CIVS.valoria, {
        cities: SHORT.CIVS.valoria.cities.concat(['Crownfield', 'Steelhollow', 'Ashbourne', 'Kingsreach']),
        abilityText: '+2 production and +1 culture in every city. +5% production everywhere, +10% more towards wonders.',
        leaderText: '+1 gold in every city, and units attacking from outside your borders get +3 strength.',
        cityY: { p: 2, g: 1, c: 1 }, attackAbroad: 3, empire: { pct: { p: 5 }, prodPct: { wonder: 10 } },
      }),
      stoneheim: Object.assign({}, SHORT.CIVS.stoneheim, {
        cities: SHORT.CIVS.stoneheim.cities.concat(['Ironvein', 'Cragmoor', 'Hollowdeep', 'Whitespire']),
        abilityText: '+1 food and +1 gold in every city. Citizens can work mountains: 2 food and 1 production, +1 production each with Mining, Engineering and Steel, +1 science with Astronomy.',
        leaderText: '+2% production and science in a city for every mountain inside its borders (at most 5). Cities next to a mountain get +6 defence.',
        mountain: { y: { f: 2, p: 1 }, tech: { mining: { p: 1 }, engineering: { p: 1 }, astronomy: { s: 1 }, steel: { p: 1 } } },
        mountainPct: { y: { p: 2, s: 2 }, max: 5 },
      }),
    },
  };

  // Yields always name all five, so that nobody has to ask.
  const full = y => { for (const k of LONG.YIELDS) y[k] = y[k] || 0; };
  for (const set of ['TERRAIN', 'FEATURES', 'RESOURCES', 'IMPROVEMENTS', 'DISTRICTS']) for (const id of Object.keys(LONG[set])) full(LONG[set][id].y);

  // `text`: what it does in plain words, made from the numbers above.
  const sentence = a => a.join('. ') + (a.length ? '.' : '');
  for (const set of [TECHS, BUILDINGS, WONDERS, PROJECTS, POLICIES, POLICY_TREES, CITY_STATES]) for (const id of Object.keys(set)) set[id].text = sentence(effectTexts(set[id]));
  for (const id of Object.keys(TECHS)) if (TECHS[id].boost) TECHS[id].text = sentence(effectTexts({ empire: Object.assign({ boost: TECHS[id].boost }, TECHS[id].empire), once: TECHS[id].once }));
  for (const id of Object.keys(CITY_STATE_TYPES)) for (const b of CITY_STATE_TYPES[id].bonuses) b.text = sentence(effectTexts(b));
  for (const id of Object.keys(DISTRICTS)) {
    const d = DISTRICTS[id], parts = [];
    if (yWords(d.y)) parts.push(yWords(d.y));
    for (const a of d.adj) parts.push(`${yWords(a.y)} for ${nextWords(a.on, a.per)} next to it`);
    if (d.perWonder) parts.push(`${yWords(d.perWonder)} for each wonder in the city`);
    if (d.growth) parts.push(EFFECTS.growth.say(d.growth, false));
    if (d.strike) parts.push('Shoots at one enemy near it each turn');
    if (d.air) parts.push(`A base for ${LONG.AIR.slots} aircraft`);
    if (d.damage) parts.push(`When an enemy pillages it, its projects lose ${d.damage.lose}% and stand still for ${d.damage.turns} turns`);
    d.text = sentence(parts);
  }
  PROJECTS.marscolony.text = 'Finish it to win the game.';
  for (const x of Object.values(PROJECTS)) if (x.endless) x.text = `Turns production into ${Object.keys(x.endless).map(k => YNAME[k])}: ${yWords(x.endless)} for every ${x.per} production. Goes on until you choose something else.`;

  // The long set lives only here until somebody switches: FT.DATA still is the short game.
  FT.effectTexts = effectTexts;
  FT.addMode('long', LONG);
  if (typeof module !== 'undefined' && module.exports) module.exports = FT;
})(typeof globalThis !== 'undefined' ? globalThis : this);
