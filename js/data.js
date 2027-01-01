// All rules numbers of the short game live here. Balance changes should only ever touch this file.
// The long game has its own set in data-long.js; FT.useMode at the bottom decides which one is live.
// y = yields: f food, p production, g gold, s science. Whole numbers only.
(function (root) {
  'use strict';
  const FT = root.FT = root.FT || {};

  const SHORT = {
    MODE: 'short',
    VERSION: 1,
    YIELDS: ['f', 'p', 'g', 's'],
    W: 22, H: 14,                 // H must be even: tile i mirrors to tile W*H-1-i
    MAX_TURNS: 40,
    TURN_SECONDS: { first: 60, from: 15, to: 70 }, // turn 1, turn 2, last turn; even growth between. 1699 s in all

    // Fewer cities = bonus % on every yield. Index = number of cities owned (last entry covers the rest).
    LOW_CITY_BONUS: [0, 55, 27, 17, 9, 0],
    HANDICAP_STEP: 4,             // % on every yield per handicap level (0..5)
    TECH_KNOWN_DISCOUNT: 30,      // % cheaper when the other player already has it

    START: { gold: 20, units: ['settler', 'warrior', 'scout'] },

    CITY: {
      minDistance: 4,             // hex distance between city centres
      centerMin: { f: 2, p: 2, g: 1, s: 1 }, // centre tile yields at least this
      capital: { f: 0, p: 2, g: 3, s: 2 },
      perPop: { f: 0, p: 0, g: 0, s: 1 },
      unemployed: { f: 0, p: 1, g: 1, s: 0 }, // citizen with no tile left to work
      eatPerPop: 2,
      growBase: 8, growPerPop: 5, // food needed = growBase + growPerPop*(pop-1)
      borderPop: 4,               // borders grow from radius 1 to 2 at this size
      hp: 200, heal: 15,
      strBase: 17, strPerPop: 1, strPerEra: 3, strGarrison: 5,
      strikeRange: 2,             // only cities with walls strike
      captureSetsHp: 40,
    },
    SETTLER: { extraCostPerCity: 15, minPop: 2 }, // cost rises per city already owned; uses 1 pop

    BUY: { num: 2, den: 1 },      // gold = ceil(remaining production * num/den)
    UPGRADE: { base: 10, num: 1, den: 1 }, // gold = base + ceil(cost difference * num/den)
    UPKEEP: { freeBase: 3, freePerCity: 1, gold: 1 },

    COMBAT: {
      baseDamage: 30, stepNum: 104, stepDen: 100, maxDiff: 50, minDamage: 3, maxDamage: 100,
      fortify: [0, 4, 6],         // by turns fortified
      flank: 2, flankMax: 3,      // per other friendly military unit next to the target
      woundPer10: 1,              // strength lost per 10 hp missing
      rank: 3, maxRank: 3,        // each kill = 1 rank
      heal: { neutral: 10, own: 15, city: 25 },
      siegeVsUnit: -12, siegeVsCity: 12, rangedVsCity: -10,
      civilianBounty: 20,
    },

    SCORE: { pop: 2, city: 6, tech: 4, wonder: 10, kill: 2, building: 2 },

    TERRAIN: {
      grass:    { name: 'Grassland', y: { f: 2, p: 0, g: 0, s: 0 }, move: 1, def: 0 },
      plains:   { name: 'Plains',    y: { f: 1, p: 1, g: 0, s: 0 }, move: 1, def: 0 },
      desert:   { name: 'Desert',    y: { f: 0, p: 0, g: 1, s: 0 }, move: 1, def: 0 },
      tundra:   { name: 'Tundra',    y: { f: 1, p: 0, g: 0, s: 0 }, move: 1, def: 0 },
      water:    { name: 'Water',     y: { f: 1, p: 0, g: 1, s: 0 }, move: 0, def: 0, impassable: true },
      mountain: { name: 'Mountain',  y: { f: 0, p: 0, g: 0, s: 0 }, move: 0, def: 0, impassable: true, unworkable: true },
    },
    FEATURES: {
      hills:  { name: 'Hills',  y: { f: 0, p: 1, g: 0, s: 0 }, move: 2, def: 4 },
      forest: { name: 'Forest', y: { f: 0, p: 1, g: 0, s: 0 }, move: 2, def: 4 },
    },
    RESOURCES: {
      wheat:  { name: 'Wheat',  y: { f: 1, p: 0, g: 0, s: 0 }, on: ['grass', 'plains'] },
      cattle: { name: 'Cattle', y: { f: 1, p: 0, g: 0, s: 0 }, on: ['grass', 'tundra'] },
      fish:   { name: 'Fish',   y: { f: 2, p: 0, g: 0, s: 0 }, on: ['water'] },
      horses: { name: 'Horses', y: { f: 0, p: 1, g: 0, s: 0 }, on: ['grass', 'plains'] },
      iron:   { name: 'Iron',   y: { f: 0, p: 1, g: 0, s: 0 }, on: ['grass', 'plains', 'desert', 'tundra'] },
      stone:  { name: 'Stone',  y: { f: 0, p: 1, g: 0, s: 0 }, on: ['grass', 'plains', 'desert', 'tundra'] },
      goldore:{ name: 'Gold',   y: { f: 0, p: 0, g: 3, s: 0 }, on: ['desert', 'plains', 'tundra'] },
      gems:   { name: 'Gems',   y: { f: 0, p: 0, g: 2, s: 1 }, on: ['grass', 'desert', 'plains'] },
    },
    HUTS: {                       // one-time reward for the first unit to step on it
      gold:    { name: 'Hidden coins',   gold: 30 },
      science: { name: 'Old scrolls',    science: 12 },
      pop:     { name: 'Friendly tribe', pop: 1 },       // nearest own city grows (gold 30 if no city)
      scout:   { name: 'Lost explorer',  unit: 'scout' },
    },

    ERAS: ['Ancient', 'Classical', 'Medieval', 'Renaissance', 'Industrial'],

    // boost: permanent bonus on matching worked tiles. on = {terrain|feature|resource: [ids], flat:true}.
    //   All given keys must match; flat = no feature. empire.moveOwn = +moves when starting the turn on own land.
    TECHS: {
      farming:    { name: 'Farming',          era: 0, cost: 14, needs: [],                        boost: [{ on: { terrain: ['grass', 'plains'], flat: true }, y: { f: 1 } }] },
      mining:     { name: 'Mining',           era: 0, cost: 14, needs: [],                        boost: [{ on: { feature: ['hills'] }, y: { p: 1 } }, { on: { resource: ['stone', 'iron'] }, y: { p: 1 } }] },
      husbandry:  { name: 'Animal Husbandry', era: 0, cost: 14, needs: [],                        boost: [{ on: { resource: ['cattle', 'horses'] }, y: { f: 1, p: 1 } }] },
      archery:    { name: 'Archery',          era: 0, cost: 15, needs: [] },
      pottery:    { name: 'Pottery',          era: 0, cost: 16, needs: ['farming'] },
      writing:    { name: 'Writing',          era: 0, cost: 20, needs: ['pottery'] },

      bronze:     { name: 'Bronze Working',   era: 1, cost: 26, needs: ['mining'] },
      masonry:    { name: 'Masonry',          era: 1, cost: 26, needs: ['mining'] },
      riding:     { name: 'Riding',           era: 1, cost: 32, needs: ['husbandry', 'archery'] },
      sailing:    { name: 'Sailing',          era: 1, cost: 26, needs: ['pottery'],               boost: [{ on: { terrain: ['water'] }, y: { f: 1 } }] },
      currency:   { name: 'Currency',         era: 1, cost: 34, needs: ['writing'] },
      iron:       { name: 'Iron Working',     era: 1, cost: 38, needs: ['bronze'] },
      mathematics:{ name: 'Mathematics',      era: 1, cost: 38, needs: ['masonry', 'writing'] },

      feudalism:  { name: 'Feudalism',        era: 2, cost: 46, needs: ['iron', 'currency'],      boost: [{ on: { terrain: ['grass', 'plains'], flat: true }, y: { f: 1 } }] },
      engineering:{ name: 'Engineering',      era: 2, cost: 46, needs: ['mathematics'] },
      chivalry:   { name: 'Chivalry',         era: 2, cost: 56, needs: ['riding', 'iron'] },
      machinery:  { name: 'Machinery',        era: 2, cost: 50, needs: ['engineering', 'archery'], boost: [{ on: { feature: ['forest'] }, y: { p: 1 } }] },
      education:  { name: 'Education',        era: 2, cost: 52, needs: ['currency', 'mathematics'] },
      guilds:     { name: 'Guilds',           era: 2, cost: 50, needs: ['feudalism', 'sailing'],  boost: [{ on: { terrain: ['water'] }, y: { g: 1 } }, { on: { resource: ['goldore', 'gems'] }, y: { g: 2 } }] },

      gunpowder:  { name: 'Gunpowder',        era: 3, cost: 68, needs: ['machinery', 'feudalism'] },
      metallurgy: { name: 'Metallurgy',       era: 3, cost: 68, needs: ['machinery'],            boost: [{ on: { feature: ['hills'] }, y: { p: 1 } }] },
      astronomy:  { name: 'Astronomy',        era: 3, cost: 64, needs: ['education'] },
      banking:    { name: 'Banking',          era: 3, cost: 66, needs: ['guilds', 'education'] },
      tactics:    { name: 'Military Tactics', era: 3, cost: 76, needs: ['chivalry', 'gunpowder'] },

      steam:      { name: 'Steam Power',      era: 4, cost: 86, needs: ['metallurgy', 'banking'], empire: { moveOwn: 1 } },
      rifling:    { name: 'Rifling',          era: 4, cost: 94, needs: ['gunpowder', 'metallurgy'] },
      ballistics: { name: 'Ballistics',       era: 4, cost: 94, needs: ['metallurgy', 'astronomy'] },
      science:    { name: 'Scientific Method',era: 4, cost: 86, needs: ['astronomy', 'banking'] },
      electricity:{ name: 'Electricity',      era: 4, cost: 104, needs: ['steam', 'science'] },
      combustion: { name: 'Combustion',       era: 4, cost: 116, needs: ['steam', 'tactics', 'rifling'] },
    },

    // cls: civilian | recon | melee | antimounted | mounted | ranged | siege.  ranged/siege have rng (range) and rstr.
    UNITS: {
      settler:   { name: 'Settler',     cls: 'civilian',    era: 0, cost: 32, str: 0,  mv: 2, sight: 2, tech: null },
      scout:     { name: 'Scout',       cls: 'recon',       era: 0, cost: 14, str: 10, mv: 3, sight: 3, tech: null },
      warrior:   { name: 'Warrior',     cls: 'melee',       era: 0, cost: 18, str: 20, mv: 2, sight: 2, tech: null, up: 'swordsman' },
      archer:    { name: 'Archer',      cls: 'ranged',      era: 0, cost: 24, str: 14, rstr: 24, rng: 2, mv: 2, sight: 2, tech: 'archery', up: 'crossbow' },
      spearman:  { name: 'Spearman',    cls: 'antimounted', era: 1, cost: 28, str: 25, mv: 2, sight: 2, tech: 'bronze', up: 'pikeman' },
      horseman:  { name: 'Horseman',    cls: 'mounted',     era: 1, cost: 40, str: 34, mv: 4, sight: 2, tech: 'riding', up: 'knight' },
      swordsman: { name: 'Swordsman',   cls: 'melee',       era: 1, cost: 40, str: 35, mv: 2, sight: 2, tech: 'iron', up: 'musketman' },
      catapult:  { name: 'Catapult',    cls: 'siege',       era: 1, cost: 48, str: 28, rstr: 33, rng: 2, mv: 2, sight: 2, tech: 'mathematics', up: 'cannon' },
      pikeman:   { name: 'Pikeman',     cls: 'antimounted', era: 2, cost: 58, str: 41, mv: 2, sight: 2, tech: 'feudalism', up: 'musketman' },
      crossbow:  { name: 'Crossbowman', cls: 'ranged',      era: 2, cost: 62, str: 29, rstr: 41, rng: 2, mv: 2, sight: 2, tech: 'machinery', up: 'fieldgun' },
      knight:    { name: 'Knight',      cls: 'mounted',     era: 2, cost: 76, str: 48, mv: 4, sight: 2, tech: 'chivalry', up: 'cavalry' },
      musketman: { name: 'Musketman',   cls: 'melee',       era: 3, cost: 80, str: 55, mv: 2, sight: 2, tech: 'gunpowder', up: 'rifleman' },
      cannon:    { name: 'Cannon',      cls: 'siege',       era: 3, cost: 90, str: 46, rstr: 56, rng: 2, mv: 2, sight: 2, tech: 'metallurgy', up: 'artillery' },
      cavalry:   { name: 'Cavalry',     cls: 'mounted',     era: 3, cost: 100, str: 61, mv: 5, sight: 2, tech: 'tactics', up: 'landship' },
      fieldgun:  { name: 'Field Gun',   cls: 'ranged',      era: 3, cost: 88, str: 46, rstr: 57, rng: 2, mv: 2, sight: 2, tech: 'metallurgy' },
      rifleman:  { name: 'Rifleman',    cls: 'melee',       era: 4, cost: 112, str: 68, mv: 2, sight: 2, tech: 'rifling' },
      artillery: { name: 'Artillery',   cls: 'siege',       era: 4, cost: 126, str: 58, rstr: 70, rng: 3, mv: 2, sight: 3, tech: 'ballistics' },
      balloon:   { name: 'Balloon',     cls: 'recon',       era: 4, cost: 60,  str: 30, mv: 5, sight: 4, tech: 'science', flies: true },
      landship:  { name: 'Landship',    cls: 'mounted',     era: 4, cost: 150, str: 80, mv: 4, sight: 2, tech: 'combustion' },
    },
    // bonus strength of cls -> against cls
    CLASS_BONUS: { antimounted: { mounted: 10 }, mounted: { ranged: 4, siege: 6 } },

    // y flat, pct percent on that city's yield, perWater/perMountain per worked tile, def/hp city defence,
    // growth = % less food needed to grow, unitRank = new units start with this many ranks, strike = city shoots.
    BUILDINGS: {
      granary:    { name: 'Granary',     cost: 26,  tech: 'pottery',     y: { f: 2 }, growth: 10 },
      barracks:   { name: 'Barracks',    cost: 30,  tech: 'bronze',      unitRank: 1 },
      library:    { name: 'Library',     cost: 34,  tech: 'writing',     y: { s: 2 }, pct: { s: 10 } },
      walls:      { name: 'Walls',       cost: 40,  tech: 'masonry',     def: 5, hp: 70, strike: true },
      market:     { name: 'Market',      cost: 44,  tech: 'currency',    y: { g: 3 }, pct: { g: 15 } },
      harbour:    { name: 'Harbour',     cost: 36,  tech: 'sailing',     perWater: { g: 1 }, y: { f: 1 }, needsWater: true },
      workshop:   { name: 'Workshop',    cost: 56,  tech: 'engineering', y: { p: 2 }, pct: { p: 15 } },
      aqueduct:   { name: 'Aqueduct',    cost: 52,  tech: 'engineering', y: { f: 2 }, growth: 20 },
      university: { name: 'University',  cost: 74,  tech: 'education',   y: { s: 4 }, pct: { s: 20 }, needs: 'library' },
      castle:     { name: 'Castle',      cost: 66,  tech: 'chivalry',    def: 5, hp: 100, needs: 'walls' },
      bank:       { name: 'Bank',        cost: 70, tech: 'banking',     y: { g: 4 }, pct: { g: 20 }, needs: 'market' },
      observatory:{ name: 'Observatory', cost: 74, tech: 'astronomy',   y: { s: 4 }, perMountain: { s: 1 } },
      factory:    { name: 'Factory',     cost: 92, tech: 'steam',       y: { p: 5 }, pct: { p: 25 }, needs: 'workshop' },
      laboratory: { name: 'Laboratory',  cost: 96, tech: 'science',     y: { s: 6 }, pct: { s: 25 }, needs: 'university' },
    },
    // One of each in the world. First to finish gets it (same turn: both do). Cannot be bought.
    // empire: pct on all cities, y per city, buyPct = % cheaper buying, unitStr = strength of all units
    WONDERS: {
      gardens:   { name: 'Hanging Gardens', cost: 70,  tech: 'pottery',     empire: { growth: 20 }, y: { f: 2 } },
      pyramids:  { name: 'Pyramids',        cost: 85,  tech: 'masonry',     y: { p: 4 }, empire: { pct: { p: 5 } } },
      greatlib:  { name: 'Great Library',   cost: 95,  tech: 'writing',     y: { s: 4 }, empire: { pct: { s: 5 } } },
      colossus:  { name: 'Colossus',        cost: 110, tech: 'currency',    y: { g: 8 }, empire: { buyPct: 10 } },
      terracotta:{ name: 'Terracotta Army', cost: 120, tech: 'iron',        empire: { unitStr: 3 } },
      greatwall: { name: 'Great Wall',      cost: 110, tech: 'engineering', empire: { cityDef: 8 } },
      cathedral: { name: 'Grand Cathedral', cost: 140, tech: 'education',   empire: { pct: { g: 10, s: 10 } } },
      bigben:    { name: 'Clock Tower',     cost: 160, tech: 'banking',     y: { g: 10 }, empire: { buyPct: 15 } },
      // Finishing this one wins the game. Both players are told when it starts and how far it is.
      worldsfair:{ name: "World's Fair",    cost: 320, tech: 'electricity', victory: true },
    },

    // Same power budget on purpose. empireY = flat yields per city. mountain = Stoneheim can work mountains.
    CIVS: {
      valoria: {
        name: 'Valoria', leader: 'Aegis the Ironborn', capital: 'Ironhaven',
        color: '#8e1b24', accent: '#e0b354',
        cities: ['Ironhaven', 'Redmarch', 'Goldwatch', 'Valor Keep', 'Emberfall', 'Highbanner', 'Oathstead', 'Lionsgate', 'Forgeholt', 'Dawnspire'],
        ability: 'Ironborn Craft', abilityText: '+2 production in every city.',
        leaderAbility: 'Bold Advance', leaderText: '+1 gold in every city, and units attacking from outside your borders get +2 strength.',
        cityY: { p: 2, g: 1 }, attackAbroad: 2,
      },
      stoneheim: {
        name: 'Stoneheim', leader: 'Aegis Ironheart', capital: 'Stonereach',
        color: '#4b5a6b', accent: '#f0a63a',
        cities: ['Stonereach', 'Graypeak', 'Deephall', 'Ironridge', 'Coldsummit', 'Granite Gate', 'Highcairn', 'Slatemoor', 'Ambervein', 'Frosthold'],
        ability: 'Mountain Domain', abilityText: '+1 food and +1 gold in every city. Citizens can work mountains: 2 food and 1 production, +1 production with Mining, +1 more with Engineering.',
        leaderAbility: "Ironheart's Ascent", leaderText: 'Cities next to a mountain get +6 defence.',
        cityY: { f: 1, g: 1 },
        mountain: { y: { f: 2, p: 1 }, tech: { mining: { p: 1 }, engineering: { p: 1 } } }, mountainCityDef: 6,
      },
    },
  };

  // Only the long game has these. Empty here, so that code for both modes can simply look.
  Object.assign(SHORT, { DISTRICTS: {}, IMPROVEMENTS: {}, POLICY_TREES: {}, POLICIES: {}, PROJECTS: {}, CITY_STATES: {} });

  // ---------- Modes ----------
  // FT.DATA is the one live set of rules. Switching replaces its keys in place, so everybody may keep the object
  // itself, but nothing taken out of it: whoever does registers a hook with FT.onMode and takes it again there.
  const SETS = { short: SHORT }, hooks = [];
  const known = mode => typeof mode === 'string' && Object.prototype.hasOwnProperty.call(SETS, mode);
  const DATA = Object.assign({}, SHORT);

  FT.DATA = DATA;
  FT.addMode = (mode, data) => { SETS[mode] = Object.assign(data, { MODE: mode }); };
  FT.modes = () => Object.keys(SETS);
  // An unknown mode, also one whose file is not loaded, is the short one. Returns the mode that is on now.
  FT.useMode = mode => {
    mode = known(mode) ? mode : 'short';
    if (mode === DATA.MODE) return mode;
    SETS[DATA.MODE] = Object.assign({}, DATA);   // keeps numbers somebody tried out at run time
    for (const k of Object.keys(DATA)) delete DATA[k];
    Object.assign(DATA, SETS[mode]);
    for (const fn of hooks) fn(mode);
    return mode;
  };
  // fn runs after every switch, in order of registration, but not now: call it yourself once at load.
  FT.onMode = fn => { hooks.push(fn); return fn; };
  FT.modeOf = state => (state && state.mode) || 'short';
  if (typeof module !== 'undefined' && module.exports) module.exports = FT;
})(typeof globalThis !== 'undefined' ? globalThis : this);
