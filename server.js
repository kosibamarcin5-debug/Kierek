// ===== Silnik gry w stylu Gothic =====
// Kolonia karna pod magiczną barierą: trzy obozy, bryłki rudy zamiast złota,
// ścierwojady, wilki i orkowie, zadania, handel i cykl dnia i nocy.
// Serwer jest autorytatywny: klient wysyła tylko intencje (ruch, atak, rozmowa).
const http = require("http");
const fs = require("fs");
const path = require("path");
const { WebSocketServer } = require("ws");
const { randomBytes, scrypt, timingSafeEqual } = require("crypto");
const { promisify } = require("util");
const scryptAsync = promisify(scrypt);

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const WORLD = { width: 3600, height: 2700 };
const TICK_MS = 50;
const VIEW_RANGE = 1100;
const PLAYER_RADIUS = 16;
const DAY_LENGTH_MS = 10 * 60 * 1000; // pełna doba w 10 minut
const random = (min, max) => min + Math.random() * (max - min);
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

// --- Obozy kolonii ---
const CAMPS = {
  old: { name: "Stary Obóz", icon: "🏰", x: 1800, y: 1350, color: "#c0392b",
         desc: "Rządzą tu magnaci Gomeza. Ruda płynie do zamku, a strażnicy pilnują porządku." },
  new: { name: "Nowy Obóz", icon: "🌊", x: 620, y: 620, color: "#2471a3",
         desc: "Wolni ludzie kopią rudę na własną rękę i planują ucieczkę z kolonii." },
  brotherhood: { name: "Obóz Bractwa", icon: "🌿", x: 2980, y: 2080, color: "#1e8449",
         desc: "Wyznawcy Śniącego medytują na bagnach i wierzą, że bóg ich wyzwoli." },
};
// Gracz zaczyna jako bezimienny więzień przy placu wymian (środek mapy)
const SPAWN = { x: 1800, y: 1750 };

// --- Potwory kolonii ---
const MONSTER_TYPES = [
  { name: "Kretoszczur", level: 1, maxHp: 35, damage: [3, 7], xp: 25, ore: [0, 3], meat: 1, speed: 95, radius: 15 },
  { name: "Ścierwojad", level: 2, maxHp: 55, damage: [5, 10], xp: 40, ore: [0, 5], meat: 1, speed: 115, radius: 17 },
  { name: "Wilk", level: 4, maxHp: 85, damage: [8, 15], xp: 70, ore: [0, 6], meat: 2, speed: 150, radius: 18 },
  { name: "Zębacz", level: 6, maxHp: 130, damage: [12, 20], xp: 110, ore: [2, 10], meat: 2, speed: 135, radius: 20 },
  { name: "Cieniostwór", level: 9, maxHp: 210, damage: [17, 28], xp: 180, ore: [5, 18], meat: 3, speed: 145, radius: 23 },
  { name: "Ork wojownik", level: 12, maxHp: 320, damage: [23, 36], xp: 280, ore: [15, 40], meat: 0, speed: 120, radius: 24 },
];
const MONSTER_COUNT = 54;
const BOSS = { name: "Ork szaman Krushak", level: 15, x: 3200, y: 420, maxHp: 1400,
               damage: [30, 46], xp: 900, ore: [400, 700], radius: 32 };

// --- NPC: zadania i handel ---
const NPCS = [
  { id: "diego", name: "Diego", role: "przewodnik", x: 1830, y: 1720, color: "#7d6608" },
  { id: "fisk", name: "Fisk", role: "handlarz", x: 1720, y: 1280, color: "#6c3483" },
  { id: "lares", name: "Lares", role: "szef Nowego Obozu", x: 650, y: 590, color: "#2471a3" },
  { id: "yberion", name: "Y'Berion", role: "guru Bractwa", x: 2950, y: 2050, color: "#1e8449" },
  { id: "thorus", name: "Thorus", role: "dowódca straży", x: 1880, y: 1200, color: "#922b21" },
];
const SHOP = [
  { id: "meat", name: "🍖 Surowe mięso", price: 8, desc: "+25 HP po zjedzeniu" },
  { id: "potion", name: "🧪 Mikstura leczenia", price: 30, desc: "+80 HP" },
  { id: "sword1", name: "🗡 Krótki miecz", price: 120, desc: "+6 obrażeń", weapon: 6 },
  { id: "sword2", name: "⚔ Miecz strażnika", price: 350, desc: "+13 obrażeń", weapon: 13 },
  { id: "sword3", name: "🗡 Ostrze magnata", price: 900, desc: "+24 obrażeń", weapon: 24 },
  { id: "armor1", name: "🧥 Strój kopacza", price: 100, desc: "+3 obrony", armor: 3 },
  { id: "armor2", name: "🛡 Zbroja strażnika", price: 400, desc: "+8 obrony", armor: 8 },
  { id: "armor3", name: "👑 Zbroja magnata", price: 1100, desc: "+15 obrony", armor: 15 },
  { id: "torch", name: "🔥 Pochodnia", price: 15, desc: "Światło w nocy (na stałe)" },
];
// Zadania: łańcuch od Diega, potem zadania obozowe
const QUESTS = [
  { id: "q1", giver: "diego", name: "Pierwsze kroki w kolonii", target: 3, monster: "Kretoszczur",
    text: "Zabij 3 kretoszczury, to pokażesz, że dasz sobie radę.", rewardOre: 30, rewardXp: 60 },
  { id: "q2", giver: "diego", name: "Polowanie na ścierwojady", target: 5, monster: "Ścierwojad",
    text: "Ścierwojady rozszarpują kopaczy przy drodze. Zabij 5.", rewardOre: 60, rewardXp: 110 },
  { id: "q3", giver: "diego", name: "Wybierz obóz", target: 0, monster: null,
    text: "Dołącz do jednego z trzech obozów: Starego, Nowego albo Bractwa. Porozmawiaj z ich ludźmi.",
    rewardOre: 50, rewardXp: 80 },
  { id: "q4", giver: "thorus", name: "Wilki pod obozem", target: 4, monster: "Wilk",
    text: "Wilki podchodzą pod Stary Obóz. Zabij 4.", rewardOre: 120, rewardXp: 180 },
  { id: "q5", giver: "lares", name: "Zębacze w kopalni", target: 3, monster: "Zębacz",
    text: "Zębacze blokują naszą kopalnię. Zabij 3.", rewardOre: 180, rewardXp: 260 },
  { id: "q6", giver: "yberion", name: "Cieniostwór na bagnach", target: 2, monster: "Cieniostwór",
    text: "Śniący żąda ofiary: zabij 2 cieniostwory.", rewardOre: 260, rewardXp: 380 },
  { id: "q7", giver: "diego", name: "Orkowie z północy", target: 3, monster: "Ork wojownik",
    text: "Orkowie schodzą z gór. Zabij 3 wojowników.", rewardOre: 450, rewardXp: 600 },
];

// --- Przeszkody: drzewa i skały (deterministyczne) ---
function mulberry32(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const obstacles = [];
{
  const rng = mulberry32(19970314);
  const clearOf = (x, y) =>
    Math.hypot(x - SPAWN.x, y - SPAWN.y) > 220 &&
    Object.values(CAMPS).every((c) => Math.hypot(x - c.x, y - c.y) > 330) &&
    NPCS.every((n) => Math.hypot(x - n.x, y - n.y) > 120) &&
    Math.hypot(x - BOSS.x, y - BOSS.y) > 220;
  let placed = 0, attempts = 0;
  while (placed < 260 && attempts++ < 260 * 40) {
    const kind = placed % 5 === 4 ? "rock" : "tree";
    const x = 80 + rng() * (WORLD.width - 160);
    const y = 80 + rng() * (WORLD.height - 160);
    const r = kind === "tree" ? 13 + rng() * 5 : 24 + rng() * 16;
    if (!clearOf(x, y)) continue;
    if (obstacles.some((o) => Math.hypot(x - o.x, y - o.y) < r + o.r + 58)) continue;
    obstacles.push({ kind, x: Math.round(x), y: Math.round(y), r: Math.round(r) });
    placed++;
  }
}
function resolveCollisions(entity, radius) {
  for (const o of obstacles) {
    const dx = entity.x - o.x, dy = entity.y - o.y;
    const min = radius + o.r, d2 = dx * dx + dy * dy;
    if (d2 >= min * min) continue;
    const d = Math.sqrt(d2) || 0.01;
    entity.x = o.x + (dx / d) * min;
    entity.y = o.y + (dy / d) * min;
  }
}

// --- Konta i zapis postaci ---
fs.mkdirSync(DATA_DIR, { recursive: true });
const accountsPath = path.join(DATA_DIR, "accounts.json");
let accounts = {};
try { accounts = JSON.parse(fs.readFileSync(accountsPath, "utf8")); } catch { accounts = {}; }
let saveTimer = null;
function persistAccounts() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.writeFile(accountsPath, JSON.stringify(accounts, null, 2), () => {});
  }, 300);
}
async function hashPassword(password, salt) {
  return (await scryptAsync(password, salt, 64)).toString("hex");
}
function saveCharacter(player) {
  const account = accounts[player.username.toLowerCase()];
  if (!account) return;
  account.character = {
    x: Math.round(player.x), y: Math.round(player.y), hp: player.hp,
    level: player.level, xp: player.xp, ore: player.ore, meat: player.meat,
    potions: player.potions, weapon: player.weapon, armor: player.armor,
    camp: player.camp, questIndex: player.questIndex, questProgress: player.questProgress,
    kills: player.kills, torch: player.torch, color: player.color,
  };
  persistAccounts();
}

// --- Stan gry ---
const players = new Map();
const monsters = new Map();
const loot = new Map();
let nextId = 1, nextMonsterId = 1, nextLootId = 1;
const COLORS = ["#c0392b", "#2471a3", "#1e8449", "#7d6608", "#6c3483", "#935116", "#117a65"];

function spawnMonster(m) {
  if (m.isBoss) { m.x = BOSS.x; m.y = BOSS.y; }
  else {
    do {
      m.x = random(90, WORLD.width - 90);
      m.y = random(90, WORLD.height - 90);
    } while (Math.hypot(m.x - SPAWN.x, m.y - SPAWN.y) < 420 ||
             Object.values(CAMPS).some((c) => Math.hypot(m.x - c.x, m.y - c.y) < 300) ||
             obstacles.some((o) => distance(m, o) < o.r + 34));
  }
  m.hp = m.maxHp;
  m.alive = true;
  m.wanderAngle = random(0, Math.PI * 2);
  m.nextWanderAt = 0;
  m.lastAttackAt = 0;
  m.respawnAt = 0;
  return m;
}
for (let i = 0; i < MONSTER_COUNT; i++) {
  const def = MONSTER_TYPES[Math.min(MONSTER_TYPES.length - 1,
    Math.floor(Math.pow(i / MONSTER_COUNT, 1.4) * MONSTER_TYPES.length))];
  const id = nextMonsterId++;
  monsters.set(id, spawnMonster({ id, ...def }));
}
{
  const id = nextMonsterId++;
  monsters.set(id, spawnMonster({ id, ...BOSS, isBoss: true, speed: 115, meat: 0 }));
}

function broadcast(msg) {
  const data = JSON.stringify(msg);
  for (const p of players.values()) if (p.socket.readyState === 1) p.socket.send(data);
}
function tell(player, text) {
  if (player.socket.readyState === 1) player.socket.send(JSON.stringify({ type: "event", text }));
}
function announce(text) { broadcast({ type: "event", text }); }

function gainXp(player, amount) {
  player.xp += amount;
  let need = player.level * 120;
  while (player.xp >= need) {
    player.xp -= need;
    player.level++;
    player.maxHp = 100 + (player.level - 1) * 18;
    player.hp = player.maxHp;
    announce(`⭐ ${player.name} awansował na poziom ${player.level}!`);
    need = player.level * 120;
  }
}
function currentQuest(player) {
  return QUESTS[player.questIndex] ?? null;
}
function questState(player) {
  const q = currentQuest(player);
  if (!q) return { done: true };
  const giver = NPCS.find((n) => n.id === q.giver);
  const ready = q.id === "q3" ? !!player.camp : player.questProgress >= q.target;
  return { name: q.name, text: q.text, giver: giver?.name, progress: player.questProgress,
           target: q.target, ready, rewardOre: q.rewardOre, rewardXp: q.rewardXp };
}
function dropLoot(x, y, kind, amount, name) {
  const id = nextLootId++;
  loot.set(id, { id, x: Math.round(x + random(-26, 26)), y: Math.round(y + random(-26, 26)),
                 kind, amount, name, expiresAt: Date.now() + 90000 });
}
function damageMonster(player, monster, damage) {
  if (!monster.alive) return;
  monster.hp -= damage;
  broadcast({ type: "hit", x: monster.x, y: monster.y, amount: damage, kind: "monster" });
  if (monster.hp > 0) return;
  monster.alive = false;
  monster.respawnAt = Date.now() + (monster.isBoss ? 300000 : 14000);
  player.kills++;
  gainXp(player, monster.xp);
  const ore = Math.round(random(monster.ore[0], monster.ore[1]));
  if (ore > 0) dropLoot(monster.x, monster.y, "ore", ore, `${ore} bryłek rudy`);
  if (monster.meat > 0) dropLoot(monster.x, monster.y, "meat", monster.meat, "Surowe mięso");
  if (monster.isBoss) {
    dropLoot(monster.x, monster.y, "weapon", 32, "Topór Krushaka (+32)");
    announce(`👑 ${player.name} pokonał ${monster.name}! Kolonia oddycha z ulgą.`);
  }
  const q = currentQuest(player);
  if (q && q.monster === monster.name && player.questProgress < q.target) {
    player.questProgress++;
    tell(player, `📜 Zadanie „${q.name}”: ${player.questProgress}/${q.target}` +
      (player.questProgress >= q.target ? " — wróć do zleceniodawcy po nagrodę!" : ""));
  }
  saveCharacter(player);
}
function damagePlayer(player, damage, attackerName) {
  if (!player.alive) return;
  damage = Math.max(1, damage - player.armor);
  player.hp -= damage;
  broadcast({ type: "hit", x: player.x, y: player.y, amount: damage, kind: "player" });
  if (player.hp > 0) return;
  player.alive = false;
  player.respawnAt = Date.now() + 4000;
  const lost = Math.floor(player.ore * 0.1);
  player.ore -= lost;
  announce(`💀 ${player.name} padł z rąk: ${attackerName}. Traci ${lost} bryłek rudy.`);
  saveCharacter(player);
}
function playerAttack(player) {
  if (!player.alive) return;
  const now = Date.now();
  if (now < player.attackReadyAt) return;
  player.attackReadyAt = now + 480;
  const target = [...monsters.values()]
    .filter((m) => m.alive && distance(player, m) <= 88 + m.radius)
    .sort((a, b) => distance(player, a) - distance(player, b))[0];
  broadcast({ type: "swing", x: player.x, y: player.y, dir: player.dir });
  if (!target) return;
  const damage = Math.round(random(8, 15)) + player.weapon + (player.level - 1) * 2;
  damageMonster(player, target, damage);
}
function talkToNpc(player, npcId) {
  const npc = NPCS.find((n) => n.id === npcId);
  if (!npc || distance(player, npc) > 150) return tell(player, "Podejdź bliżej, żeby porozmawiać.");
  const q = currentQuest(player);
  // Oddanie zadania
  if (q && q.giver === npc.id) {
    const ready = q.id === "q3" ? !!player.camp : player.questProgress >= q.target;
    if (ready) {
      player.ore += q.rewardOre;
      gainXp(player, q.rewardXp);
      player.questIndex++;
      player.questProgress = 0;
      tell(player, `📜 Zadanie ukończone: „${q.name}”! Nagroda: ${q.rewardOre} bryłek rudy, ${q.rewardXp} XP.`);
      const next = currentQuest(player);
      if (next) {
        const giver = NPCS.find((n) => n.id === next.giver);
        tell(player, `📜 Nowe zadanie od ${giver.name}: „${next.name}” — ${next.text}`);
      } else tell(player, "📜 Ukończyłeś wszystkie zadania. Kolonia jest Twoja!");
      saveCharacter(player);
      return;
    }
    return tell(player, `${npc.name}: „${q.text}” (${player.questProgress}/${q.target})`);
  }
  // Dołączanie do obozu
  const campOfNpc = { thorus: "old", lares: "new", yberion: "brotherhood" }[npc.id];
  if (campOfNpc && !player.camp) {
    player.camp = campOfNpc;
    announce(`🏕 ${player.name} dołączył do obozu: ${CAMPS[campOfNpc].name}!`);
    tell(player, `${npc.name}: „Witaj w obozie ${CAMPS[campOfNpc].name}. ${CAMPS[campOfNpc].desc}”`);
    saveCharacter(player);
    return;
  }
  const lines = {
    diego: "Diego: „Witaj w kolonii, bezimienny. Trzymaj się dróg, a przeżyjesz. I pamiętaj — ruda to życie.”",
    fisk: "Fisk: „Handluję wszystkim, co ma wartość. Zajrzyj do sklepu obok.”",
    thorus: "Thorus: „Stary Obóz nie lubi leni. Pracuj, a Gomez cię wynagrodzi.”",
    lares: "Lares: „Nowy Obóz to wolność. Kopiemy rudę dla siebie, nie dla magnatów.”",
    yberion: "Y'Berion: „Śniący czuwa nad nami. Jego przebudzenie nas wyzwoli.”",
  };
  tell(player, lines[npc.id] || `${npc.name} kiwa głową.`);
}
function buyItem(player, itemId) {
  const fisk = NPCS.find((n) => n.id === "fisk");
  if (distance(player, fisk) > 190) return tell(player, "🛒 Sklep działa tylko przy Fisku w Starym Obozie.");
  const item = SHOP.find((i) => i.id === itemId);
  if (!item) return;
  if (player.ore < item.price) return tell(player, `⛏ Brakuje Ci rudy: masz ${player.ore}, potrzeba ${item.price}.`);
  if (item.weapon && player.weapon >= item.weapon) return tell(player, "Masz już lepszą broń.");
  if (item.armor && player.armor >= item.armor) return tell(player, "Masz już lepszą zbroję.");
  if (item.id === "torch" && player.torch) return tell(player, "Masz już pochodnię.");
  player.ore -= item.price;
  if (item.id === "meat") player.meat++;
  else if (item.id === "potion") player.potions++;
  else if (item.weapon) player.weapon = item.weapon;
  else if (item.armor) player.armor = item.armor;
  else if (item.id === "torch") player.torch = true;
  tell(player, `🛒 Kupiono: ${item.name} za ${item.price} bryłek rudy.`);
  saveCharacter(player);
}

// --- Serwer HTTP + WebSocket ---
const server = http.createServer((req, res) => {
  if (req.url === "/healthz") { res.writeHead(200); return res.end("ok"); }
  const flat = path.join(__dirname, "index.html");
  const nested = path.join(__dirname, "public", "index.html");
  const file = fs.existsSync(flat) ? flat : nested;
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end("Brak pliku gry"); }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(data);
  });
});
const wss = new WebSocketServer({ server });

wss.on("connection", (socket) => {
  let player = null;
  const sendError = (text) => socket.send(JSON.stringify({ type: "authError", text }));

  async function handleAuth(msg) {
    const username = typeof msg.username === "string" ? msg.username.trim() : "";
    const password = typeof msg.password === "string" ? msg.password : "";
    if (!/^[A-Za-z0-9_-]{3,16}$/.test(username))
      return sendError("Nazwa: 3–16 znaków (litery, cyfry, _ lub -).");
    if (password.length < 6) return sendError("Hasło musi mieć co najmniej 6 znaków.");
    const key = username.toLowerCase();
    let account = accounts[key];
    if (msg.mode === "register") {
      if (account) return sendError("Ta nazwa jest już zajęta.");
      const salt = randomBytes(16).toString("hex");
      account = { username, salt, hash: await hashPassword(password, salt), character: null };
      accounts[key] = account;
      persistAccounts();
    } else {
      if (!account) return sendError("Nie ma takiego konta. Załóż je przyciskiem obok.");
      const hash = await hashPassword(password, account.salt);
      if (!timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(account.hash, "hex")))
        return sendError("Błędne hasło.");
    }
    if ([...players.values()].some((p) => p.username.toLowerCase() === key))
      return sendError("Ta postać jest już w kolonii (inna karta).");
    const saved = account.character;
    const id = nextId++;
    player = {
      id, socket, username: account.username, name: account.username,
      x: saved?.x ?? SPAWN.x + random(-60, 60), y: saved?.y ?? SPAWN.y + random(-60, 60),
      level: saved?.level ?? 1, xp: saved?.xp ?? 0,
      maxHp: 100 + ((saved?.level ?? 1) - 1) * 18,
      hp: saved?.hp ?? 100, ore: saved?.ore ?? 20, meat: saved?.meat ?? 2,
      potions: saved?.potions ?? 1, weapon: saved?.weapon ?? 0, armor: saved?.armor ?? 0,
      camp: saved?.camp ?? null, questIndex: saved?.questIndex ?? 0,
      questProgress: saved?.questProgress ?? 0, kills: saved?.kills ?? 0,
      torch: saved?.torch ?? false, color: saved?.color ?? COLORS[id % COLORS.length],
      alive: true, dir: 1, input: { dx: 0, dy: 0 }, attackReadyAt: 0, respawnAt: 0,
    };
    player.hp = clamp(player.hp, 1, player.maxHp);
    players.set(id, player);
    socket.send(JSON.stringify({
      type: "welcome", id, world: WORLD, obstacles, camps: CAMPS, npcs: NPCS, shop: SHOP,
    }));
    tell(player, saved
      ? `🏰 Witaj z powrotem w kolonii, ${player.name}.`
      : "🏰 Zrzucono Cię do kolonii karnej. Porozmawiaj z Diegiem przy placu wymian — pokaże Ci, jak przeżyć.");
    console.log(`${player.name} wszedł do kolonii (online: ${players.size})`);
  }

  socket.on("message", async (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!player) {
      if (msg.type === "auth") await handleAuth(msg);
      return;
    }
    if (msg.type === "input") {
      player.input.dx = clamp(Number(msg.dx) || 0, -1, 1);
      player.input.dy = clamp(Number(msg.dy) || 0, -1, 1);
      if (player.input.dx) player.dir = player.input.dx > 0 ? 1 : -1;
    }
    if (msg.type === "attack") playerAttack(player);
    if (msg.type === "talk") talkToNpc(player, msg.npcId);
    if (msg.type === "buy") buyItem(player, msg.itemId);
    if (msg.type === "eat") {
      if (player.meat > 0 && player.hp < player.maxHp) {
        player.meat--; player.hp = Math.min(player.maxHp, player.hp + 25);
        tell(player, "🍖 Zjadłeś mięso (+25 HP).");
      }
    }
    if (msg.type === "potion") {
      if (player.potions > 0 && player.hp < player.maxHp) {
        player.potions--; player.hp = Math.min(player.maxHp, player.hp + 80);
        tell(player, "🧪 Mikstura leczenia (+80 HP).");
      }
    }
    if (msg.type === "chat" && typeof msg.text === "string") {
      const text = msg.text.trim().slice(0, 200);
      if (text) broadcast({ type: "chat", from: player.name, text });
    }
  });
  socket.on("close", () => {
    if (player) {
      saveCharacter(player);
      players.delete(player.id);
      console.log(`${player.name} opuścił kolonię (online: ${players.size})`);
    }
  });
});

// --- Pętla gry ---
let lastTick = Date.now();
let saveCounter = 0;
setInterval(() => {
  const now = Date.now();
  const dt = Math.min(0.1, (now - lastTick) / 1000);
  lastTick = now;
  const dayPhase = (now % DAY_LENGTH_MS) / DAY_LENGTH_MS; // 0 = świt, 0.5 = zmierzch

  for (const player of players.values()) {
    if (!player.alive) {
      if (now >= player.respawnAt) {
        player.alive = true;
        player.hp = player.maxHp;
        player.x = SPAWN.x; player.y = SPAWN.y;
        tell(player, "🌅 Budzisz się przy placu wymian. Kolonia daje drugą szansę.");
      }
      continue;
    }
    let { dx, dy } = player.input;
    const len = Math.hypot(dx, dy);
    if (len > 0) {
      dx /= len; dy /= len;
      const speed = 225;
      player.x = clamp(player.x + dx * speed * dt, PLAYER_RADIUS, WORLD.width - PLAYER_RADIUS);
      player.y = clamp(player.y + dy * speed * dt, PLAYER_RADIUS, WORLD.height - PLAYER_RADIUS);
      resolveCollisions(player, PLAYER_RADIUS);
    }
    // Podnoszenie łupów
    for (const item of [...loot.values()]) {
      if (distance(player, item) > 42) continue;
      loot.delete(item.id);
      if (item.kind === "ore") { player.ore += item.amount; tell(player, `⛏ +${item.amount} bryłek rudy (masz ${player.ore}).`); }
      if (item.kind === "meat") { player.meat += item.amount; tell(player, `🍖 +${item.amount} surowego mięsa.`); }
      if (item.kind === "weapon") {
        if (item.amount > player.weapon) { player.weapon = item.amount; tell(player, `🗡 Zdobyto: ${item.name}!`); }
        else { player.ore += 200; tell(player, `🗡 ${item.name} — sprzedajesz za 200 bryłek rudy.`); }
      }
      saveCharacter(player);
    }
  }

  for (const monster of monsters.values()) {
    if (!monster.alive) {
      if (now >= monster.respawnAt) spawnMonster(monster);
      continue;
    }
    const target = [...players.values()]
      .filter((p) => p.alive && distance(monster, p) < 300)
      .sort((a, b) => distance(monster, a) - distance(monster, b))[0];
    if (target) {
      const d = distance(monster, target);
      if (d > monster.radius + 26) {
        monster.x += ((target.x - monster.x) / d) * monster.speed * dt;
        monster.y += ((target.y - monster.y) / d) * monster.speed * dt;
        resolveCollisions(monster, monster.radius);
      } else if (now - monster.lastAttackAt > 1100) {
        monster.lastAttackAt = now;
        damagePlayer(target, Math.round(random(monster.damage[0], monster.damage[1])), monster.name);
      }
    } else if (now >= monster.nextWanderAt) {
      monster.nextWanderAt = now + random(1500, 3500);
      monster.wanderAngle = random(0, Math.PI * 2);
    } else {
      monster.x = clamp(monster.x + Math.cos(monster.wanderAngle) * 34 * dt, 50, WORLD.width - 50);
      monster.y = clamp(monster.y + Math.sin(monster.wanderAngle) * 34 * dt, 50, WORLD.height - 50);
      resolveCollisions(monster, monster.radius);
    }
  }
  for (const item of [...loot.values()]) if (now > item.expiresAt) loot.delete(item.id);

  if (++saveCounter >= 100) { // zapis co 5 s
    saveCounter = 0;
    for (const player of players.values()) saveCharacter(player);
  }

  for (const viewer of players.values()) {
    if (viewer.socket.readyState !== 1) continue;
    viewer.socket.send(JSON.stringify({
      type: "state",
      dayPhase,
      players: [...players.values()]
        .filter((p) => p === viewer || distance(viewer, p) <= VIEW_RANGE)
        .map((p) => ({ id: p.id, name: p.name, x: Math.round(p.x), y: Math.round(p.y),
                       hp: Math.max(0, Math.round(p.hp)), maxHp: p.maxHp, level: p.level,
                       camp: p.camp, color: p.color, alive: p.alive, dir: p.dir, torch: p.torch })),
      monsters: [...monsters.values()]
        .filter((m) => distance(viewer, m) <= VIEW_RANGE)
        .map((m) => ({ id: m.id, name: m.name, level: m.level, x: Math.round(m.x), y: Math.round(m.y),
                       hp: Math.max(0, Math.round(m.hp)), maxHp: m.maxHp, alive: m.alive,
                       isBoss: !!m.isBoss, radius: m.radius })),
      loot: [...loot.values()]
        .filter((item) => distance(viewer, item) <= VIEW_RANGE)
        .map(({ id, x, y, kind, amount, name }) => ({ id, x, y, kind, amount, name })),
      me: { ore: viewer.ore, meat: viewer.meat, potions: viewer.potions,
            weapon: viewer.weapon, armor: viewer.armor, xp: viewer.xp,
            xpNeed: viewer.level * 120, kills: viewer.kills, camp: viewer.camp },
      quest: questState(viewer),
      online: players.size,
    }));
  }
}, TICK_MS);

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Silnik Gothic działa na porcie ${PORT} (lokalnie: http://localhost:${PORT})`);
});
