// The server owns movement, attack timing, damage, and results.
const width = 540;
const height = 810;
const duration = 60;
const bambooWarningAt = 48;
const bambooFallsAt = 50;
const bambooFallDuration = 2;
const bambooMaxInset = 75;
const boss = { x: width / 2, y: height / 2 };
const tau = Math.PI * 2;
const updatesPerSecond = 120;
const laserWarning = 0.65;
const laserDuration = 0.22;
const laserBack = 68;
const laserForward = 38;
const laserRadius = 7;
const duckWarning = 0.75;
const duckSpeed = 330;
const duckScale = 0.5;
const duckFrequency = 3;
const duckMargin = 52 * duckScale;
const missileWarning = 2.3;
const blastDuration = 0.22;
const blastRadius = 38;
const upgradePairs = [[0, 2], [1, 3], [0, 1], [1, 3], [1, 2]];
export const stepsPerSecond = updatesPerSecond;
const dt = 1 / updatesPerSecond;
export const capacity = 30;

export function createMatch(players) {
  const total = capacity;
  const actors = Array.from({length: total}, (_, index) => {
    const angle = index * tau / total + Math.PI / 2;
    const human = index < players.length;
    return {
      x: boss.x + Math.cos(angle) * 164, y: boss.y + Math.sin(angle) * 265,
      radius: human ? 12 : 9, alive: true, human,
      phase: Math.random() * tau, spin: index % 2 ? -1 : 1,
      lives: 1, reflect: 0, shrink: 0, grace: 0, speed: 1, target: null,
      offer: null, survived: 0
    };
  });
  let bullets = [], missiles = [], ducks = [];
  let laser = null;
  let nextMissile = 40, nextDuck = (6 + Math.random() * 4) / duckFrequency;
  let ticks = 0, elapsed = 0, shot = 0, nextShot = 0.95;
  let nextUpgrade = 0, winners = null;

  function pickTarget(index) {
    const living = actors.slice(0, players.length).filter(actor => actor.alive);
    return living[index % living.length] || actors[0];
  }

  function clamp(value, low, high) {
    return Math.max(low, Math.min(value, high));
  }

  function bambooInset() {
    return bambooMaxInset * clamp((elapsed - bambooFallsAt) / bambooFallDuration, 0, 1);
  }

  function move(actor, dx, dy, limit) {
    const distance = Math.hypot(dx, dy);
    const scale = distance > limit ? limit / distance : 1;
    const edge = Math.max(21, bambooInset() + actor.radius);
    actor.x = clamp(actor.x + dx * scale, edge, width - edge);
    actor.y = clamp(actor.y + dy * scale, Math.max(57, edge), height - edge);
  }

  function fire(angle, speed, radius) {
    const x = Math.cos(angle);
    const y = Math.sin(angle);
    bullets.push({
      x: boss.x, y: boss.y,
      vx: x * speed, vy: y * speed, radius
    });
  }

  function attackStage() {
    return Math.min(2, Math.floor(elapsed / 20));
  }

  function firePattern() {
    const stage = attackStage();
    if (stage === 1) {
      const player = pickTarget(shot);
      const aim = Math.atan2(player.y - boss.y, player.x - boss.x);
      laser = { x: player.x, y: player.y, dx: Math.cos(aim), dy: Math.sin(aim),
        firesAt: elapsed + laserWarning };
      for (const offset of [-0.52, -0.31, 0.31, 0.52]) {
        fire(aim + offset, 155, 7);
      }
    } else {
      const count = stage === 0 ? 12 : 14;
      const speed = stage === 0 ? 150 : 180;
      for (let i = 0; i < count; i++) fire(i * tau / count + shot * 0.29, speed, 6);
    }
    shot++;
    nextShot = elapsed + [1.05, 1.25, 1.4][stage];
  }

  function updateMissiles(player) {
    if (elapsed >= nextMissile && elapsed + missileWarning < duration) {
      const margin = blastRadius + 6;
      const span = width - 2 * margin;
      const startX = clamp(player.x, margin, width - margin - 1) - margin;
      const count = elapsed < 46 ? 3 : elapsed < 51 ? 4 : 5;
      const offsetsY = [0, -105, 105, -205, 205];
      for (let i = 0; i < count; i++) {
        const x = margin + ((startX + i * span / count) % span);
        const y = clamp(player.y + offsetsY[i], 70, height - 20);
        missiles.push({ x, y, impact: elapsed + missileWarning });
      }
      nextMissile = elapsed + 3.8;
    }
    missiles = missiles.filter(missile => elapsed < missile.impact + blastDuration);
  }

  function laserHits(actor) {
    if (!laser || elapsed < laser.firesAt || elapsed >= laser.firesAt + laserDuration) return false;
    const x = actor.x - laser.x;
    const y = actor.y - laser.y;
    const along = clamp(x * laser.dx + y * laser.dy, -laserBack, laserForward);
    return Math.hypot(x - along * laser.dx, y - along * laser.dy) <= actor.radius + laserRadius;
  }

  function updateDucks() {
    if (elapsed >= nextDuck) {
      const direction = Math.random() < 0.5 ? 1 : -1;
      ducks.push({
        direction,
        edge: direction === 1 ? 0 : width,
        y: 115 + Math.random() * (height - 180),
        crossingAt: elapsed + duckWarning,
        x: 0
      });
      const originalCrossingTime = duckWarning + (width + 104) / duckSpeed;
      const normalInterval = (originalCrossingTime + 5 + Math.random() * 5) / duckFrequency;
      const finalRushAt = duration - 10;
      const normalTime = Math.min(normalInterval, Math.max(0, finalRushAt - elapsed));
      nextDuck = elapsed + normalTime + (normalInterval - normalTime) / 2;
    }
    ducks = ducks.filter(duck => {
      const travel = (elapsed - duck.crossingAt) * duckSpeed;
      duck.x = duck.edge + duck.direction * (travel - duckMargin);
      return travel <= width + 2 * duckMargin;
    });
  }

  function duckHits(actor) {
    return ducks.some(duck => {
      if (elapsed < duck.crossingAt) return false;
      const headX = duck.x + duck.direction * 19 * duckScale;
      const headY = duck.y - 15 * duckScale;
      return Math.hypot(actor.x - duck.x, actor.y - duck.y) <= actor.radius + 23 * duckScale ||
        Math.hypot(actor.x - headX, actor.y - headY) <= actor.radius + 15 * duckScale;
    });
  }

  function moveCpu(actor, dt) {
    const angle = actor.phase + elapsed * 0.38 * actor.spin;
    const targetX = boss.x + Math.cos(angle) * 174;
    const targetY = boss.y + Math.sin(angle) * 285;
    let dx = targetX - actor.x;
    let dy = targetY - actor.y;
    const distance = Math.max(1, Math.hypot(dx, dy));
    dx /= distance;
    dy /= distance;

    for (const bullet of bullets) {
      const awayX = actor.x - (bullet.x + bullet.vx * 0.22);
      const awayY = actor.y - (bullet.y + bullet.vy * 0.22);
      const gap = Math.hypot(awayX, awayY);
      const awareness = 28 + 15 * (1 + Math.sin(actor.phase));
      if (gap > 0 && gap < awareness) {
        const weight = (1 - gap / awareness) * 3;
        dx += awayX / gap * weight;
        dy += awayY / gap * weight;
      }
    }

    const speed = (75 + 24 * (1 + Math.cos(actor.phase))) * dt;
    move(actor, dx * speed, dy * speed, speed);
  }

  function advance() {
    if (winners !== null) return;
    elapsed = ++ticks / updatesPerSecond;
    if (elapsed >= nextShot) firePattern();

    for (const actor of actors) {
      if (!actor.alive) continue;
      if (!actor.human) {
        moveCpu(actor, dt);
      } else {
        actor.radius = elapsed < actor.shrink ? 6 : 12;
        move(actor, (actor.target?.x ?? actor.x) - actor.x,
          (actor.target?.y ?? actor.y) - actor.y, 285 * dt * actor.speed);
      }
    }

    for (const bullet of bullets) {
      bullet.x += bullet.vx * dt;
      bullet.y += bullet.vy * dt;
    }
    bullets = bullets.filter(b => b.x >= -12 && b.x <= width + 12 &&
      b.y >= -12 && b.y <= height + 12);
    updateMissiles(pickTarget(Math.floor(elapsed / 3.8)));
    updateDucks();

    for (const [index, actor] of actors.entries()) {
      if (!actor.alive) continue;
      actor.survived = elapsed;
      const hitIndex = bullets.findIndex(b => b.owner !== index &&
        Math.hypot(actor.x - b.x, actor.y - b.y) <= actor.radius + b.radius);
      const hit = bullets[hitIndex];
      const hazard = duckHits(actor) || laserHits(actor) || missiles.some(m =>
        elapsed >= m.impact && Math.hypot(actor.x - m.x, actor.y - m.y) <= actor.radius + blastRadius);
      if (!actor.human) {
        if (hit || hazard) actor.alive = false;
        if (hit?.reflected) bullets.splice(hitIndex, 1);
        continue;
      }
      const reflected = hit && !hit.reflected && elapsed < actor.reflect;
      if (reflected) {
        hit.owner = index;
        hit.reflected = true;
        hit.vx *= -1;
        hit.vy *= -1;
        if (actor.splitReflection) {
          for (const angle of [-0.32, 0.32]) {
            bullets.push({...hit, vx: hit.vx * Math.cos(angle) - hit.vy * Math.sin(angle),
              vy: hit.vx * Math.sin(angle) + hit.vy * Math.cos(angle)});
          }
        }
      }
      if (elapsed >= actor.grace && (hazard || (hit && !reflected))) {
        actor.alive = --actor.lives > 0;
        actor.grace = elapsed + 1;
        if (hit && !reflected) bullets.splice(hitIndex, 1);
      }
    }

    if (nextUpgrade < upgradePairs.length && elapsed >= (nextUpgrade + 1) * 10) {
      for (const actor of actors.slice(0, players.length)) {
        if (actor.alive) actor.offer = { round: nextUpgrade, choices: upgradePairs[nextUpgrade], until: elapsed + 2.5 };
      }
      nextUpgrade++;
    }

    const alive = actors.flatMap((actor, index) => actor.human && actor.alive ? [index] : []);
    const lastStanding = alive.length === 1 && (players.length > 1 || actors.every(actor => actor.human || !actor.alive));
    if (!alive.length || elapsed >= duration || lastStanding) winners = alive;
  }

  function choose(index, round, option) {
    const actor = actors[index];
    const offer = actor.offer;
    if (!actor.alive || !offer || offer.round !== round || elapsed >= offer.until || winners !== null) return;
    switch (offer.choices[option]) {
      case 0: actor.lives++; break;
      case 1:
        actor.splitReflection = round >= 3;
        actor.reflect = elapsed + (actor.splitReflection ? 5 : 3);
        break;
      case 2: actor.speed += 0.5; break;
      case 3: actor.shrink = elapsed + 10; break;
      default: return;
    }
    actor.grace = elapsed + 1;
    actor.offer = null;
  }

  function snapshot() {
    return {
      elapsed, winners, bullets, missiles, laser, ducks,
      actors: actors.map(({x, y, radius, alive, human, lives, speed, reflect, shrink, grace, survived, offer}) =>
        ({x, y, radius, alive, human, lives, speed, reflect, shrink, grace, survived,
          offer: offer && alive && elapsed < offer.until ? offer : null}))
    };
  }

  return {actors, advance, choose, snapshot, get finished() { return winners !== null; }};
}
