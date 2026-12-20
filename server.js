import http from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { WebSocketServer } from "ws";

const scryptAsync = promisify(scrypt);

// --- Konfiguracja świata ---
const PORT = Number(process.env.PORT) || 3000; // hosting przydziela port przez PORT
// Katalog danych można przenieść na trwały dysk hostingu (DATA_DIR=/data)
const DATA_DIR = process.env.DATA_DIR || new URL("./data/", import.meta.url).pathname;
const WORLD = { width: 3200, height: 2400 }; // świat jest większy niż ekran — klient pokazuje go przez kamerę
const VIEW_RANGE = 1000; // serwer wysyła graczowi tylko obiekty w tym promieniu (area of interest)
const TICK_RATE = 20; // aktualizacji na sekundę
const PLAYER_SPEED = 220; // pikseli na sekundę
const PLAYER_RADIUS = 16;
const PLAYER_MAX_HP = 100;
const PLAYER_ATTACK_RANGE = 75;
const PLAYER_ATTACK_COOLDOWN_MS = 500;
const PLAYER_RESPAWN_MS = 3000;

const MONSTER_COUNT = 36; // więcej potworów, bo mapa jest większa
const TREE_COUNT = 150;
const ROCK_COUNT = 60;
const MONSTER_MAX_HP = 50;
const MONSTER_SPEED = 90;
const MONSTER_AGGRO_RANGE = 190; // z jakiej odległości potwór zauważa gracza
const MONSTER_ATTACK_RANGE = 38;
const MONSTER_ATTACK_COOLDOWN_MS = 1000;
const MONSTER_RESPAWN_MS = 5000;
const XP_PER_KILL = 25;
const POTION_HEAL = 40;
const LOOT_PICKUP_RANGE = 34;
const LOOT_EXPIRE_MS = 60000;
const WEAPONS = [
  { name: "Drewniany miecz", bonus: 3 },
  { name: "Żelazny miecz", bonus: 7 },
  { name: "Stalowy miecz", bonus: 12 },
];
// Kupiec stoi na polanie startowej, na środku mapy
const MERCHANT = { name: "Kupiec Borys", x: WORLD.width / 2 + 140, y: WORLD.height / 2 };
const SHOP_RANGE = 130; // z jakiej odległości można kupować
const SHOP_CATALOG = [
  { id: "potion", kind: "potion", name: "Mikstura leczenia (+40 HP)", price: 20 },
  { id: "heal", kind: "heal", name: "Pełne leczenie u kupca", price: 30 },
  { id: "weapon1", kind: "weapon", name: "Drewniany miecz (+3 obrażeń)", price: 60, bonus: 3, itemName: "Drewniany miecz" },
  { id: "weapon2", kind: "weapon", name: "Żelazny miecz (+7 obrażeń)", price: 150, bonus: 7, itemName: "Żelazny miecz" },
  { id: "weapon3", kind: "weapon", name: "Stalowy miecz (+12 obrażeń)", price: 300, bonus: 12, itemName: "Stalowy miecz" },
  { id: "armor1", kind: "armor", name: "Skórzana zbroja (+2 obrony)", price: 50, bonus: 2, itemName: "Skórzana zbroja" },
  { id: "armor2", kind: "armor", name: "Kolczuga (+4 obrony)", price: 120, bonus: 4, itemName: "Kolczuga" },
  { id: "armor3", kind: "armor", name: "Płytowa zbroja (+7 obrony)", price: 250, bonus: 7, itemName: "Płytowa zbroja" },
  { id: "helmet1", kind: "helmet", name: "Skórzany hełm (+1 obrony)", price: 40, bonus: 1, itemName: "Skórzany hełm" },
  { id: "helmet2", kind: "helmet", name: "Żelazny hełm (+2 obrony)", price: 110, bonus: 2, itemName: "Żelazny hełm" },
  { id: "helmet3", kind: "helmet", name: "Stalowy hełm (+4 obrony)", price: 220, bonus: 4, itemName: "Stalowy hełm" },
  { id: "boots1", kind: "boots", name: "Skórzane buty (+3% szybkości)", price: 50, bonus: 3, itemName: "Skórzane buty" },
  { id: "boots2", kind: "boots", name: "Buty wędrowca (+5% szybkości)", price: 130, bonus: 5, itemName: "Buty wędrowca" },
  { id: "boots3", kind: "boots", name: "Buty wichru (+8% szybkości)", price: 260, bonus: 8, itemName: "Buty wichru" },
  { id: "amulet1", kind: "amulet", name: "Amulet siły (+2 obrażeń)", price: 80, bonus: 2, itemName: "Amulet siły" },
  { id: "amulet2", kind: "amulet", name: "Amulet mocy (+4 obrażeń)", price: 190, bonus: 4, itemName: "Amulet mocy" },
  { id: "amulet3", kind: "amulet", name: "Amulet smoka (+7 obrażeń)", price: 380, bonus: 7, itemName: "Amulet smoka" },
  { id: "ring1", kind: "ring", name: "Pierścień wojownika (+1 obrażeń)", price: 60, bonus: 1, itemName: "Pierścień wojownika" },
  { id: "ring2", kind: "ring", name: "Pierścień rycerza (+3 obrażeń)", price: 160, bonus: 3, itemName: "Pierścień rycerza" },
  { id: "ring3", kind: "ring", name: "Pierścień lorda (+5 obrażeń)", price: 320, bonus: 5, itemName: "Pierścień lorda" },
];
// Zleceniodawca misji stoi po drugiej stronie polany niż kupiec
const QUEST_GIVER = { name: "Strażnik Marek", x: WORLD.width / 2 - 140, y: WORLD.height / 2 };
const QUEST_RANGE = 130;
const QUESTS = [
  { title: "Pierwsze polowanie", description: "Potwory podchodzą coraz bliżej osady. Pokonaj 5 potworów.", target: 5, rewardGold: 80, rewardXp: 50, rewardPotions: 0 },
  { title: "Czyszczenie lasu", description: "Las wciąż roi się od bestii. Pokonaj kolejnych 10 potworów.", target: 10, rewardGold: 180, rewardXp: 100, rewardPotions: 1 },
  { title: "Bohater osady", description: "Udowodnij swoją wartość: pokonaj 15 potworów.", target: 15, rewardGold: 350, rewardXp: 200, rewardPotions: 2 },
];
// Po ukończeniu łańcucha misja powtarzalna
const REPEATABLE_QUEST = { title: "Łowca potworów", description: "Osada zawsze potrzebuje pomocy. Pokonaj 10 potworów.", target: 10, rewardGold: 200, rewardXp: 120, rewardPotions: 1 };
// Bossowie mają stałe legowiska w rogach mapy (fioletowe kropki na minimapie)
const BOSSES = [
  { name: "Król Szlamów", x: 550, y: 450, maxHp: 400, damage: [12, 20], xp: 150,
    gold: [120, 200], loot: { kind: "armor", name: "Zbroja Króla Szlamów", bonus: 9 } },
  { name: "Wódz Goblinów", x: 2650, y: 450, maxHp: 650, damage: [16, 26], xp: 250,
    gold: [200, 320], loot: { kind: "weapon", name: "Topór Wodza Goblinów", bonus: 16 } },
  { name: "Smok Cienia", x: 1600, y: 2050, maxHp: 1000, damage: [22, 34], xp: 450,
    gold: [350, 550], loot: { kind: "weapon", name: "Smoczy miecz", bonus: 22 } },
];
const BOSS_RADIUS = 36;
const BOSS_AGGRO_RANGE = 280;
const BOSS_LEASH_RANGE = 560; // dalej od legowiska boss wraca i leczy się
const BOSS_RESPAWN_MS = 180000; // 3 minuty
// Strefa bezpieczna wokół polany startowej: tu PvP jest wyłączone
const SAFE_ZONE = { x: WORLD.width / 2, y: WORLD.height / 2, radius: 340 };
// Zamek na północy mapy — gildie walczą o jego przejęcie
const CASTLE = { x: WORLD.width / 2, y: 420, radius: 170 };
const WAR_DURATION_MS = (Number(process.env.MMO_WAR_SECONDS) || 180) * 1000;
const WAR_COOLDOWN_MS = (Number(process.env.MMO_WAR_COOLDOWN_SECONDS) || 600) * 1000;
const TRADE_RANGE = 260; // handel tylko z bliska
const ARENA = { x: 450, y: WORLD.height / 2, radius: 230 }; // arena na zachodzie mapy
const DUEL_COUNTDOWN_MS = 3000;
const DUEL_TIMEOUT_MS = (Number(process.env.MMO_DUEL_SECONDS) || 120) * 1000;
const PVP_GOLD_STEAL_RATIO = 0.1; // zwycięzca zabiera 10% złota pokonanego
const inSafeZone = (entity) =>
  entity.zone === "world" && distance(entity, SAFE_ZONE) <= SAFE_ZONE.radius;
// Event świąteczny: 20 grudnia – 6 stycznia potwory zostawiają prezenty.
// MMO_WINTER_EVENT=1 wymusza włączenie, =0 wyłącza (np. do testów).
function winterEventActive(now = new Date()) {
  if (process.env.MMO_WINTER_EVENT === "1") return true;
  if (process.env.MMO_WINTER_EVENT === "0") return false;
  const m = now.getMonth() + 1, d = now.getDate();
  return (m === 12 && d >= 20) || (m === 1 && d <= 6);
}

// --- Druga mapa: loch ---
// Portal na wschodzie świata prowadzi do lochu: mniejszej, ciemnej mapy
// z silniejszymi potworami i bossem Liczem. Gracz ma pole zone:
// "world" albo "dungeon" — obiekty widzą się tylko w tej samej strefie.
const DUNGEON = { width: 1600, height: 1200 };
const ZONES = { world: WORLD, dungeon: DUNGEON };
const PORTAL_WORLD = { x: 2750, y: WORLD.height / 2 }; // wejście do lochu
const PORTAL_DUNGEON = { x: DUNGEON.width / 2, y: DUNGEON.height - 110 }; // wyjście
const DUNGEON_MONSTER_COUNT = 18;
const DUNGEON_MONSTER_NAMES = ["Szkielet wojownik", "Mroczny kultysta", "Upiór", "Ghul", "Mumia"];
const DUNGEON_BOSS = {
  name: "Licz", x: DUNGEON.width / 2, y: 240, maxHp: 1500, damage: [26, 40],
  xp: 700, gold: [500, 800],
  loot: { kind: "weapon", name: "Kostur Licha", bonus: 26 },
};
// --- Trzecia mapa: Dziki las (potwory poziomu 15–20) ---
const FOREST = { width: 2400, height: 1800 };
ZONES.forest = FOREST;
const PORTAL_FOREST_WORLD = { x: 450, y: 1950 }; // brama lasu na południowym zachodzie świata
const PORTAL_FOREST = { x: FOREST.width / 2, y: FOREST.height - 110 }; // wyjście z lasu
const FOREST_MONSTERS = [
  { name: "Dziki wilk", level: 15, maxHp: 280, damage: [18, 27], xp: 150, gold: [40, 75] },
  { name: "Leśny pająk", level: 16, maxHp: 300, damage: [20, 30], xp: 165, gold: [45, 80] },
  { name: "Wściekły dzik", level: 17, maxHp: 340, damage: [21, 32], xp: 180, gold: [50, 90] },
  { name: "Harpia", level: 18, maxHp: 320, damage: [23, 34], xp: 200, gold: [55, 100] },
  { name: "Niedźwiedź jaskiniowy", level: 19, maxHp: 420, damage: [25, 37], xp: 230, gold: [65, 115] },
  { name: "Mroczny ent", level: 20, maxHp: 480, damage: [27, 40], xp: 260, gold: [75, 130] },
];
const FOREST_MONSTER_COUNT = 24;
const FOREST_BOSS = {
  name: "Pradawny Ent, Król Lasu", level: 20, x: FOREST.width / 2, y: 260,
  maxHp: 2600, damage: [34, 52], xp: 1200, gold: [900, 1400],
  loot: { kind: "armor", name: "Zbroja Króla Lasu", bonus: 18 },
};
// Klasy postaci wybierane przy zakładaniu konta
const CLASSES = {
  warrior: { name: "Wojownik", icon: "⚔", maxHp: 140, speed: 210, range: 75,
             damage: [12, 22], cooldownMs: 500, maxMana: 0, manaCost: 0,
             description: "Dużo HP, walka wręcz.",
             ability: { name: "Wir ostrzy", icon: "🌪", cooldownMs: 12000, manaCost: 0,
                        description: "Obrażenia wszystkim wrogom wokół Ciebie." },
             ultimate: { name: "Gniew tytana", icon: "🌋", cooldownMs: 90000,
                         description: "Ogromne obrażenia wszystkim wrogom wokół i odrzucenie ich." } },
  mage: { name: "Mag", icon: "🔮", maxHp: 80, speed: 220, range: 270,
          damage: [18, 30], cooldownMs: 800, maxMana: 100, manaCost: 20,
          description: "Mało HP, potężne zaklęcia z dystansu (kosztują manę).",
          ability: { name: "Nova ognia", icon: "💥", cooldownMs: 15000, manaCost: 50,
                     description: "Eksplozja wokół najbliższego wroga." },
          ultimate: { name: "Deszcz meteorów", icon: "☄", cooldownMs: 90000,
                      description: "Meteory spadają na wrogów wokół najbliższego celu." } },
  archer: { name: "Łucznik", icon: "🏹", maxHp: 100, speed: 250, range: 330,
            damage: [10, 18], cooldownMs: 400, maxMana: 0, manaCost: 0,
            description: "Najszybszy, strzela z daleka.",
            ability: { name: "Deszcz strzał", icon: "🎯", cooldownMs: 10000, manaCost: 0,
                       description: "Strzały w 3 najbliższych wrogów." },
            ultimate: { name: "Tysiąc strzał", icon: "🏹", cooldownMs: 90000,
                        description: "Strzały we wszystkich wrogów w dużym zasięgu." } },
  paladin: { name: "Paladyn", icon: "✨", maxHp: 160, speed: 200, range: 80,
             damage: [10, 18], cooldownMs: 600, maxMana: 60, manaCost: 0,
             description: "Najwięcej HP, święta magia leczy drużynę.",
             ability: { name: "Święta fala", icon: "🌟", cooldownMs: 18000, manaCost: 30,
                        description: "Leczy Ciebie i drużynę, rani wrogów wokół." },
             ultimate: { name: "Sąd ostateczny", icon: "⚖", cooldownMs: 90000,
                         description: "Pełne leczenie drużyny, tarcza i święte obrażenia wokół." } },
  necromancer: { name: "Nekromanta", icon: "💀", maxHp: 90, speed: 215, range: 250,
                 damage: [15, 26], cooldownMs: 750, maxMana: 120, manaCost: 15,
                 description: "Mroczne zaklęcia wysysają życie wrogów.",
                 ability: { name: "Wysysanie duszy", icon: "👻", cooldownMs: 14000, manaCost: 40,
                            description: "Zadaje duże obrażenia i leczy Cię połową z nich." },
                 ultimate: { name: "Armia umarłych", icon: "💀", cooldownMs: 90000,
                             description: "Dusze wysysają życie wszystkich wrogów wokół i leczą Cię." } },
  assassin: { name: "Zabójca", icon: "🗡", maxHp: 95, speed: 270, range: 70,
              damage: [14, 26], cooldownMs: 350, maxMana: 0, manaCost: 0,
              description: "Najszybszy w walce wręcz, ogromne obrażenia.",
              ability: { name: "Cios w plecy", icon: "🌑", cooldownMs: 12000, manaCost: 0,
                         description: "Teleport za plecy wroga i krytyczny cios." },
              ultimate: { name: "Taniec cieni", icon: "🌑", cooldownMs: 90000,
                          description: "Krytyczne ciosy we wszystkich wrogów wokół." } },
};
const MANA_REGEN_PER_SEC = 10;
const PARTY_MAX_SIZE = 5;
const GUILD_CREATE_COST = 200;
const GUILD_MAX_MEMBERS = 50;
// Zwierzęta towarzyszące: kupowane u Kupca Borysa, podążają za właścicielem
// (pozycję liczy serwer) i dają pasywny bonus. Jedno aktywne na gracza.
const PETS = [
  { id: "wolf", icon: "🐺", name: "Wilk", price: 300, bonusText: "+3 obrażeń",
    damage: 3, speedPct: 0, xpPct: 0, goldPct: 0 },
  { id: "cat", icon: "🐱", name: "Kot", price: 300, bonusText: "+8% szybkości, +10% złota z łupów",
    damage: 0, speedPct: 8, xpPct: 0, goldPct: 10 },
  { id: "owl", icon: "🦉", name: "Sowa", price: 400, bonusText: "+10% XP",
    damage: 0, speedPct: 0, xpPct: 10, goldPct: 0 },
  { id: "dragon", icon: "🐲", name: "Mały smok", price: 1200,
    bonusText: "+5 obrażeń, +5% szybkości, +5% XP, +5% złota",
    damage: 5, speedPct: 5, xpPct: 5, goldPct: 5 },
];
const PET_FOLLOW_OFFSET = 46; // px za właścicielem
const PET_TELEPORT_RANGE = 520; // dalej niż to -> zwierzak teleportuje się do właściciela

// System tasków dziennych: każdego dnia 3 zadania losowane z puli (deterministycznie
// z daty, więc wszyscy gracze mają tego dnia te same). Postęp liczy serwer.
const TASK_POOL = [
  { id: "kill15", metric: "monsterKills", target: 15, icon: "⚔",
    title: "Pokonaj 15 potworów", reward: { gold: 120, xp: 80 } },
  { id: "kill30", metric: "monsterKills", target: 30, icon: "💀",
    title: "Pokonaj 30 potworów", reward: { gold: 250, xp: 150 } },
  { id: "boss1", metric: "bossKills", target: 1, icon: "👑",
    title: "Pokonaj dowolnego bossa", reward: { gold: 200, xp: 150, potions: 1 } },
  { id: "arena1", metric: "arenaWins", target: 1, icon: "🏟",
    title: "Wygraj pojedynek na arenie", reward: { gold: 150, xp: 100 } },
  { id: "gold150", metric: "goldCollected", target: 150, icon: "🪙",
    title: "Zbierz 150 złota z łupów", reward: { gold: 100, xp: 60 } },
  { id: "potions3", metric: "potionsUsed", target: 3, icon: "🧪",
    title: "Wypij 3 mikstury leczenia", reward: { gold: 80, potions: 2 } },
  { id: "dungeon10", metric: "dungeonKills", target: 10, icon: "🌀",
    title: "Pokonaj 10 potworów w lochu", reward: { gold: 220, xp: 180 } },
  { id: "trade1", metric: "trades", target: 1, icon: "🤝",
    title: "Sfinalizuj handel z innym graczem", reward: { gold: 100, xp: 50 } },
];
// Nagrody dzienne: 7-dniowy cykl, potem od nowa (seria dni rośnie dalej)
const DAILY_REWARDS = [
  { gold: 50 },
  { potions: 1 },
  { gold: 100 },
  { xp: 100 },
  { potions: 2 },
  { gold: 200 },
  { gold: 300, potions: 2, xp: 200 },
];
const PARTY_XP_RANGE = 700; // w tym promieniu drużyna dzieli XP i postęp misji
const parties = new Map(); // id -> { id, leaderId, memberIds:Set }
let nextPartyId = 1;
const ARMORS = [
  { name: "Skórzana zbroja", bonus: 2 },
  { name: "Kolczuga", bonus: 4 },
  { name: "Płytowa zbroja", bonus: 7 },
];
// Sloty ekwipunku: broń i zbroja mają własne pola gracza (zgodność z handlem),
// pozostałe sloty trzymamy w player.equipment. Plecak: player.bag (max 20).
const BAG_SIZE = 20;
const GEAR_SLOTS = ["weapon", "armor", "helmet", "boots", "amulet", "ring"];
const GEAR = {
  helmet: [
    { name: "Skórzany hełm", bonus: 1 },
    { name: "Żelazny hełm", bonus: 2 },
    { name: "Stalowy hełm", bonus: 4 },
  ],
  boots: [ // bonus = +% szybkości
    { name: "Skórzane buty", bonus: 3 },
    { name: "Buty wędrowca", bonus: 5 },
    { name: "Buty wichru", bonus: 8 },
  ],
  amulet: [ // bonus = +obrażenia
    { name: "Amulet siły", bonus: 2 },
    { name: "Amulet mocy", bonus: 4 },
    { name: "Amulet smoka", bonus: 7 },
  ],
  ring: [ // bonus = +obrażenia
    { name: "Pierścień wojownika", bonus: 1 },
    { name: "Pierścień rycerza", bonus: 3 },
    { name: "Pierścień lorda", bonus: 5 },
  ],
};
const SLOT_NAMES = { weapon: "Broń", armor: "Zbroja", helmet: "Hełm",
                     boots: "Buty", amulet: "Amulet", ring: "Pierścień" };
// Rzadkość przedmiotów: zwykły / rzadki (rare) / unikatowy (unique).
// Rzadszy przedmiot ma wyższy bonus i wyższą cenę sprzedaży.
const RARITIES = {
  common: { label: "Zwykły", chance: 0.70, bonusMul: 1, bonusAdd: 0, sellMul: 1, prefix: "" },
  rare:   { label: "Rzadki", chance: 0.22, bonusMul: 1.5, bonusAdd: 2, sellMul: 3, prefix: "Rzadki " },
  unique: { label: "Unikatowy", chance: 0.08, bonusMul: 2, bonusAdd: 4, sellMul: 8, prefix: "Unikatowy " },
};
function rollRarity() {
  const roll = Math.random();
  if (roll < RARITIES.unique.chance) return "unique";
  if (roll < RARITIES.unique.chance + RARITIES.rare.chance) return "rare";
  return "common";
}
function applyRarity(item, rarity) {
  const def = RARITIES[rarity] ?? RARITIES.common;
  return {
    ...item,
    rarity,
    name: def.prefix + item.name,
    bonus: Math.round(item.bonus * def.bonusMul) + def.bonusAdd,
  };
}
function sellPriceOf(item) {
  return item.bonus * 4 * (RARITIES[item.rarity]?.sellMul ?? 1);
}
const XP_PER_LEVEL = 100;

const players = new Map(); // id -> gracz
const monsters = new Map(); // id -> potwór
const loot = new Map(); // id -> przedmiot leżący na ziemi
let nextLootId = 1;
let nextId = 1;
let nextMonsterId = 1;

const COLORS = ["#e74c3c", "#3498db", "#2ecc71", "#f39c12", "#9b59b6", "#1abc9c"];
const MONSTER_NAMES = ["Szlam", "Goblin", "Szczur", "Pająk", "Szkielet", "Ork"];

const random = (min, max) => min + Math.random() * (max - min);
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

// --- Konta i zapis postaci ---
// Dane trzymamy w pliku data/accounts.json. Hasła zapisujemy wyłącznie jako
// hash scrypt z losową solą — nigdy w postaci jawnej.
const ACCOUNTS_FILE = `${DATA_DIR.replace(/\/$/, "")}/accounts.json`;
let accounts = {};
try {
  accounts = JSON.parse(await readFile(ACCOUNTS_FILE, "utf8"));
} catch {
  accounts = {}; // pierwszy start: brak pliku to normalna sytuacja
}

const GUILDS_FILE = `${DATA_DIR.replace(/\/$/, "")}/guilds.json`;
let guilds = {}; // id -> { id, name, tag, leader, bank, members: [{name, rank}] }
try {
  guilds = JSON.parse(await readFile(GUILDS_FILE, "utf8"));
} catch {
  guilds = {};
}
let nextGuildId = Math.max(0, ...Object.keys(guilds).map(Number)) + 1;

const CASTLE_FILE = `${DATA_DIR.replace(/\/$/, "")}/castle.json`;
let castleOwnerGuildId = null;
try {
  castleOwnerGuildId = JSON.parse(await readFile(CASTLE_FILE, "utf8")).ownerGuildId ?? null;
  if (castleOwnerGuildId && !guilds[castleOwnerGuildId]) castleOwnerGuildId = null;
} catch { /* zamek jeszcze niczyj */ }
let war = null; // { endsAt, scores: Map<guildId, points> }
let warCooldownUntil = 0;

async function persistCastle() {
  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(CASTLE_FILE, JSON.stringify({ ownerGuildId: castleOwnerGuildId }, null, 2));
}

let saving = Promise.resolve();
function persistAccounts() {
  // Kolejkujemy zapisy, żeby równoległe zapisy nie nadpisywały się nawzajem
  saving = saving.then(async () => {
    await mkdir(DATA_DIR, { recursive: true });
    await writeFile(ACCOUNTS_FILE, JSON.stringify(accounts, null, 2));
  }).catch((err) => console.error("Błąd zapisu kont:", err));
  return saving;
}

async function hashPassword(password, salt) {
  const hash = await scryptAsync(password, salt, 64);
  return hash.toString("hex");
}

let savingGuilds = Promise.resolve();
function persistGuilds() {
  savingGuilds = savingGuilds.then(async () => {
    await mkdir(DATA_DIR, { recursive: true });
    await writeFile(GUILDS_FILE, JSON.stringify(guilds, null, 2));
  }).catch((err) => console.error("Błąd zapisu gildii:", err));
  return savingGuilds;
}

function guildOfPlayer(player) {
  if (!player.guildId) return null;
  return guilds[player.guildId] ?? null;
}

function findGuildOfUsername(username) {
  return Object.values(guilds).find((g) =>
    g.members.some((m) => m.name.toLowerCase() === username.toLowerCase())) ?? null;
}

function saveCharacter(player) {
  const account = accounts[player.username.toLowerCase()];
  if (!account) return;
  account.character = {
    x: Math.round(player.x),
    y: Math.round(player.y),
    zone: player.zone,
    hp: Math.max(1, player.hp), // po śmierci zapisujemy 1 HP, nie martwą postać
    xp: player.xp,
    level: player.level,
    color: player.color,
    gold: player.gold,
    potions: player.potions,
    weapon: player.weapon,
    armor: player.armor,
    equipment: player.equipment,
    bag: player.bag,
    classId: player.classId,
    mana: Math.round(player.mana),
    pvpKills: player.pvpKills,
    pvpDeaths: player.pvpDeaths,
    monsterKills: player.monsterKills,
    bossKills: player.bossKills,
    dailyStreak: player.dailyStreak,
    lastDailyClaim: player.lastDailyClaim,
    arenaWins: player.arenaWins,
    arenaLosses: player.arenaLosses,
    dailyTasks: player.dailyTasks,
    pet: player.pet ? { id: player.pet.id, name: player.pet.name } : null,
    questStage: player.questStage,
    questProgress: player.questProgress,
    questActive: player.questActive,
  };
  persistAccounts();
}

// --- Przeszkody: drzewa i skały ---
// Generator z ziarnem (seed): mapa wygląda tak samo po każdym restarcie serwera.
function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const obstacles = [];
{
  const rng = mulberry32(20261219);
  const place = (kind, count, minR, maxR) => {
    let placed = 0, attempts = 0;
    while (placed < count && attempts++ < count * 40) {
      const x = 80 + rng() * (WORLD.width - 160);
      const y = 80 + rng() * (WORLD.height - 160);
      const r = minR + rng() * (maxR - minR);
      // Zostaw wolną polanę na środku mapy, gdzie rodzą się gracze
      if (Math.hypot(x - WORLD.width / 2, y - WORLD.height / 2) < 260) continue;
      // Legowiska bossów też mają być wolne od przeszkód
      if (BOSSES.some((b) => Math.hypot(x - b.x, y - b.y) < 130)) continue;
      // Teren zamku też wolny — tam toczy się wojna gildii
      if (Math.hypot(x - CASTLE.x, y - CASTLE.y) < CASTLE.radius + 40) continue;
      // Arena też wolna od przeszkód
      if (Math.hypot(x - ARENA.x, y - ARENA.y) < ARENA.radius + 40) continue;
      // Przeszkody nie mogą na siebie nachodzić
      if (obstacles.some((o) => Math.hypot(x - o.x, y - o.y) < r + o.r + 46)) continue;
      obstacles.push({ kind, x: Math.round(x), y: Math.round(y), r: Math.round(r) });
      placed++;
    }
  };
  place("tree", TREE_COUNT, 13, 17); // kolizja tylko z pniem, korona jest większa wizualnie
  place("rock", ROCK_COUNT, 22, 36);
  // Portal do lochu też ma być wolny od przeszkód
  for (let i = obstacles.length - 1; i >= 0; i--) {
    if (Math.hypot(obstacles[i].x - PORTAL_WORLD.x, obstacles[i].y - PORTAL_WORLD.y) < 120) {
      obstacles.splice(i, 1);
    }
  }
}

// Filary w lochu (też z ziarnem, układ stały po restarcie)
const dungeonObstacles = [];
{
  const rng = mulberry32(777);
  let placed = 0, attempts = 0;
  while (placed < 42 && attempts++ < 42 * 40) {
    const x = 90 + rng() * (DUNGEON.width - 180);
    const y = 90 + rng() * (DUNGEON.height - 180);
    const r = 24 + rng() * 14;
    if (Math.hypot(x - PORTAL_DUNGEON.x, y - PORTAL_DUNGEON.y) < 170) continue;
    if (Math.hypot(x - DUNGEON_BOSS.x, y - DUNGEON_BOSS.y) < 170) continue;
    if (dungeonObstacles.some((o) => Math.hypot(x - o.x, y - o.y) < r + o.r + 70)) continue;
    dungeonObstacles.push({ kind: "pillar", x: Math.round(x), y: Math.round(y), r: Math.round(r) });
    placed++;
  }
}
// Dziki las: gęste drzewa i skały (ziarno, stały układ)
const forestObstacles = [];
{
  const rng = mulberry32(424242);
  let placed = 0, attempts = 0;
  while (placed < 190 && attempts++ < 190 * 40) {
    const kind = placed % 6 === 5 ? "rock" : "tree";
    const x = 70 + rng() * (FOREST.width - 140);
    const y = 70 + rng() * (FOREST.height - 140);
    const r = kind === "tree" ? 13 + rng() * 5 : 22 + rng() * 14;
    if (Math.hypot(x - PORTAL_FOREST.x, y - PORTAL_FOREST.y) < 180) continue;
    if (Math.hypot(x - FOREST_BOSS.x, y - FOREST_BOSS.y) < 200) continue;
    if (forestObstacles.some((o) => Math.hypot(x - o.x, y - o.y) < r + o.r + 52)) continue;
    forestObstacles.push({ kind, x: Math.round(x), y: Math.round(y), r: Math.round(r) });
    placed++;
  }
}
const OBSTACLES_BY_ZONE = { world: obstacles, dungeon: dungeonObstacles, forest: forestObstacles };

// Wypchnij obiekt poza przeszkodę, jeśli w nią wszedł (kolizja koło–koło)
function resolveCollisions(entity, entityRadius) {
  for (const o of OBSTACLES_BY_ZONE[entity.zone ?? "world"]) {
    const dx = entity.x - o.x;
    const dy = entity.y - o.y;
    const minDist = entityRadius + o.r;
    const distSq = dx * dx + dy * dy;
    if (distSq >= minDist * minDist) continue;
    const dist = Math.sqrt(distSq) || 0.01;
    entity.x = o.x + (dx / dist) * minDist;
    entity.y = o.y + (dy / dist) * minDist;
  }
}

function spawnMonster(monster) {
  monster.isMonster = true;
  monster.zone = monster.zone ?? "world";
  const zoneSize = ZONES[monster.zone];
  if (monster.isBoss) {
    monster.x = monster.home.x;
    monster.y = monster.home.y;
  } else {
    do {
      monster.x = random(60, zoneSize.width - 60);
      monster.y = random(60, zoneSize.height - 60);
    } while (OBSTACLES_BY_ZONE[monster.zone].some((o) => distance(monster, o) < o.r + 30) ||
             (monster.zone === "dungeon" &&
              Math.hypot(monster.x - PORTAL_DUNGEON.x, monster.y - PORTAL_DUNGEON.y) < 200) ||
             (monster.zone === "forest" &&
              Math.hypot(monster.x - PORTAL_FOREST.x, monster.y - PORTAL_FOREST.y) < 220));
  }
  monster.hp = monster.maxHp ?? MONSTER_MAX_HP;
  monster.alive = true;
  monster.wanderAngle = random(0, Math.PI * 2);
  monster.nextWanderAt = 0;
  monster.lastAttackAt = 0;
  return monster;
}

for (let i = 0; i < MONSTER_COUNT; i++) {
  const id = nextMonsterId++;
  monsters.set(id, spawnMonster({
    id,
    name: MONSTER_NAMES[i % MONSTER_NAMES.length],
    maxHp: MONSTER_MAX_HP,
    radius: 18,
  }));
}
// Potwory lochu: silniejsze, więcej XP i złota
for (let i = 0; i < DUNGEON_MONSTER_COUNT; i++) {
  const id = nextMonsterId++;
  monsters.set(id, spawnMonster({
    id,
    name: DUNGEON_MONSTER_NAMES[i % DUNGEON_MONSTER_NAMES.length],
    zone: "dungeon",
    maxHp: 120,
    damage: [12, 20],
    xpReward: 60,
    goldDrop: [15, 35],
    respawnMs: 15000,
    radius: 20,
  }));
}
{
  const id = nextMonsterId++;
  monsters.set(id, spawnMonster({
    id,
    name: DUNGEON_BOSS.name,
    zone: "dungeon",
    isBoss: true,
    home: { x: DUNGEON_BOSS.x, y: DUNGEON_BOSS.y },
    maxHp: DUNGEON_BOSS.maxHp,
    damage: DUNGEON_BOSS.damage,
    xpReward: DUNGEON_BOSS.xp,
    goldReward: DUNGEON_BOSS.gold,
    bossLoot: DUNGEON_BOSS.loot,
    respawnMs: 300000, // Licz odradza się po 5 minutach
    radius: BOSS_RADIUS,
  }));
}
// Potwory Dzikiego lasu: poziom 15–20, dużo XP i złota
for (let i = 0; i < FOREST_MONSTER_COUNT; i++) {
  const def = FOREST_MONSTERS[i % FOREST_MONSTERS.length];
  const id = nextMonsterId++;
  monsters.set(id, spawnMonster({
    id,
    name: def.name,
    level: def.level,
    zone: "forest",
    maxHp: def.maxHp,
    damage: def.damage,
    xpReward: def.xp,
    goldDrop: def.gold,
    respawnMs: 20000,
    radius: 22,
  }));
}
{
  const id = nextMonsterId++;
  monsters.set(id, spawnMonster({
    id,
    name: FOREST_BOSS.name,
    level: FOREST_BOSS.level,
    zone: "forest",
    isBoss: true,
    home: { x: FOREST_BOSS.x, y: FOREST_BOSS.y },
    maxHp: FOREST_BOSS.maxHp,
    damage: FOREST_BOSS.damage,
    xpReward: FOREST_BOSS.xp,
    goldReward: FOREST_BOSS.gold,
    bossLoot: FOREST_BOSS.loot,
    respawnMs: 300000,
    radius: 34,
  }));
}
for (const boss of BOSSES) {
  const id = nextMonsterId++;
  monsters.set(id, spawnMonster({
    id,
    name: boss.name,
    isBoss: true,
    home: { x: boss.x, y: boss.y },
    maxHp: boss.maxHp,
    damage: boss.damage,
    xpReward: boss.xp,
    goldReward: boss.gold,
    bossLoot: boss.loot,
    radius: BOSS_RADIUS,
  }));
}

// --- Serwer HTTP: serwuje klienta gry ---
const server = http.createServer(async (req, res) => {
  if (req.url === "/healthz") {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("ok");
  } else if (req.url === "/" || req.url === "/index.html") {
    // Klient może leżeć w public/ albo płasko obok server.js (tak łatwiej
    // wgrywać pliki przez stronę GitHuba z telefonu). Płaski index.html ma
    // pierwszeństwo: jeśli w repozytorium został stary folder public/,
    // a nowa wersja wgrana jest płasko, gra ma pokazać nową, nie starą.
    let html;
    try {
      html = await readFile(new URL("./index.html", import.meta.url));
    } catch {
      html = await readFile(new URL("./public/index.html", import.meta.url));
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(html);
  } else {
    res.writeHead(404);
    res.end("Nie znaleziono");
  }
});

// --- Serwer WebSocket: komunikacja w czasie rzeczywistym ---
const wss = new WebSocketServer({ server });

function broadcast(data) {
  const payload = JSON.stringify(data);
  for (const client of wss.clients) {
    if (client.readyState === 1) client.send(payload); // 1 = OPEN
  }
}

function announce(text) {
  broadcast({ type: "event", text });
}

wss.on("connection", (socket) => {
  let player = null; // powstaje dopiero po zalogowaniu

  const sendError = (text) => socket.send(JSON.stringify({ type: "authError", text }));

  async function handleAuth(msg) {
    const username = typeof msg.username === "string" ? msg.username.trim() : "";
    const password = typeof msg.password === "string" ? msg.password : "";

    if (!/^[A-Za-z0-9_-]{3,16}$/.test(username)) {
      return sendError("Nazwa gracza: 3–16 znaków (litery, cyfry, _ lub -).");
    }
    if (password.length < 6) {
      return sendError("Hasło musi mieć co najmniej 6 znaków.");
    }

    const key = username.toLowerCase();
    let account = accounts[key];

    if (msg.mode === "register") {
      if (account) return sendError("Ta nazwa jest już zajęta.");
      const salt = randomBytes(16).toString("hex");
      account = {
        username,
        classId: CLASSES[msg.classId] ? msg.classId : "warrior",
        salt,
        hash: await hashPassword(password, salt),
        character: null, // utworzy się przy pierwszym zapisie
      };
      accounts[key] = account;
      await persistAccounts();
    } else {
      if (!account) return sendError("Nie ma takiego konta. Załóż je przyciskiem obok.");
      const hash = await hashPassword(password, account.salt);
      const ok = timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(account.hash, "hex"));
      if (!ok) return sendError("Błędne hasło.");
    }

    if ([...players.values()].some((p) => p.username.toLowerCase() === key)) {
      return sendError("Ta postać jest już zalogowana w innej karcie.");
    }

    // Wczytaj zapisaną postać albo utwórz nową na środku mapy
    const saved = account.character;
    const classId = saved?.classId ?? account.classId ?? "warrior"; // stare konta = wojownik
    const cls = CLASSES[classId] ?? CLASSES.warrior;
    const id = nextId++;
    player = {
      id,
      username: account.username,
      name: account.username,
      x: saved?.x ?? WORLD.width / 2 + random(-100, 100),
      y: saved?.y ?? WORLD.height / 2 + random(-100, 100),
      zone: ["dungeon", "forest"].includes(saved?.zone) ? saved.zone : "world",
      portalCooldownUntil: 0,
      color: saved?.color ?? COLORS[id % COLORS.length],
      input: { dx: 0, dy: 0 },
      classId,
      hp: Math.min(saved?.hp ?? cls.maxHp, cls.maxHp),
      maxHp: cls.maxHp,
      mana: saved?.mana ?? cls.maxMana,
      maxMana: cls.maxMana,
      xp: saved?.xp ?? 0,
      level: saved?.level ?? 1,
      gold: saved?.gold ?? 0,
      potions: saved?.potions ?? 1, // nowa postać zaczyna z jedną miksturą
      weapon: saved?.weapon ?? null,
      armor: saved?.armor ?? null,
      equipment: saved?.equipment ?? { helmet: null, boots: null, amulet: null, ring: null },
      bag: Array.isArray(saved?.bag) ? saved.bag.slice(0, BAG_SIZE) : [],
      pvpKills: saved?.pvpKills ?? 0,
      pvpDeaths: saved?.pvpDeaths ?? 0,
      monsterKills: saved?.monsterKills ?? 0,
      bossKills: saved?.bossKills ?? 0,
      dailyStreak: saved?.dailyStreak ?? 0,
      lastDailyClaim: saved?.lastDailyClaim ?? null,
      arenaWins: saved?.arenaWins ?? 0,
      arenaLosses: saved?.arenaLosses ?? 0,
      dailyTasks: saved?.dailyTasks ?? null,
      pet: saved?.pet
        ? { id: saved.pet.id, name: saved.pet.name, x: 0, y: 0, zone: saved.zone ?? "world" }
        : null,
      duelId: null,
      duelInvite: null, // { from, wager }
      questStage: saved?.questStage ?? 0,
      questProgress: saved?.questProgress ?? 0,
      questActive: saved?.questActive ?? false,
      partyId: null, // drużyny nie zapisują się na koncie
      partyInviteFrom: null,
      guildId: findGuildOfUsername(account.username)?.id ?? null,
      guildInvite: null, // { guildId, from }
      tradeId: null,
      tradeInviteFrom: null, // nazwa gracza zapraszającego do handlu
      abilityReadyAt: 0,
      ultimateReadyAt: 0,
      shieldUntil: 0,
      alive: true,
      lastAttackAt: 0,
      respawnAt: 0,
      socket,
    };
    if (player.pet) { player.pet.x = player.x - PET_FOLLOW_OFFSET; player.pet.y = player.y; player.pet.zone = player.zone; }
    players.set(id, player);
    saveCharacter(player);
    console.log(`${player.name} zalogował się (online: ${players.size})`);
    socket.send(JSON.stringify({
      type: "welcome", id, world: WORLD, dungeon: DUNGEON, forest: FOREST, obstacles,
      dungeonObstacles, forestObstacles,
      portalWorld: PORTAL_WORLD, portalDungeon: PORTAL_DUNGEON,
      portalForestWorld: PORTAL_FOREST_WORLD, portalForest: PORTAL_FOREST,
      merchant: MERCHANT, shop: SHOP_CATALOG, shopRange: SHOP_RANGE, classes: CLASSES,
      questGiver: QUEST_GIVER, questRange: QUEST_RANGE, safeZone: SAFE_ZONE,
      winterEvent: winterEventActive(),
    }));
    announce(`${player.name} dołączył do gry.`);
  }

  socket.on("message", async (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    if (!player) {
      if (msg.type === "auth") await handleAuth(msg);
      return; // przed zalogowaniem ignorujemy wszystko inne
    }

    if (msg.type === "input" && player.alive) {
      player.input.dx = Math.sign(Number(msg.dx) || 0);
      player.input.dy = Math.sign(Number(msg.dy) || 0);
    }
    if (msg.type === "attack") playerAttack(player);
    if (msg.type === "usePotion") usePotion(player);
    if (msg.type === "buy") buyItem(player, msg.itemId);
    if (msg.type === "talkQuest") talkToQuestGiver(player);
    if (msg.type === "attackPlayer") attackPlayer(player);
    if (msg.type === "partyInvite" && typeof msg.to === "string") inviteToParty(player, msg.to);
    if (msg.type === "partyAccept") acceptPartyInvite(player);
    if (msg.type === "partyDecline") declinePartyInvite(player);
    if (msg.type === "partyLeave") leaveParty(player, true);
    if (msg.type === "ability") useAbility(player);
    if (msg.type === "ultimate") useUltimate(player);
    if (msg.type === "guildCreate") createGuild(player, msg.name, msg.tag);
    if (msg.type === "guildInvite" && typeof msg.to === "string") inviteToGuild(player, msg.to);
    if (msg.type === "guildAccept") acceptGuildInvite(player);
    if (msg.type === "guildDecline") declineGuildInvite(player);
    if (msg.type === "guildLeave") leaveGuild(player);
    if (msg.type === "guildDisband") disbandGuild(player);
    if (msg.type === "guildKick" && typeof msg.name === "string") kickFromGuild(player, msg.name);
    if (msg.type === "guildPromote" && typeof msg.name === "string") toggleOfficer(player, msg.name);
    if (msg.type === "guildDeposit") guildBank(player, msg.amount, "deposit");
    if (msg.type === "guildWithdraw") guildBank(player, msg.amount, "withdraw");
    if (msg.type === "claimDaily") claimDailyReward(player);
    if (msg.type === "startWar") startWar(player);
    if (msg.type === "tradeInvite" && typeof msg.to === "string") inviteToTrade(player, msg.to);
    if (msg.type === "tradeAccept") acceptTrade(player);
    if (msg.type === "tradeDecline") declineTrade(player);
    if (msg.type === "tradeOffer") setTradeOffer(player, msg);
    if (msg.type === "tradeConfirm") confirmTrade(player);
    if (msg.type === "tradeCancel") cancelTrade(player, "anulował handel");
    if (msg.type === "duelInvite" && typeof msg.to === "string") inviteToDuel(player, msg.to, msg.wager);
    if (msg.type === "duelAccept") acceptDuel(player);
    if (msg.type === "duelDecline") declineDuel(player);
    if (msg.type === "claimTask" && typeof msg.taskId === "string") claimTask(player, msg.taskId);
    if (msg.type === "buyPet" && typeof msg.petId === "string") buyPet(player, msg.petId);
    if (msg.type === "renamePet" && typeof msg.name === "string") renamePet(player, msg.name);
    if (msg.type === "equipItem" && Number.isInteger(msg.index)) equipItem(player, msg.index);
    if (msg.type === "unequipItem" && typeof msg.slot === "string") unequipItem(player, msg.slot);
    if (msg.type === "sellItem" && Number.isInteger(msg.index)) sellItem(player, msg.index);
    if (msg.type === "chat" && typeof msg.text === "string") {
      handleChat(player, msg.text.slice(0, 200));
    }
    if (msg.type === "whisper" && typeof msg.to === "string" && typeof msg.text === "string") {
      sendWhisper(player, msg.to, msg.text.slice(0, 200));
    }
  });

  socket.on("close", () => {
    if (!player) return;
    cancelTrade(player, "opuścił grę");
    forfeitDuel(player);
    leaveParty(player, false);
    saveCharacter(player); // zapis przy wyjściu
    players.delete(player.id);
    announce(`${player.name} opuścił grę.`);
    console.log(`${player.name} wyszedł, postać zapisana (online: ${players.size})`);
  });
});

// --- Drużyny (party) ---
function partyOf(player) {
  return player.partyId ? parties.get(player.partyId) : null;
}

function partyMembers(player) {
  const party = partyOf(player);
  if (!party) return [];
  return [...party.memberIds].map((id) => players.get(id)).filter(Boolean);
}

function tellParty(player, text) {
  for (const member of partyMembers(player)) tellPlayer(member, text);
}

function inviteToParty(player, toName) {
  const target = [...players.values()]
    .find((p) => p.name.toLowerCase() === toName.trim().toLowerCase());
  if (!target) return tellPlayer(player, `Nie ma gracza o nazwie „${toName}” online.`);
  if (target === player) return tellPlayer(player, "Nie możesz zaprosić siebie do drużyny.");
  if (target.partyId) return tellPlayer(player, `${target.name} jest już w drużynie.`);
  const party = partyOf(player);
  if (party && party.memberIds.size >= PARTY_MAX_SIZE) {
    return tellPlayer(player, `Drużyna jest pełna (max ${PARTY_MAX_SIZE} graczy).`);
  }
  target.partyInviteFrom = player.id;
  tellPlayer(target, `👥 ${player.name} zaprasza Cię do drużyny!`);
  tellPlayer(player, `👥 Wysłano zaproszenie do drużyny do gracza ${target.name}.`);
}

function acceptPartyInvite(player) {
  const inviter = players.get(player.partyInviteFrom);
  player.partyInviteFrom = null;
  if (!inviter) return tellPlayer(player, "Zaproszenie wygasło.");
  if (player.partyId) return tellPlayer(player, "Jesteś już w drużynie.");

  let party = partyOf(inviter);
  if (!party) {
    party = { id: nextPartyId++, leaderId: inviter.id, memberIds: new Set([inviter.id]) };
    parties.set(party.id, party);
    inviter.partyId = party.id;
  }
  if (party.memberIds.size >= PARTY_MAX_SIZE) {
    return tellPlayer(player, "Drużyna jest już pełna.");
  }
  party.memberIds.add(player.id);
  player.partyId = party.id;
  tellParty(player, `👥 ${player.name} dołączył do drużyny! (${party.memberIds.size}/${PARTY_MAX_SIZE})`);
}

function declinePartyInvite(player) {
  const inviter = players.get(player.partyInviteFrom);
  player.partyInviteFrom = null;
  if (inviter) tellPlayer(inviter, `👥 ${player.name} odrzucił zaproszenie do drużyny.`);
}

function leaveParty(player, notify) {
  const party = partyOf(player);
  if (!party) return;
  party.memberIds.delete(player.id);
  player.partyId = null;
  if (notify) tellPlayer(player, "👥 Opuściłeś drużynę.");
  if (party.memberIds.size <= 1) {
    // Ostatni członek też wychodzi — drużyna przestaje istnieć
    for (const id of party.memberIds) {
      const last = players.get(id);
      if (last) {
        last.partyId = null;
        tellPlayer(last, "👥 Drużyna została rozwiązana.");
      }
    }
    parties.delete(party.id);
    return;
  }
  if (party.leaderId === player.id) {
    party.leaderId = [...party.memberIds][0];
    const newLeader = players.get(party.leaderId);
    if (newLeader) tellParty(newLeader, `👥 ${newLeader.name} jest nowym liderem drużyny.`);
  }
  const remaining = [...party.memberIds].map((id) => players.get(id)).find(Boolean);
  if (remaining) tellParty(remaining, `👥 ${player.name} opuścił drużynę.`);
}

function partyState(viewer) {
  const party = partyOf(viewer);
  const inviteFrom = viewer.partyInviteFrom
    ? players.get(viewer.partyInviteFrom)?.name ?? null : null;
  if (!party) return { members: [], leader: null, inviteFrom };
  return {
    leader: players.get(party.leaderId)?.name ?? null,
    inviteFrom,
    members: partyMembers(viewer).map((m) => ({
      name: m.name, level: m.level, hp: m.hp, maxHp: m.maxHp,
      alive: m.alive, classIcon: classOf(m).icon,
    })),
  };
}

// --- Gildie (trwałe, zapisywane w data/guilds.json) ---
function guildRank(player) {
  const guild = guildOfPlayer(player);
  return guild?.members.find((m) => m.name === player.name)?.rank ?? null;
}

function tellGuild(guild, text) {
  for (const member of guild.members) {
    const online = [...players.values()].find((p) => p.name === member.name);
    if (online) tellPlayer(online, text);
  }
}

function createGuild(player, name, tag) {
  name = typeof name === "string" ? name.trim() : "";
  tag = typeof tag === "string" ? tag.trim().toUpperCase() : "";
  if (player.guildId) return tellPlayer(player, "Jesteś już w gildii. Najpierw ją opuść.");
  if (!/^[\p{L}0-9 _-]{3,24}$/u.test(name)) {
    return tellPlayer(player, "Nazwa gildii: 3–24 znaki (litery, cyfry, spacje, _ lub -).");
  }
  if (!/^[A-Z0-9]{2,5}$/.test(tag)) {
    return tellPlayer(player, "Tag gildii: 2–5 wielkich liter lub cyfr, np. [SMOK].");
  }
  if (Object.values(guilds).some((g) =>
      g.name.toLowerCase() === name.toLowerCase() || g.tag === tag)) {
    return tellPlayer(player, "Gildia o takiej nazwie lub tagu już istnieje.");
  }
  if (player.gold < GUILD_CREATE_COST) {
    return tellPlayer(player, `Założenie gildii kosztuje ${GUILD_CREATE_COST} złota, masz ${player.gold}.`);
  }
  player.gold -= GUILD_CREATE_COST;
  const guild = {
    id: nextGuildId++, name, tag, leader: player.name, bank: 0,
    members: [{ name: player.name, rank: "leader" }],
  };
  guilds[guild.id] = guild;
  player.guildId = guild.id;
  persistGuilds();
  saveCharacter(player);
  announce(`🏰 ${player.name} założył gildię ${name} [${tag}]!`);
}

function inviteToGuild(player, toName) {
  const guild = guildOfPlayer(player);
  if (!guild) return tellPlayer(player, "Nie jesteś w gildii.");
  if (!["leader", "officer"].includes(guildRank(player))) {
    return tellPlayer(player, "Tylko lider i oficerowie mogą zapraszać do gildii.");
  }
  const target = [...players.values()]
    .find((p) => p.name.toLowerCase() === toName.trim().toLowerCase());
  if (!target) return tellPlayer(player, `Nie ma gracza o nazwie „${toName}” online.`);
  if (target.guildId) return tellPlayer(player, `${target.name} jest już w gildii.`);
  if (guild.members.length >= GUILD_MAX_MEMBERS) return tellPlayer(player, "Gildia jest pełna.");
  target.guildInvite = { guildId: guild.id, from: player.name };
  tellPlayer(target, `🏰 ${player.name} zaprasza Cię do gildii ${guild.name} [${guild.tag}]!`);
  tellPlayer(player, `🏰 Wysłano zaproszenie do gildii do gracza ${target.name}.`);
}

function acceptGuildInvite(player) {
  const invite = player.guildInvite;
  player.guildInvite = null;
  const guild = invite ? guilds[invite.guildId] : null;
  if (!guild) return tellPlayer(player, "Zaproszenie do gildii wygasło.");
  if (player.guildId) return tellPlayer(player, "Jesteś już w gildii.");
  if (guild.members.length >= GUILD_MAX_MEMBERS) return tellPlayer(player, "Gildia jest już pełna.");
  guild.members.push({ name: player.name, rank: "member" });
  player.guildId = guild.id;
  persistGuilds();
  tellGuild(guild, `🏰 ${player.name} dołączył do gildii ${guild.name}!`);
}

function declineGuildInvite(player) {
  const invite = player.guildInvite;
  player.guildInvite = null;
  const inviter = invite
    ? [...players.values()].find((p) => p.name === invite.from) : null;
  if (inviter) tellPlayer(inviter, `🏰 ${player.name} odrzucił zaproszenie do gildii.`);
}

function removeFromGuild(guild, memberName) {
  guild.members = guild.members.filter((m) => m.name !== memberName);
  const online = [...players.values()].find((p) => p.name === memberName);
  if (online) online.guildId = null;
  if (guild.members.length === 0) {
    delete guilds[guild.id];
  } else if (guild.leader === memberName) {
    const successor = guild.members.find((m) => m.rank === "officer") ?? guild.members[0];
    successor.rank = "leader";
    guild.leader = successor.name;
    tellGuild(guild, `🏰 ${successor.name} jest nowym liderem gildii ${guild.name}.`);
  }
  persistGuilds();
}

function leaveGuild(player) {
  const guild = guildOfPlayer(player);
  if (!guild) return;
  tellGuild(guild, `🏰 ${player.name} opuścił gildię ${guild.name}.`);
  removeFromGuild(guild, player.name);
}

function disbandGuild(player) {
  const guild = guildOfPlayer(player);
  if (!guild) return;
  if (guildRank(player) !== "leader") {
    return tellPlayer(player, "Tylko lider może rozwiązać gildię.");
  }
  tellGuild(guild, `🏰 Gildia ${guild.name} została rozwiązana przez lidera.`);
  for (const member of guild.members) {
    const online = [...players.values()].find((p) => p.name === member.name);
    if (online) online.guildId = null;
  }
  delete guilds[guild.id];
  if (castleOwnerGuildId === guild.id) {
    castleOwnerGuildId = null;
    persistCastle().catch(() => {});
    announce("🏰 Zamek stracił właściciela i czeka na zdobywcę!");
  }
  persistGuilds();
}

function kickFromGuild(player, memberName) {
  const guild = guildOfPlayer(player);
  if (!guild || !["leader", "officer"].includes(guildRank(player))) {
    return tellPlayer(player, "Tylko lider i oficerowie mogą usuwać członków.");
  }
  const member = guild.members.find((m) => m.name === memberName);
  if (!member || member.rank === "leader") return;
  if (guildRank(player) === "officer" && member.rank === "officer") {
    return tellPlayer(player, "Oficer nie może usunąć innego oficera.");
  }
  tellGuild(guild, `🏰 ${memberName} został usunięty z gildii ${guild.name}.`);
  removeFromGuild(guild, memberName);
}

function toggleOfficer(player, memberName) {
  const guild = guildOfPlayer(player);
  if (!guild || guildRank(player) !== "leader") {
    return tellPlayer(player, "Tylko lider może mianować oficerów.");
  }
  const member = guild.members.find((m) => m.name === memberName);
  if (!member || member.rank === "leader") return;
  member.rank = member.rank === "officer" ? "member" : "officer";
  persistGuilds();
  tellGuild(guild, `🏰 ${memberName} jest teraz: ${member.rank === "officer" ? "oficer" : "członek"}.`);
}

function guildBank(player, amount, mode) {
  const guild = guildOfPlayer(player);
  if (!guild) return;
  amount = Math.floor(Number(amount) || 0);
  if (amount <= 0) return tellPlayer(player, "Podaj dodatnią kwotę.");
  if (mode === "deposit") {
    if (player.gold < amount) return tellPlayer(player, `Masz tylko ${player.gold} złota.`);
    player.gold -= amount;
    guild.bank += amount;
    tellGuild(guild, `🏰 ${player.name} wpłacił ${amount} złota do banku gildii (saldo: ${guild.bank}).`);
  } else {
    if (guildRank(player) !== "leader") {
      return tellPlayer(player, "Tylko lider może wypłacać z banku gildii.");
    }
    if (guild.bank < amount) return tellPlayer(player, `W banku gildii jest tylko ${guild.bank} złota.`);
    guild.bank -= amount;
    player.gold += amount;
    tellGuild(guild, `🏰 ${player.name} wypłacił ${amount} złota z banku gildii (saldo: ${guild.bank}).`);
  }
  persistGuilds();
  saveCharacter(player);
}

function guildState(viewer) {
  const guild = guildOfPlayer(viewer);
  const invite = viewer.guildInvite && guilds[viewer.guildInvite.guildId]
    ? { guildName: guilds[viewer.guildInvite.guildId].name,
        tag: guilds[viewer.guildInvite.guildId].tag, from: viewer.guildInvite.from }
    : null;
  if (!guild) return { members: [], invite, createCost: GUILD_CREATE_COST };
  return {
    name: guild.name, tag: guild.tag, leader: guild.leader, bank: guild.bank,
    myRank: guildRank(viewer), invite, createCost: GUILD_CREATE_COST,
    members: guild.members.map((m) => {
      const online = [...players.values()].find((p) => p.name === m.name);
      const savedLevel = accounts[m.name.toLowerCase()]?.character?.level ?? 1;
      return { name: m.name, rank: m.rank, online: !!online,
               level: online?.level ?? savedLevel };
    }),
  };
}

// --- System tasków dziennych ---
function todaysTasks() {
  // Deterministyczny wybór 3 zadań z puli na podstawie daty
  const key = dateKey(new Date());
  let seed = 0;
  for (const ch of key) seed = (seed * 31 + ch.charCodeAt(0)) | 0;
  const rng = mulberry32(seed);
  const pool = [...TASK_POOL];
  const chosen = [];
  while (chosen.length < 3 && pool.length) {
    chosen.push(pool.splice(Math.floor(rng() * pool.length), 1)[0]);
  }
  return chosen;
}

function ensureDailyTasks(player) {
  const today = dateKey(new Date());
  if (player.dailyTasks?.date !== today) {
    player.dailyTasks = {
      date: today,
      counters: { monsterKills: 0, bossKills: 0, arenaWins: 0, goldCollected: 0,
                  potionsUsed: 0, dungeonKills: 0, trades: 0 },
      claimed: [],
    };
  }
  return player.dailyTasks;
}

function trackTask(player, metric, amount = 1) {
  const tasks = ensureDailyTasks(player);
  tasks.counters[metric] = (tasks.counters[metric] ?? 0) + amount;
  // Powiadom o ukończeniu zadania gotowego do odbioru
  for (const task of todaysTasks()) {
    if (task.metric === metric && !tasks.claimed.includes(task.id) &&
        tasks.counters[metric] >= task.target &&
        tasks.counters[metric] - amount < task.target) {
      tellPlayer(player, `📋 Task ukończony: ${task.title}! Odbierz nagrodę w panelu tasków.`);
    }
  }
}

function tasksState(player) {
  const data = ensureDailyTasks(player);
  return todaysTasks().map((task) => {
    const progress = Math.min(data.counters[task.metric] ?? 0, task.target);
    const claimed = data.claimed.includes(task.id);
    return {
      id: task.id, icon: task.icon, title: task.title,
      progress, target: task.target, reward: task.reward,
      claimed, canClaim: !claimed && progress >= task.target,
    };
  });
}

function claimTask(player, taskId) {
  const data = ensureDailyTasks(player);
  const task = todaysTasks().find((t) => t.id === taskId);
  if (!task) return tellPlayer(player, "📋 Taki task nie jest dziś aktywny.");
  if (data.claimed.includes(task.id)) return tellPlayer(player, "📋 Nagroda za ten task jest już odebrana.");
  if ((data.counters[task.metric] ?? 0) < task.target) {
    return tellPlayer(player, `📋 Task „${task.title}” nie jest jeszcze ukończony.`);
  }
  data.claimed.push(task.id);
  if (task.reward.gold) player.gold += task.reward.gold;
  if (task.reward.potions) player.potions += task.reward.potions;
  if (task.reward.xp) gainXp(player, task.reward.xp);
  tellPlayer(player, `📋 Nagroda za task „${task.title}”: ${describeReward(task.reward)}!`);
  saveCharacter(player);
}

// --- Nagrody dzienne za logowanie ---
function dateKey(date) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function dailyState(player) {
  const today = dateKey(new Date());
  const canClaim = player.lastDailyClaim !== today;
  // Seria, którą gracz będzie miał po odebraniu dzisiejszej nagrody
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const nextStreak = player.lastDailyClaim === dateKey(yesterday)
    ? player.dailyStreak + 1 : 1;
  const streak = canClaim ? nextStreak : player.dailyStreak;
  return {
    canClaim,
    streak: player.dailyStreak,
    cycleDay: ((Math.max(1, streak) - 1) % DAILY_REWARDS.length) + 1,
    rewards: DAILY_REWARDS,
  };
}

function describeReward(reward) {
  const parts = [];
  if (reward.gold) parts.push(`${reward.gold} złota`);
  if (reward.potions) parts.push(`${reward.potions} mikstura(y)`);
  if (reward.xp) parts.push(`${reward.xp} XP`);
  return parts.join(", ");
}

function claimDailyReward(player) {
  const today = dateKey(new Date());
  if (player.lastDailyClaim === today) {
    return tellPlayer(player, "🎁 Dzisiejsza nagroda jest już odebrana. Wróć jutro!");
  }
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  player.dailyStreak = player.lastDailyClaim === dateKey(yesterday)
    ? player.dailyStreak + 1 : 1;
  player.lastDailyClaim = today;

  const reward = DAILY_REWARDS[(player.dailyStreak - 1) % DAILY_REWARDS.length];
  if (reward.gold) player.gold += reward.gold;
  if (reward.potions) player.potions += reward.potions;
  if (reward.xp) gainXp(player, reward.xp);
  tellPlayer(player,
    `🎁 Nagroda dzienna (dzień ${player.dailyStreak} z rzędu): ${describeReward(reward)}!`);
  saveCharacter(player);
}

// --- Arena PvP 1 na 1 ---
const duels = new Map(); // id -> { a, b, wager, startsAt, endsAt, returnPos }
let nextDuelId = 1;

function duelOpponent(player) {
  const duel = duels.get(player.duelId);
  if (!duel) return null;
  return players.get(duel.a === player.id ? duel.b : duel.a) ?? null;
}

function inviteToDuel(player, toName, wager) {
  wager = Math.max(0, Math.floor(Number(wager) || 0));
  if (player.duelId) return tellPlayer(player, "Już walczysz na arenie!");
  if (!player.alive) return tellPlayer(player, "Nie możesz wyzwać nikogo, będąc martwym.");
  if (wager > player.gold) return tellPlayer(player, `Masz tylko ${player.gold} złota na zakład.`);
  const target = [...players.values()]
    .find((p) => p.name.toLowerCase() === toName.trim().toLowerCase());
  if (!target) return tellPlayer(player, `Nie ma gracza o nazwie „${toName}” online.`);
  if (target.id === player.id) return tellPlayer(player, "Nie możesz walczyć sam ze sobą.");
  if (target.duelId) return tellPlayer(player, `${target.name} już walczy na arenie.`);
  if (!target.alive) return tellPlayer(player, `${target.name} jest martwy.`);
  target.duelInvite = { from: player.name, wager };
  tellPlayer(target, `🏟 ${player.name} wyzywa Cię na pojedynek na arenie` +
    (wager ? ` o ${wager} złota` : "") + "!");
  tellPlayer(player, `🏟 Wysłano wyzwanie do gracza ${target.name}.`);
}

function acceptDuel(player) {
  const invite = player.duelInvite;
  player.duelInvite = null;
  const challenger = invite
    ? [...players.values()].find((p) => p.name === invite.from) : null;
  if (!challenger || challenger.duelId || player.duelId || !challenger.alive || !player.alive) {
    return tellPlayer(player, "Wyzwanie wygasło.");
  }
  const wager = invite.wager;
  if (challenger.gold < wager || player.gold < wager) {
    tellPlayer(challenger, "🏟 Pojedynek odwołany: ktoś nie ma złota na zakład.");
    return tellPlayer(player, "🏟 Pojedynek odwołany: ktoś nie ma złota na zakład.");
  }
  cancelTrade(challenger, "poszedł na arenę");
  cancelTrade(player, "poszedł na arenę");
  challenger.gold -= wager;
  player.gold -= wager;
  const duel = {
    id: nextDuelId++, a: challenger.id, b: player.id, wager,
    startsAt: Date.now() + DUEL_COUNTDOWN_MS,
    endsAt: Date.now() + DUEL_COUNTDOWN_MS + DUEL_TIMEOUT_MS,
    returnPos: {
      [challenger.id]: { x: challenger.x, y: challenger.y, zone: challenger.zone },
      [player.id]: { x: player.x, y: player.y, zone: player.zone },
    },
  };
  duels.set(duel.id, duel);
  for (const [fighter, offset] of [[challenger, -110], [player, 110]]) {
    fighter.duelId = duel.id;
    fighter.zone = "world";
    fighter.x = ARENA.x + offset;
    fighter.y = ARENA.y;
    fighter.hp = fighter.maxHp;
    fighter.mana = fighter.maxMana;
    fighter.input = { dx: 0, dy: 0 };
    saveCharacter(fighter);
  }
  announce(`🏟 POJEDYNEK NA ARENIE: ${challenger.name} vs ${player.name}` +
    (wager ? ` o ${wager * 2} złota` : "") + "! Start za 3 sekundy…");
}

function declineDuel(player) {
  const challenger = player.duelInvite
    ? [...players.values()].find((p) => p.name === player.duelInvite.from) : null;
  player.duelInvite = null;
  if (challenger) tellPlayer(challenger, `🏟 ${player.name} odrzucił wyzwanie na arenę.`);
}

function endDuel(duel, winner, loser, reason) {
  duels.delete(duel.id);
  const fighters = [players.get(duel.a), players.get(duel.b)].filter(Boolean);
  for (const fighter of fighters) {
    fighter.duelId = null;
    fighter.alive = true;
    fighter.hp = fighter.maxHp;
    fighter.mana = fighter.maxMana;
    const back = duel.returnPos[fighter.id];
    if (back) { fighter.x = back.x; fighter.y = back.y; fighter.zone = back.zone ?? "world"; }
    fighter.input = { dx: 0, dy: 0 };
  }
  if (winner && loser) {
    winner.arenaWins++;
    trackTask(winner, "arenaWins");
    loser.arenaLosses++;
    winner.gold += duel.wager * 2;
    announce(`🏟 ${winner.name} wygrywa pojedynek z graczem ${loser.name} ${reason}` +
      (duel.wager ? ` i zgarnia ${duel.wager * 2} złota` : "") + "!");
  } else {
    for (const fighter of fighters) fighter.gold += duel.wager;
    announce(`🏟 Pojedynek ${fighters.map((f) => f.name).join(" vs ")} kończy się remisem ${reason}. Zakłady zwrócone.`);
  }
  for (const fighter of fighters) saveCharacter(fighter);
}

function forfeitDuel(player) {
  const duel = duels.get(player.duelId);
  if (!duel) return;
  const opponent = duelOpponent(player);
  endDuel(duel, opponent, player, "przez poddanie (wyjście z gry)");
}

// Wywoływane co sekundę: limit czasu pojedynku
function updateDuels() {
  const now = Date.now();
  for (const duel of [...duels.values()]) {
    if (now < duel.endsAt) continue;
    const a = players.get(duel.a), b = players.get(duel.b);
    if (!a || !b) continue;
    const hpA = a.hp / a.maxHp, hpB = b.hp / b.maxHp;
    if (hpA === hpB) endDuel(duel, null, null, "po limicie czasu");
    else if (hpA > hpB) endDuel(duel, a, b, "na punkty po limicie czasu");
    else endDuel(duel, b, a, "na punkty po limicie czasu");
  }
}

function arenaState(viewer) {
  const duel = duels.get(viewer.duelId);
  const opponent = duelOpponent(viewer);
  return {
    x: ARENA.x, y: ARENA.y, radius: ARENA.radius,
    invite: viewer.duelInvite,
    myWins: viewer.arenaWins, myLosses: viewer.arenaLosses,
    duel: duel && opponent ? {
      opponent: opponent.name,
      opponentHp: Math.max(0, Math.round(opponent.hp)),
      opponentMaxHp: opponent.maxHp,
      wager: duel.wager,
      countdown: Math.max(0, Math.ceil((duel.startsAt - Date.now()) / 1000)),
      secondsLeft: Math.max(0, Math.round((duel.endsAt - Date.now()) / 1000)),
    } : null,
    activeDuels: [...duels.values()].map((d) => ({
      a: players.get(d.a)?.name ?? "?", b: players.get(d.b)?.name ?? "?",
    })),
  };
}

// --- Handel między graczami ---
const trades = new Map(); // id -> { a, b, offers: {id: offer}, confirmed: {id: bool} }
let nextTradeId = 1;
const emptyOffer = () => ({ gold: 0, potions: 0, weapon: false, armor: false });

function inviteToTrade(player, toName) {
  if (player.tradeId) return tellPlayer(player, "Już handlujesz z innym graczem.");
  const target = [...players.values()]
    .find((p) => p.name.toLowerCase() === toName.trim().toLowerCase());
  if (!target) return tellPlayer(player, `Nie ma gracza o nazwie „${toName}” online.`);
  if (target.id === player.id) return tellPlayer(player, "Nie możesz handlować sam ze sobą.");
  if (target.tradeId) return tellPlayer(player, `${target.name} już z kimś handluje.`);
  if (player.zone !== target.zone || distance(player, target) > TRADE_RANGE) {
    return tellPlayer(player, `Podejdź bliżej do gracza ${target.name}, żeby handlować.`);
  }
  target.tradeInviteFrom = player.name;
  tellPlayer(target, `🤝 ${player.name} proponuje handel!`);
  tellPlayer(player, `🤝 Wysłano propozycję handlu do gracza ${target.name}.`);
}

function acceptTrade(player) {
  const inviter = [...players.values()].find((p) => p.name === player.tradeInviteFrom);
  player.tradeInviteFrom = null;
  if (!inviter || inviter.tradeId || player.tradeId) {
    return tellPlayer(player, "Propozycja handlu wygasła.");
  }
  if (player.zone !== inviter.zone || distance(player, inviter) > TRADE_RANGE) {
    return tellPlayer(player, "Jesteście za daleko od siebie, żeby handlować.");
  }
  const trade = {
    id: nextTradeId++, a: inviter.id, b: player.id,
    offers: { [inviter.id]: emptyOffer(), [player.id]: emptyOffer() },
    confirmed: { [inviter.id]: false, [player.id]: false },
  };
  trades.set(trade.id, trade);
  inviter.tradeId = trade.id;
  player.tradeId = trade.id;
  tellPlayer(inviter, `🤝 Handel z graczem ${player.name} rozpoczęty.`);
  tellPlayer(player, `🤝 Handel z graczem ${inviter.name} rozpoczęty.`);
}

function declineTrade(player) {
  const inviter = [...players.values()].find((p) => p.name === player.tradeInviteFrom);
  player.tradeInviteFrom = null;
  if (inviter) tellPlayer(inviter, `🤝 ${player.name} odrzucił propozycję handlu.`);
}

function tradePartner(player) {
  const trade = trades.get(player.tradeId);
  if (!trade) return null;
  return players.get(trade.a === player.id ? trade.b : trade.a) ?? null;
}

function cancelTrade(player, reason) {
  const trade = trades.get(player.tradeId);
  if (!trade) return;
  const partner = tradePartner(player);
  trades.delete(trade.id);
  player.tradeId = null;
  if (partner) {
    partner.tradeId = null;
    tellPlayer(partner, `🤝 Handel przerwany: ${player.name} ${reason}.`);
  }
}

function setTradeOffer(player, msg) {
  const trade = trades.get(player.tradeId);
  if (!trade) return;
  const gold = Math.max(0, Math.floor(Number(msg.gold) || 0));
  const potions = Math.max(0, Math.floor(Number(msg.potions) || 0));
  if (gold > player.gold) return tellPlayer(player, `Masz tylko ${player.gold} złota.`);
  if (potions > player.potions) return tellPlayer(player, `Masz tylko ${player.potions} mikstur(y).`);
  trade.offers[player.id] = {
    gold, potions,
    weapon: !!msg.weapon && !!player.weapon,
    armor: !!msg.armor && !!player.armor,
  };
  // Każda zmiana oferty kasuje potwierdzenia obu stron (ochrona przed oszustwem)
  trade.confirmed[trade.a] = false;
  trade.confirmed[trade.b] = false;
}

function confirmTrade(player) {
  const trade = trades.get(player.tradeId);
  const partner = tradePartner(player);
  if (!trade || !partner) return;
  if (distance(player, partner) > TRADE_RANGE) {
    return cancelTrade(player, "oddalił się za bardzo");
  }
  trade.confirmed[player.id] = true;
  if (!trade.confirmed[trade.a] || !trade.confirmed[trade.b]) {
    tellPlayer(partner, `🤝 ${player.name} potwierdził ofertę. Sprawdź ją i potwierdź swoją.`);
    return;
  }
  // Obie strony potwierdziły — sprawdź wszystko jeszcze raz i wykonaj wymianę
  const a = players.get(trade.a), b = players.get(trade.b);
  const offerA = trade.offers[trade.a], offerB = trade.offers[trade.b];
  const valid = (p, o) => p.gold >= o.gold && p.potions >= o.potions &&
    (!o.weapon || p.weapon) && (!o.armor || p.armor);
  trades.delete(trade.id);
  a.tradeId = null; b.tradeId = null;
  if (!valid(a, offerA) || !valid(b, offerB)) {
    tellPlayer(a, "🤝 Handel anulowany: oferta przestała być aktualna.");
    tellPlayer(b, "🤝 Handel anulowany: oferta przestała być aktualna.");
    return;
  }
  a.gold += offerB.gold - offerA.gold;
  b.gold += offerA.gold - offerB.gold;
  a.potions += offerB.potions - offerA.potions;
  b.potions += offerA.potions - offerB.potions;
  // Broń i zbroja zamieniają się miejscami, jeśli choć jedna strona je oferuje
  if (offerA.weapon || offerB.weapon) [a.weapon, b.weapon] = [b.weapon, a.weapon];
  if (offerA.armor || offerB.armor) [a.armor, b.armor] = [b.armor, a.armor];
  saveCharacter(a);
  saveCharacter(b);
  trackTask(a, "trades");
  trackTask(b, "trades");
  tellPlayer(a, `🤝 Handel z graczem ${b.name} zakończony pomyślnie!`);
  tellPlayer(b, `🤝 Handel z graczem ${a.name} zakończony pomyślnie!`);
}

function tradeState(viewer) {
  const trade = trades.get(viewer.tradeId);
  const partner = tradePartner(viewer);
  if (!trade || !partner) return { inviteFrom: viewer.tradeInviteFrom };
  const describeOffer = (owner, offer) => ({
    gold: offer.gold, potions: offer.potions,
    weapon: offer.weapon ? owner.weapon : null,
    armor: offer.armor ? owner.armor : null,
  });
  return {
    inviteFrom: viewer.tradeInviteFrom,
    partner: partner.name,
    myOffer: describeOffer(viewer, trade.offers[viewer.id]),
    theirOffer: describeOffer(partner, trade.offers[partner.id]),
    myConfirmed: trade.confirmed[viewer.id],
    theirConfirmed: trade.confirmed[partner.id],
    myWeapon: viewer.weapon, myArmor: viewer.armor,
  };
}

// --- Wojna gildii o zamek ---
function ownsCastle(player) {
  return player.guildId && player.guildId === castleOwnerGuildId;
}

function startWar(player) {
  const guild = guildOfPlayer(player);
  if (!guild) return tellPlayer(player, "Musisz być w gildii, żeby wypowiedzieć wojnę o zamek.");
  if (guildRank(player) !== "leader") {
    return tellPlayer(player, "Tylko lider gildii może rozpocząć wojnę o zamek.");
  }
  if (war) return tellPlayer(player, "Wojna o zamek już trwa!");
  if (Date.now() < warCooldownUntil) {
    const minutes = Math.ceil((warCooldownUntil - Date.now()) / 60000);
    return tellPlayer(player, `Zamek odpoczywa po wojnie. Następna za ok. ${minutes} min.`);
  }
  war = { endsAt: Date.now() + WAR_DURATION_MS, scores: new Map() };
  const owner = castleOwnerGuildId ? guilds[castleOwnerGuildId] : null;
  announce(`⚔🏰 WOJNA O ZAMEK! Gildia ${guild.name} [${guild.tag}] rusza do ataku` +
    (owner ? ` na zamek gildii ${owner.name} [${owner.tag}]` : " na niczyj zamek") +
    `. Zamek jest na północy mapy — kto dłużej utrzyma strefę zamku przez ` +
    `${Math.round(WAR_DURATION_MS / 1000)} s, wygrywa!`);
}

// Wywoływane co sekundę z pętli gry
function updateWar() {
  if (!war) return;
  const now = Date.now();
  if (now >= war.endsAt) {
    const ranking = [...war.scores.entries()].sort((a, b) => b[1] - a[1]);
    war = null;
    warCooldownUntil = now + WAR_COOLDOWN_MS;
    if (ranking.length === 0 || ranking[0][1] === 0) {
      announce("⚔🏰 Wojna o zamek skończyła się bez zwycięzcy — nikt nie utrzymał strefy zamku.");
      return;
    }
    const [winnerId, points] = ranking[0];
    const winner = guilds[winnerId];
    if (!winner) return;
    if (winnerId === castleOwnerGuildId) {
      announce(`⚔🏰 Gildia ${winner.name} [${winner.tag}] obroniła zamek (${points} pkt)!`);
    } else {
      castleOwnerGuildId = winnerId;
      persistCastle().catch((err) => console.error("Błąd zapisu zamku:", err));
      announce(`⚔🏰 Gildia ${winner.name} [${winner.tag}] zdobyła zamek (${points} pkt)! ` +
        "Jej członkowie dostają +10% XP i złota z łupów.");
    }
    return;
  }
  // Punkty: 1 pkt/s za każdego członka gildii w strefie zamku
  for (const player of players.values()) {
    if (!player.alive || !player.guildId || player.zone !== "world") continue;
    if (distance(player, CASTLE) <= CASTLE.radius) {
      war.scores.set(player.guildId, (war.scores.get(player.guildId) ?? 0) + 1);
    }
  }
}

function castleState(viewer) {
  const owner = castleOwnerGuildId ? guilds[castleOwnerGuildId] : null;
  return {
    x: CASTLE.x, y: CASTLE.y, radius: CASTLE.radius,
    owner: owner ? { name: owner.name, tag: owner.tag } : null,
    ownerIsMine: ownsCastle(viewer),
    war: war ? {
      secondsLeft: Math.max(0, Math.round((war.endsAt - Date.now()) / 1000)),
      scores: [...war.scores.entries()]
        .map(([guildId, points]) => ({
          name: guilds[guildId]?.name ?? "?", tag: guilds[guildId]?.tag ?? "?",
          points, mine: guildId === viewer.guildId,
        }))
        .sort((a, b) => b.points - a.points),
    } : null,
    cooldownSecondsLeft: Math.max(0, Math.round((warCooldownUntil - Date.now()) / 1000)),
    canStart: !war && Date.now() >= warCooldownUntil && guildRank(viewer) === "leader",
  };
}

// --- Ranking graczy (wszyscy, także offline) ---
const RANKING_CATEGORIES = {
  level: (a, b) => b.level - a.level || b.xp - a.xp,
  pvp: (a, b) => b.pvpKills - a.pvpKills || b.level - a.level,
  gold: (a, b) => b.gold - a.gold || b.level - a.level,
  bosses: (a, b) => b.bossKills - a.bossKills || b.monsterKills - a.monsterKills,
  arena: (a, b) => b.arenaWins - a.arenaWins || a.arenaLosses - b.arenaLosses,
};

function rankingState(viewer) {
  // Baza: zapisane postacie; gracze online nadpisują świeższymi danymi
  const byName = new Map();
  for (const account of Object.values(accounts)) {
    const c = account.character;
    if (!c) continue;
    byName.set(account.username, {
      name: account.username,
      level: c.level ?? 1, xp: c.xp ?? 0, gold: c.gold ?? 0,
      pvpKills: c.pvpKills ?? 0, monsterKills: c.monsterKills ?? 0,
      bossKills: c.bossKills ?? 0,
      arenaWins: c.arenaWins ?? 0, arenaLosses: c.arenaLosses ?? 0,
      classIcon: (CLASSES[c.classId] ?? CLASSES.warrior).icon,
      guildTag: findGuildOfUsername(account.username)?.tag ?? null,
      online: false,
    });
  }
  for (const player of players.values()) {
    byName.set(player.name, {
      name: player.name, level: player.level, xp: player.xp, gold: player.gold,
      pvpKills: player.pvpKills, monsterKills: player.monsterKills,
      bossKills: player.bossKills,
      arenaWins: player.arenaWins, arenaLosses: player.arenaLosses,
      classIcon: classOf(player).icon,
      guildTag: guildOfPlayer(player)?.tag ?? null, online: true,
    });
  }
  const entries = [...byName.values()];
  const result = {};
  for (const [category, compare] of Object.entries(RANKING_CATEGORIES)) {
    const sorted = [...entries].sort(compare);
    result[category] = {
      top: sorted.slice(0, 10),
      myRank: sorted.findIndex((e) => e.name === viewer.name) + 1,
      total: sorted.length,
    };
  }
  return result;
}

// --- Czat: ogólny i prywatny ---
function sendWhisper(fromPlayer, toName, text) {
  const target = [...players.values()]
    .find((p) => p.name.toLowerCase() === toName.trim().toLowerCase());
  if (!target) {
    return tellPlayer(fromPlayer, `Nie ma gracza o nazwie „${toName}” online.`);
  }
  if (target === fromPlayer) {
    return tellPlayer(fromPlayer, "Nie możesz wysłać prywatnej wiadomości do siebie.");
  }
  if (!text.trim()) return;
  if (target.socket.readyState === 1) {
    target.socket.send(JSON.stringify({ type: "whisper", from: fromPlayer.name, text }));
  }
  if (fromPlayer.socket.readyState === 1) {
    fromPlayer.socket.send(JSON.stringify({ type: "whisperSent", to: target.name, text }));
  }
}

function handleChat(player, text) {
  const guildMatch = text.match(/^\/g\s+([\s\S]+)$/i);
  if (guildMatch) {
    const guild = guildOfPlayer(player);
    if (!guild) return tellPlayer(player, "Nie jesteś w gildii.");
    for (const member of guild.members) {
      const online = [...players.values()].find((p) => p.name === member.name);
      if (online?.socket.readyState === 1) {
        online.socket.send(JSON.stringify(
          { type: "guildChat", from: player.name, tag: guild.tag, text: guildMatch[1] }));
      }
    }
    return;
  }
  const partyMatch = text.match(/^\/p\s+([\s\S]+)$/i);
  if (partyMatch) {
    if (!player.partyId) return tellPlayer(player, "Nie jesteś w drużynie. Zaproś kogoś przyciskiem w panelu drużyny.");
    for (const member of partyMembers(player)) {
      if (member.socket.readyState === 1) {
        member.socket.send(JSON.stringify({ type: "partyChat", from: player.name, text: partyMatch[1] }));
      }
    }
    return;
  }
  // Komenda prywatnej wiadomości: /w Nazwa treść  (też /msg i /tell)
  const match = text.match(/^\/(?:w|msg|tell)\s+(\S+)\s+([\s\S]+)$/i);
  if (match) return sendWhisper(player, match[1], match[2]);
  if (/^\/(?:w|msg|tell)\b/i.test(text)) {
    return tellPlayer(player, "Użycie: /w NazwaGracza treść wiadomości");
  }
  broadcast({ type: "chat", from: player.name, text });
}

// Zapisuj wszystkie postacie co 5 sekund (na wypadek awarii serwera)
setInterval(() => {
  for (const player of players.values()) saveCharacter(player);
}, 5000);

function petOf(player) {
  return PETS.find((pet) => pet.id === player.pet?.id) ?? null;
}

function gainXp(player, amount) {
  if (ownsCastle(player)) amount = Math.floor(amount * 1.1); // bonus zamku +10% XP
  const pet = petOf(player);
  if (pet?.xpPct) amount = Math.floor(amount * (1 + pet.xpPct / 100));
  player.xp += amount;
  while (player.xp >= player.level * XP_PER_LEVEL) {
    player.level++;
    player.hp = player.maxHp; // awans leczy do pełna
    announce(`${player.name} osiągnął poziom ${player.level}!`);
  }
}

function currentQuest(player) {
  return QUESTS[player.questStage] ?? REPEATABLE_QUEST;
}

function questState(player) {
  const quest = currentQuest(player);
  return {
    title: quest.title,
    description: quest.description,
    target: quest.target,
    progress: Math.min(player.questProgress, quest.target),
    rewardGold: quest.rewardGold,
    rewardXp: quest.rewardXp,
    rewardPotions: quest.rewardPotions,
    status: !player.questActive ? "available"
      : player.questProgress >= quest.target ? "ready" : "active",
  };
}

function talkToQuestGiver(player) {
  if (!player.alive) return;
  if (player.zone !== "world" || distance(player, QUEST_GIVER) > QUEST_RANGE) {
    return tellPlayer(player, "Podejdź bliżej do Strażnika Marka, żeby porozmawiać.");
  }
  const quest = currentQuest(player);

  if (!player.questActive) {
    player.questActive = true;
    player.questProgress = 0;
    tellPlayer(player, `📜 Nowa misja: ${quest.title} — ${quest.description} Nagroda: ${quest.rewardGold} złota i ${quest.rewardXp} XP.`);
  } else if (player.questProgress < quest.target) {
    tellPlayer(player, `📜 ${quest.title}: pokonano ${player.questProgress}/${quest.target} potworów. Powodzenia!`);
  } else {
    player.gold += quest.rewardGold;
    player.potions += quest.rewardPotions;
    gainXp(player, quest.rewardXp);
    tellPlayer(player, `✅ Misja ukończona: ${quest.title}! Nagroda: ${quest.rewardGold} złota, ${quest.rewardXp} XP${quest.rewardPotions ? ` i ${quest.rewardPotions} mikstura(y)` : ""}.`);
    player.questStage++;
    player.questActive = false;
    player.questProgress = 0;
  }
  saveCharacter(player);
}

const classOf = (player) => CLASSES[player.classId] ?? CLASSES.warrior;

// Sprawdź cooldown i manę przed atakiem; zwraca klasę albo null
function prepareAttack(player) {
  const cls = classOf(player);
  const now = Date.now();
  if (!player.alive || now - player.lastAttackAt < cls.cooldownMs) return null;
  if (cls.manaCost > 0 && player.mana < cls.manaCost) {
    tellPlayer(player, "🔮 Za mało many! Poczekaj, aż się zregeneruje.");
    return null;
  }
  return cls;
}

function spendAttack(player, cls, target) {
  player.lastAttackAt = Date.now();
  if (cls.manaCost > 0) player.mana -= cls.manaCost;
  if (cls.range > 100) {
    // Pocisk/zaklęcie: klient animuje lot od atakującego do celu
    broadcast({
      type: "projectile",
      x1: Math.round(player.x), y1: Math.round(player.y),
      x2: Math.round(target.x), y2: Math.round(target.y),
      kind: player.classId === "mage" ? "magic" : "arrow",
    });
  }
  const [minDmg, maxDmg] = cls.damage;
  return Math.round(random(minDmg, maxDmg)) + (player.level - 1) * 3 +
    gearDamageBonus(player) + (petOf(player)?.damage ?? 0);
}

// --- Walka gracza ---
function playerAttack(player) {
  const cls = prepareAttack(player);
  if (!cls) return;
  const now = Date.now();

  // Znajdź najbliższego żywego potwora w zasięgu
  let target = null;
  let best = Infinity;
  for (const monster of monsters.values()) {
    if (!monster.alive || monster.zone !== player.zone) continue;
    const d = distance(player, monster) - (monster.radius ?? 18);
    if (d < cls.range && d < best) {
      best = d;
      target = monster;
    }
  }
  if (!target) return;

  const damage = spendAttack(player, cls, target);
  damageMonster(player, target, damage);
}

// Zadaj obrażenia potworowi i obsłuż jego śmierć (XP, łup, misje, drużyna).
// Używane przez zwykły atak i umiejętności specjalne.
function damageMonster(player, target, damage) {
  const now = Date.now();
  target.hp -= damage;
  broadcast({ type: "hit", x: target.x, y: target.y, amount: damage, kind: "monster" });

  if (target.hp <= 0) {
    player.monsterKills++;
    trackTask(player, "monsterKills");
    if (target.zone === "dungeon") trackTask(player, "dungeonKills");
    if (target.isBoss) { player.bossKills++; trackTask(player, "bossKills"); }
    target.alive = false;
    target.hp = 0;
    target.respawnAt = now + (target.respawnMs ?? (target.isBoss ? BOSS_RESPAWN_MS : MONSTER_RESPAWN_MS));
    const xpReward = target.xpReward ?? XP_PER_KILL;
    gainXp(player, xpReward);
    dropLoot(target);
    if (target.isBoss) {
      announce(`👑 ${player.name} pokonał bossa: ${target.name}! (+${xpReward} XP) Boss odrodzi się za 3 minuty.`);
    } else {
      announce(`${player.name} pokonał potwora: ${target.name} (+${xpReward} XP)`);
    }

    const questCredit = (member) => {
      if (!member.questActive) return;
      const quest = currentQuest(member);
      if (member.questProgress < quest.target) {
        member.questProgress++;
        if (member.questProgress >= quest.target) {
          tellPlayer(member, `📜 Misja ${quest.title} wykonana! Wróć do Strażnika Marka po nagrodę.`);
        } else {
          tellPlayer(member, `📜 ${quest.title}: ${member.questProgress}/${quest.target}`);
        }
      }
    };
    questCredit(player);
    // Drużyna w pobliżu dostaje połowę XP i postęp misji
    for (const member of partyMembers(player)) {
      if (member === player || !member.alive || member.zone !== player.zone) continue;
      if (distance(member, target) > PARTY_XP_RANGE) continue;
      const share = Math.floor(xpReward / 2);
      gainXp(member, share);
      tellPlayer(member, `👥 +${share} XP z drużyny (zabójstwo: ${target.name}).`);
      questCredit(member);
      saveCharacter(member);
    }
    saveCharacter(player); // XP, poziom i misję zapisujemy od razu po zabójstwie
  }
}

// --- Umiejętności specjalne klas (klawisz R) ---
function useAbility(player) {
  if (!player.alive) return;
  const cls = classOf(player);
  const ability = cls.ability;
  const now = Date.now();
  if (now < player.abilityReadyAt) {
    const seconds = Math.ceil((player.abilityReadyAt - now) / 1000);
    return tellPlayer(player, `${ability.icon} ${ability.name} będzie gotowa za ${seconds} s.`);
  }
  if (ability.manaCost > 0 && player.mana < ability.manaCost) {
    return tellPlayer(player, `🔮 ${ability.name} kosztuje ${ability.manaCost} many, masz ${Math.floor(player.mana)}.`);
  }

  const levelBonus = (player.level - 1) * 3 + gearDamageBonus(player) + (petOf(player)?.damage ?? 0);
  const monstersIn = (center, radius) => [...monsters.values()]
    .filter((m) => m.alive && m.zone === player.zone && distance(center, m) <= radius);
  const pvpTargetsIn = (center, radius) => {
    if (player.duelId) {
      const duel = duels.get(player.duelId);
      const opponent = duelOpponent(player);
      return Date.now() >= duel.startsAt && opponent?.alive &&
        distance(center, opponent) <= radius ? [opponent] : [];
    }
    return inSafeZone(player) ? [] :
      [...players.values()].filter((o) => o !== player && o.alive && o.zone === player.zone && !inSafeZone(o) && !o.duelId &&
        !(player.partyId && o.partyId === player.partyId) &&
        !(player.guildId && o.guildId === player.guildId) && distance(center, o) <= radius);
  };
  const fx = (kind, x, y, radius) =>
    broadcast({ type: "abilityFx", kind, x: Math.round(x), y: Math.round(y), radius });

  let used = false;
  if (player.classId === "warrior") {
    // Wir ostrzy: wszyscy wrogowie wokół wojownika
    const radius = 120;
    const targets = monstersIn(player, radius);
    const pvpTargets = pvpTargetsIn(player, radius);
    if (!targets.length && !pvpTargets.length) {
      return tellPlayer(player, "🌪 Brak wrogów w zasięgu Wiru ostrzy.");
    }
    fx("whirlwind", player.x, player.y, radius);
    for (const m of targets) damageMonster(player, m, Math.round(random(25, 40)) + levelBonus);
    for (const o of pvpTargets) damagePlayer(o, Math.round(random(25, 40)) + levelBonus, player.name, player);
    used = true;
  } else if (player.classId === "mage") {
    // Nova ognia: eksplozja wokół najbliższego wroga w zasięgu zaklęć
    const nearest = [...monstersIn(player, cls.range), ...pvpTargetsIn(player, cls.range)]
      .sort((a, b) => distance(player, a) - distance(player, b))[0];
    if (!nearest) return tellPlayer(player, "💥 Brak wroga w zasięgu Novy ognia.");
    const radius = 140;
    fx("nova", nearest.x, nearest.y, radius);
    for (const m of monstersIn(nearest, radius)) {
      damageMonster(player, m, Math.round(random(35, 55)) + levelBonus);
    }
    for (const o of pvpTargetsIn(nearest, radius)) {
      damagePlayer(o, Math.round(random(35, 55)) + levelBonus, player.name, player);
    }
    used = true;
  } else if (player.classId === "archer") {
    // Deszcz strzał: 3 najbliżsi wrogowie w zasięgu łuku
    const targets = [...monstersIn(player, cls.range), ...pvpTargetsIn(player, cls.range)]
      .sort((a, b) => distance(player, a) - distance(player, b)).slice(0, 3);
    if (!targets.length) return tellPlayer(player, "🎯 Brak wrogów w zasięgu Deszczu strzał.");
    for (const m of targets) {
      broadcast({ type: "projectile", x1: Math.round(player.x), y1: Math.round(player.y),
                  x2: Math.round(m.x), y2: Math.round(m.y), kind: "arrow" });
      if (m.isMonster) damageMonster(player, m, Math.round(random(18, 28)) + levelBonus);
      else damagePlayer(m, Math.round(random(18, 28)) + levelBonus, player.name, player);
    }
    used = true;
  } else if (player.classId === "paladin") {
    // Święta fala: leczy siebie i drużynę w pobliżu, rani wrogów wokół
    const radius = 170;
    fx("holy", player.x, player.y, radius);
    const heal = 45 + player.level * 5;
    const healed = [player, ...[...players.values()].filter((o) =>
      o !== player && o.alive && o.zone === player.zone &&
      player.partyId && o.partyId === player.partyId && distance(player, o) <= radius)];
    for (const ally of healed) {
      ally.hp = Math.min(ally.maxHp, ally.hp + heal);
      broadcast({ type: "hit", x: ally.x, y: ally.y, amount: heal, kind: "heal" });
    }
    for (const m of monstersIn(player, radius)) {
      damageMonster(player, m, Math.round(random(20, 35)) + levelBonus);
    }
    for (const o of pvpTargetsIn(player, radius)) {
      damagePlayer(o, Math.round(random(20, 35)) + levelBonus, player.name, player);
    }
    used = true;
  } else if (player.classId === "necromancer") {
    // Wysysanie duszy: najbliższy wróg traci życie, nekromanta je odzyskuje
    const nearest = [...monstersIn(player, cls.range), ...pvpTargetsIn(player, cls.range)]
      .sort((a, b) => distance(player, a) - distance(player, b))[0];
    if (!nearest) return tellPlayer(player, "👻 Brak wroga w zasięgu Wysysania duszy.");
    const dmg = Math.round(random(40, 60)) + levelBonus;
    broadcast({ type: "projectile", x1: Math.round(player.x), y1: Math.round(player.y),
                x2: Math.round(nearest.x), y2: Math.round(nearest.y), kind: "soul" });
    fx("soul", nearest.x, nearest.y, 60);
    if (nearest.isMonster) damageMonster(player, nearest, dmg);
    else damagePlayer(nearest, dmg, player.name, player);
    const drained = Math.round(dmg / 2);
    player.hp = Math.min(player.maxHp, player.hp + drained);
    broadcast({ type: "hit", x: player.x, y: player.y, amount: drained, kind: "heal" });
    used = true;
  } else if (player.classId === "assassin") {
    // Cios w plecy: teleport za najbliższego wroga i krytyczne obrażenia
    const nearest = [...monstersIn(player, 300), ...pvpTargetsIn(player, 300)]
      .sort((a, b) => distance(player, a) - distance(player, b))[0];
    if (!nearest) return tellPlayer(player, "🌑 Brak wroga w zasięgu Ciosu w plecy.");
    fx("shadow", player.x, player.y, 55);
    const angle = Math.atan2(player.y - nearest.y, player.x - nearest.x);
    player.x = clamp(nearest.x + Math.cos(angle) * 42, 30,
                     ZONES[player.zone].width - 30);
    player.y = clamp(nearest.y + Math.sin(angle) * 42, 30,
                     ZONES[player.zone].height - 30);
    fx("shadow", player.x, player.y, 55);
    const dmg = Math.round(random(50, 80)) + levelBonus;
    if (nearest.isMonster) damageMonster(player, nearest, dmg);
    else damagePlayer(nearest, dmg, player.name, player);
    used = true;
  }

  if (used) {
    player.mana -= ability.manaCost;
    player.abilityReadyAt = now + ability.cooldownMs;
    tellPlayer(player, `${ability.icon} Użyto umiejętności: ${ability.name}!`);
  }
}

// --- Zaklęcia Ultimate (klawisz T, odnowienie 90 s) ---
function useUltimate(player) {
  if (!player.alive) return;
  const cls = classOf(player);
  const ult = cls.ultimate;
  const now = Date.now();
  if (now < player.ultimateReadyAt) {
    const seconds = Math.ceil((player.ultimateReadyAt - now) / 1000);
    return tellPlayer(player, `${ult.icon} ${ult.name} będzie gotowe za ${seconds} s.`);
  }
  const levelBonus = (player.level - 1) * 4 + gearDamageBonus(player) + (petOf(player)?.damage ?? 0);
  const monstersIn = (center, radius) => [...monsters.values()]
    .filter((m) => m.alive && m.zone === player.zone && distance(center, m) <= radius);
  const pvpTargetsIn = (center, radius) => {
    if (player.duelId) {
      const duel = duels.get(player.duelId);
      const opponent = duelOpponent(player);
      return Date.now() >= duel.startsAt && opponent?.alive &&
        distance(center, opponent) <= radius ? [opponent] : [];
    }
    return inSafeZone(player) ? [] :
      [...players.values()].filter((o) => o !== player && o.alive && o.zone === player.zone && !inSafeZone(o) && !o.duelId &&
        !(player.partyId && o.partyId === player.partyId) &&
        !(player.guildId && o.guildId === player.guildId) && distance(center, o) <= radius);
  };
  const fx = (kind, x, y, radius) =>
    broadcast({ type: "abilityFx", kind, x: Math.round(x), y: Math.round(y), radius, ultimate: true });
  const hitAll = (center, radius, min, max) => {
    let hits = 0;
    for (const m of monstersIn(center, radius)) {
      damageMonster(player, m, Math.round(random(min, max)) + levelBonus); hits++;
    }
    for (const o of pvpTargetsIn(center, radius)) {
      damagePlayer(o, Math.round(random(min, max)) + levelBonus, player.name, player); hits++;
    }
    return hits;
  };

  let used = false;
  if (player.classId === "warrior") {
    const radius = 230;
    if (!monstersIn(player, radius).length && !pvpTargetsIn(player, radius).length)
      return tellPlayer(player, "🌋 Brak wrogów w zasięgu Gniewu tytana.");
    fx("ult-warrior", player.x, player.y, radius);
    for (const m of monstersIn(player, radius)) {
      const a = Math.atan2(m.y - player.y, m.x - player.x);
      m.x = clamp(m.x + Math.cos(a) * 90, 30, ZONES[player.zone].width - 30);
      m.y = clamp(m.y + Math.sin(a) * 90, 30, ZONES[player.zone].height - 30);
    }
    hitAll(player, radius, 90, 130);
    used = true;
  } else if (player.classId === "mage") {
    const nearest = [...monstersIn(player, 380), ...pvpTargetsIn(player, 380)]
      .sort((a, b) => distance(player, a) - distance(player, b))[0];
    if (!nearest) return tellPlayer(player, "☄ Brak wroga w zasięgu Deszczu meteorów.");
    fx("ult-mage", nearest.x, nearest.y, 260);
    for (let i = 0; i < 5; i++)
      fx("nova", nearest.x + random(-160, 160), nearest.y + random(-160, 160), 110);
    hitAll(nearest, 260, 80, 120);
    used = true;
  } else if (player.classId === "archer") {
    const targets = [...monstersIn(player, 400), ...pvpTargetsIn(player, 400)];
    if (!targets.length) return tellPlayer(player, "🏹 Brak wrogów w zasięgu Tysiąca strzał.");
    fx("ult-archer", player.x, player.y, 400);
    for (const m of targets) {
      broadcast({ type: "projectile", x1: Math.round(player.x), y1: Math.round(player.y),
                  x2: Math.round(m.x), y2: Math.round(m.y), kind: "arrow" });
      if (m.isMonster) damageMonster(player, m, Math.round(random(55, 85)) + levelBonus);
      else damagePlayer(m, Math.round(random(55, 85)) + levelBonus, player.name, player);
    }
    used = true;
  } else if (player.classId === "paladin") {
    const radius = 260;
    fx("ult-paladin", player.x, player.y, radius);
    const healed = [player, ...[...players.values()].filter((o) =>
      o !== player && o.alive && o.zone === player.zone &&
      player.partyId && o.partyId === player.partyId && distance(player, o) <= radius)];
    for (const ally of healed) {
      ally.hp = ally.maxHp;
      ally.shieldUntil = now + 5000;
      broadcast({ type: "hit", x: ally.x, y: ally.y, amount: ally.maxHp, kind: "heal" });
    }
    hitAll(player, radius, 60, 95);
    used = true;
  } else if (player.classId === "necromancer") {
    const radius = 280;
    if (!monstersIn(player, radius).length && !pvpTargetsIn(player, radius).length)
      return tellPlayer(player, "💀 Brak wrogów w zasięgu Armii umarłych.");
    fx("ult-necromancer", player.x, player.y, radius);
    const hits = hitAll(player, radius, 65, 100);
    const drained = Math.min(player.maxHp - player.hp, hits * 25);
    player.hp += Math.max(0, drained);
    if (drained > 0)
      broadcast({ type: "hit", x: player.x, y: player.y, amount: drained, kind: "heal" });
    used = true;
  } else if (player.classId === "assassin") {
    const radius = 270;
    const targets = [...monstersIn(player, radius), ...pvpTargetsIn(player, radius)];
    if (!targets.length) return tellPlayer(player, "🌑 Brak wrogów w zasięgu Tańca cieni.");
    fx("ult-assassin", player.x, player.y, radius);
    for (const m of targets) {
      broadcast({ type: "projectile", x1: Math.round(player.x), y1: Math.round(player.y),
                  x2: Math.round(m.x), y2: Math.round(m.y), kind: "soul" });
      if (m.isMonster) damageMonster(player, m, Math.round(random(70, 110)) + levelBonus);
      else damagePlayer(m, Math.round(random(70, 110)) + levelBonus, player.name, player);
    }
    used = true;
  }

  if (used) {
    player.ultimateReadyAt = now + ult.cooldownMs;
    broadcast({ type: "event", text: `${ult.icon} ${player.name} używa ULTIMATE: ${ult.name}!` });
  }
}

function damagePlayer(player, damage, attackerName, killer = null) {
  if (!player.alive) return;
  // Na arenie bije tylko przeciwnik z pojedynku; potwory i osoby trzecie nie
  if (player.duelId && killer?.duelId !== player.duelId) return;
  if (killer?.duelId && killer.duelId !== player.duelId) return;
  if (Date.now() < (player.shieldUntil ?? 0)) {
    broadcast({ type: "hit", x: player.x, y: player.y, amount: 0, kind: "shield" });
    return;
  }
  damage = Math.max(1, damage - gearDefenseBonus(player));
  player.hp -= damage;
  broadcast({ type: "hit", x: player.x, y: player.y, amount: damage, kind: "player" });

  if (player.hp <= 0 && player.duelId && killer) {
    // Koniec pojedynku zamiast śmierci: obaj wracają cali i zdrowi
    endDuel(duels.get(player.duelId), killer, player, "przez nokaut");
    return;
  }
  if (player.hp <= 0) {
    player.hp = 0;
    player.alive = false;
    player.input = { dx: 0, dy: 0 };
    player.respawnAt = Date.now() + PLAYER_RESPAWN_MS;
    if (killer) {
      // PvP: zwycięzca zabiera część złota, statystyki zapisują się na kontach
      const stolen = Math.floor(player.gold * PVP_GOLD_STEAL_RATIO);
      player.gold -= stolen;
      killer.gold += stolen;
      killer.pvpKills++;
      player.pvpDeaths++;
      announce(`⚔ ${killer.name} pokonał gracza ${player.name} w PvP i zabrał ${stolen} złota!`);
      saveCharacter(killer);
    } else {
      announce(`${player.name} zginął z rąk potwora: ${attackerName}. Odrodzenie za 3 s…`);
    }
    saveCharacter(player);
  }
}

// --- PvP ---
function attackPlayer(player) {
  const cls = prepareAttack(player);
  if (!cls) return;

  if (player.duelId) {
    const duel = duels.get(player.duelId);
    if (Date.now() < duel.startsAt) return; // odliczanie przed walką
    const opponent = duelOpponent(player);
    if (!opponent?.alive || distance(player, opponent) > cls.range) return;
    const damage = spendAttack(player, cls, opponent);
    damagePlayer(opponent, damage, player.name, player);
    return;
  }

  if (inSafeZone(player)) {
    return tellPlayer(player, "🕊 Jesteś w strefie bezpiecznej — PvP jest tu wyłączone.");
  }

  // Najbliższy żywy gracz w zasięgu, poza strefą bezpieczną
  let target = null;
  let best = cls.range;
  for (const other of players.values()) {
    if (other === player || !other.alive || other.zone !== player.zone || inSafeZone(other) || other.duelId) continue;
    if (player.partyId && other.partyId === player.partyId) continue; // brak friendly fire
    if (player.guildId && other.guildId === player.guildId) continue; // gildia też
    const d = distance(player, other);
    if (d < best) { best = d; target = other; }
  }
  if (!target) return;

  const damage = spendAttack(player, cls, target);
  damagePlayer(target, damage, player.name, player);
}

// --- Łupy i ekwipunek ---
function dropLoot(monster) {
  const now = Date.now();
  const add = (item) => {
    const id = nextLootId++;
    loot.set(id, {
      id,
      zone: monster.zone,
      x: Math.round(monster.x + random(-24, 24)),
      y: Math.round(monster.y + random(-24, 24)),
      expiresAt: now + LOOT_EXPIRE_MS,
      ...item,
    });
  };

  if (monster.isBoss) {
    add({ kind: "gold", amount: Math.round(random(monster.goldReward[0], monster.goldReward[1])) });
    add({ kind: "potion", amount: 1 });
    add({ kind: "potion", amount: 1 });
    add(applyRarity({ ...monster.bossLoot }, "unique")); // boss zawsze daje unikat
    if (winterEventActive()) add({ kind: "gift", name: "Świąteczny prezent" });
    return;
  }
  const [goldMin, goldMax] = monster.goldDrop ?? [5, 15];
  add({ kind: "gold", amount: Math.round(random(goldMin, goldMax)) }); // złoto zawsze
  if (Math.random() < 0.35) add({ kind: "potion", amount: 1 });
  if (winterEventActive() && Math.random() < 0.25) {
    add({ kind: "gift", name: "Świąteczny prezent" }); // event świąteczny
  }
  if (Math.random() < 0.2) {
    // Losowy przedmiot do losowego slotu ekwipunku
    const slot = GEAR_SLOTS[Math.floor(Math.random() * GEAR_SLOTS.length)];
    const tiers = slot === "weapon" ? WEAPONS : slot === "armor" ? ARMORS : GEAR[slot];
    const gear = tiers[Math.floor(Math.random() * tiers.length)];
    add(applyRarity({ kind: slot, name: gear.name, bonus: gear.bonus }, rollRarity()));
  }
}

function tellPlayer(player, text) {
  if (player.socket.readyState === 1) {
    player.socket.send(JSON.stringify({ type: "event", text }));
  }
}

function pickupLoot(player, now) {
  for (const item of loot.values()) {
    if (now > item.expiresAt) {
      loot.delete(item.id);
      continue;
    }
    if (!player.alive || item.zone !== player.zone || distance(player, item) > LOOT_PICKUP_RANGE) continue;
    // Pełny plecak: przedmiot zostaje na ziemi zamiast sprzedać się automatycznie.
    // Inaczej przypadkowe wejście na rare/unique bezpowrotnie zamieniałoby go w złoto.
    if (GEAR_SLOTS.includes(item.kind) && player.bag.length >= BAG_SIZE) {
      if (now - (player.lastBagFullWarnAt ?? 0) > 5000) {
        player.lastBagFullWarnAt = now;
        tellPlayer(player, `🎒 Plecak pełny — ${item.name} (+${item.bonus}) zostaje na ziemi. Zrób miejsce w plecaku i wróć po niego, zanim zniknie.`);
      }
      continue;
    }
    loot.delete(item.id);

    if (item.kind === "gold") {
      let amount = ownsCastle(player) ? Math.floor(item.amount * 1.1) : item.amount;
      const pet = petOf(player);
      if (pet?.goldPct) amount = Math.floor(amount * (1 + pet.goldPct / 100));
      player.gold += amount;
      trackTask(player, "goldCollected", amount);
      tellPlayer(player, `Podniosłeś ${amount} złota (masz ${player.gold}).`);
    } else if (item.kind === "gift") {
      // Świąteczny prezent: losowa nagroda
      const roll = Math.random();
      if (roll < 0.4) {
        const amount = Math.round(random(50, 150));
        player.gold += amount;
        tellPlayer(player, `🎁 Otworzyłeś świąteczny prezent: +${amount} złota (masz ${player.gold})!`);
      } else if (roll < 0.65) {
        player.potions += 2;
        tellPlayer(player, `🎁 Otworzyłeś świąteczny prezent: +2 mikstury (masz ${player.potions})!`);
      } else if (roll < 0.85) {
        gainXp(player, 75);
        tellPlayer(player, "🎁 Otworzyłeś świąteczny prezent: +75 XP!");
      } else if (player.bag.length < BAG_SIZE) {
        const slot = GEAR_SLOTS[Math.floor(Math.random() * GEAR_SLOTS.length)];
        const tiers = slot === "weapon" ? WEAPONS : slot === "armor" ? ARMORS : GEAR[slot];
        const gear = tiers[Math.floor(Math.random() * tiers.length)];
        const rare = applyRarity({ slot, name: gear.name, bonus: gear.bonus }, "rare");
        addToBag(player, rare);
        tellPlayer(player, `🎁 Otworzyłeś świąteczny prezent: ✨ ${rare.name} (+${rare.bonus}, Rzadki) trafił do plecaka!`);
      } else {
        player.gold += 100;
        tellPlayer(player, "🎁 Otworzyłeś świąteczny prezent: plecak pełny, więc +100 złota!");
      }
    } else if (item.kind === "potion") {
      player.potions += 1;
      tellPlayer(player, `Podniosłeś miksturę leczenia (masz ${player.potions}). Użyj klawiszem Q.`);
    } else if (GEAR_SLOTS.includes(item.kind)) {
      if (addToBag(player, { slot: item.kind, name: item.name, bonus: item.bonus, rarity: item.rarity ?? "common" })) {
        const rarityLabel = RARITIES[item.rarity]?.label ?? "Zwykły";
        tellPlayer(player, `${item.rarity === "unique" ? "💎" : item.rarity === "rare" ? "✨" : "🎒"} Podniosłeś: ${item.name} (+${item.bonus}, ${rarityLabel}, slot: ${SLOT_NAMES[item.kind]}) — załóż go w panelu ekwipunku.`);
      } else {
        loot.set(item.id, item); // nie udało się podnieść — przedmiot wraca na ziemię
      }
    }
    saveCharacter(player);
  }
}

function usePotion(player) {
  if (!player.alive || player.potions <= 0 || player.hp >= player.maxHp) return;
  player.potions--;
  trackTask(player, "potionsUsed");
  player.hp = Math.min(player.maxHp, player.hp + POTION_HEAL);
  tellPlayer(player, `Wypiłeś miksturę: +${POTION_HEAL} HP (zostało ${player.potions}).`);
  saveCharacter(player);
}

// --- Zwierzęta towarzyszące ---
function buyPet(player, petId) {
  const pet = PETS.find((entry) => entry.id === petId);
  if (!pet || !player.alive) return;
  if (player.zone !== "world" || distance(player, MERCHANT) > SHOP_RANGE) {
    return tellPlayer(player, "Podejdź bliżej do Kupca Borysa, żeby adoptować zwierzaka.");
  }
  if (player.pet?.id === pet.id) return tellPlayer(player, `Masz już zwierzaka: ${pet.icon} ${player.pet.name}.`);
  if (player.gold < pet.price) {
    return tellPlayer(player, `Brakuje Ci złota: ${pet.name} kosztuje ${pet.price}, masz ${player.gold}.`);
  }
  player.gold -= pet.price;
  player.pet = { id: pet.id, name: pet.name, x: player.x - PET_FOLLOW_OFFSET, y: player.y, zone: player.zone };
  tellPlayer(player, `${pet.icon} Adoptowałeś zwierzaka: ${pet.name} (${pet.bonusText})! Możesz nadać mu imię w panelu zwierzaka.`);
  saveCharacter(player);
}

function renamePet(player, rawName) {
  if (!player.pet) return tellPlayer(player, "Nie masz jeszcze zwierzaka.");
  const name = rawName.trim().slice(0, 16);
  if (!/^[\p{L}\p{N} _-]+$/u.test(name)) {
    return tellPlayer(player, "Imię zwierzaka: 1–16 znaków (litery, cyfry, spacja, _ lub -).");
  }
  player.pet.name = name;
  tellPlayer(player, `${petOf(player)?.icon ?? "🐾"} Twój zwierzak nazywa się teraz ${name}.`);
  saveCharacter(player);
}

function updatePet(player, dt) {
  const pet = player.pet;
  if (!pet) return;
  if (!player.alive) return;
  if (pet.zone !== player.zone || distance(pet, player) > PET_TELEPORT_RANGE) {
    pet.zone = player.zone;
    pet.x = player.x - PET_FOLLOW_OFFSET;
    pet.y = player.y;
    return;
  }
  // Zwierzak podąża w odległości PET_FOLLOW_OFFSET od właściciela
  const d = distance(pet, player);
  if (d > PET_FOLLOW_OFFSET) {
    const speed = Math.min(340, 140 + d); // dogania właściciela, ale nie teleportuje się co krok
    pet.x += ((player.x - pet.x) / d) * speed * dt;
    pet.y += ((player.y - pet.y) / d) * speed * dt;
  }
}

function petState(player) {
  const def = petOf(player);
  return {
    catalog: PETS.map(({ id, icon, name, price, bonusText }) => ({ id, icon, name, price, bonusText })),
    current: def ? { id: def.id, icon: def.icon, name: player.pet.name, bonusText: def.bonusText } : null,
    nearMerchant: player.zone === "world" && distance(player, MERCHANT) <= SHOP_RANGE,
  };
}

// --- Sloty ekwipunku i plecak ---
function equippedItem(player, slot) {
  return slot === "weapon" ? player.weapon
    : slot === "armor" ? player.armor
    : player.equipment[slot] ?? null;
}
function setEquipped(player, slot, item) {
  if (slot === "weapon") player.weapon = item;
  else if (slot === "armor") player.armor = item;
  else player.equipment[slot] = item;
}
function gearDamageBonus(player) {
  return (player.weapon?.bonus ?? 0) + (player.equipment.amulet?.bonus ?? 0) +
    (player.equipment.ring?.bonus ?? 0);
}
function gearDefenseBonus(player) {
  return (player.armor?.bonus ?? 0) + (player.equipment.helmet?.bonus ?? 0);
}
function addToBag(player, item) {
  if (player.bag.length >= BAG_SIZE) return false;
  player.bag.push(item);
  return true;
}
function equipItem(player, index) {
  const item = player.bag[index];
  if (!item || !GEAR_SLOTS.includes(item.slot)) return;
  const current = equippedItem(player, item.slot);
  player.bag.splice(index, 1);
  if (current) player.bag.push({ slot: item.slot, name: current.name, bonus: current.bonus, rarity: current.rarity ?? "common" });
  setEquipped(player, item.slot, { name: item.name, bonus: item.bonus, rarity: item.rarity ?? "common" });
  tellPlayer(player, `🎒 Założyłeś: ${item.name} (slot: ${SLOT_NAMES[item.slot]}).`);
  saveCharacter(player);
}
function unequipItem(player, slot) {
  if (!GEAR_SLOTS.includes(slot)) return;
  const current = equippedItem(player, slot);
  if (!current) return;
  if (!addToBag(player, { slot, name: current.name, bonus: current.bonus, rarity: current.rarity ?? "common" })) {
    return tellPlayer(player, "🎒 Plecak jest pełny — sprzedaj coś u kupca.");
  }
  setEquipped(player, slot, null);
  tellPlayer(player, `🎒 Zdjąłeś: ${current.name}.`);
  saveCharacter(player);
}
function sellItem(player, index) {
  const item = player.bag[index];
  if (!item) return;
  if (player.zone !== "world" || distance(player, MERCHANT) > SHOP_RANGE) {
    return tellPlayer(player, "Podejdź bliżej do Kupca Borysa, żeby sprzedać przedmiot.");
  }
  const price = sellPriceOf(item);
  player.bag.splice(index, 1);
  player.gold += price;
  tellPlayer(player, `🎒 Sprzedałeś ${item.name} za ${price} złota (masz ${player.gold}).`);
  saveCharacter(player);
}

// --- Sklep ---
function buyItem(player, itemId) {
  const item = SHOP_CATALOG.find((i) => i.id === itemId);
  if (!item || !player.alive) return;
  // Serwer sprawdza wszystko: odległość od kupca, złoto i sens zakupu.
  // Klient nie może kupić taniej ani z drugiego końca mapy.
  if (player.zone !== "world" || distance(player, MERCHANT) > SHOP_RANGE) {
    return tellPlayer(player, "Podejdź bliżej do kupca, żeby handlować.");
  }
  if (player.gold < item.price) {
    return tellPlayer(player, `Brakuje Ci złota: ${item.name} kosztuje ${item.price}, masz ${player.gold}.`);
  }
  if (GEAR_SLOTS.includes(item.kind) && player.bag.length >= BAG_SIZE) {
    return tellPlayer(player, "🎒 Plecak jest pełny — sprzedaj coś, zanim kupisz kolejny przedmiot.");
  }
  if (item.kind === "heal" && player.hp >= player.maxHp) {
    return tellPlayer(player, "Jesteś w pełni zdrowy, leczenie nie jest potrzebne.");
  }

  player.gold -= item.price;
  if (item.kind === "potion") player.potions++;
  if (item.kind === "heal") player.hp = player.maxHp;
  if (GEAR_SLOTS.includes(item.kind)) {
    addToBag(player, { slot: item.kind, name: item.itemName, bonus: item.bonus, rarity: "common" });
  }
  tellPlayer(player, GEAR_SLOTS.includes(item.kind)
    ? `Kupiłeś: ${item.name} za ${item.price} złota — przedmiot jest w plecaku, załóż go w panelu ekwipunku.`
    : `Kupiłeś: ${item.name} za ${item.price} złota (zostało ${player.gold}).`);
  saveCharacter(player);
}

// --- Sztuczna inteligencja potworów ---
function updateMonster(monster, dt, now) {
  if (!monster.alive) {
    if (now >= monster.respawnAt) {
      spawnMonster(monster);
      if (monster.isBoss) announce(`👑 Boss ${monster.name} odrodził się w swoim legowisku!`);
    }
    return;
  }

  // Smycz bossa: za daleko od legowiska wraca do domu i leczy się do pełna,
  // więc nie da się go zwabić na polanę startową.
  if (monster.isBoss && distance(monster, monster.home) > BOSS_LEASH_RANGE) {
    const angle = Math.atan2(monster.home.y - monster.y, monster.home.x - monster.x);
    monster.x += Math.cos(angle) * MONSTER_SPEED * 1.6 * dt;
    monster.y += Math.sin(angle) * MONSTER_SPEED * 1.6 * dt;
    if (distance(monster, monster.home) < 40) monster.hp = monster.maxHp;
    resolveCollisions(monster, monster.radius);
    return;
  }

  // Znajdź najbliższego żywego gracza
  let target = null;
  let best = Infinity;
  for (const player of players.values()) {
    if (!player.alive || player.zone !== monster.zone) continue;
    const d = distance(monster, player);
    if (d < best) {
      best = d;
      target = player;
    }
  }

  const aggroRange = monster.isBoss ? BOSS_AGGRO_RANGE : MONSTER_AGGRO_RANGE;
  const attackRange = MONSTER_ATTACK_RANGE + (monster.radius ?? 18) - 18;
  if (target && best <= aggroRange) {
    // Goń gracza, a w zasięgu ataku bij go co sekundę
    if (best > attackRange) {
      const angle = Math.atan2(target.y - monster.y, target.x - monster.x);
      const speed = monster.isBoss ? MONSTER_SPEED * 0.85 : MONSTER_SPEED;
      monster.x += Math.cos(angle) * speed * dt;
      monster.y += Math.sin(angle) * speed * dt;
    } else if (now - monster.lastAttackAt >= MONSTER_ATTACK_COOLDOWN_MS) {
      monster.lastAttackAt = now;
      const [minDmg, maxDmg] = monster.damage ?? [6, 12];
      damagePlayer(target, Math.round(random(minDmg, maxDmg)), monster.name);
    }
  } else if (monster.isBoss) {
    // Boss bez celu wraca powoli do legowiska i regeneruje HP
    if (distance(monster, monster.home) > 30) {
      const angle = Math.atan2(monster.home.y - monster.y, monster.home.x - monster.x);
      monster.x += Math.cos(angle) * MONSTER_SPEED * 0.5 * dt;
      monster.y += Math.sin(angle) * MONSTER_SPEED * 0.5 * dt;
    }
    monster.hp = Math.min(monster.maxHp, monster.hp + 5 * dt);
  } else {
    // Brak graczy w pobliżu: potwór wędruje losowo
    if (now >= monster.nextWanderAt) {
      monster.wanderAngle = random(0, Math.PI * 2);
      monster.nextWanderAt = now + random(1500, 3500);
    }
    monster.x += Math.cos(monster.wanderAngle) * MONSTER_SPEED * 0.4 * dt;
    monster.y += Math.sin(monster.wanderAngle) * MONSTER_SPEED * 0.4 * dt;
  }

  const zoneSize = ZONES[monster.zone];
  monster.x = Math.max(20, Math.min(zoneSize.width - 20, monster.x));
  monster.y = Math.max(20, Math.min(zoneSize.height - 20, monster.y));
  resolveCollisions(monster, monster.radius ?? 18);
}

// --- Główna pętla gry (tick) ---
let lastTick = Date.now();
let tickCount = 0;
setInterval(() => {
  const now = Date.now();
  const dt = (now - lastTick) / 1000;
  lastTick = now;
  if (++tickCount % TICK_RATE === 0) { updateWar(); updateDuels(); }

  for (const player of players.values()) {
    if (player.maxMana > 0) {
      player.mana = Math.min(player.maxMana, player.mana + MANA_REGEN_PER_SEC * dt);
    }
    if (!player.alive) {
      if (now >= player.respawnAt) {
        player.alive = true;
        player.hp = player.maxHp;
        player.zone = "world";
        player.x = WORLD.width / 2 + random(-80, 80);
        player.y = WORLD.height / 2 + random(-80, 80);
        announce(`${player.name} odrodził się.`);
      }
      continue;
    }

    let { dx, dy } = player.input;
    const duel = duels.get(player.duelId);
    if (duel && now < duel.startsAt) { dx = 0; dy = 0; }
    const length = Math.hypot(dx, dy);
    if (length > 0) {
      dx /= length;
      dy /= length;
      const pet = petOf(player);
      const speed = classOf(player).speed *
        (1 + ((pet?.speedPct ?? 0) + (player.equipment.boots?.bonus ?? 0)) / 100);
      player.x += dx * speed * dt;
      player.y += dy * speed * dt;
      const zoneSize = ZONES[player.zone];
      player.x = Math.max(PLAYER_RADIUS, Math.min(zoneSize.width - PLAYER_RADIUS, player.x));
      player.y = Math.max(PLAYER_RADIUS, Math.min(zoneSize.height - PLAYER_RADIUS, player.y));
      resolveCollisions(player, PLAYER_RADIUS);
    }
    // Portale między światem a lochem (wejście przez wejście w portal)
    if (!duel && now >= player.portalCooldownUntil) {
      if (player.zone === "world" && distance(player, PORTAL_WORLD) < 48) {
        player.zone = "dungeon";
        player.x = PORTAL_DUNGEON.x;
        player.y = PORTAL_DUNGEON.y - 90;
        player.portalCooldownUntil = now + 2000;
        tellPlayer(player, "🌀 Wchodzisz do lochu… Uważaj, potwory są tu silniejsze. Licz czeka na północy!");
        saveCharacter(player);
      } else if (player.zone === "dungeon" && distance(player, PORTAL_DUNGEON) < 48) {
        player.zone = "world";
        player.x = PORTAL_WORLD.x - 90;
        player.y = PORTAL_WORLD.y;
        player.portalCooldownUntil = now + 2000;
        tellPlayer(player, "🌀 Wracasz do świata.");
        saveCharacter(player);
      } else if (player.zone === "world" && distance(player, PORTAL_FOREST_WORLD) < 52) {
        player.zone = "forest";
        player.x = PORTAL_FOREST.x;
        player.y = PORTAL_FOREST.y - 95;
        player.portalCooldownUntil = now + 2000;
        tellPlayer(player, "🌲 Wchodzisz do Dzikiego lasu… Potwory mają tu poziom 15–20. Pradawny Ent czeka na północy!");
        saveCharacter(player);
      } else if (player.zone === "forest" && distance(player, PORTAL_FOREST) < 52) {
        player.zone = "world";
        player.x = PORTAL_FOREST_WORLD.x + 95;
        player.y = PORTAL_FOREST_WORLD.y;
        player.portalCooldownUntil = now + 2000;
        tellPlayer(player, "🌲 Wychodzisz z Dzikiego lasu.");
        saveCharacter(player);
      }
    }
    if (duel) {
      // Pojedynek toczy się tylko wewnątrz areny
      const d = distance(player, ARENA);
      const maxD = ARENA.radius - PLAYER_RADIUS;
      if (d > maxD) {
        player.x = ARENA.x + ((player.x - ARENA.x) / d) * maxD;
        player.y = ARENA.y + ((player.y - ARENA.y) / d) * maxD;
      }
    }
  }

  for (const player of players.values()) updatePet(player, dt);
  for (const monster of monsters.values()) updateMonster(monster, dt, now);
  for (const player of players.values()) pickupLoot(player, now);

  // Area of interest: każdy gracz dostaje tylko obiekty w promieniu VIEW_RANGE.
  // Dzięki temu ruch sieciowy nie rośnie wraz z rozmiarem całej mapy.
  const allPlayers = [...players.values()];
  const allMonsters = [...monsters.values()];
  for (const viewer of allPlayers) {
    if (viewer.socket.readyState !== 1) continue;
    viewer.socket.send(JSON.stringify({
      type: "state",
      zone: viewer.zone,
      players: allPlayers
        .filter((p) => p === viewer ||
          (p.zone === viewer.zone && distance(viewer, p) <= VIEW_RANGE))
        .map((p) => ({
          id: p.id, name: p.name, x: Math.round(p.x), y: Math.round(p.y),
          color: p.color, hp: p.hp, maxHp: p.maxHp, xp: p.xp, level: p.level, alive: p.alive,
          classId: p.classId, mana: Math.round(p.mana), maxMana: p.maxMana,
          guildTag: guildOfPlayer(p)?.tag ?? null,
          // Wygląd ekwipunku widoczny dla innych graczy (rzadkość = poświata)
          gear: {
            weapon: p.weapon?.rarity ?? null,
            armor: p.armor?.rarity ?? null,
            helmet: p.equipment.helmet?.rarity ?? null,
            amulet: p.equipment.amulet?.rarity ?? null,
            boots: p.equipment.boots?.rarity ?? null,
          },
          pet: p.pet && p.pet.zone === p.zone
            ? { icon: petOf(p)?.icon ?? "🐾", name: p.pet.name,
                x: Math.round(p.pet.x), y: Math.round(p.pet.y) }
            : null,
        })),
      monsters: allMonsters
        .filter((m) => m.zone === viewer.zone && distance(viewer, m) <= VIEW_RANGE)
        .map((m) => ({
          id: m.id, name: m.name, x: Math.round(m.x), y: Math.round(m.y),
          hp: Math.max(0, Math.round(m.hp)), maxHp: m.maxHp ?? MONSTER_MAX_HP,
          alive: m.alive, isBoss: !!m.isBoss, radius: m.radius ?? 18,
          level: m.level ?? null,
        })),
      loot: [...loot.values()]
        .filter((item) => item.zone === viewer.zone && distance(viewer, item) <= VIEW_RANGE)
        .map(({ id, x, y, kind, amount, name, bonus, rarity }) => ({ id, x, y, kind, amount, name, bonus, rarity })),
      inventory: {
        gold: viewer.gold,
        potions: viewer.potions,
        weapon: viewer.weapon,
        armor: viewer.armor,
        equipment: viewer.equipment,
        bag: viewer.bag,
        bagSize: BAG_SIZE,
        damageBonus: gearDamageBonus(viewer),
        defenseBonus: gearDefenseBonus(viewer),
        speedBonus: viewer.equipment.boots?.bonus ?? 0,
      },
      quest: questState(viewer),
      bosses: allMonsters.filter((m) => m.isBoss && m.zone === viewer.zone)
        .map((m) => ({ name: m.name, x: Math.round(m.x), y: Math.round(m.y), alive: m.alive })),
      online: allPlayers.length,
      party: partyState(viewer),
      guild: guildState(viewer),
      rankings: rankingState(viewer),
      daily: dailyState(viewer),
      castle: castleState(viewer),
      trade: tradeState(viewer),
      arena: arenaState(viewer),
      tasks: tasksState(viewer),
      pet: petState(viewer),
      ultimate: {
        name: classOf(viewer).ultimate.name,
        icon: classOf(viewer).ultimate.icon,
        cooldownLeftMs: Math.max(0, viewer.ultimateReadyAt - Date.now()),
      },
      ability: {
        name: classOf(viewer).ability.name,
        icon: classOf(viewer).ability.icon,
        manaCost: classOf(viewer).ability.manaCost,
        cooldownLeftMs: Math.max(0, viewer.abilityReadyAt - Date.now()),
      },
      roster: allPlayers
        .map((p) => ({ name: p.name, level: p.level, color: p.color, pvpKills: p.pvpKills,
                       classIcon: classOf(p).icon, className: classOf(p).name,
                       guildTag: guildOfPlayer(p)?.tag ?? null }))
        .sort((a, b) => b.level - a.level || a.name.localeCompare(b.name)),
    }));
  }
}, 1000 / TICK_RATE);

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Silnik MMO działa na porcie ${PORT} (lokalnie: http://localhost:${PORT})`);
  console.log("Otwórz ten adres w kilku kartach przeglądarki, żeby zobaczyć wielu graczy.");
});
