// Map drawing on Canvas 2D. World units: a hex has corner radius 1, centres come from FT.hex.center.
// Holds no rules: it draws the view it is given and asks FT.rules only for paths, yields and costs.
(function (root) {
  'use strict';
  const FT = root.FT = root.FT || {};
  const { DATA, hex: HEX } = FT;
  const { W, H } = DATA;
  const N = W * H, Q3 = Math.sqrt(3), TAU = Math.PI * 2;
  const INK = '#2f2418', CREAM = '#fff6df', RED = '#c22a1e';
  const SERIF = '"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif';
  const SANS = '-apple-system, "Segoe UI", system-ui, sans-serif';

  const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
  const ease = t => t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t);
  const now = () => performance.now();
  const calm = () => !!(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches);
  function seeded(seed) {
    let a = (seed * 2654435761) >>> 0;
    return () => {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
    return c;
  }

  /* ---------- Player colours ---------- */

  const ALT = {
    valoria: { main: '#23538f', accent: '#f0e3bd' },
    stoneheim: { main: '#a5501a', accent: '#f6dc9c' },
  };
  function colors(state, p) {
    const civ = state.players[p].civ, c = DATA.CIVS[civ];
    if (p === 1 && state.players[0].civ === civ) return { ...ALT[civ], ink: CREAM };
    return { main: c.color, accent: c.accent, ink: CREAM };
  }

  /* ---------- Glyphs: one colour symbols in a 64 x 64 box ----------
     Parts are separated by ";". f = fill, s<w> = stroke, c = cut out, k<w> = cut out line, r<deg> = turn what follows.
     In paths, @x,y,r is a circle and *x,y,r,n a gear with n teeth. */

  const GLYPHS = {
    // units
    settler: 'f M9 35C8 19 18 12 32 12S56 19 55 35Z;k2.6 M23 14C19 20 18 28 18.5 36M41 14C45 20 46 28 45.5 36;f M7 37.5H57L54 44H10Z;c @19,48,10;c @45,48,10;f @19,48,7.6;f @45,48,7.6;c @19,48,2.6;c @45,48,2.6',
    scout: 'f M24 8H41V28C42 34 47 34 52 37C57 40 58 43 58 47H24C23 40 25 34 24 28Z;f M23 49.5H58.5V55H40L38 53H34V55H23Z;k2.4 M24 16H41M33 30L41 27M35.5 36L44 32;s3.4 M9 24H18M5 34H18M9 44H18',
    warrior: 'r38;f M29.2 3H35V62H29.2Z;f M34 12L45 5C54 13 54 28 45 36L34 28Z;f M30 13H22V27H30Z;k2.2 M34.8 13V27M29.4 13V27',
    archer: 'r-40;s5 M25 5C49 17 49 47 25 59;s2.2 M25 5L15 32L25 59;s3.6 M10 32H52;f M62 32L48 25V39Z;s3.2 M14 32L7 26M14 32L7 38',
    spearman: 's4.4 M50 16V61;f M50 1L56.5 14L50 22L43.5 14Z;c @27,37,22.5;f @27,37,20;k2.8 @27,37,13.5;c @27,37,5',
    horseman: 'f M36 5L40 14C51 18 57 32 56 59H26C26 50 32 45 33 38C29 41 25 41 22 44C18 48 12 47 9 43C7 40 9 36 11 33C15 27 17 19 27 13C29 10 32 7 36 5Z;c @27.5,23.5,2.5;c @14,39.5,1.7;k2.6 M41 20C48 28 50 42 48.5 59',
    swordsman: 'r42;f M26.6 42V12L32 2L37.4 12V42Z;k2 M32 12V39;f M17 42H47V47.5H17Z;f M29.4 47H34.6V57H29.4Z;f @32,60,4.6',
    catapult: 's5 M53 42L20 16;f M8 8C14 4 26 12 25 20C18 26 5 18 8 8Z;s4.4 M27 45L37 26L47 45;f M6 43.5H58V49H6Z;c @17,52,9;c @47,52,9;f @17,52,7;f @47,52,7;c @17,52,2.4;c @47,52,2.4',
    pikeman: 's3.6 M32 61V18M27 61L13.5 22M37 61L50.5 22;f M32 1L38 13.5L32 22L26 13.5Z;f M7 6L16 14.5L14.2 24L6 18.5Z;f M57 6L48 14.5L49.8 24L58 18.5Z;f M20 41H44V48.5H20Z',
    crossbow: 's5.4 M6 29C14 13 50 13 58 29;s2.4 M6 29L32 40L58 29;f M28.8 14H35.2V44H28.8Z;f M27 44H37L39 61H25Z;f M32 0L38.5 12.5H25.5Z;k2.2 M29 40H35',
    knight: 'f M32 10C33 2 44 -2 57 5C50 6 45 9 42 14Z;f M13 22C13 13 22 10 32 10S51 13 51 22V45C51 53 42 58 32 60C22 58 13 53 13 45Z;c M17 26H29.7V31H17Z;c M34.3 26H47V31H34.3Z;k2.4 M32 33V60;c @23,41,2;c @23,49,2;c @41,41,2;c @41,49,2',
    musketman: 'f M45 21C53 19 60 11 60 1C49 2 42 9 41 20Z;f M17 27C16 13 24 9 32 10S48 13 47 27Z;c M3 28C14 21.5 22 21 32 21S50 21.5 62 26V30H3Z;f M3 30C14 24 22 24 32 24S52 24 62 28C53 36 43 38 32 38S12 38 3 30Z;f M17 40H47V47C47 55 40 60 32 63C24 60 17 55 17 47Z;c M32 47C27 42 20 44 12 51C22 54 28 53 32 50C36 53 42 54 52 51C44 44 37 42 32 47Z;c M29.4 55H34.6L32 61Z;c @25,42.6,2;c @39,42.6,2',
    cannon: 'r-10;f M15 16H21L55 20.5V33.5L21 38H15C9 36 9 18 15 16Z;f M54 18H60V36H54Z;f @8,27,4;k2.2 M23 14V40M43 18V36;r0;s5.4 M27 45L5 58;c @28,45,16;s4.4 @28,45,11.6;s2.6 M28 34V56M17 45H39M20.2 37.2L35.8 52.8M35.8 37.2L20.2 52.8;f @28,45,3.6',
    cavalry: 'f M9 5C10 27 22 44 43 54L46 49C28 40 17 25 9 5Z;f M55 5C54 27 42 44 21 54L18 49C36 40 47 25 55 5Z;s4 M41 58C48 57 52 52 50 44M23 58C16 57 12 52 14 44;s5.4 M46 53L55 60M18 53L9 60;s4.6 M26.5 25C19 7 45 7 37.5 25',
    fieldgun: 'f M34 23H58V28.4H34Z;f M55 20.5H61.5V31H55Z;f M34 31H48V34.5H34Z;f M13 20H27V33H13Z;s4.8 M27 41L6 57M2 57H11;f M27 9L33.5 12V46H27Z;c @32,47,13.5;s4 @32,47,9.4;f @32,47,3.4',
    rifleman: 'r42;f M32 -9L35 13H29Z;f M29.8 13H34.2V26H29.8Z;f M28.6 22H35.6V46H28.6Z;f M28.6 45H36L43 68C39 73 33 73 29.6 71Z;s2.8 M35 42H42;f @43,42,2.4;s2.2 M28.6 47C23 48 24 54 29 53;s2.6 M28.6 25C16 35 16 52 30 64',
    artillery: 'r-46;f M24 26H64V35H24Z;f M61 23.5H67V37.5H61Z;f M10 21H29V40H10Z;f M29 19H47V23.6H29Z;r0;f M14 48L25 34L40 48Z;c M8 44.6H54V48H8Z;f M10 47H50C58 47 58 60 50 60H10C2 60 2 47 10 47Z;c @12,53.5,3;c @22,53.5,3;c @32,53.5,3;c @42,53.5,3;c @50,53.5,2.4',
    balloon: 'f M32 2C47 2 55 13 55 24C55 36 43 43 39 48H25C21 43 9 36 9 24C9 13 17 2 32 2Z;k2.2 M26 48C17 34 18 14 32 2M38 48C47 34 46 14 32 2;s2.2 M27 48L28 55M37 48L36 55;f M25.5 54H38.5L37 62H27Z',
    landship: 'f M27 9H40V18H27Z;f M9 31L23 17H49C59 17 63 24 59 31L49 50H14C4 50 2 39 9 31Z;k2.6 M14 34L25 22.5H48C53 22.5 56 26 53.5 30L46 44.5H15C10 44.5 9.5 38.5 14 34Z;f M23 27.5H39V40H23Z;c M37 28.6H64V37.4H37Z;f M36 30.6H64V35.4H36Z',

    // buildings
    granary: 'f M32 4L58 27H6Z;f M13 30H51V54H13Z;c M26 38H38V54H26Z;s5 M18 54V61M46 54V61;k2.4 M20 20H44',
    barracks: 's3.4 M32 18V4;f M33 3L48 8L33 13Z;f M32 15L60 57H4Z;c M32 31L42 57H22Z',
    library: 'f M30 18C24 11 14 10 5 12V50C14 48 24 49 30 55Z;f M34 18C40 11 50 10 59 12V50C50 48 40 49 34 55Z;k2.4 M10 21C17 20 22 22 26 25M10 30C17 29 22 31 26 34M10 39C17 38 22 40 26 43M54 21C47 20 42 22 38 25M54 30C47 29 42 31 38 34M54 39C47 38 42 40 38 43',
    walls: 'f M5 11H17V20H26V11H38V20H47V11H59V56H5Z;k2.6 M5 29H59M5 38H59M5 47H59M21 29V38M43 29V38M14 38V47M32 38V47M50 38V47M21 47V56M43 47V56',
    market: 'f M10 9H54L60 26H4Z;f M4 27a7 7 0 0 0 14 0a7 7 0 0 0 14 0a7 7 0 0 0 14 0a7 7 0 0 0 14 0Z;k2.6 M21 9L18 27M32 9V27M43 9L46 27;s4.4 M9 34V58M55 34V58;f M9 42H55V51H9Z',
    harbour: 's5 @32,10,5;s6 M32 16V55;s5 M19 24H45;s6 M9 38C11 51 22 56 32 56S53 51 55 38;f M3 43L9 29L18 41Z;f M61 43L55 29L46 41Z',
    workshop: 'r-45;s6 M32 20V62;f M24 2V13C24 24 40 24 40 13V2L36 5V13H28V5Z;r45;k9 M32 20V62;f M13 6H45C51 7 53 13 53 21H13Z;f M28.8 20H35.2V63H28.8Z',
    aqueduct: 'f M3 11H61V22H3Z;k2.6 M4 17q4 -4.4 8 0t8 0t8 0t8 0t8 0t8 0t8 0;f M3 25H61V57H53.5V44a7.2 7.2 0 0 0 -14.4 0V57H24.9V44a7.2 7.2 0 0 0 -14.4 0V57H3Z',
    university: 's3 M32 8V1;f M32 5C45 8 49 16 49 22H15C15 16 19 8 32 5Z;f M7 24H57V30H7Z;f M11 33H18V49H11Z;f M23 33H30V49H23Z;f M34 33H41V49H34Z;f M46 33H53V49H46Z;f M5 52H59V58H5Z',
    castle: 'f M4 11h5v5h5v-5h6v48H4Z;f M44 11h6v5h5v-5h5v48H44Z;f M20 27h5v5h4.5v-5h5v5H39v-5h5v32H20Z;c M26 59V47a6 6 0 0 1 12 0V59Z;c M10 25h4v9h-4Z;c M50 25h4v9h-4Z',
    bank: 'f M32 4L60 21H4Z;c @32,14.5,3.6;f M7 24H57V29H7Z;f M11 32H19V48H11Z;f M28 32H36V48H28Z;f M45 32H53V48H45Z;f M5 51H59V58H5Z',
    observatory: 'f M7 40C7 23 18 14 31 14S55 23 55 40Z;c M29 38L33 12L52 20L41 38Z;s8 M37 31L54 9;s4 M49 6L59 13;f M5 43H57V58H5Z;c M26 48H36V58H26Z',
    factory: 'f M4 58V33L18 22V33L32 22V33L46 22V58Z;f M48 17H58V58H48Z;c M10 40h7v7h-7Z;c M22 40h7v7h-7Z;c M34 40h7v7h-7Z;f @53,10,4.4;f @44,7,3.6;f @36,4.6,2.6',
    laboratory: 'r-28;f M27 7H38V34H27Z;f M29.5 1H35.5V6H29.5Z;f M29.5 35.5H35.5V41H29.5Z;r0;s5.2 M40 19C56 25 56 47 40 53;f M12 53H54V60H12Z;f M13 43.5H36V48H13Z',

    // wonders
    gardens: 'f M22 15H42V26H22Z;f M13 29H51V41H13Z;f M5 44H59V58H5Z;f @27,12,5;f @35,9,6.5;c @14,29,7;f @14,28,5;c @50,29,7;f @50,28,5;c @7,43,6.6;f @7,42,4.8;c @57,43,6.6;f @57,42,4.8;k2.4 M20 44V52M28 44V49M36 44V53M44 44V50M24 29V36M32 29V34M40 29V37',
    pyramids: 'f @52,12,6;f M46 25L63 56H30Z;k5 M26 8L52 56;f M26 8L52 56H1Z;k2.6 M26 8L35 56',
    greatlib: 'f M32 3L61 19H3Z;f M6 21.5H58V26.5H6Z;f M31 34C26 29 18 29 9 30V50C18 49 26 50 31 54Z;f M33 34C38 29 46 29 55 30V50C46 49 38 50 33 54Z;k2 M14 36C20 35 24 37 27 39M14 42C20 41 24 43 27 45M50 36C44 35 40 37 37 39M50 42C44 41 40 43 37 45;f M4 57H60V62H4Z',
    colossus: 's2.4 M23 9L20 4M29 7V1M35 9L38 4;f @29,14,6;f M18 22H40L37 41H22Z;s6.6 M26 40L20 57M34 40L41 57;s5.4 M38 24.5L50 15;s5 M20 25L13 38;f M51 1C57 6 57 12 51 15C46 12 46 7 51 1Z;f M9 56H53V62H9Z',
    terracotta: 'f @37,6.5,5;f M21 15C21 9 43 9 43 15V27C43 34 37 38 32 38S21 34 21 27Z;c M25 21H30V23.6H25Z;c M34 21H39V23.6H34Z;k2.2 M27 31Q32 27.6 37 31;f M6 61C6 46 18 42 25 39L32 46L39 39C46 42 58 46 58 61Z;k2.2 M10 53H54M22 45V61M32 48V61M42 45V61',
    greatwall: 'f M1 43L16 33V25H13V17H17.5V20.5H21V17H25V20.5H28.5V17H32V25H29V33L42 40V33H39V25H43V28.5H46.5V25H50.5V28.5H54V25H58V33H55V38L63 34V48L49 57L23 46L1 57Z;k2.4 M2 50L22 39.5L48 50L62 42;c M20.5 27h4v6h-4Z;c M46.5 34h4v5h-4Z',
    cathedral: 's2.6 M32 21V8M27.6 12.5H36.4;f M7 60V22L14.5 5L22 22V60Z;f M42 60V22L49.5 5L57 22V60Z;f M20 60V30L32 19L44 30V60Z;c @32,35,5.4;c M27 60V51a5 5 0 0 1 10 0V60Z;c M12.4 27h4.2v11h-4.2Z;c M47.4 27h4.2v11h-4.2Z',
    bigben: 'f M32 -1L42 13H22Z;f M20 14H44V33H20Z;c @32,23.5,7.4;s2.4 M32 18.5V23.5L35.6 26;f M23 34H41V58H23Z;k2.2 M29 37V56M35 37V56;f M19 57H45V63H19Z',
    worldsfair: 'f M32 0L35 20L40 36H24L29 20Z;f M21 37H43V41.5H21Z;f M24 43.5H40L53 62H43C41 54 37 51 32 51S23 54 21 62H11Z;k2 M28 32L35 24M36 32L29 24;s2.6 M11 6V11M11 17V22M3 14H8M14 14H19M53 6V11M53 17V22M45 14H50M56 14H61',

    // techs
    farming: 's3.4 M32 62V18;f M32 1C37 6 37 13 32 18C27 13 27 6 32 1Z;f M31 29C22 29 17 22 17 14C26 15 31 21 31 29ZM33 29C42 29 47 22 47 14C38 15 33 21 33 29Z;f M31 42C22 42 17 35 17 27C26 28 31 34 31 42ZM33 42C42 42 47 35 47 27C38 28 33 34 33 42Z;f M31 55C22 55 17 48 17 40C26 41 31 47 31 55ZM33 55C42 55 47 48 47 40C38 41 33 47 33 55Z',
    mining: 'r42;f M4 25C14 5 50 5 60 25C48 15 40 14.5 32 14.5S16 15 4 25Z;f M28.8 6H35.2V63H28.8Z',
    husbandry: 's4.6 M21 20C13 18 10 11 14 4M43 20C51 18 54 11 50 4;f M19 19H45L43 41C43 54 38 59 32 59S21 54 21 41Z;f M20 22C12 18 6 22 3 28C10 33 17 31 21 28ZM44 22C52 18 58 22 61 28C54 33 47 31 43 28Z;c @26.5,31,2.5;c @37.5,31,2.5;k2.4 M22 43Q32 37 42 43;c @28,49.5,2;c @36,49.5,2',
    archery: 's4.6 @27,37,20.5;s4.2 @27,37,10.8;f @27,37,4.2;k8 M27 37L50 14;s3.8 M27 37L55 9;f M49 5L61 -1L63 3L65 3L59 15L50 14Z',
    pottery: 'f M23 4H41V10H38V18C49 23 53 33 47 44C43 51 40 54 40 60H24C24 54 21 51 17 44C11 33 15 23 26 18V10H23Z;s3.6 M25 12C13 11 9 21 14 28M39 12C51 11 55 21 50 28;k2.6 M14 30H50M16 42H48;k2.2 M15 38l4.2 -4.6l4.2 4.6l4.2 -4.6l4.2 4.6l4.2 -4.6l4.2 4.6l4.2 -4.6l4.2 4.6',
    writing: 'f M58 3C35 5 19 20 17 44L21 48C43 46 58 30 58 3Z;k2.4 M48 14L20 45;k2 M34 29V17M41 22H53M29 34H45;s4 M21 43L10 59;s3.4 M20 60H54',
    bronze: 's5.6 M9 19C14 0 50 0 55 19;f M32 9C18 9 11 18 11 31V58H24V46L28.6 38V59H35.4V38L40 46V58H53V31C53 18 46 9 32 9Z;c M16 29C21 25.5 27 28 29 34C24 37 18 35 16 29ZM48 29C43 25.5 37 28 35 34C40 37 46 35 48 29Z',
    masonry: 'f M4 46H30V59H4Z;f M34 46H60V59H34Z;f M19 30H45V43H19Z;r-14;f M24 11H47V23H24Z',
    riding: 's9.6 M20 55C3 31 11 10 32 10S61 31 44 55;s5 M14 58H25M39 58H50;c @13.6,32,2;c @17.4,20,2;c @50.4,32,2;c @46.6,20,2;c @17,44,2;c @47,44,2;c @32,10,2',
    sailing: 'f M30 3V42H6C14 31 25 19 30 3Z;f M34 10C45 18 54 31 56 42H34Z;f M4 46H60C56 57 48 60 41 60H22C14 60 7 56 4 46Z',
    currency: 'f @23,23,18.5;k2.8 @23,23,12.6;c M18.6 18.6h8.8v8.8h-8.8Z;c @43,43,20;f @43,43,17;k2.6 @43,43,11.4;c M39 39h8v8h-8Z',
    iron: 'f M3 16H56V23C48 24 42 28 41 35C41 41 46 44 52 45V55H14V45C20 44 25 41 25 35C24 28 8 29 3 16Z;s2.6 M30 9V2M39 10L43 4M21 10L17 4',
    mathematics: 's5 M31 12L15 60M33 12L49 60;f @32,10,7;c @32,10,2.6;s3.8 M18 40C26 47 38 47 46 40',
    feudalism: 'f M6 19L20 33L32 11L44 33L58 19L53 46H11Z;f M11 50H53V58H11Z;f @6,16,4.4;f @32,8,4.6;f @58,16,4.4',
    engineering: 'f M4 60V34a28 28 0 0 1 56 0V60H44V34a12 12 0 0 0 -24 0V60Z;k2.6 M27 5L29 24M37 5L35 24M11 14L24 27M53 14L40 27M4 36H21M43 36H60M4 48H21M43 48H60',
    chivalry: 'f M8 4H56V29C56 47 43 56 32 62C21 56 8 47 8 29Z;c M28 4h8v19h20v8h-20v31h-8v-31h-20v-8h20Z',
    machinery: 'f *24,24,21,9;c @24,24,7.6;f *47,46,15.5,8;c @47,46,5',
    education: 'f M32 7L64 23L32 39L0 23Z;f M13 33V47C22 56 42 56 51 47V33L32 43Z;s3.2 M58 26V45;f @58,48,4.6',
    guilds: 's4.4 M32 8V56;s4 M10 15H54;f @32,8,5;f M17 55H47V61H17Z;s2.4 M10 15L3 37M10 15L17 37M54 15L47 37M54 15L61 37;f M0 37H20C20 47 0 47 0 37ZM44 37H64C64 47 44 47 44 37Z',
    gunpowder: 'f @27,39,21.5;f M37 11L53 27L46 34L30 18Z;s3.4 M46 18C49 9 53 14 57 9;s2.6 M58 -1V3M64 9H61M52 1L54 4M62.6 3L61 5;k3.4 M13 38C14 30 19 26 25 25',
    metallurgy: 'r28;f M8 4H44L40 28C38 36 14 36 12 28Z;s5 M8 9H-2;r0;s4.6 M44 27V46;f M25 47H63V59H25Z;k2.8 M32 53H56;f @36,40,2;f @53,38,2',
    astronomy: 'r-22;s3.8 M3 32a29 9 0 1 0 58 0a29 9 0 1 0 -58 0Z;c @32,32,18.5;f @32,32,15.5;k8.6 M3 32a29 9 0 0 0 58 0;s3.8 M3 32a29 9 0 0 0 58 0;r0;f @11,10,3.2;f @54,56,3;f @47,6,2.2',
    banking: 'f M22 4H42L37 17C52 25 59 41 54 52C50 62 14 62 10 52C5 41 12 25 27 17Z;k2.8 M24 19.5H40;c @32,40,11;f @32,40,7.6;c M29.4 37.4h5.2v5.2h-5.2Z',
    tactics: 's4.6 M10 3V62;f M12 5H56L47 18L56 31H12Z;s4.2 M20 52C28 41 39 41 48 49;f M58 58L43 55L53 44Z',
    steam: 'f M8 24H40V42H8Z;f M37 9H59V42H37Z;c M43 16H53V26H43Z;f M12 6H25L22.5 25H14.5Z;f M4 41H60V46H4Z;c @16,52,9.6;c @33,52,9.6;c @50,52,9.6;f @16,52,7.6;f @33,52,7.6;f @50,52,7.6;c @16,52,2.4;c @33,52,2.4;c @50,52,2.4',
    rifling: 'r32;f M22 26C22 12 28 3 32 -1C36 3 42 12 42 26Z;f M22 29H42V56H22Z;f M20 58.5H44V64H20Z;k2.4 M22 34H42',
    ballistics: 's4.4 M10 47C15 5 41 1 50 33;f M53 48L41 34L60 30Z;f @10,49,6.4;s4 M3 59H61',
    science: 'f M23 2H41V8H38V24L55 50C58 57 54 61 50 61H14C10 61 6 57 9 50L26 24V8H23Z;c M29.6 8H34.4V25L42 37.5H22L29.6 25Z;c @25,47,3.2;c @37,52,2.6;c @36,43.5,1.8',
    electricity: 'f M40 0L10 37H28L22 64L54 25H36Z',
    combustion: 'f M34 0C39 14 55 23 53 43C52 56 42 63 32 63S12 56 11 43C10 33 18 28 20 18C25 22 27 26 27 31C33 25 36 13 34 0Z;c M32 35C40 42 42 47 40 53C37 59 27 59 24 53C22 47 28 42 32 35Z',

    // yields and small marks
    home: 'f M32 6L62 34H53V58H38V42H26V58H11V34H2Z',
    guard: 'f M8 6H56V30C56 46 44 55 32 61C20 55 8 46 8 30Z;c M17 14H32V50C24 45.5 17 39 17 30Z',
    sleep: 's9 M14 14H48L16 50H50',
    up: 'f M32 4L58 34H42V60H22V34H6Z',
    cross: 's11 M14 14L50 50M50 14L14 50',
    person: 'f @32,17,13;f M8 60C8 40 18 34 32 34S56 40 56 60Z',
    star: 'f M32 3L40.5 23L62 25L45.5 39L50.5 60L32 49L13.5 60L18.5 39L2 25L23.5 23Z',
  };

  const YIELD_COLOR = { f: '#4c8b2f', p: '#b9601a', g: '#d9a30f', s: '#1f6fa8' };

  // Coloured drawings: [colour, path, line width (0 = fill)]. The first fills make the outline.
  const HORSE = 'M36 5L40 14C51 18 57 32 56 59H26C26 50 32 45 33 38C29 41 25 41 22 44C18 48 12 47 9 43C7 40 9 36 11 33C15 27 17 19 27 13C29 10 32 7 36 5Z';
  const PICTURES = {
    wheat: { outline: 'M32 2C40 8 40 20 38 26C44 14 54 10 60 12C61 26 54 36 44 40L42 48L46 61H18L22 48L20 40C10 36 3 26 4 12C10 10 20 14 26 26C24 20 24 8 32 2Z', parts: [
      ['#dba227', 'M4 12C10 10 20 14 26 26L29 44L20 40C10 36 3 26 4 12ZM60 12C54 10 44 14 38 26L35 44L44 40C54 36 61 26 60 12Z'],
      ['#f8d257', 'M32 2C40 8 40 20 36 44H28C24 20 24 8 32 2Z'], ['#a8741c', 'M10 17C17 21 23 29 27 40M54 17C47 21 41 29 37 40M32 8V44M26 16L32 21L38 16M26 26L32 31L38 26M27 36L32 40L37 36', 2.4],
      ['#c98f24', 'M27 44H37L46 61H18Z'], ['#a63f26', 'M23 45H41V51H23Z']] },
    cattle: { outline: 'M20 20H51C58 20 60 26 59 33L58 55H50L49 44H31L30 55H22L20 40C16 38 16 34 16 32L8 34C3 34 1 29 4 26L11 18L8 11L16 14L22 12Z', parts: [
      ['#fbf3e4', 'M20 20H51C58 20 60 26 59 33L58 55H50L49 44H31L30 55H22L20 40C16 38 16 34 16 32L8 34C3 34 1 29 4 26L11 18L8 11L16 14L22 12Z'],
      ['#7a4526', 'M29 20H43C46 29 37 35 29 28ZM52 20C60 22 60 32 59 40C52 40 50 32 52 20ZM16 14L22 12L21 21L14 22Z'],
      ['#e8a48d', 'M8 34C3 34 1 29 4 26L8 27L10 33Z'], ['#d9cdb6', 'M31 44H49V40H31Z'], [INK, '@13,23,1.8']] },
    horses: { outline: HORSE, parts: [
      ['#a2602f', HORSE], ['#c07d45', 'M27 13C17 19 15 27 11 33C9 36 7 40 9 43C14 40 20 36 24 30C28 25 30 18 27 13Z'],
      ['#4d2c18', 'M36 5L40 14C51 18 57 32 56 59H46C50 40 44 26 33 17C33 12 34 8 36 5Z'], [INK, '@27,24,2.6'], [INK, '@14,39,1.8']] },
    fish: { outline: 'M3 33C13 14 36 13 47 29L62 17V49L47 37C36 53 13 52 3 33Z', parts: [
      ['#f08a4b', 'M3 33C13 14 36 13 47 29L62 17V49L47 37C36 53 13 52 3 33Z'], ['#ffd9a8', 'M3 33C14 40 34 42 47 37C36 53 13 52 3 33Z'],
      ['#b9501f', 'M22 20C27 28 27 38 22 46', 3], ['#b9501f', 'M52 27L57 23M53 33H58M52 39L57 43', 2.4], [CREAM, '@13,29,3.8'], [INK, '@13,29,2']] },
    iron: { outline: 'M4 54L10 32L24 24L30 30L36 12L52 10L61 30L60 54Z', parts: [
      ['#565a63', 'M30 34L36 12L52 10L61 30L60 54H34Z'], ['#8d929c', 'M36 12L52 10L48 24L34 32Z'], ['#6b7079', 'M4 54L10 32L24 24L38 34L42 54Z'],
      ['#a4a9b2', 'M10 32L24 24L26 36L12 42Z'], ['#c4602f', 'M46 34L55 31L54 41L45 44ZM18 45L29 42L31 50L20 51Z'], ['#e58a4c', 'M46 34L55 31L53 34L47 38ZM18 45L29 42L27 45L20 48Z']] },
    stone: { outline: 'M3 38L16 31L20 14L38 6L55 15V30L61 38V54L40 60L4 54Z', parts: [
      ['#efe9da', 'M20 14L38 6L55 15L37 23Z'], ['#cfc7b4', 'M20 14L37 23V40L20 32Z'], ['#a89f8b', 'M55 15L37 23V40L55 31Z'],
      ['#f3eee1', 'M3 38L17 31L35 39L21 46Z'], ['#d2cab8', 'M3 38L21 46V60L3 53Z'], ['#aaa18d', 'M35 39L21 46V60L35 54Z'],
      ['#e9e2d2', 'M35 41L49 33L61 38L48 45Z'], ['#c6beab', 'M35 41L48 45V60L35 55Z'], ['#9f9681', 'M61 38L48 45V60L61 54Z']] },
    goldore: { outline: 'M4 55L12 33L26 18L44 14L56 32L61 55Z', parts: [
      ['#7c6448', 'M4 55L12 33L26 18L44 14L56 32L61 55Z'], ['#a0855f', 'M12 33L26 18L44 14L36 28L20 38Z'],
      ['#f6c52e', 'M24 26L33 20L39 26L33 34L25 33ZM40 36L49 33L54 41L47 47L40 44ZM16 43L25 39L31 46L25 52L17 51Z'],
      ['#fff0a6', 'M26 26L33 21L35 25L29 29ZM42 37L48 35L49 38L44 40ZM18 44L24 41L26 44L20 47Z']] },
    gems: { outline: 'M16 16L32 5L48 16L46 26L61 34L58 47L46 59L32 50L18 59L6 47L3 34L18 26Z', parts: [
      ['#d0304f', 'M18 16L25 8H39L46 16L32 34Z'], ['#f58a9c', 'M18 16L25 8H32L27 16Z'], ['#ee5f79', 'M27 16H37L32 34Z'],
      ['#1c8f63', 'M4 36L10 29H23L29 36L17 56Z'], ['#7fdbb2', 'M4 36L10 29H17L12 36Z'], ['#42b98a', 'M12 36H21L17 56Z'],
      ['#2a62b8', 'M35 36L41 29H54L60 36L47 56Z'], ['#94bdf2', 'M35 36L41 29H48L43 36Z'], ['#5a90dc', 'M43 36H52L47 56Z']] },
  };

  const pathCache = new Map();
  function path(d) {
    let p = pathCache.get(d);
    if (!p) {
      const full = d
        .replace(/@(-?[\d.]+),(-?[\d.]+),([\d.]+)/g, (_, x, y, r) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`)
        .replace(/\*([\d.]+),([\d.]+),([\d.]+),(\d+)/g, (_, x, y, r, n) => {
          const pts = [];
          for (let i = 0; i < n; i++) for (const [a, k] of [[-0.3, 0.74], [-0.17, 1], [0.17, 1], [0.3, 0.74]]) {
            const t = (i + a) / n * TAU;
            pts.push(`${(+x + Math.cos(t) * r * k).toFixed(2)} ${(+y + Math.sin(t) * r * k).toFixed(2)}`);
          }
          return 'M' + pts.join('L') + 'Z';
        });
      pathCache.set(d, p = new Path2D(full));
    }
    return p;
  }

  // Draws a glyph centred on (x, y), `size` wide.
  function glyph(ctx, id, x, y, size, color, cut) {
    ctx.save();
    ctx.translate(x, y); ctx.scale(size / 64, size / 64); ctx.translate(-32, -32);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    let turned = false;
    for (const part of GLYPHS[id].split(';')) {
      const m = /^([a-z])(-?[\d.]*) ?(.*)$/.exec(part), op = m[1], n = +m[2];
      if (op === 'r') {
        if (turned) ctx.restore();
        ctx.save(); turned = true;
        ctx.translate(32, 32); ctx.rotate(n * Math.PI / 180); ctx.translate(-32, -32);
        continue;
      }
      const p = path(m[3]);
      if (op === 'f' || op === 'c') { ctx.fillStyle = op === 'f' ? color : cut; ctx.fill(p); }
      else { ctx.strokeStyle = op === 's' ? color : cut; ctx.lineWidth = n; ctx.stroke(p); }
    }
    if (turned) ctx.restore();
    ctx.restore();
  }

  function picture(ctx, id, x, y, size) {
    const pic = PICTURES[id];
    ctx.save();
    ctx.translate(x, y); ctx.scale(size / 64, size / 64); ctx.translate(-32, -32);
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    ctx.lineWidth = 11; ctx.strokeStyle = 'rgba(255,246,223,.9)'; ctx.stroke(path(pic.outline));
    ctx.lineWidth = 4.5; ctx.strokeStyle = '#3f2d1b'; ctx.stroke(path(pic.outline));
    for (const [c, d, w] of pic.parts) {
      if (w) { ctx.lineWidth = w; ctx.strokeStyle = c; ctx.stroke(path(d)); } else { ctx.fillStyle = c; ctx.fill(path(d)); }
    }
    ctx.restore();
  }

  /* ---------- Yields: corn, gear, coins, flask ---------- */

  const GEAR = (() => {
    let d = '';
    for (let i = 0; i < 40; i++) {             // 10 teeth, 4 corners each
      const a = (i + 0.5) * TAU / 40, r = i % 4 < 2 ? 30 : 23.5;
      d += (i ? 'L' : 'M') + (32 + Math.cos(a) * r).toFixed(2) + ' ' + (32 + Math.sin(a) * r).toFixed(2);
    }
    return d + 'Z';
  })();
  const YIELD_ART = {
    f(g, ink, grad) {
      g.translate(32, 32); g.rotate(0.56); g.translate(-32, -33);
      const cob = 'M32 0C43 2 47 16 46 30L43 48H21L18 30C17 16 21 2 32 0Z';
      const left = 'M33 65C12 62 2 44 6 20C18 26 28 40 33 65Z', right = 'M31 65C52 62 62 44 58 20C46 26 36 40 31 65Z', front = 'M32 66C18 56 19 42 31 29C45 42 46 56 32 66Z';
      for (const d of [cob, left, right, front]) ink(d);
      grad(cob, 18, 0, 46, 10, '#ffe45c', '#f2a516');
      g.save(); g.clip(path(cob)); g.strokeStyle = 'rgba(176,98,8,.62)'; g.lineWidth = 1.7;
      g.stroke(path('M25 0V50M32 0V50M39 0V50M16 8H48M16 15H48M16 22H48M16 29H48M16 36H48M16 43H48')); g.restore();
      grad(left, 6, 20, 32, 60, '#a5dc45', '#4b9a1f');
      grad(right, 58, 20, 32, 60, '#7cc332', '#2f7a18');
      grad(front, 20, 34, 44, 62, '#b9e85a', '#4f9f22');
      g.strokeStyle = 'rgba(30,84,14,.55)'; g.lineWidth = 2; g.stroke(path('M32 36V58M13 30C20 38 26 48 29 58M51 30C44 38 38 48 35 58'));
    },
    p(g, ink, grad) {
      ink(GEAR);
      grad(GEAR, 12, 6, 50, 60, '#ffc27a', '#9a4c14');
      g.lineWidth = 5; g.strokeStyle = 'rgba(255,222,160,.75)'; g.stroke(path('@32,32,18.5'));
      g.lineWidth = 2; g.strokeStyle = 'rgba(96,42,8,.55)'; g.stroke(path('@32,32,22'));
      g.fillStyle = '#4a2208'; g.fill(path('@32,32,11.5'));
      g.lineWidth = 2; g.strokeStyle = '#ffd79a'; g.stroke(path('M22 38A11.5 11.5 0 0 0 43 35'));
    },
    g(g, ink, grad) {
      const under = 'M5 43C5 36 17 32 31 32S59 37 59 44V51C59 58 46 62 32 62S5 58 5 51Z', coin = '@34,24,22';
      ink(under); ink(coin);
      grad(under, 5, 40, 59, 58, '#ffd84a', '#a86f06');
      g.lineWidth = 2.4; g.strokeStyle = 'rgba(112,70,0,.7)'; g.stroke(path('M5 47C9 54 20 56 32 56S55 54 59 47'));
      ink(coin, 2.6);
      grad(coin, 20, 6, 48, 44, '#fff09a', '#d79a12');
      g.lineWidth = 2.4; g.strokeStyle = 'rgba(150,96,4,.85)'; g.stroke(path('@34,24,16'));
      g.fillStyle = 'rgba(150,96,4,.9)'; g.fill(path('M34 12L37 20.500H45.500L38.500 25.500L41.300 34L34 28.800L26.700 34L29.500 25.500L22.500 20.500H31Z'));
      g.lineWidth = 3; g.strokeStyle = '#fffbe0'; g.stroke(path('M17 17C19 11 24 7 29 6'));
    },
    s(g, ink, grad) {
      const glass = 'M24 3H40V21C49 24 55 32 55 41C55 53 45 62 32 62S9 53 9 41C9 32 15 24 24 21Z';
      ink(glass); ink('M21 4H43', 9);
      grad(glass, 14, 6, 50, 60, '#e4f7ff', '#8cc9ee');
      g.save(); g.clip(path(glass)); grad('M5 40C14 34 22 45 32 40S50 35 60 40V66H5Z', 10, 36, 48, 64, '#4fd8ff', '#0a62c4');
      g.fillStyle = 'rgba(255,255,255,.75)'; g.fill(path('@25,50,2.8')); g.fill(path('@38,53,2')); g.fill(path('@34,46,1.8')); g.restore();
      g.lineWidth = 4.5; g.strokeStyle = '#d2effc'; g.stroke(path('M21 4H43'));
      g.lineWidth = 3.4; g.strokeStyle = 'rgba(255,255,255,.95)'; g.stroke(path('M16 37C17 31 21 28 25 26'));
    },
  };
  const YIELD_INK = { f: '#1f3d0d', p: '#43200a', g: '#553400', s: '#0b2f5c' };
  // Drawn centred on (x, y), `size` wide.
  function yieldArt(ctx, k, x, y, size) {
    ctx.save();
    ctx.translate(x, y); ctx.scale(size / 72, size / 72); ctx.translate(-32, -32);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    const ink = (d, w) => { ctx.lineWidth = w || 6; ctx.strokeStyle = YIELD_INK[k]; ctx.stroke(path(d)); };
    const grad = (d, x0, y0, x1, y1, a, b) => { const g = ctx.createLinearGradient(x0, y0, x1, y1); g.addColorStop(0, a); g.addColorStop(1, b); ctx.fillStyle = g; ctx.fill(path(d)); };
    YIELD_ART[k](ctx, ink, grad);
    ctx.restore();
  }

  /* ---------- Tokens and UI icons ---------- */

  const ROUND = { civilian: 1, recon: 1 };
  function tokenShape(ctx, round, r) {
    ctx.beginPath();
    if (round) ctx.arc(0, 0, r, 0, TAU);
    else {
      ctx.moveTo(-r * 0.94, -r * 0.86);
      ctx.quadraticCurveTo(0, -r * 1.06, r * 0.94, -r * 0.86);
      ctx.lineTo(r * 0.94, r * 0.16);
      ctx.bezierCurveTo(r * 0.9, r * 0.66, r * 0.42, r * 0.9, 0, r * 1.06);
      ctx.bezierCurveTo(-r * 0.42, r * 0.9, -r * 0.9, r * 0.66, -r * 0.94, r * 0.16);
      ctx.closePath();
    }
  }
  // Token of `d` px across, centred on (0, 0).
  function paintToken(ctx, type, d, main, accent, flat) {
    const round = !!ROUND[DATA.UNITS[type].cls], r = d / 2 * 0.9;
    if (!flat) {
      ctx.save(); ctx.translate(d * 0.025, d * 0.07); ctx.fillStyle = 'rgba(30,20,10,.38)'; tokenShape(ctx, round, r * 1.02); ctx.fill(); ctx.restore();
    }
    tokenShape(ctx, round, r); ctx.fillStyle = CREAM; ctx.fill();
    ctx.lineWidth = Math.max(1, d * 0.03); ctx.strokeStyle = 'rgba(47,36,24,.75)'; ctx.stroke();
    const k = r * 0.9;
    tokenShape(ctx, round, k); ctx.fillStyle = main; ctx.fill();
    ctx.save(); ctx.clip();
    const g = ctx.createLinearGradient(-k, -k, k * 0.7, k);
    g.addColorStop(0, 'rgba(255,255,255,.26)'); g.addColorStop(0.5, 'rgba(255,255,255,0)'); g.addColorStop(1, 'rgba(0,0,0,.24)');
    ctx.fillStyle = g; ctx.fillRect(-r, -r * 1.1, r * 2, r * 2.2);
    ctx.restore();
    tokenShape(ctx, round, r * 0.83); ctx.lineWidth = Math.max(0.8, d * 0.022); ctx.strokeStyle = accent; ctx.stroke();
    glyph(ctx, type, 0, round ? 0 : -r * 0.07, r * (round ? 1.24 : 1.28), '#fff', main);
  }

  const iconCache = new Map();
  function paintIcon(ctx, id, s) {
    const [kind, name] = id.includes(':') ? id.split(':') : ['', id];
    const c = s / 2;
    const badge = (color, shape) => {
      ctx.beginPath();
      const r = s * 0.47;
      if (shape === 'circle') ctx.arc(c, c, r, 0, TAU);
      else if (shape === 'square') {
        const q = s * 0.17; ctx.moveTo(c - r + q, c - r);
        ctx.arcTo(c + r, c - r, c + r, c + r, q); ctx.arcTo(c + r, c + r, c - r, c + r, q);
        ctx.arcTo(c - r, c + r, c - r, c - r, q); ctx.arcTo(c - r, c - r, c + r, c - r, q); ctx.closePath();
      } else for (let i = 0; i < 8; i++) { const a = (i + 0.5) * TAU / 8; ctx.lineTo(c + Math.cos(a) * r * 1.06, c + Math.sin(a) * r * 1.06); }
      ctx.closePath(); ctx.fillStyle = color; ctx.fill();
      const g = ctx.createLinearGradient(0, 0, s * 0.8, s);
      g.addColorStop(0, 'rgba(255,255,255,.22)'); g.addColorStop(0.5, 'rgba(255,255,255,0)'); g.addColorStop(1, 'rgba(0,0,0,.2)');
      ctx.fillStyle = g; ctx.fill();
      glyph(ctx, name, c, c, s * 0.62, CREAM, color);
    };
    if (YIELD_COLOR[name]) yieldArt(ctx, name, c, c, s);
    else if (DATA.UNITS[name]) { ctx.translate(c, c * 0.98); paintToken(ctx, name, s * 1.02, '#4a3c2d', '#c9b68a', true); }
    else if (DATA.BUILDINGS[name]) badge('#97532a', 'square');
    else if (DATA.WONDERS[name]) badge('#9a7414', 'octagon');
    else if (DATA.TECHS[name] && kind !== 'res') badge('#2a6188', 'circle');
    else if (PICTURES[name]) picture(ctx, name, c, c, s * 0.84);
    else if (GLYPHS[name]) glyph(ctx, name, c, c, s * 0.8, INK, CREAM);
  }
  // A new canvas each time (so that it can sit in several places of the page), copied from a cached picture.
  function icon(id, size) {
    const dpr = Math.min(2, root.devicePixelRatio || 1), px = Math.round(size * dpr), key = id + '|' + px;
    let src = iconCache.get(key);
    if (!src) {
      src = makeCanvas(px, px);
      paintIcon(src.getContext('2d'), String(id), px);
      iconCache.set(key, src);
    }
    const c = makeCanvas(px, px);
    c.getContext('2d').drawImage(src, 0, 0);
    c.style.width = c.style.height = size + 'px';
    c.setAttribute('aria-hidden', 'true');
    return c;
  }

  /* ---------- Hex geometry ---------- */

  const CENTER = []; for (let i = 0; i < N; i++) CENTER.push(HEX.center(i));
  const VX = [0, Q3 / 2, Q3 / 2, 0, -Q3 / 2, -Q3 / 2], VY = [-1, -0.5, 0.5, 1, 0.5, -0.5];
  // Edge e runs from corner e to corner e+1: 0 NE, 1 E, 2 SE, 3 SW, 4 W, 5 NW.
  function across(i, e) {
    const c = HEX.col(i), r = HEX.row(i), o = r & 1;
    const [dc, dr] = [[o, -1], [1, 0], [o, 1], [o - 1, 1], [-1, 0], [o - 1, -1]][e];
    return HEX.at(c + dc, r + dr);
  }
  const MAP = { x0: -Q3 / 2, y0: -1, x1: Q3 * (W - 0.5) + Q3 / 2, y1: 1.5 * (H - 1) + 1 };
  const M = 1.15; // paper margin around the map
  const SHEET = { x: MAP.x0 - M, y: MAP.y0 - M, w: MAP.x1 - MAP.x0 + 2 * M, h: MAP.y1 - MAP.y0 + 2 * M };

  // Slightly wobbly edges, shared by both tiles, so the tiles look cut out by hand.
  const EDGES = [];
  (function () {
    const memo = new Map();
    const corner = (x, y) => {
      const s = seeded(Math.round(x * 40) * 7919 + Math.round(y * 40) * 104729 + 17);
      return [x + (s() - 0.5) * 0.07, y + (s() - 0.5) * 0.07];
    };
    for (let i = 0; i < N; i++) {
      const c = CENTER[i], list = [];
      for (let e = 0; e < 6; e++) {
        const f = (e + 1) % 6;
        const ax = c.x + VX[e], ay = c.y + VY[e], bx = c.x + VX[f], by = c.y + VY[f];
        const key = Math.round((ax + bx) * 20) + ',' + Math.round((ay + by) * 20);
        let pts = memo.get(key);
        if (pts) pts = pts.slice().reverse();
        else {
          const a = corner(ax, ay), b = corner(bx, by), r = seeded(Math.round((ax + bx) * 20) * 31 + Math.round((ay + by) * 20) * 6151 + 5);
          pts = [a];
          for (let k = 1; k <= 4; k++) {
            const t = k / 5, d = (r() - 0.5) * 0.11;
            pts.push([a[0] + (b[0] - a[0]) * t - (b[1] - a[1]) * d, a[1] + (b[1] - a[1]) * t + (b[0] - a[0]) * d]);
          }
          pts.push(b); memo.set(key, pts);
        }
        list.push(pts);
      }
      EDGES.push(list);
    }
  })();
  function traceEdge(ctx, pts, move) {
    if (move) ctx.moveTo(pts[0][0], pts[0][1]);
    for (let k = 1; k < 4; k++) ctx.quadraticCurveTo(pts[k][0], pts[k][1], (pts[k][0] + pts[k + 1][0]) / 2, (pts[k][1] + pts[k + 1][1]) / 2);
    ctx.quadraticCurveTo(pts[4][0], pts[4][1], pts[5][0], pts[5][1]);
  }
  function traceTile(ctx, i) {
    EDGES[i].forEach((pts, e) => traceEdge(ctx, pts, e === 0));
    ctx.closePath();
  }
  function traceHex(ctx, i, s) {
    const c = CENTER[i];
    for (let k = 0; k < 6; k++) ctx[k ? 'lineTo' : 'moveTo'](c.x + VX[k] * s, c.y + VY[k] * s);
    ctx.closePath();
  }
  // A band of width w2-w1 along the inside of the outline of a set of tiles.
  function outlineBand(has, w1, w2) {
    const p = new Path2D(), inward = (c, k, prevOut, nextOut, w) => {
      const x = c.x + VX[k], y = c.y + VY[k];
      if (prevOut && nextOut) { const s = 1 - w / (Q3 / 2); return [c.x + VX[k] * s, c.y + VY[k] * s]; }
      const o = prevOut ? (k + 1) % 6 : (k + 5) % 6, d = w / (Q3 / 2);
      return [x + (VX[o] - VX[k]) * d, y + (VY[o] - VY[k]) * d];
    };
    for (let i = 0; i < N; i++) {
      if (!has(i)) continue;
      const c = CENTER[i], out = [];
      for (let e = 0; e < 6; e++) { const j = across(i, e); out.push(j < 0 || !has(j)); }
      for (let e = 0; e < 6; e++) {
        if (!out[e]) continue;
        const f = (e + 1) % 6, before = out[(e + 5) % 6], after = out[f];
        const pts = [inward(c, e, before, true, w1), inward(c, f, true, after, w1), inward(c, f, true, after, w2), inward(c, e, before, true, w2)];
        pts.forEach((q, k) => p[k ? 'lineTo' : 'moveTo'](q[0], q[1]));
        p.closePath();
      }
    }
    return p;
  }

  /* ---------- Terrain painting ---------- */

  const LAND = {
    grass: { base: '#93b151', light: '#adc76b', dark: '#7c9a41', deep: '#5d7a30' },
    plains: { base: '#cdb457', light: '#e0cb78', dark: '#b39a45', deep: '#8f7831' },
    desert: { base: '#ecd49b', light: '#f8e7bd', dark: '#d9b978', deep: '#b98f52' },
    tundra: { base: '#c2c6b3', light: '#dfe2d5', dark: '#a6ab95', deep: '#80866f' },
    mountain: { base: '#aca189', light: '#c2b89f', dark: '#8f846d', deep: '#6b614e' },
  };
  const isWater = t => t.t === 'water';

  function blob(ctx, x, y, rx, ry, a) { ctx.beginPath(); ctx.ellipse(x, y, rx, ry, a || 0, 0, TAU); ctx.fill(); }

  function ground(ctx, t, i) {
    const r = seeded(i + 11), c = CENTER[i], pal = LAND[t.t];
    ctx.fillStyle = pal.base; ctx.fillRect(c.x - 1, c.y - 1.1, 2, 2.2);
    for (let k = 0; k < 9; k++) {
      ctx.globalAlpha = 0.16 + r() * 0.22; ctx.fillStyle = r() < 0.5 ? pal.light : pal.dark;
      blob(ctx, c.x + (r() - 0.5) * 1.6, c.y + (r() - 0.5) * 1.8, 0.14 + r() * 0.3, 0.06 + r() * 0.12, -0.35 + r() * 0.3);
    }
    ctx.globalAlpha = 1;
    ctx.lineCap = 'round';
    if (t.t === 'grass' || t.t === 'plains') {
      const n = t.t === 'grass' ? 9 : 15;
      for (let k = 0; k < n; k++) {
        const x = c.x + (r() - 0.5) * 1.5, y = c.y + (r() - 0.5) * 1.6, s = 0.05 + r() * 0.045;
        ctx.strokeStyle = k % 3 ? pal.deep : pal.light; ctx.globalAlpha = 0.55; ctx.lineWidth = 0.018;
        ctx.beginPath(); ctx.moveTo(x - s * 0.7, y - s * 0.8); ctx.quadraticCurveTo(x - s * 0.2, y - s * 0.4, x, y);
        ctx.moveTo(x, y - s * 1.3); ctx.lineTo(x, y); ctx.moveTo(x + s * 0.8, y - s * 0.9); ctx.quadraticCurveTo(x + s * 0.2, y - s * 0.4, x, y); ctx.stroke();
      }
      if (t.t === 'grass' && !t.f && r() < 0.6) for (let k = 0; k < 5; k++) {
        ctx.globalAlpha = 0.95; ctx.fillStyle = k % 2 ? '#fff4d0' : '#f2c84b'; blob(ctx, c.x - 0.3 + r() * 0.9, c.y - 0.6 + r() * 1.1, 0.02, 0.02);
      }
    } else if (t.t === 'desert') {
      for (let k = 0; k < 4; k++) {
        const x = c.x - 0.75 + r() * 0.8, y = c.y - 0.62 + k * 0.36 + r() * 0.1, w = 0.45 + r() * 0.35;
        ctx.globalAlpha = 0.6; ctx.lineWidth = 0.035; ctx.strokeStyle = pal.dark;
        ctx.beginPath(); ctx.moveTo(x, y); ctx.quadraticCurveTo(x + w * 0.35, y - 0.17, x + w * 0.62, y); ctx.quadraticCurveTo(x + w * 0.8, y + 0.06, x + w, y + 0.01); ctx.stroke();
        ctx.globalAlpha = 0.8; ctx.lineWidth = 0.022; ctx.strokeStyle = pal.light;
        ctx.beginPath(); ctx.moveTo(x + 0.02, y - 0.035); ctx.quadraticCurveTo(x + w * 0.35, y - 0.2, x + w * 0.6, y - 0.03); ctx.stroke();
      }
      ctx.fillStyle = pal.deep; ctx.globalAlpha = 0.5;
      for (let k = 0; k < 10; k++) blob(ctx, c.x + (r() - 0.5) * 1.5, c.y + (r() - 0.5) * 1.6, 0.012, 0.01);
      if (!t.f && !t.r && r() < 0.5) cactus(ctx, c.x + 0.36 + r() * 0.15, c.y - 0.12 + r() * 0.25, 0.3);
    } else if (t.t === 'tundra') {
      for (let k = 0; k < 5; k++) {
        const x = c.x + (r() - 0.5) * 1.3, y = c.y + (r() - 0.5) * 1.4, s = 0.13 + r() * 0.17;
        ctx.globalAlpha = 0.5; ctx.fillStyle = pal.dark; blob(ctx, x + 0.02, y + 0.03, s, s * 0.42);
        ctx.globalAlpha = 0.95; ctx.fillStyle = '#f8f8f1'; blob(ctx, x, y, s, s * 0.4); blob(ctx, x + s * 0.5, y + 0.02, s * 0.6, s * 0.3);
      }
      ctx.globalAlpha = 0.6; ctx.fillStyle = '#8f9368';
      for (let k = 0; k < 7; k++) blob(ctx, c.x + (r() - 0.5) * 1.5, c.y + (r() - 0.5) * 1.6, 0.045, 0.022);
    }
    ctx.globalAlpha = 1;
  }

  function cactus(ctx, x, y, s) {
    ctx.fillStyle = 'rgba(110,80,40,.35)'; blob(ctx, x + s * 0.25, y + s * 0.03, s * 0.4, s * 0.1);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    const line = () => { ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, y - s); ctx.moveTo(x, y - s * 0.4); ctx.lineTo(x - s * 0.32, y - s * 0.42); ctx.lineTo(x - s * 0.32, y - s * 0.72); ctx.moveTo(x, y - s * 0.3); ctx.lineTo(x + s * 0.3, y - s * 0.32); ctx.lineTo(x + s * 0.3, y - s * 0.58); ctx.stroke(); };
    ctx.strokeStyle = '#4f7440'; ctx.lineWidth = s * 0.2; line();
    ctx.save(); ctx.translate(-s * 0.035, -s * 0.02); ctx.strokeStyle = '#86ab62'; ctx.lineWidth = s * 0.07; line(); ctx.restore();
  }

  function mound(ctx, x, y, w, h, pal, r) {
    ctx.fillStyle = 'rgba(60,44,20,.2)'; blob(ctx, x + w * 0.16, y + 0.015, w * 1.02, h * 0.16);
    const shape = () => { ctx.beginPath(); ctx.moveTo(x - w, y); ctx.bezierCurveTo(x - w * 0.62, y - h * 0.12, x - w * 0.5, y - h, x - w * 0.02, y - h); ctx.bezierCurveTo(x + w * 0.48, y - h, x + w * 0.6, y - h * 0.15, x + w, y); ctx.quadraticCurveTo(x, y + h * 0.16, x - w, y); };
    const g = ctx.createLinearGradient(x - w * 0.6, y - h, x + w * 0.7, y);
    g.addColorStop(0, pal.light); g.addColorStop(0.45, pal.base); g.addColorStop(1, pal.deep);
    shape(); ctx.fillStyle = g; ctx.fill();
    ctx.save(); ctx.clip();
    ctx.strokeStyle = pal.deep; ctx.lineCap = 'round'; ctx.globalAlpha = 0.5; ctx.lineWidth = 0.02;
    for (let k = 0; k < 4; k++) {
      const u = 0.1 + k * 0.2 + r() * 0.06;
      ctx.beginPath(); ctx.moveTo(x + w * u * 0.55, y - h * (0.92 - u * 0.5)); ctx.quadraticCurveTo(x + w * (u + 0.12), y - h * 0.45, x + w * (u + 0.18), y - h * 0.12); ctx.stroke();
    }
    ctx.restore();
    ctx.globalAlpha = 0.75; ctx.strokeStyle = pal.deep; ctx.lineWidth = 0.022;
    ctx.beginPath(); ctx.moveTo(x - w, y); ctx.bezierCurveTo(x - w * 0.62, y - h * 0.12, x - w * 0.5, y - h, x - w * 0.02, y - h); ctx.bezierCurveTo(x + w * 0.48, y - h, x + w * 0.6, y - h * 0.15, x + w, y); ctx.stroke();
    ctx.globalAlpha = 1;
  }

  function hills(ctx, t, i) {
    const r = seeded(i + 501), c = CENTER[i], pal = LAND[t.t], j = () => (r() - 0.5) * 0.1;
    const flip = r() < 0.5 ? -1 : 1;
    mound(ctx, c.x - flip * 0.3 + j(), c.y - 0.16 + j(), 0.4, 0.4 + r() * 0.08, pal, r);
    mound(ctx, c.x + flip * 0.32 + j(), c.y - 0.04 + j(), 0.42, 0.34 + r() * 0.08, pal, r);
    if (!t.r) mound(ctx, c.x - 0.28 + j(), c.y + 0.4 + j() * 0.5, 0.4, 0.31 + r() * 0.07, pal, r);
    mound(ctx, c.x + 0.27 + j(), c.y + 0.5 + j() * 0.5, 0.36, 0.28 + r() * 0.07, pal, r);
  }

  function leafTree(ctx, x, y, s, r, dry) {
    const tone = dry ? ['#6d7a2c', '#8b9a3d', '#adb858'] : ['#3f6a33', '#57883f', '#7caa53'];
    ctx.fillStyle = 'rgba(40,40,15,.28)'; blob(ctx, x + s * 0.28, y + s * 0.02, s * 0.52, s * 0.17);
    ctx.fillStyle = '#6b4a2b'; ctx.fillRect(x - s * 0.06, y - s * 0.35, s * 0.12, s * 0.37);
    ctx.fillStyle = tone[0]; blob(ctx, x, y - s * 0.62, s * 0.44, s * 0.42); blob(ctx, x + s * 0.2, y - s * 0.45, s * 0.3, s * 0.25); blob(ctx, x - s * 0.22, y - s * 0.44, s * 0.28, s * 0.24);
    ctx.fillStyle = tone[1]; blob(ctx, x - s * 0.07, y - s * 0.68, s * 0.34, s * 0.32); blob(ctx, x - s * 0.24, y - s * 0.48, s * 0.18, s * 0.15);
    ctx.fillStyle = tone[2]; blob(ctx, x - s * 0.15, y - s * 0.79, s * 0.17, s * 0.13); blob(ctx, x + s * (0.02 + r() * 0.1), y - s * 0.62, s * 0.07, s * 0.05);
  }
  function pine(ctx, x, y, s, snowy) {
    ctx.fillStyle = 'rgba(30,36,20,.28)'; blob(ctx, x + s * 0.25, y + s * 0.02, s * 0.42, s * 0.13);
    ctx.fillStyle = '#5b4028'; ctx.fillRect(x - s * 0.05, y - s * 0.2, s * 0.1, s * 0.22);
    for (let k = 0; k < 3; k++) {
      const w = s * (0.4 - k * 0.09), b = y - s * (0.14 + k * 0.28), t = b - s * 0.46;
      ctx.fillStyle = '#2f5740'; ctx.beginPath(); ctx.moveTo(x, t); ctx.lineTo(x + w, b); ctx.quadraticCurveTo(x, b + s * 0.1, x - w, b); ctx.closePath(); ctx.fill();
      ctx.fillStyle = snowy ? '#e9efe6' : '#578a5c'; ctx.beginPath(); ctx.moveTo(x, t); ctx.lineTo(x - w, b); ctx.quadraticCurveTo(x - w * 0.5, b + s * 0.05, x - w * 0.22, b - s * 0.02); ctx.closePath(); ctx.fill();
    }
  }
  function forest(ctx, t, i) {
    const r = seeded(i + 907), c = CENTER[i], spots = [];
    const rows = [[-0.42, 2], [-0.16, 4], [0.14, 4], [0.46, 3], [0.7, 2]];
    rows.forEach(([y, n], k) => {
      for (let q = 0; q < n; q++) {
        const x = (q - (n - 1) / 2) * 0.4 + (k % 2 ? 0.06 : -0.04) + (r() - 0.5) * 0.14, yy = y + (r() - 0.5) * 0.12;
        if (t.r && x < 0.02 && yy > 0.08) continue;
        spots.push([x, yy, r(), r()]);
      }
    });
    spots.sort((a, b) => a[1] - b[1]);
    for (const [x, y, a, b] of spots) {
      const s = 0.36 + a * 0.12;
      if (t.t === 'tundra' || b < 0.24) pine(ctx, c.x + x, c.y + y, s * 1.12, t.t === 'tundra');
      else leafTree(ctx, c.x + x, c.y + y, s, r, t.t === 'plains' || t.t === 'desert');
    }
  }

  function peak(ctx, x, y, w, h, r, tone) {
    const tx = x + (r() - 0.5) * w * 0.2, ty = y - h;
    const L = [[x - w, y], [x - w * 0.66, y - h * (0.36 + r() * 0.06)], [x - w * 0.42, y - h * (0.5 + r() * 0.06)], [x - w * 0.2, y - h * (0.8 + r() * 0.05)]];
    const R = [[x + w * 0.2, y - h * (0.78 + r() * 0.05)], [x + w * 0.4, y - h * (0.52 + r() * 0.05)], [x + w * 0.7, y - h * (0.3 + r() * 0.05)], [x + w, y]];
    const ridge = [[tx + w * 0.07, y - h * 0.74], [tx - w * 0.05, y - h * 0.52], [tx + w * 0.12, y - h * 0.28], [tx + w * 0.02, y + h * 0.09]];
    const foot = [[x + w * 0.72, y + h * 0.05], [x + w * 0.36, y + h * 0.015], [tx + w * 0.02, y + h * 0.09]], footL = [[x - w * 0.4, y + h * 0.03], [x - w * 0.74, y + h * 0.055]];
    const poly = pts => { ctx.beginPath(); pts.forEach((p, k) => ctx[k ? 'lineTo' : 'moveTo'](p[0], p[1])); ctx.closePath(); };
    ctx.fillStyle = 'rgba(50,38,22,.25)'; blob(ctx, x + w * 0.2, y + 0.01, w * 1.05, h * 0.09);
    ctx.lineJoin = 'round';
    poly([...L, [tx, ty], ...R, ...foot, ...footL]); ctx.fillStyle = tone[1]; ctx.fill();
    poly([...L, [tx, ty], ...ridge, ...footL]); ctx.fillStyle = tone[0]; ctx.fill();
    // Facets
    poly([L[1], L[2], [tx - w * 0.25, y - h * 0.3], [x - w * 0.55, y]]); ctx.fillStyle = 'rgba(255,248,225,.2)'; ctx.fill();
    poly([ridge[1], R[1], [x + w * 0.45, y - h * 0.18], ridge[2]]); ctx.fillStyle = 'rgba(40,30,30,.16)'; ctx.fill();
    // Snow
    const s1 = y - h * 0.62;
    poly([L[3], [tx, ty], ridge[0], [tx + w * 0.01, s1 + h * 0.02], [tx - w * 0.1, s1 - h * 0.05], [tx - w * 0.17, s1 + h * 0.05], [L[3][0] - w * 0.1, y - h * 0.65]]); ctx.fillStyle = '#fffdf4'; ctx.fill();
    poly([[tx, ty], R[0], [R[0][0] + w * 0.08, y - h * 0.66], [tx + w * 0.2, s1 - h * 0.02], [tx + w * 0.12, s1 + h * 0.06], ridge[0]]); ctx.fillStyle = '#c9d2d8'; ctx.fill();
    ctx.beginPath(); [...L, [tx, ty], ...R].forEach((p, k) => ctx[k ? 'lineTo' : 'moveTo'](p[0], p[1])); ctx.strokeStyle = 'rgba(58,44,34,.65)'; ctx.lineWidth = 0.022; ctx.stroke();
  }
  function mountains(ctx, i) {
    const r = seeded(i + 1301), c = CENTER[i], flip = r() < 0.5 ? -1 : 1;
    const back = ['#a79c8c', '#786d66'], front = ['#b5a68d', '#7a6a5d'];
    peak(ctx, c.x - flip * 0.38, c.y + 0.16, 0.42, 0.78 + r() * 0.12, r, back);
    peak(ctx, c.x + flip * 0.4, c.y + 0.24, 0.4, 0.66 + r() * 0.12, r, back);
    peak(ctx, c.x + flip * 0.02, c.y + 0.56, 0.62, 1.16 + r() * 0.14, r, front);
    const pal = LAND.mountain;
    for (let k = 0; k < 6; k++) {
      const x = c.x + (r() - 0.5) * 1.1, y = c.y + 0.56 + r() * 0.2, s = 0.05 + r() * 0.05;
      ctx.fillStyle = pal.deep; blob(ctx, x + 0.012, y + 0.012, s, s * 0.6); ctx.fillStyle = pal.light; blob(ctx, x, y, s * 0.85, s * 0.48);
    }
  }

  function waves(ctx, i, deep) {
    const r = seeded(i + 77), c = CENTER[i];
    ctx.lineCap = 'round'; ctx.lineWidth = 0.028;
    for (let k = 0; k < 4; k++) {
      const x = c.x - 0.62 + r() * 0.9, y = c.y - 0.6 + k * 0.36 + r() * 0.12, s = 0.09 + r() * 0.04;
      ctx.strokeStyle = deep ? 'rgba(190,226,226,.34)' : 'rgba(235,250,242,.5)';
      ctx.beginPath(); ctx.moveTo(x, y);
      ctx.quadraticCurveTo(x + s * 0.5, y - s * 0.9, x + s, y); ctx.quadraticCurveTo(x + s * 1.5, y - s * 0.9, x + s * 2, y);
      if (r() < 0.5) ctx.quadraticCurveTo(x + s * 2.5, y - s * 0.9, x + s * 3, y);
      ctx.stroke();
    }
  }

  let paperCanvas = null;
  const PAPER_K = 44;
  // The blank chart: also what covers unexplored land, so both must line up.
  function paper() {
    if (paperCanvas) return paperCanvas;
    const cv = makeCanvas(SHEET.w * PAPER_K, SHEET.h * PAPER_K), ctx = cv.getContext('2d'), r = seeded(4040);
    ctx.setTransform(PAPER_K, 0, 0, PAPER_K, -SHEET.x * PAPER_K, -SHEET.y * PAPER_K);
    ctx.fillStyle = '#e7d6ae'; ctx.fillRect(SHEET.x, SHEET.y, SHEET.w, SHEET.h);
    for (let k = 0; k < 150; k++) {
      const x = SHEET.x + r() * SHEET.w, y = SHEET.y + r() * SHEET.h, s = 0.8 + r() * 3.2, g = ctx.createRadialGradient(x, y, 0, x, y, s);
      const c = r() < 0.5 ? '255,246,218' : '170,128,70'; g.addColorStop(0, `rgba(${c},.13)`); g.addColorStop(1, `rgba(${c},0)`);
      ctx.fillStyle = g; ctx.fillRect(x - s, y - s, 2 * s, 2 * s);
    }
    ctx.lineWidth = 0.02;
    for (let k = 0; k < 700; k++) {
      const x = SHEET.x + r() * SHEET.w, y = SHEET.y + r() * SHEET.h, a = r() * 3;
      ctx.strokeStyle = r() < 0.5 ? 'rgba(120,86,40,.1)' : 'rgba(255,250,230,.2)';
      ctx.beginPath(); ctx.moveTo(x, y); ctx.quadraticCurveTo(x + 0.2 * Math.cos(a), y + 0.2 * Math.sin(a), x + 0.36 * Math.cos(a + 0.5), y + 0.36 * Math.sin(a + 0.5)); ctx.stroke();
    }
    // Rhumb lines and compass roses of an old sea chart
    const mx = (MAP.x0 + MAP.x1) / 2, my = (MAP.y0 + MAP.y1) / 2;
    const roses = [[mx, my, 1.7], [mx - 11.6, my + 3.6, 0.8], [mx + 11.6, my - 3.6, 0.8]];
    ctx.save(); ctx.beginPath(); ctx.rect(MAP.x0, MAP.y0, MAP.x1 - MAP.x0, MAP.y1 - MAP.y0); ctx.clip();
    ctx.strokeStyle = 'rgba(122,80,40,.2)'; ctx.lineWidth = 0.028;
    for (const [x, y] of roses) for (let k = 0; k < 16; k++) { const a = k * TAU / 16; ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + Math.cos(a) * 50, y + Math.sin(a) * 50); ctx.stroke(); }
    ctx.restore();
    ctx.fillStyle = 'rgba(110,74,36,.3)';
    for (let i = 0; i < N; i++) for (const k of [0, 5]) blob(ctx, CENTER[i].x + VX[k], CENTER[i].y + VY[k], 0.045, 0.045);
    for (const [x, y, s] of roses) {
      ctx.fillStyle = '#e9d9b3'; blob(ctx, x, y, s * 0.74, s * 0.74);
      ctx.strokeStyle = 'rgba(110,70,34,.6)'; ctx.lineWidth = 0.05; ctx.beginPath(); ctx.arc(x, y, s * 0.74, 0, TAU); ctx.stroke(); ctx.beginPath(); ctx.arc(x, y, s * 0.64, 0, TAU); ctx.stroke();
      for (const [n, len, o] of [[8, 0.62, 0.5], [4, 0.95, 0]]) for (let k = 0; k < n; k++) {
        if (n === 8 && k % 2 === 0) continue;
        const a = k * TAU / n - Math.PI / 2, tip = [x + Math.cos(a) * s * len, y + Math.sin(a) * s * len], b = s * (o ? 0.13 : 0.17);
        for (const side of [-1, 1]) {
          ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(tip[0], tip[1]); ctx.lineTo(x + Math.cos(a + side * 0.785) * b, y + Math.sin(a + side * 0.785) * b); ctx.closePath();
          ctx.fillStyle = side < 0 ? '#f1e3c0' : n === 4 && k === 0 ? '#a63a26' : '#9a7447'; ctx.fill(); ctx.strokeStyle = 'rgba(90,56,26,.7)'; ctx.lineWidth = 0.025; ctx.stroke();
        }
      }
    }
    return paperCanvas = cv;
  }

  // Dark planks for the table around the sheet; repeats in both directions.
  function tableTop() {
    const S = 512, cv = makeCanvas(S, S), ctx = cv.getContext('2d'), r = seeded(77);
    for (let k = 0; k < 4; k++) {
      const y = k * 128;
      ctx.fillStyle = ['#2e2821', '#2a241e', '#302a22', '#2b2620'][k]; ctx.fillRect(0, y, S, 128);
      for (let q = 0; q < 16; q++) {
        const gy = y + 5 + r() * 118, bend = (r() - 0.5) * 9;
        ctx.strokeStyle = r() < 0.5 ? 'rgba(0,0,0,.13)' : 'rgba(255,220,170,.03)'; ctx.lineWidth = 1 + r() * 2;
        ctx.beginPath(); ctx.moveTo(0, gy); ctx.bezierCurveTo(S / 3, gy + bend, S * 2 / 3, gy - bend, S, gy); ctx.stroke();
      }
      ctx.fillStyle = 'rgba(0,0,0,.4)'; ctx.fillRect(0, y, S, 2); ctx.fillStyle = 'rgba(255,225,180,.045)'; ctx.fillRect(0, y + 2, S, 2);
    }
    return cv;
  }

  // Paints the sheet and all terrain that touches the world rectangle (x0, y0, w, h) at k px per unit.
  function paintTerrain(ctx, state, k, x0, y0, w, h) {
    ctx.setTransform(k, 0, 0, k, -x0 * k, -y0 * k);
    const T = state.tiles, list = [];
    for (let i = 0; i < N; i++) { const c = CENTER[i]; if (c.x > x0 - 1.6 && c.x < x0 + w + 1.6 && c.y > y0 - 1.8 && c.y < y0 + h + 1.8) list.push(i); }
    ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.fillRect(SHEET.x + 0.1, SHEET.y + 0.14, SHEET.w, SHEET.h);
    ctx.drawImage(paper(), SHEET.x, SHEET.y, SHEET.w, SHEET.h);
    ctx.strokeStyle = 'rgba(100,64,30,.75)';
    for (const [d, lw] of [[0.36, 0.09], [0.56, 0.03]]) { ctx.lineWidth = lw; ctx.strokeRect(SHEET.x + d, SHEET.y + d, SHEET.w - 2 * d, SHEET.h - 2 * d); }

    ctx.save();
    ctx.beginPath(); for (const i of list) traceTile(ctx, i); ctx.clip();
    const landAt = j => j >= 0 && !isWater(T[j]);
    const nearLand = i => HEX.neighbors(i).some(landAt);
    // Water
    const deepOf = new Map();
    for (const i of list) if (isWater(T[i])) {
      const near = nearLand(i), deep = !near && !HEX.neighbors(i).some(nearLand);
      deepOf.set(i, !near);
      ctx.fillStyle = near ? '#4795a3' : deep ? '#2f718a' : '#3a8397';
      ctx.beginPath(); traceTile(ctx, i); ctx.fill(); ctx.strokeStyle = ctx.fillStyle; ctx.lineWidth = 0.03; ctx.stroke();
    }
    for (const i of list) if (isWater(T[i])) {
      const r = seeded(i + 33), c = CENTER[i];
      for (let q = 0; q < 6; q++) {
        ctx.globalAlpha = 0.1 + r() * 0.12; ctx.fillStyle = r() < 0.5 ? '#6db6bb' : '#24627c';
        blob(ctx, c.x + (r() - 0.5) * 2, c.y + (r() - 0.5) * 2, 0.35 + r() * 0.4, 0.1 + r() * 0.12, -0.1);
      }
    }
    ctx.globalAlpha = 1;
    const coast = new Path2D();
    for (const i of list) if (isWater(T[i])) for (let e = 0; e < 6; e++) if (landAt(across(i, e))) traceEdge(coast, EDGES[i][e], true);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (const [lw, c] of [[1.15, 'rgba(98,176,180,.28)'], [0.85, 'rgba(118,192,190,.34)'], [0.58, 'rgba(140,206,196,.5)'], [0.37, 'rgba(240,252,240,.85)'], [0.3, '#8ccdc3'], [0.17, '#f0deb0']]) {
      ctx.lineWidth = lw; ctx.strokeStyle = c; ctx.stroke(coast);
    }
    for (const i of list) if (isWater(T[i])) waves(ctx, i, deepOf.get(i));
    // Land: a dark lower edge first, then the ground
    ctx.save(); ctx.translate(0.02, 0.085); ctx.fillStyle = '#8b6b3f';
    for (const i of list) if (!isWater(T[i])) { ctx.beginPath(); traceTile(ctx, i); ctx.fill(); }
    ctx.restore();
    for (const i of list) if (!isWater(T[i])) {
      ctx.save(); ctx.beginPath(); traceTile(ctx, i);
      ctx.strokeStyle = LAND[T[i].t].base; ctx.lineWidth = 0.02; ctx.stroke();
      ctx.clip(); ground(ctx, T[i], i); ctx.restore();
    }
    // Brush dabs that carry each ground a little into its neighbour
    for (const i of list) if (!isWater(T[i])) for (let e = 0; e < 3; e++) {
      const j = across(i, e);
      if (!landAt(j) || T[j].t === T[i].t) continue;
      const r = seeded(i * 6 + e + 9000), pts = EDGES[i][e], nx = CENTER[j].x - CENTER[i].x, ny = CENTER[j].y - CENTER[i].y;
      const a = pts[0], b = pts[5], slope = Math.atan2(b[1] - a[1], b[0] - a[0]);
      for (let q = 0; q < 14; q++) {
        const u = 0.1 + r() * 0.8, d = (q % 2 ? 1 : -1) * (0.005 + r() * 0.025);
        ctx.fillStyle = LAND[T[q % 2 ? i : j].t].base; ctx.globalAlpha = 0.6;
        blob(ctx, a[0] + (b[0] - a[0]) * u + nx * d, a[1] + (b[1] - a[1]) * u + ny * d, 0.07 + r() * 0.08, 0.022 + r() * 0.03, slope + (r() - 0.5) * 0.3);
      }
    }
    ctx.globalAlpha = 1;
    // Light from the top left on every tile edge
    for (const i of list) {
      const wet = isWater(T[i]);
      ctx.save(); ctx.beginPath(); traceTile(ctx, i); ctx.clip();
      ctx.beginPath(); traceEdge(ctx, EDGES[i][4], true); traceEdge(ctx, EDGES[i][5], true);
      ctx.lineWidth = 0.09; ctx.strokeStyle = wet ? 'rgba(255,255,255,.09)' : 'rgba(255,252,225,.34)'; ctx.stroke();
      ctx.beginPath(); traceEdge(ctx, EDGES[i][1], true); traceEdge(ctx, EDGES[i][2], true); traceEdge(ctx, EDGES[i][3], true);
      ctx.lineWidth = 0.11; ctx.strokeStyle = wet ? 'rgba(10,40,60,.12)' : 'rgba(84,58,20,.22)'; ctx.stroke();
      ctx.restore();
    }
    ctx.beginPath(); for (const i of list) for (const e of [0, 1, 2]) traceEdge(ctx, EDGES[i][e], true);
    ctx.lineWidth = 0.022; ctx.strokeStyle = 'rgba(56,42,20,.26)'; ctx.stroke();
    ctx.restore();

    ctx.beginPath(); for (const i of list) for (let e = 0; e < 6; e++) if (across(i, e) < 0) traceEdge(ctx, EDGES[i][e], true);
    ctx.lineWidth = 0.06; ctx.strokeStyle = 'rgba(84,54,26,.8)'; ctx.stroke();

    for (const i of list) {
      const t = T[i];
      if (t.t === 'mountain') mountains(ctx, i);
      else if (t.f === 'hills') hills(ctx, t, i);
      else if (t.f === 'forest') forest(ctx, t, i);
      if (t.r) picture(ctx, t.r, CENTER[i].x - 0.37, CENTER[i].y + 0.38, 0.56);
    }
  }

  /* ---------- Cities and huts ---------- */

  function house(ctx, x, y, s, roof, r) {
    const w = s * 0.5, d = s * 0.3, h = s * 0.42;
    ctx.fillStyle = 'rgba(40,26,12,.3)'; blob(ctx, x + s * 0.2, y + s * 0.02, s * 0.62, s * 0.17);
    ctx.fillStyle = '#f7ebcf'; ctx.fillRect(x - w, y - h, w + d * 0.4, h);                 // gable wall, in the light
    ctx.beginPath(); ctx.moveTo(x - w, y - h); ctx.lineTo(x - w * 0.42, y - h - s * 0.4); ctx.lineTo(x + d * 0.4, y - h); ctx.fill();
    ctx.fillStyle = '#cdb68a'; ctx.beginPath(); ctx.moveTo(x + d * 0.4, y); ctx.lineTo(x + w, y - s * 0.06); ctx.lineTo(x + w, y - h); ctx.lineTo(x + d * 0.4, y - h); ctx.fill();
    ctx.fillStyle = roof; ctx.beginPath(); ctx.moveTo(x - w * 0.42, y - h - s * 0.44); ctx.lineTo(x + w * 0.62, y - h - s * 0.42); ctx.lineTo(x + w * 1.16, y - h + s * 0.05); ctx.lineTo(x + d * 0.4, y - h + s * 0.05); ctx.closePath(); ctx.fill();
    ctx.fillStyle = 'rgba(0,0,0,.18)'; ctx.fill();
    ctx.strokeStyle = roof; ctx.lineWidth = s * 0.1; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(x - w * 1.1, y - h + s * 0.03); ctx.lineTo(x - w * 0.42, y - h - s * 0.42); ctx.lineTo(x + d * 0.4, y - h + s * 0.03); ctx.stroke();
    ctx.fillStyle = '#6e4526'; ctx.fillRect(x - w * 0.6, y - h * 0.62, s * 0.16, h * 0.62);
    if (r() < 0.5) { ctx.fillStyle = '#7d5536'; ctx.fillRect(x + w * 0.3, y - h - s * 0.56, s * 0.12, s * 0.24); }
  }
  function tower(ctx, x, y, w, h) {
    ctx.fillStyle = '#c9bda3'; ctx.fillRect(x - w, y - h, 2 * w, h);
    ctx.fillStyle = '#e9dfc8'; ctx.fillRect(x - w, y - h, w * 0.8, h);
    ctx.fillStyle = '#d8ccb1'; ctx.fillRect(x - w * 1.25, y - h, w * 2.5, w * 0.7);
    for (const o of [-1.25, -0.4, 0.45]) ctx.fillRect(x + o * w, y - h - w * 0.5, w * 0.8, w * 0.55);
    ctx.strokeStyle = 'rgba(70,52,30,.6)'; ctx.lineWidth = 0.014; ctx.strokeRect(x - w, y - h, 2 * w, h);
    ctx.fillStyle = 'rgba(60,44,24,.7)'; ctx.fillRect(x - w * 0.16, y - h * 0.62, w * 0.32, h * 0.2);
  }
  function flag(ctx, x, y, s, col) {
    ctx.strokeStyle = '#4a3522'; ctx.lineWidth = s * 0.09; ctx.lineCap = 'round'; ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, y - s); ctx.stroke();
    ctx.fillStyle = col.main; ctx.beginPath(); ctx.moveTo(x, y - s); ctx.quadraticCurveTo(x + s * 0.35, y - s * 1.12, x + s * 0.78, y - s * 0.92); ctx.lineTo(x + s * 0.62, y - s * 0.74); ctx.lineTo(x + s * 0.78, y - s * 0.52); ctx.quadraticCurveTo(x + s * 0.35, y - s * 0.68, x, y - s * 0.5); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = col.accent; ctx.lineWidth = s * 0.06; ctx.stroke();
  }
  // Drawn in tile units around (0, 0).
  function paintCity(ctx, city, col) {
    const r = seeded(city.at + 71), walls = city.buildings.includes('walls'), castle = city.buildings.includes('castle');
    const roofs = ['#b5523a', '#c56a43', '#a4472f', col.main];
    ctx.fillStyle = 'rgba(60,40,18,.25)'; blob(ctx, 0.04, 0.17, 0.74, 0.5);
    ctx.fillStyle = '#d9c391'; blob(ctx, 0, 0.12, 0.72, 0.48);
    ctx.fillStyle = '#e8d6a8'; blob(ctx, -0.05, 0.08, 0.62, 0.38);
    if (walls) for (const x of [-0.56, 0, 0.56]) tower(ctx, x, x ? -0.06 : -0.26, 0.07, 0.27);
    const slots = [[-0.02, 0.4], [-0.34, 0.24], [0.33, 0.27], [-0.3, -0.04], [0.32, -0.02], [0.02, -0.16], [-0.5, 0.12], [0.52, 0.14], [-0.17, 0.46], [0.22, 0.47], [-0.16, 0.13], [0.16, 0.13], [-0.18, -0.2], [0.22, -0.2]];
    const big = city.capital || castle, n = clamp(2 + city.pop, 3, slots.length), list = [];
    for (let k = 0; k < n; k++) {
      const [x, y] = slots[k]; if (big && Math.abs(x) < 0.12 && Math.abs(y) < 0.3) continue;
      list.push({ x: x + (r() - 0.5) * 0.05, y: y + (r() - 0.5) * 0.04, s: 0.27 + r() * 0.05 + (n < 6 ? 0.05 : 0), roof: roofs[(r() * 4) | 0] });
    }
    if (big) list.push({ keep: true, y: 0.16 });
    list.sort((a, b) => a.y - b.y);
    for (const b of list) {
      if (!b.keep) { house(ctx, b.x, b.y, b.s, b.roof, r); continue; }
      const h = castle ? 0.62 : 0.44;
      tower(ctx, -0.16, 0.16, 0.075, h * 0.8); tower(ctx, 0.16, 0.16, 0.075, h * 0.8); tower(ctx, 0, 0.18, 0.12, h);
      flag(ctx, 0, 0.18 - h - 0.05, 0.3, col);
    }
    if (!big) flag(ctx, 0.05, -0.3, 0.32, col);
    if (walls) {
      const arc = o => { ctx.beginPath(); ctx.moveTo(-0.64, 0.16 + o); ctx.quadraticCurveTo(-0.5, 0.56 + o, 0, 0.6 + o); ctx.quadraticCurveTo(0.5, 0.56 + o, 0.64, 0.16 + o); };
      ctx.lineCap = 'butt';
      arc(0.0); ctx.strokeStyle = '#6f5c41'; ctx.lineWidth = 0.2; ctx.stroke();
      arc(0.0); ctx.strokeStyle = '#d3c6aa'; ctx.lineWidth = 0.17; ctx.stroke();
      arc(-0.055); ctx.strokeStyle = '#efe6d0'; ctx.lineWidth = 0.055; ctx.stroke();
      arc(-0.105); ctx.strokeStyle = '#d3c6aa'; ctx.lineWidth = 0.06; ctx.setLineDash([0.07, 0.055]); ctx.stroke(); ctx.setLineDash([]);
      for (const x of [-0.64, 0.64]) tower(ctx, x, 0.3, 0.085, 0.36);
      ctx.fillStyle = '#4c3520'; ctx.beginPath(); ctx.moveTo(-0.075, 0.69); ctx.lineTo(-0.075, 0.58); ctx.arc(0, 0.58, 0.075, Math.PI, 0); ctx.lineTo(0.075, 0.69); ctx.fill();
    }
  }
  function paintHut(ctx) {
    for (const [x, y, s] of [[-0.24, -0.02, 0.8], [0.12, 0.12, 1.1]]) {
      ctx.fillStyle = 'rgba(40,26,12,.3)'; blob(ctx, x + 0.06, y + 0.02, 0.27 * s, 0.09 * s);
      ctx.fillStyle = '#d8b987'; ctx.fillRect(x - 0.17 * s, y - 0.2 * s, 0.34 * s, 0.2 * s); blob(ctx, x, y, 0.17 * s, 0.05 * s);
      ctx.fillStyle = '#4a2f1a'; ctx.fillRect(x - 0.05 * s, y - 0.15 * s, 0.1 * s, 0.18 * s);
      ctx.fillStyle = '#a5742f'; ctx.beginPath(); ctx.moveTo(x, y - 0.52 * s); ctx.quadraticCurveTo(x + 0.18 * s, y - 0.32 * s, x + 0.27 * s, y - 0.15 * s); ctx.quadraticCurveTo(x, y - 0.08 * s, x - 0.27 * s, y - 0.15 * s); ctx.quadraticCurveTo(x - 0.18 * s, y - 0.32 * s, x, y - 0.52 * s); ctx.fill();
      ctx.fillStyle = '#d3a352'; ctx.beginPath(); ctx.moveTo(x, y - 0.52 * s); ctx.quadraticCurveTo(x - 0.02 * s, y - 0.3 * s, x - 0.06 * s, y - 0.12 * s); ctx.quadraticCurveTo(x - 0.18 * s, y - 0.12 * s, x - 0.27 * s, y - 0.15 * s); ctx.quadraticCurveTo(x - 0.18 * s, y - 0.32 * s, x, y - 0.52 * s); ctx.fill();
    }
    ctx.strokeStyle = '#5b3a20'; ctx.lineWidth = 0.035; ctx.lineCap = 'round'; ctx.beginPath(); ctx.moveTo(-0.3, 0.33); ctx.lineTo(-0.12, 0.27); ctx.moveTo(-0.3, 0.27); ctx.lineTo(-0.12, 0.33); ctx.stroke();
    ctx.fillStyle = '#ee7b25'; ctx.beginPath(); ctx.moveTo(-0.21, 0.09); ctx.quadraticCurveTo(-0.1, 0.22, -0.15, 0.28); ctx.quadraticCurveTo(-0.21, 0.32, -0.27, 0.28); ctx.quadraticCurveTo(-0.31, 0.2, -0.21, 0.09); ctx.fill();
    ctx.fillStyle = '#ffd25a'; blob(ctx, -0.21, 0.26, 0.028, 0.045);
  }

  /* ---------- Renderer ---------- */

  function create(canvas) {
    const ctx = canvas.getContext('2d');
    let dpr = 1, vw = 1, vh = 1;
    let insets = { top: 0, right: 0, bottom: 0, left: 0 };
    const cam = { x: (MAP.x0 + MAP.x1) / 2, y: (MAP.y0 + MAP.y1) / 2, r: 0 };
    let glide = null;
    let view = null, anim = null, fx = [], raf = 0, dead = false;
    let world = null;                 // whole map, painted once per match
    let sharp = null, sharpTimer = 0; // the visible part again at full resolution when zoomed far in
    let fog = null, fogKey = '';
    let border = null;                // cached border shapes
    let routes = new Map(), routesFor = null;
    const sprites = new Map();
    let spritePx = 0;                 // canvas pixels held in sprites
    let zooming = false, zoomTimer = 0, lastR = 0;
    let wood = null;

    /* --- Camera --- */

    const areaW = () => Math.max(60, vw - insets.left - insets.right);
    const areaH = () => Math.max(60, vh - insets.top - insets.bottom);
    const midX = () => insets.left + areaW() / 2;
    const midY = () => insets.top + areaH() / 2;
    const fitR = () => Math.min(areaW() / (MAP.x1 - MAP.x0 + 0.8), areaH() / (MAP.y1 - MAP.y0 + 0.8));
    const minR = () => Math.min(fitR(), 30);
    const MAX_R = 96;
    function limit() {
      cam.r = clamp(cam.r, minR(), MAX_R);
      const hw = areaW() / 2 / cam.r, hh = areaH() / 2 / cam.r, slack = 1.6;
      const lim = (v, a, b, half) => b - a + 2 * slack <= half * 2 ? (a + b) / 2 : clamp(v, a - slack + half, b + slack - half);
      cam.x = lim(cam.x, MAP.x0, MAP.x1, hw); cam.y = lim(cam.y, MAP.y0, MAP.y1, hh);
    }
    function measure() {
      const w = canvas.clientWidth || canvas.width, h = canvas.clientHeight || canvas.height, d = Math.min(2, root.devicePixelRatio || 1);
      if (w === vw && h === vh && d === dpr) return;
      vw = w; vh = h; dpr = d;
      canvas.width = Math.round(w * d); canvas.height = Math.round(h * d);
      sharp = null;
      if (!cam.r) cam.r = clamp(Math.min(vw, vh) / 13, 36, 66);
      limit();
    }
    const sx = x => midX() + (x - cam.x) * cam.r, sy = y => midY() + (y - cam.y) * cam.r;
    function moved() { limit(); draw(); }
    const camera = {
      pan(dx, dy) { glide = null; cam.x -= dx / cam.r; cam.y -= dy / cam.r; moved(); },
      zoomAt(x, y, factor) {
        glide = null;
        const b = canvas.getBoundingClientRect(), px = x - b.left, py = y - b.top;
        const wx = cam.x + (px - midX()) / cam.r, wy = cam.y + (py - midY()) / cam.r;
        cam.r = clamp(cam.r * factor, minR(), MAX_R);
        cam.x = wx - (px - midX()) / cam.r; cam.y = wy - (py - midY()) / cam.r;
        moved();
      },
      centerOn(tile, animate) {
        measure();
        const c = CENTER[tile]; if (!c) return;
        if (animate && !calm()) glide = { x0: cam.x, y0: cam.y, x1: c.x, y1: c.y, t0: now(), ms: 340 };
        else { glide = null; cam.x = c.x; cam.y = c.y; }
        moved();
      },
      fit() { measure(); glide = null; cam.r = fitR(); cam.x = (MAP.x0 + MAP.x1) / 2; cam.y = (MAP.y0 + MAP.y1) / 2; moved(); },
      setInsets(v) {
        const next = { top: v.top || 0, right: v.right || 0, bottom: v.bottom || 0, left: v.left || 0 };
        if (['top', 'right', 'bottom', 'left'].every(k => next[k] === insets[k])) return;
        // Keep the map still under the panels: only the idea of "the middle" changes.
        const ox = midX(), oy = midY();
        insets = next;
        if (cam.r) { cam.x += (midX() - ox) / cam.r; cam.y += (midY() - oy) / cam.r; }
        moved();
      },
      tileAt(clientX, clientY) {
        const b = canvas.getBoundingClientRect();
        return HEX.fromPoint(cam.x + (clientX - b.left - midX()) / cam.r, cam.y + (clientY - b.top - midY()) / cam.r);
      },
      toScreen(tile) {
        const b = canvas.getBoundingClientRect(), c = CENTER[tile];
        return { x: b.left + sx(c.x), y: b.top + sy(c.y), r: cam.r };
      },
      get zoom() { return cam.r; },
    };

    /* --- Cached layers --- */

    function worldLayer(state) {
      const k = dpr > 1 ? 100 : 80;
      let key = k + '';
      for (const t of state.tiles) key += t.t[0] + (t.f ? t.f[0] : '') + (t.r ? t.r.slice(0, 2) : '') + ',';
      if (!world || world.key !== key) {
        const x = SHEET.x, y = SHEET.y, w = SHEET.w + 0.15, h = SHEET.h + 0.2;
        const cv = world ? world.cv : makeCanvas(1, 1);
        cv.width = Math.round(w * k); cv.height = Math.round(h * k);
        paintTerrain(cv.getContext('2d'), state, k, x, y, w, h);
        world = { cv, key, k, x, y, w, h }; sharp = null;
      }
      return world;
    }
    function sharpen() {
      if (dead || !world || !view || anim || glide) return;
      const k = cam.r * dpr;
      if (k <= world.k * 1.08) return;
      const cv = sharp ? sharp.cv : makeCanvas(1, 1), m = 0.6, w = vw / cam.r + 2 * m, h = vh / cam.r + 2 * m;
      const x = cam.x - midX() / cam.r - m, y = cam.y - midY() / cam.r - m;
      cv.width = Math.round(w * k); cv.height = Math.round(h * k);
      paintTerrain(cv.getContext('2d'), view.state, k, x, y, w, h);
      sharp = { cv, k, x, y, w, h };
      draw();
    }

    function fogLayer(seen, vis) {
      const key = seen.join('') + vis.join('');
      if (fog && key === fogKey) return fog;
      fogKey = key;
      const K = PAPER_K, pw = Math.round(SHEET.w * K), ph = Math.round(SHEET.h * K);
      if (!fog) fog = makeCanvas(pw, ph);
      const f = fog.getContext('2d');
      const kn = 9, small = makeCanvas(SHEET.w * kn, SHEET.h * kn), s = small.getContext('2d');
      // A tiny mask scaled up gives a soft watercolour edge without any blur filter.
      // above: treetops of the first row stick out of the map.
      const mask = (test, color, grow, above) => {
        s.setTransform(1, 0, 0, 1, 0, 0); s.clearRect(0, 0, small.width, small.height);
        s.setTransform(kn, 0, 0, kn, -SHEET.x * kn, -SHEET.y * kn);
        s.beginPath(); for (let i = 0; i < N; i++) if (test(i)) { traceTile(s, i); if (i < W && above) s.rect(CENTER[i].x - 0.6, CENTER[i].y - 1.25, 1.2, 0.75); }
        s.fillStyle = s.strokeStyle = color; s.fill(); s.lineJoin = 'round'; s.lineWidth = grow; s.stroke();
      };
      f.setTransform(1, 0, 0, 1, 0, 0); f.globalCompositeOperation = 'source-over'; f.clearRect(0, 0, pw, ph);
      f.imageSmoothingEnabled = true; f.imageSmoothingQuality = 'high';
      mask(i => !seen[i], '#000', 0.34, true); f.drawImage(small, 0, 0, pw, ph); f.drawImage(small, 0, 0, pw, ph);
      f.globalCompositeOperation = 'source-in'; f.drawImage(paper(), 0, 0);
      f.globalCompositeOperation = 'destination-over';
      // Brown stain just outside the paper edge, then the veil over places out of sight
      mask(i => !seen[i], 'rgba(96,62,28,.55)', 0.6);
      s.globalCompositeOperation = 'destination-in'; s.beginPath(); for (let i = 0; i < N; i++) if (seen[i]) traceTile(s, i); s.fill(); s.globalCompositeOperation = 'source-over';
      f.drawImage(small, 0, 0, pw, ph);
      mask(i => seen[i] && !vis[i], 'rgba(70,58,46,.5)', 0.02); f.drawImage(small, 0, 0, pw, ph);
      f.globalCompositeOperation = 'source-over';
      return fog;
    }

    // Out of sight, land shows its owner only when the city it belongs to has been explored.
    function borders(state, seen, vis) {
      const own = state.tiles.map((t, i) => { const c = t.owner != null && seen[i] ? state.cities[t.owner] : null; return c && (vis[i] || seen[c.at]) ? c.owner : -1; });
      const key = own.join('') + state.players.map(p => p.civ).join();
      if (!border || border.key !== key) border = { key, own, sides: [0, 1].map(p => {
        const has = i => own[i] === p, area = new Path2D();
        for (let i = 0; i < N; i++) if (has(i)) traceHex(area, i, 1);
        return { area, band: outlineBand(has, 0, 0.105), line: outlineBand(has, 0.105, 0.15) };
      }) };
      return border;
    }

    // Safari limits the memory of all canvases together and frees dropped ones late, so emptying them matters.
    function dropSprites() {
      for (const cv of sprites.values()) cv.width = cv.height = 0;
      sprites.clear(); spritePx = 0;
    }
    // Size to paint a sprite at: exact when the zoom is still (always crisp), a few coarse steps while it changes.
    const paintSize = q => zooming ? Math.ceil(q / 12) * 12 : q;
    // Painter gets a context centred in a w x h px canvas. Null when the browser has no canvas memory left.
    function sprite(key, w, h, painter) {
      let cv = sprites.get(key);
      if (!cv) {
        if (sprites.size > 400 || spritePx > 12e6) dropSprites();
        cv = makeCanvas(w, h);
        const c = cv.getContext('2d');
        if (!c) { cv.width = cv.height = 0; dropSprites(); return null; }
        spritePx += cv.width * cv.height;
        c.translate(cv.width / 2, cv.height / 2); painter(c);
        sprites.set(key, cv);
      }
      return cv;
    }
    function stamp(cv, x, y, alpha, scale) {
      if (!cv) return;
      const s = scale == null ? 1 : scale, w = cv.width * s, h = cv.height * s;
      ctx.globalAlpha = alpha == null ? 1 : alpha;
      ctx.drawImage(cv, Math.round(x * dpr - w / 2), Math.round(y * dpr - h / 2), w, h);
      ctx.globalAlpha = 1;
    }

    /* --- Helpers for drawing in screen px --- */

    const px = () => ctx.setTransform(1, 0, 0, 1, 0, 0);
    const css = () => ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const units = () => ctx.setTransform(cam.r * dpr, 0, 0, cam.r * dpr, sx(0) * dpr, sy(0) * dpr);
    const tokenSize = () => 2 * Math.round(clamp(cam.r * 1.02, Math.min(32, cam.r * 1.4), 92) * dpr / 2) / dpr;

    function roundRect(x, y, w, h, q) {
      ctx.beginPath(); ctx.moveTo(x + q, y);
      ctx.arcTo(x + w, y, x + w, y + h, q); ctx.arcTo(x + w, y + h, x, y + h, q); ctx.arcTo(x, y + h, x, y, q); ctx.arcTo(x, y, x + w, y, q); ctx.closePath();
    }
    function bar(x, y, w, h, part, minus) {
      ctx.fillStyle = 'rgba(38,28,18,.9)'; roundRect(x - 1.5, y - 1.5, w + 3, h + 3, (h + 3) / 2); ctx.fill();
      part = clamp(part, 0, 1);
      if (part <= 0) return;
      ctx.fillStyle = part > 0.6 ? '#7dbb42' : part > 0.3 ? '#eeb32e' : '#e2503a';
      roundRect(x, y, Math.max(h, w * part), h, h / 2); ctx.fill();
      if (minus) { const a = clamp(part - minus, 0, 1); ctx.fillStyle = 'rgba(38,28,18,.62)'; ctx.fillRect(x + w * a, y, w * (part - a), h); }
    }
    function bubble(x, y, r, fill, stroke) {
      ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fillStyle = fill; ctx.fill();
      ctx.lineWidth = Math.max(1, r * 0.16); ctx.strokeStyle = stroke; ctx.stroke();
    }
    function label(text, x, y, size, fill, edge) {
      ctx.font = `800 ${size}px ${SANS}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
      if (edge) { ctx.lineWidth = size * 0.28; ctx.strokeStyle = edge; ctx.strokeText(text, x, y); }
      ctx.fillStyle = fill; ctx.fillText(text, x, y);
    }

    /* --- Planned orders --- */

    function route(state, unit, order, dest) {
      if (routesFor !== state) { routes = new Map(); routesFor = state; }
      const attack = order === 'attack', key = unit.id + order + dest;
      if (!routes.has(key)) {
        const found = FT.rules && FT.rules.findPath ? FT.rules.findPath(state, unit, dest, { attack }) : null;
        routes.set(key, found || { path: [], turns: 0, reachThisTurn: 0 });     // no way: no arrow
      }
      return routes.get(key);
    }
    // Arrow along tile centres: solid for this turn, dots for later turns.
    function arrow(from, steps, solid, color, edge, turns) {
      const p = [from, ...steps].map(i => ({ x: sx(CENTER[i].x), y: sy(CENTER[i].y) }));
      const R = cam.r, w = clamp(R * 0.12, 3.5, 9), head = w * 2.6, n = p.length;
      if (n < 2) return;
      const unit = (a, b) => { const d = Math.hypot(b.x - a.x, b.y - a.y) || 1; return { x: (b.x - a.x) / d, y: (b.y - a.y) / d }; };
      const u0 = unit(p[0], p[1]), u1 = unit(p[n - 2], p[n - 1]);
      const tip = { x: p[n - 1].x, y: p[n - 1].y };
      p[0] = { x: p[0].x + u0.x * R * 0.42, y: p[0].y + u0.y * R * 0.42 };
      p[n - 1] = { x: tip.x - u1.x * head * 0.9, y: tip.y - u1.y * head * 0.9 };
      const line = (a, b) => {
        ctx.beginPath(); ctx.moveTo(p[a].x, p[a].y);
        for (let k = a + 1; k < b; k++) {
          const m = 0.3, q = p[k], f = p[k - 1], g = p[k + 1];
          ctx.lineTo(q.x + (f.x - q.x) * m, q.y + (f.y - q.y) * m); ctx.quadraticCurveTo(q.x, q.y, q.x + (g.x - q.x) * m, q.y + (g.y - q.y) * m);
        }
        ctx.lineTo(p[b].x, p[b].y); ctx.stroke();
      };
      const cut = clamp(solid, 0, n - 1);
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      for (const pass of [0, 1]) {
        ctx.strokeStyle = ctx.fillStyle = pass ? color : edge;
        const lw = pass ? w : w + 3.4;
        ctx.lineWidth = lw;
        if (cut > 0) line(0, cut);
        if (cut < n - 1) { ctx.setLineDash([0.01, w * 2.1]); line(cut, n - 1); ctx.setLineDash([]); }
        const nx = -u1.y, ny = u1.x, g = pass ? 0 : 2.4;
        ctx.beginPath(); ctx.moveTo(tip.x + u1.x * g, tip.y + u1.y * g);
        ctx.lineTo(tip.x - u1.x * (head + g) + nx * (head * 0.72 + g), tip.y - u1.y * (head + g) + ny * (head * 0.72 + g));
        ctx.lineTo(tip.x - u1.x * (head + g) - nx * (head * 0.72 + g), tip.y - u1.y * (head + g) - ny * (head * 0.72 + g));
        ctx.closePath(); ctx.lineJoin = 'round'; ctx.fill();
      }
      if (cut > 0 && cut < n - 1) bubble(p[cut].x, p[cut].y, w * 0.85, color, edge);
      if (turns > 1) {
        const r = clamp(R * 0.21, 9, 15), x = tip.x + R * 0.42, y = tip.y - R * 0.42;
        bubble(x, y, r, CREAM, INK); label(turns, x, y + 0.5, r * 1.25, INK);
      }
    }
    function shotArc(from, to, color, edge) {
      const a = { x: sx(CENTER[from].x), y: sy(CENTER[from].y) - cam.r * 0.2 }, b = { x: sx(CENTER[to].x), y: sy(CENTER[to].y) };
      const c = { x: (a.x + b.x) / 2, y: Math.min(a.y, b.y) - Math.hypot(b.x - a.x, b.y - a.y) * 0.32 };
      const w = clamp(cam.r * 0.09, 2.6, 6);
      ctx.lineCap = 'round';
      for (const pass of [0, 1]) {
        ctx.strokeStyle = pass ? color : edge; ctx.lineWidth = pass ? w : w + 3;
        ctx.setLineDash([w * 2.2, w * 2]);
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.quadraticCurveTo(c.x, c.y, b.x, b.y); ctx.stroke(); ctx.setLineDash([]);
        const r = cam.r * 0.3; ctx.beginPath(); ctx.arc(b.x, b.y, r, 0, TAU);
        for (let k = 0; k < 4; k++) { const t = k * TAU / 4; ctx.moveTo(b.x + Math.cos(t) * r * 0.65, b.y + Math.sin(t) * r * 0.65); ctx.lineTo(b.x + Math.cos(t) * r * 1.4, b.y + Math.sin(t) * r * 1.4); }
        ctx.stroke();
      }
    }
    function foundMark(tile, soft) {
      const r = cam.r * (soft ? 0.26 : 0.66), busy = soft && view && view.state && Object.values(view.state.units).some(u => u.at === tile);
      const x = sx(CENTER[tile].x) + (busy ? cam.r * 0.53 : 0), y = sy(CENTER[tile].y) - (busy ? cam.r * 0.5 : 0);   // beside a unit, not under it
      if (soft) { bubble(x, y, r, 'rgba(255,246,223,.92)', '#4c8b2f'); glyph(ctx, 'home', x, y - r * 0.05, r * 1.15, '#4c8b2f', CREAM); return; }
      ctx.setLineDash([cam.r * 0.16, cam.r * 0.11]); ctx.lineCap = 'butt';
      for (const [c, w] of [[INK, 6], [CREAM, 3.2]]) { ctx.strokeStyle = c; ctx.lineWidth = w; ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.stroke(); }
      ctx.setLineDash([]);
      const q = clamp(cam.r * 0.24, 9, 18); bubble(x + r * 0.8, y - r * 0.75, q, CREAM, INK); glyph(ctx, 'home', x + r * 0.8, y - r * 0.8, q * 1.2, INK, CREAM);
    }
    function drawOrders(state, me, orders) {
      const list = Object.keys(state.units).map(Number).sort((a, b) => a - b).map(id => state.units[id]).filter(u => u.owner === me);
      for (const u of list) {
        const o = orders.units && orders.units[u.id];
        if (!o) {
          if (u.dest != null && u.dest !== u.at) { const p = route(state, u, 'move', u.dest); ctx.globalAlpha = 0.72; arrow(u.at, p.path, p.reachThisTurn, CREAM, INK, p.turns); ctx.globalAlpha = 1; }
        } else if (o.t === 'move' && CENTER[o.dest] && o.dest !== u.at) { const p = route(state, u, 'move', o.dest); arrow(u.at, p.path, p.reachThisTurn, CREAM, INK, p.turns); }
        else if (o.t === 'attack' && CENTER[o.target]) { const p = route(state, u, 'attack', o.target); arrow(u.at, p.path, p.reachThisTurn, RED, CREAM, p.turns); }
        else if (o.t === 'shoot' && CENTER[o.target]) shotArc(u.at, o.target, RED, CREAM);
        else if (o.t === 'found') foundMark(u.at);
      }
    }

    /* --- Units, cities, plates --- */

    function drawUnit(u, col, o) {
      const small = o.garrison, d = 2 * Math.round(tokenSize() * (small ? 0.68 : 1) * dpr / 2) / dpr;
      const x = o.x + (small ? cam.r * 0.52 : 0), y = o.y + (small ? cam.r * 0.42 : -cam.r * 0.02);
      const dp = Math.round(d * dpr), q = paintSize(dp), cv = sprite('u' + u.type + col.main + q, q * 1.12, q * 1.24, c => paintToken(c, u.type, q, col.main, col.accent));
      css();
      if (o.ring) { ctx.beginPath(); ctx.ellipse(x, y + d * 0.03, d * 0.62, d * 0.62, 0, 0, TAU); ctx.fillStyle = 'rgba(255,240,180,.55)'; ctx.fill(); ctx.lineWidth = Math.max(2, d * 0.06); ctx.strokeStyle = CREAM; ctx.stroke(); ctx.lineWidth = 1.2; ctx.strokeStyle = INK; ctx.beginPath(); ctx.arc(x, y + d * 0.03, d * 0.655, 0, TAU); ctx.stroke(); }
      px(); stamp(cv, x, y + d * 0.02, o.alpha, (o.scale == null ? 1 : o.scale) * dp / q); css();
      if (o.alpha != null && o.alpha < 0.6) return;
      if (u.hp < 100 || o.minus) { const w = d * 0.8, h = clamp(d * 0.095, 3.5, 6); bar(x - w / 2, y + d * (o.raised ? -0.6 : 0.47), w, h, u.hp / 100, (o.minus || 0) / 100); }
      for (let k = 0; k < u.rank; k++) {
        const s = clamp(d * 0.23, 8, 15), px0 = x + (k - (u.rank - 1) / 2) * s * 0.95, sy0 = y - d * (o.raised && (u.hp < 100 || o.minus) ? 0.71 : 0.47);
        glyph(ctx, 'star', px0, sy0, s * 1.3, INK, INK); glyph(ctx, 'star', px0, sy0, s * 0.92, '#ffcf4a', INK);
      }
      const mark = o.mark;
      if (mark) { const q = clamp(d * 0.185, 7, 14), bx = x + d * 0.41, by = y + d * (o.raised ? -0.27 : 0.27); bubble(bx, by, q, CREAM, INK); glyph(ctx, mark, bx, by, q * 1.12, mark === 'cross' ? RED : INK, CREAM); }
    }
    function drawCity(c, col, x, y, scale) {
      const Rp = Math.round(cam.r * dpr), R = paintSize(Rp), b = c.buildings, key = 'c' + [c.at, Math.min(c.pop, 12), +c.capital, +b.includes('walls'), +b.includes('castle'), col.main, R].join('|');
      const cv = sprite(key, R * 1.8, R * 2.2, k => { k.scale(R, R); paintCity(k, c, col); });
      px(); stamp(cv, x, y, 1, scale * Rp / R); css();
    }
    function drawPlate(state, c, col, mine, orders, x, y, minus) {
      const fs = clamp(cam.r * 0.255, 10.5, 17), h = Math.round(fs * 1.62), tiny = cam.r < 25;
      const plan = mine && orders && orders.cities && orders.cities[c.id], queue = plan && plan.queue ? plan.queue : c.queue, item = mine && queue.length ? queue[0] : null;
      ctx.font = `700 ${fs}px ${SERIF}`;
      const name = tiny ? '' : c.name, tw = name ? ctx.measureText(name).width : 0, star = c.capital && !tiny ? fs * 0.95 : 0;
      const showItem = item && !tiny, w = h * 0.95 + star + tw + (name ? fs * 0.75 : fs * 0.1) + (showItem ? h * 1.02 : 0), left = Math.round(x - w / 2), top = Math.round(y - cam.r * 0.72 - h);
      ctx.fillStyle = 'rgba(25,16,8,.35)'; roundRect(left + 1, top + 3, w, h, h / 2); ctx.fill();
      ctx.fillStyle = col.main; roundRect(left, top, w, h, h / 2); ctx.fill();
      ctx.lineWidth = 1.5; ctx.strokeStyle = CREAM; ctx.stroke();
      const cy = top + h / 2;
      bubble(left + h / 2, cy, h * 0.5, col.accent, CREAM); label(c.pop, left + h / 2, cy + 0.5, fs * 1.02, INK);
      let tx = left + h * 1.1 + 1;
      if (star) { glyph(ctx, 'star', tx + fs * 0.36, cy - 0.5, fs * 0.82, col.accent, col.main); tx += star; }
      if (name) { ctx.font = `700 ${fs}px ${SERIF}`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillStyle = CREAM; ctx.fillText(name, tx, cy + fs * 0.06); }
      if (showItem) {
        const ix = left + w - h / 2, q = h * 0.5, done = progress(state, c, item);
        bubble(ix, cy, q, CREAM, CREAM);
        if (GLYPHS[item]) glyph(ctx, item, ix, cy, q * 1.18, INK, CREAM);
        ctx.lineCap = 'butt'; ctx.lineWidth = Math.max(2, h * 0.11);
        ctx.strokeStyle = 'rgba(47,36,24,.22)'; ctx.beginPath(); ctx.arc(ix, cy, q * 0.98, 0, TAU); ctx.stroke();
        ctx.strokeStyle = YIELD_COLOR.p; ctx.beginPath(); ctx.arc(ix, cy, q * 0.98, -Math.PI / 2, -Math.PI / 2 + TAU * done); ctx.stroke();
      }
      const max = FT.rules && FT.rules.cityMaxHp ? FT.rules.cityMaxHp(state, c) : DATA.CITY.hp;
      if (c.hp < max || minus) bar(left + h * 0.55, top + h + 3, w - h * 1.1, 4, c.hp / max, (minus || 0) / max);
    }
    function progress(state, c, item) {
      const cost = FT.rules && FT.rules.itemCost ? FT.rules.itemCost(state, c, item) : (DATA.UNITS[item] || DATA.BUILDINGS[item] || DATA.WONDERS[item] || { cost: 1 }).cost;
      return clamp((c.stored[item] || 0) / cost, 0, 1);
    }
    function drawYields(state, p, i) {
      const y = FT.rules && FT.rules.tileYield ? FT.rules.tileYield(state, p, i) : DATA.TERRAIN[state.tiles[i].t].y;
      const kinds = ['f', 'p', 'g', 's'].filter(k => y[k] > 0); if (!kinds.length) return;
      // As in Civ: a dark plate per yield with 1 to 4 icons on it, a number from 5 up.
      const wide = k => y[k] === 1 || y[k] === 2 ? 1 : 2, columns = kinds.reduce((n, k) => n + wide(k), 0);
      const t = state.tiles[i], s = Math.min(clamp(cam.r * 0.27, 7, 22), cam.r * 1.5 / (columns + 0.2 * kinds.length)), gap = s * 0.2;
      const cx = sx(CENTER[i].x), cy = sy(CENTER[i].y) + cam.r * (t.r ? -0.24 : 0.3), dp = Math.max(1, Math.round(s * dpr)), dq = paintSize(dp);
      let x = cx - (columns * s + gap * (kinds.length - 1)) / 2;
      for (const k of kinds) {
        const n = y[k], w = wide(k) * s, h = n === 1 || n > 4 ? s : 2 * s, mx = x + w / 2;
        ctx.fillStyle = 'rgba(22,20,18,.82)'; roundRect(x - s * 0.06, cy - h / 2 - s * 0.06, w + s * 0.12, h + s * 0.12, s * 0.42); ctx.fill();
        const spots = n === 1 ? [[mx, cy]] : n === 2 ? [[mx, cy - s / 2], [mx, cy + s / 2]]
          : n === 3 ? [[mx, cy - s / 2], [mx - s / 2, cy + s / 2], [mx + s / 2, cy + s / 2]]
          : n === 4 ? [[mx - s / 2, cy - s / 2], [mx + s / 2, cy - s / 2], [mx - s / 2, cy + s / 2], [mx + s / 2, cy + s / 2]] : [[mx - s / 2, cy]];
        const cv = sprite('y' + k + dq, dq, dq, c => yieldArt(c, k, 0, 0, dq * 0.94));
        px(); for (const [ax, ay] of spots) stamp(cv, ax, ay, 1, dp / dq); css();
        if (n > 4) label(n, mx + s * 0.48, cy + 0.5, s * 0.9, '#fff');
        x += w + gap;
      }
    }

    /* --- Frame --- */

    const listOf = v => !v ? [] : Array.isArray(v) ? v.map(Number) : v instanceof Set ? [...v] : Object.keys(v).map(Number);
    function seenOf(state, me, vis) {
      const ex = me != null && state.players[me] ? state.players[me].explored : null;
      return vis.map((v, i) => v || !ex || ex[i] ? 1 : 0);
    }
    const allOnes = Array(N).fill(1);

    function frame() {
      raf = 0;
      if (dead || !view) return;
      measure();
      const t = now();
      if (glide) {
        const p = clamp((t - glide.t0) / glide.ms, 0, 1), e = ease(p);
        cam.x = glide.x0 + (glide.x1 - glide.x0) * e; cam.y = glide.y0 + (glide.y1 - glide.y0) * e; limit();
        if (p === 1) glide = null;
      }
      if (cam.r !== lastR) {
        zooming = lastR > 0; lastR = cam.r;
        clearTimeout(zoomTimer); zoomTimer = setTimeout(() => { zooming = false; draw(); }, 150);
      }
      if (anim) advance(t);
      fx = fx.filter(e => t < e.t0 + e.ms);
      paint(t);
      if (anim || glide || fx.length) draw();
      clearTimeout(sharpTimer);
      if (!anim && !glide && cam.r * dpr > world.k * 1.08 && !sharpFits()) sharpTimer = setTimeout(sharpen, 140);
    }
    const sharpFits = () => sharp && Math.abs(sharp.k - cam.r * dpr) < 0.5 &&
      cam.x - midX() / cam.r >= sharp.x && cam.y - midY() / cam.r >= sharp.y &&
      cam.x + (vw - midX()) / cam.r <= sharp.x + sharp.w && cam.y + (vh - midY()) / cam.r <= sharp.y + sharp.h;
    function draw() { if (!raf && !dead) raf = requestAnimationFrame(frame); }

    function paint(t) {
      const v = view, me = v.me, state = anim ? anim.state : v.state;
      const vis = anim ? anim.vis : v.visible || allOnes, seen = anim ? anim.seen : seenOf(state, me, vis);
      const plan = !anim && v.orders, R = cam.r;
      const col = [colors(state, 0), colors(state, 1)];
      const wl = worldLayer(state);

      px();
      if (sx(SHEET.x) > 0 || sy(SHEET.y) > 0 || sx(SHEET.x + SHEET.w) < vw || sy(SHEET.y + SHEET.h) < vh) {
        ctx.fillStyle = wood = wood || ctx.createPattern(tableTop(), 'repeat'); ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      units(); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
      if (sharpFits()) { px(); ctx.drawImage(sharp.cv, Math.round((sx(0) + sharp.x * R) * dpr), Math.round((sy(0) + sharp.y * R) * dpr)); units(); }
      else ctx.drawImage(wl.cv, wl.x, wl.y, wl.w, wl.h);
      ctx.drawImage(fogLayer(seen, vis), SHEET.x, SHEET.y, SHEET.w, SHEET.h);

      const bd = borders(state, seen, vis);
      for (const p of [0, 1]) {
        const s = bd.sides[p];
        ctx.globalAlpha = 0.07; ctx.fillStyle = col[p].main; ctx.fill(s.area); ctx.globalAlpha = 1;
        ctx.fill(s.band); ctx.strokeStyle = col[p].main; ctx.lineWidth = 0.012; ctx.stroke(s.band);
        ctx.fillStyle = col[p].accent; ctx.fill(s.line);
      }

      const onScreen = i => { const x = sx(CENTER[i].x), y = sy(CENTER[i].y); return x > -R * 1.6 && y > -R * 2 && x < vw + R * 1.6 && y < vh + R * 2; };
      const sel = !anim && v.selected || {}, selCity = sel.city != null ? state.cities[sel.city] : null, selUnit = sel.unit != null ? state.units[sel.unit] : null;
      const reach = anim ? [] : listOf(v.reach), targets = anim ? [] : listOf(v.targets), spots = anim ? [] : listOf(v.citySpots);
      const hexes = (list, s) => { ctx.beginPath(); for (const i of list) traceHex(ctx, i, s); };
      if (reach.length) {
        const set = new Set(reach); if (selUnit) set.add(selUnit.at);
        hexes([...set], 1); ctx.fillStyle = 'rgba(255,250,222,.27)'; ctx.fill();
        hexes(reach, 0.93); ctx.lineWidth = 0.03; ctx.strokeStyle = 'rgba(255,250,225,.65)'; ctx.stroke();
        const edge = outlineBand(i => set.has(i), 0, 0.07); ctx.fillStyle = '#fffbe6'; ctx.fill(edge); ctx.strokeStyle = 'rgba(47,36,24,.5)'; ctx.lineWidth = 0.015; ctx.stroke(edge);
      }
      if (selCity && selCity.worked && (selCity.owner === me || me == null)) {
        const set = new Set(selCity.worked);
        hexes(selCity.worked, 0.9); ctx.fillStyle = 'rgba(255,248,215,.2)'; ctx.fill(); ctx.lineWidth = 0.05; ctx.strokeStyle = 'rgba(255,248,215,.9)'; ctx.stroke();
        css(); for (const i of set) { const q = clamp(R * 0.17, 6, 13), x = sx(CENTER[i].x) + R * 0.46, y = sy(CENTER[i].y) - R * 0.36; bubble(x, y, q, CREAM, col[selCity.owner].main); glyph(ctx, 'person', x, y, q * 1.15, col[selCity.owner].main, CREAM); }
        units();
      }
      if (targets.length) {
        hexes(targets, 0.95); ctx.fillStyle = 'rgba(205,40,28,.32)'; ctx.fill(); ctx.lineWidth = 0.09; ctx.strokeStyle = RED; ctx.stroke();
        hexes(targets, 0.88); ctx.lineWidth = 0.03; ctx.strokeStyle = CREAM; ctx.stroke();
      }
      const chosen = selCity ? selCity.at : selUnit ? selUnit.at : -1;
      if (chosen >= 0 && seen[chosen]) for (const [c, w, s] of [[INK, 0.13, 0.94], [CREAM, 0.08, 0.94]]) { hexes([chosen], s); ctx.lineWidth = w; ctx.strokeStyle = c; ctx.stroke(); }
      if (!anim && v.hover != null && v.hover >= 0 && CENTER[v.hover]) { hexes([v.hover], 0.96); ctx.lineWidth = 0.05; ctx.strokeStyle = 'rgba(255,250,228,.9)'; ctx.stroke(); }

      css();
      if (!anim) for (const i of spots) if (onScreen(i)) foundMark(i, true);
      const Rp = Math.round(R * dpr), Rq = paintSize(Rp);
      state.tiles.forEach((tile, i) => {
        if (!tile.hut || !seen[i] || !onScreen(i) || (anim && anim.huts.has(i))) return;
        const cv = sprite('hut' + Rq, Rq * 1.3, Rq * 1.3, c => { c.scale(Rq, Rq); paintHut(c); });
        px(); stamp(cv, sx(CENTER[i].x), sy(CENTER[i].y), vis[i] ? 1 : 0.75, Rp / Rq); css();
      });

      const cities = Object.values(state.cities).filter(c => seen[c.at] && onScreen(c.at)).sort((a, b) => a.at - b.at);
      const cityOn = new Set(Object.values(state.cities).map(c => c.at));
      for (const c of cities) {
        const born = anim && anim.born.get(c.id), s = born ? clamp((t - born) / 260, 0.05, 1) : 1;
        drawCity(c, col[c.owner], sx(CENTER[c.at].x), sy(CENTER[c.at].y), ease(s));
      }

      if (!anim && v.showYields) for (let i = 0; i < N; i++) if (seen[i] && !cityOn.has(i) && onScreen(i)) drawYields(state, me == null ? 0 : me, i);
      if (plan) drawOrders(state, me, v.orders);
      if (!anim && v.path) {
        const p = Array.isArray(v.path) ? { path: v.path, turns: 1, reachThisTurn: v.path.length } : v.path;
        const steps = selUnit && p.path[0] === selUnit.at ? p.path.slice(1) : p.path;
        if (selUnit && steps.length) { const hit = targets.includes(steps[steps.length - 1]); arrow(selUnit.at, steps, p.reachThisTurn, hit ? RED : CREAM, hit ? CREAM : INK, p.turns); }
      }

      const pre = !anim && v.preview && v.preview.result ? v.preview : null, lose = new Map();
      if (pre) {
        const aim = Object.values(state.cities).find(c => c.at === pre.target), foe = Object.values(state.units).find(u => u.at === pre.target);
        lose.set('u' + pre.unit, pre.result.back || 0);
        if (aim) lose.set('c' + aim.id, pre.result.dmg); else if (foe) lose.set('u' + foe.id, pre.result.dmg);
      }

      const units2 = anim ? anim.list(t) : Object.values(state.units).filter(u => u.owner === me || me == null || vis[u.at])
        .map(u => ({ u, x: CENTER[u.at].x, y: CENTER[u.at].y }));
      units2.sort((a, b) => a.y - b.y || a.u.id - b.u.id);
      const tags = [];
      // A city's name plate covers the foot of units on the two tiles above it: those show hp and marks at the top.
      const overPlate = new Set(cities.flatMap(c => HEX.neighbors(c.at).filter(i => CENTER[i].y < CENTER[c.at].y - 0.1)));
      const drawOne = ({ u, x, y, alpha, scale, still }) => {
        const px1 = sx(x), py1 = sy(y);
        if (px1 < -R * 1.5 || py1 < -R * 1.5 || px1 > vw + R * 1.5 || py1 > vh + R * 1.5) return;
        const o = plan && u.owner === me && v.orders.units && v.orders.units[u.id];
        let mark = o ? { fortify: 'guard', sleep: 'sleep', upgrade: 'up', disband: 'cross' }[o.t] || null : u.sleep ? 'sleep' : u.fort > 0 ? 'guard' : null;
        if (u.owner !== me && mark === 'sleep') mark = 'guard';
        const minus = lose.get('u' + u.id);
        drawUnit(u, col[u.owner], { x: px1, y: py1, alpha, scale, mark, minus, raised: overPlate.has(u.at), ring: selUnit === u, garrison: still !== false && cityOn.has(u.at) });
        if (minus) tags.push([minus, px1, py1 - R * (overPlate.has(u.at) ? 0.85 : 0.55)]);
      };
      units2.forEach(drawOne);

      for (const c of cities) {
        const x = sx(CENTER[c.at].x), y = sy(CENTER[c.at].y), minus = lose.get('c' + c.id);
        drawPlate(state, c, col[c.owner], c.owner === me, plan ? v.orders : null, x, y, minus);
        if (minus) tags.push([minus, x, y]);
      }
      for (const [n, x, y] of tags) label('-' + n, x, y, clamp(R * 0.36, 15, 26), '#ffe3d6', '#8e1b14');
      effects(t);
    }

    /* --- Playing a turn --- */

    function effects(t) {
      const R = cam.r;
      for (const e of fx) {
        const p = (t - e.t0) / e.ms; if (p < 0) continue;
        const x = sx(e.x), y = sy(e.y);
        if (e.k === 'num') { ctx.globalAlpha = p > 0.65 ? (1 - p) / 0.35 : 1; const s = clamp(R * 0.4, 16, 30) * (p < 0.12 ? 0.6 + p * 4 : 1.08); label(e.text, x + e.shift * s * 1.5, y - R * (0.35 + 0.5 * (1 - (1 - p) * (1 - p))), s, e.color || '#fff3e2', e.edge || '#8e1b14'); }
        else if (e.k === 'burst') {
          ctx.globalAlpha = 1 - p; const r0 = R * (0.12 + p * 0.3), r1 = R * (0.3 + p * 0.45);
          ctx.lineCap = 'round';
          for (const [c, w] of [['#7a1d10', R * 0.11], ['#ffd76a', R * 0.055]]) { ctx.strokeStyle = c; ctx.lineWidth = w * (1 - p * 0.5); ctx.beginPath(); for (let k = 0; k < 9; k++) { const a = k * TAU / 9 + 0.3, q = k % 2 ? 1 : 0.72; ctx.moveTo(x + Math.cos(a) * r0, y + Math.sin(a) * r0); ctx.lineTo(x + Math.cos(a) * r1 * q, y + Math.sin(a) * r1 * q); } ctx.stroke(); }
        } else if (e.k === 'puff') {
          for (let k = 0; k < 6; k++) { const a = k * TAU / 6 + 0.4, d = R * 0.42 * p; ctx.globalAlpha = 0.6 * (1 - p); ctx.fillStyle = k % 2 ? '#efe3c8' : '#cdbb97'; blob(ctx, x + Math.cos(a) * d, y + Math.sin(a) * d * 0.7, R * (0.12 + p * 0.12), R * (0.1 + p * 0.1)); }
        } else if (e.k === 'ring') { ctx.globalAlpha = 1 - p; ctx.lineWidth = R * 0.1 * (1 - p) + 1; ctx.strokeStyle = e.color; ctx.beginPath(); ctx.arc(x, y, R * (0.4 + p * 0.8), 0, TAU); ctx.stroke(); }
        else if (e.k === 'icon') { ctx.globalAlpha = p > 0.7 ? (1 - p) / 0.3 : 1; const s = clamp(R * 0.62, 24, 46), yy = y - R * (0.5 + 0.35 * ease(clamp(p * 1.6, 0, 1))); const q = paintSize(Math.round(s * dpr)); const cv = sprite('i' + e.id + q, q, q, c => { c.translate(-q / 2, -q / 2); paintIcon(c, e.id, q); }); if (cv) ctx.drawImage(cv, x - s / 2, yy - s / 2, s, s); }
        else if (e.k === 'shot') {
          const q = clamp(p / 0.8, 0, 1), bx = sx(e.x1), by = sy(e.y1), cx = (x + bx) / 2, cy = Math.min(y, by) - Math.hypot(bx - x, by - y) * 0.32;
          const at = u => [(1 - u) * (1 - u) * x + 2 * u * (1 - u) * cx + u * u * bx, (1 - u) * (1 - u) * y + 2 * u * (1 - u) * cy + u * u * by];
          if (p < 0.8) for (let k = 5; k >= 0; k--) { const [a, b] = at(Math.max(0, q - k * 0.045)); ctx.globalAlpha = k ? 0.4 - k * 0.06 : 1; ctx.fillStyle = k ? '#fff3cf' : INK; blob(ctx, a, b, R * (k ? 0.06 : 0.085), R * (k ? 0.06 : 0.085)); }
        }
        ctx.globalAlpha = 1;
      }
    }

    function playEvents(events, me, opts) {
      const { prevState, nextState, ms } = opts || {};
      if (anim) skip();
      const visOf = s => FT.rules && FT.rules.visible && me != null ? Array.from(FT.rules.visible(s, me)) : allOnes.slice();
      const settle = () => {
        if (view && nextState) { view = { ...view, state: nextState, visible: view.state === nextState && view.visible ? view.visible : visOf(nextState), orders: null, selected: null, reach: null, targets: null, path: null, preview: null, citySpots: null }; }
        draw();
      };
      if (!view || !prevState || !nextState) { settle(); return Promise.resolve(); }
      const limitMs = calm() ? 60 : clamp(ms == null ? 1600 : ms, 0, 1600);
      const seenBy = e => me == null || !e.see || e.see[me];
      const moving = { move: 1, melee: 1, clash: 1, shot: 1, die: 1, capture: 1, found: 1, hut: 1, built: 1, bought: 1, wonder: 1, grow: 1, disband: 1 };
      const steps = new Map();
      for (const e of events) if (moving[e.k]) { if (!steps.has(e.step)) steps.set(e.step, []); steps.get(e.step).push(e); }
      const phases = [...steps.keys()].sort((a, b) => a - b).map(k => {
        const list = steps.get(k), shown = list.filter(seenBy), fight = shown.some(e => e.k === 'melee' || e.k === 'clash' || e.k === 'shot');
        return { list, fight, ms: !shown.length ? 0 : fight ? 440 : shown.some(e => e.k === 'move') ? 210 : 260 };
      });
      const total = phases.reduce((a, p) => a + p.ms, 0), squeeze = total > limitMs ? limitMs / total : 1;
      if (!total || !limitMs) { settle(); return Promise.resolve(); }

      const state = JSON.parse(JSON.stringify(prevState));
      const vis = visOf(prevState), people = new Map();
      for (const u of Object.values(state.units)) people.set(u.id, { u, at: u.at, x: CENTER[u.at].x, y: CENTER[u.at].y, show: me == null || u.owner === me || !!vis[u.at] });
      return new Promise(resolve => {
        let index = -1, start = now(), current = null;
        const reveal = (tile, sight) => { for (const j of HEX.within(tile, sight)) { anim.vis[j] = 1; anim.seen[j] = 1; } };
        const enter = t => {
          index++; current = phases[index]; start = t;
          if (!current) return false;
          current.dur = current.ms * squeeze;
          const at = p => t + p * current.dur;
          current.moves = []; current.lunges = []; current.dying = [];
          current.hits = []; current.taken = [];
          const spark = (x, y, when) => { fx.push({ k: 'burst', x, y, t0: when, ms: 320 }); };
          const hurt = (who, city, dmg, x, y, when) => {
            if (!dmg) return;
            const mine = who ? who.u.owner === me : city && city.owner === me;
            const pile = fx.filter(f => f.k === 'num' && f.x === x && f.y === y).length;   // side by side, not on top of each other
            fx.push({ k: 'num', text: '-' + dmg, x, y, shift: pile, t0: when, ms: 950, color: mine ? '#ffd9cf' : '#fff6e0', edge: mine ? '#a11b12' : '#3a2415' });
            current.hits.push({ who, city, dmg, p: (when - t) / current.dur });
          };
          for (const e of current.list) {
            const ok = seenBy(e), a = people.get(e.a), b = people.get(e.b), me1 = people.get(e.unit);
            if (e.k === 'move' && me1) {
              const to = CENTER[e.to], late = current.list.some(o => (o.k === 'melee' && (o.a === e.unit || o.at === e.to)) || (o.k === 'clash' && (o.a === e.unit || o.b === e.unit)));
              if (ok) me1.show = true; else if (me1.u.owner !== me) me1.show = false;
              current.moves.push({ m: me1, x0: me1.x, y0: me1.y, x1: to.x, y1: to.y, to: e.to, from: late && ok ? 0.55 : 0 });
            } else if (e.k === 'disband') { if (me1) current.dying.push({ m: me1, from: 0 }); }
            else if (!ok) { if (e.k === 'die' && me1) current.dying.push({ m: me1, from: 0.6 }); }
            else if (e.k === 'melee' && a) {
              const to = CENTER[e.at], city = e.city != null && typeof e.city !== 'boolean' ? state.cities[e.city] : b ? null : Object.values(state.cities).find(c => c.at === e.at);
              a.show = true; if (b) b.show = true;
              const mx = (a.x + to.x) / 2, my = (a.y + to.y) / 2;
              current.lunges.push({ m: a, dx: (to.x - a.x) * 0.34, dy: (to.y - a.y) * 0.34 }); if (b && !city) current.lunges.push({ m: b, dx: (a.x - to.x) * 0.1, dy: (a.y - to.y) * 0.1 });
              spark(mx + (to.x - a.x) * 0.12, my + (to.y - a.y) * 0.12, at(0.4));
              hurt(a, null, e.dmgA, a.x, a.y, at(0.42)); hurt(city ? null : b, city, e.dmgB, to.x, to.y, at(0.42));
            } else if (e.k === 'clash' && a && b) {
              a.show = b.show = true;
              for (const [m, o] of [[a, b], [b, a]]) current.lunges.push({ m, dx: (o.x - m.x) * 0.3, dy: (o.y - m.y) * 0.3 });
              spark((a.x + b.x) / 2, (a.y + b.y) / 2, at(0.4)); hurt(a, null, e.dmgA, a.x, a.y, at(0.42)); hurt(b, null, e.dmgB, b.x, b.y, at(0.42));
            } else if (e.k === 'shot') {
              const f = CENTER[e.from], to = CENTER[e.to];
              fx.push({ k: 'shot', x: f.x, y: f.y - 0.2, x1: to.x, y1: to.y, t0: t, ms: current.dur * 0.75 });
              spark(to.x, to.y, at(0.6));
              const city = e.target === 'city' ? state.cities[e.id] : null; hurt(city ? null : people.get(e.id), city, e.dmg, to.x, to.y, at(0.62));
            } else if (e.k === 'die') {
              if (me1) current.dying.push({ m: me1, from: current.fight ? 0.6 : 0 });
              fx.push({ k: 'puff', x: CENTER[e.at].x, y: CENTER[e.at].y, t0: at(current.fight ? 0.6 : 0), ms: 480 });
            } else if (e.k === 'capture') {
              current.taken.push({ city: state.cities[e.city], to: e.to });
              fx.push({ k: 'ring', x: CENTER[e.at].x, y: CENTER[e.at].y, color: colors(state, e.to).accent, t0: at(0.5), ms: 800 });
            } else if (e.k === 'found') {
              const c = nextState.cities[e.city];
              if (c) { state.cities[c.id] = JSON.parse(JSON.stringify(c)); anim.born.set(c.id, t); }
              for (const m of people.values()) if (m.at === e.at && m.u.type === 'settler') m.gone = true;
              fx.push({ k: 'ring', x: CENTER[e.at].x, y: CENTER[e.at].y, color: CREAM, t0: t, ms: 700 });
            } else if (e.k === 'hut') {
              anim.huts.add(e.at); const gift = { gold: 'g', science: 's', pop: 'person', scout: 'scout' }[e.id];
              if (gift) fx.push({ k: 'icon', id: gift, x: CENTER[e.at].x, y: CENTER[e.at].y, t0: t, ms: 1000 });
              fx.push({ k: 'ring', x: CENTER[e.at].x, y: CENTER[e.at].y, color: '#ffcf4a', t0: t, ms: 700 });
            } else if (e.k === 'built' || e.k === 'bought' || e.k === 'wonder') {
              const c = state.cities[e.city], id = e.k === 'wonder' ? e.id : e.item;
              if (c && !(e.k === 'built' && DATA.WONDERS[id])) fx.push({ k: 'icon', id, x: CENTER[c.at].x, y: CENTER[c.at].y, t0: t, ms: 1000 });
            } else if (e.k === 'grow') { const c = state.cities[e.city]; if (c) c.pop = e.pop; }
          }
          return true;
        };
        const commit = () => {
          if (!current) return;
          for (const h of current.hits) strike(h);
          current.taken.forEach(take);
          for (const m of current.moves) { m.m.x = m.x1; m.m.y = m.y1; m.m.at = m.to; m.m.u.at = m.to; if (m.m.u.owner === me) reveal(m.to, DATA.UNITS[m.m.u.type].sight); }
          for (const d of current.dying) d.m.gone = true;
        };
        const strike = h => { if (h.done) return; h.done = true; const o = h.who ? h.who.u : h.city; if (o) o.hp = Math.max(0, o.hp - h.dmg); };
        // The city changes hands after the last blow, not when the attack begins.
        const take = e => { if (e.done || !e.city) return; e.done = true; e.city.owner = e.to; e.city.hp = DATA.CITY.captureSetsHp; };
        anim = {
          state, vis, seen: seenOf(prevState, me, vis), huts: new Set(), born: new Map(),
          list(t) {
            const p = current && current.dur ? clamp((t - start) / current.dur, 0, 1) : 1, pos = new Map();
            if (current) {
              for (const h of current.hits) if (p >= h.p) strike(h);
              if (p >= 0.6) current.taken.forEach(take);
              for (const l of current.lunges) { const k = p < 0.4 ? ease(p / 0.4) : p < 0.8 ? 1 - ease((p - 0.4) / 0.4) : 0; pos.set(l.m, { x: l.m.x + l.dx * k, y: l.m.y + l.dy * k }); }
              for (const m of current.moves) if (p >= m.from) { const k = ease((p - m.from) / (1 - m.from || 1)); pos.set(m.m, { x: m.x0 + (m.x1 - m.x0) * k, y: m.y0 + (m.y1 - m.y0) * k, still: false }); }
              for (const d of current.dying) if (p >= d.from) { const k = (p - d.from) / (1 - d.from || 1), q = pos.get(d.m) || { x: d.m.x, y: d.m.y }; pos.set(d.m, { ...q, alpha: 1 - k, scale: 1 - 0.35 * k }); }
            }
            const out = [];
            for (const m of people.values()) if (m.show && !m.gone) out.push({ u: m.u, x: m.x, y: m.y, ...pos.get(m) });
            return out;
          },
          step(t) {
            while (!current || t >= start + current.dur) {
              const next = current ? start + current.dur : t;
              commit();
              if (!enter(next)) return false;
            }
            return true;
          },
          end() { anim = null; settle(); resolve(); },
        };
        draw();
      });
    }
    function advance(t) { if (!anim.step(t)) anim.end(); }
    function skip() { if (anim) { fx = []; anim.end(); } }

    /* --- Public --- */

    function setView(v) { view = v; draw(); }
    const watcher = root.ResizeObserver ? new ResizeObserver(draw) : null;
    if (watcher) watcher.observe(canvas);
    const wake = () => { if (!document.hidden) draw(); };
    root.addEventListener('resize', draw); document.addEventListener('visibilitychange', wake); root.addEventListener('pageshow', wake);
    measure();
    return {
      setView, draw, camera, playEvents, skip,
      tileAt: camera.tileAt, toScreen: camera.toScreen,
      get playing() { return !!anim; },
      destroy() {
        dead = true; cancelAnimationFrame(raf); clearTimeout(sharpTimer); clearTimeout(zoomTimer); dropSprites();
        if (watcher) watcher.disconnect();
        root.removeEventListener('resize', draw); document.removeEventListener('visibilitychange', wake); root.removeEventListener('pageshow', wake);
        for (const c of [world && world.cv, sharp && sharp.cv, fog]) if (c) c.width = c.height = 1; // Safari frees canvas memory late otherwise
      },
    };
  }

  FT.render = { create, icon, colors, YIELD_COLOR };
  if (typeof module !== 'undefined' && module.exports) module.exports = FT;
})(typeof globalThis !== 'undefined' ? globalThis : this);
