import {readFileSync, renameSync, writeFileSync} from 'node:fs';

const path = process.env.RATING_FILE || './ratings.json';
let profiles = {};
try {
  profiles = JSON.parse(readFileSync(path, 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

export const shop = Object.freeze([
  {id: 'moon', name: '月うさぎ', icon: '🌙🐇', price: 30},
  {id: 'firefox', name: '火のきつね', icon: '🔥🦊', price: 50},
  {id: 'bamboo', name: '竹林パンダ', icon: '🎋🐼', price: 60},
  {id: 'gold', name: '金のうさぎ', icon: '👑🐰', price: 100},
  {id: 'apprentice', name: '忍び見習い', icon: '🥷🐰', price: 15},
  {id: 'rainfrog', name: '雨宿りガエル', icon: '☔🐸', price: 25},
  {id: 'snowcat', name: '雪のねこ', icon: '❄️🐱', price: 40},
  {id: 'dreamowl', name: '夜番のふくろう', icon: '🌙🦉', price: 65},
  {id: 'dragon', name: '雲の龍', icon: '☁️🐉', price: 90},
  {id: 'legend', name: '伝説の脱兎', icon: '⚡🐇', price: 150},
  {id: 'dew', name: '朝露', aura: '#b4f3ee', price: 20},
  {id: 'bambooAura', name: '竹の風', aura: '#a6db81', price: 35},
  {id: 'moonAura', name: '月のしずく', aura: '#c5bbff', price: 55},
  {id: 'starAura', name: '星の軌跡', aura: '#ffe693', price: 85}
]);

let nextGuest = Math.max(0, ...Object.values(profiles).map(profile => profile?.guest ?? 0)) + 1;
for (const [key, stored] of Object.entries(profiles)) {
  if (!stored?.guest) profiles[key] = {...getProfile(key), guest: nextGuest++};
}

function displayName(profile) {
  return profile.nickname || 'ゲスト' + (profile.guest ?? '');
}

function worldPosition(rating) {
  return 1 + Object.values(profiles).filter(profile => profile.rating > rating).length;
}

function worldLeaders() {
  return Object.values(profiles)
    .sort((a, b) => b.rating - a.rating || a.guest - b.guest)
    .slice(0, 100)
    .map((player, index, top) => ({
      position: index > 0 && top[index - 1].rating === player.rating
        ? top.findIndex(entry => entry.rating === player.rating) + 1 : index + 1,
      name: displayName(player),
      rating: player.rating
    }));
}

function getProfile(key) {
  const stored = profiles[key];
  const previousRating = typeof stored === 'number' ? stored : 1000;
  return {rating: previousRating, dat: 0, owned: [], ...stored};
}

function persist(updated) {
  writeFileSync(path + '.tmp', JSON.stringify(updated), {mode: 0o600});
  renameSync(path + '.tmp', path);
  profiles = updated;
}

export function ratingFor(key) {
  return getProfile(key).rating;
}

export function rankFor(rating) {
  if (rating >= 1300) return 'ゴールド';
  if (rating >= 1100) return 'シルバー';
  return 'ブロンズ';
}

export function profileFor(key) {
  const profile = getProfile(key);
  const {rating, dat, owned, nickname = ''} = profile;
  return {rating, rank: rankFor(rating), dat, owned, shop, nickname,
    name: displayName(profile), position: profile.guest ? worldPosition(rating) : null,
    leaders: worldLeaders()};
}

export function registerName(key, input) {
  if (typeof input !== 'string' || input.length > 100) return {error: 'ニックネームを入力してください。'};
  const nickname = input.normalize('NFC').trim();
  if (Array.from(nickname).length > 16 || /[\p{Cc}\p{Bidi_Control}]/u.test(nickname)) {
    return {error: '名前は16文字以内で入力してください。'};
  }
  const profile = getProfile(key);
  persist({...profiles, [key]: {...profile, guest: profile.guest ?? nextGuest++, nickname}});
  return profileFor(key);
}

export function visit(key, now = Date.now()) {
  const date = new Date(now + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const profile = getProfile(key);
  const daily = profile.daily?.slice(0, 10) === date ? 0 : 5;
  if (daily || !profile.guest) persist({...profiles, [key]: {
    ...profile, guest: profile.guest ?? nextGuest++, dat: profile.dat + daily, daily: date
  }});
  return {...profileFor(key), daily};
}

export function buy(key, id) {
  const item = shop.find(entry => entry.id === id);
  const profile = getProfile(key);
  if (!item) return {error: 'アイコンが見つかりません。'};
  if (profile.owned.includes(id)) return profileFor(key);
  if (profile.dat < item.price) return {error: 'datが足りません。'};
  persist({...profiles, [key]: {...profile, dat: profile.dat - item.price, owned: [...profile.owned, id]}});
  return profileFor(key);
}

export function ownedItem(key, id) {
  if (!getProfile(key).owned.includes(id)) return null;
  return shop.find(item => item.id === id) ?? null;
}

export function settleRatings(keys, actors) {
  const before = keys.map(ratingFor);
  const result = before.map((rating, i) => {
    let total = 0;
    for (const [j, other] of before.entries()) {
      if (j === i) continue;
      const mine = actors[i], theirs = actors[j];
      const order = Number(mine.alive) - Number(theirs.alive) || mine.survived - theirs.survived;
      const actual = order > 0 ? 1 : order < 0 ? 0 : 0.5;
      total += actual - 1 / (1 + 10 ** ((other - rating) / 400));
    }
    const after = Math.max(0, rating + Math.round(32 * total / Math.max(1, keys.length - 1)));
    const opponentLost = keys.some((_, j) => j !== i && !actors[j].alive);
    const reward = keys.length > 1 && actors[i].alive && opponentLost
      ? after >= 1300 ? 35 : after >= 1100 ? 20 : 0 : 0;
    return {rating: after, delta: after - rating, rank: rankFor(after), reward};
  });
  if (keys.length > 1) {
    const updated = {...profiles};
    keys.forEach((key, i) => {
      const profile = getProfile(key);
      updated[key] = {...profile, guest: profile.guest ?? nextGuest++, rating: result[i].rating, dat: profile.dat + result[i].reward};
    });
    persist(updated);
  }
  return result.map((entry, i) => ({...entry, dat: getProfile(keys[i]).dat, position: worldPosition(entry.rating)}));
}
