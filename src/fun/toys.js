// Physics toys built into the town: the city is the toy box.
//  - Trampolines: land on one and you bounce. Keep bouncing and each bounce goes higher (props and cars bounce too).
//  - Launch pads: step on and get fired across town, flopping all the way (and bonking whoever you land on).
//  - Ski jump: a big ramp in a park. Hit the lip at speed (running, skating, driving) and you're airborne.
//  - Merry-go-round: hop on, it spins up faster and faster until it flings everyone off.
// Toys act on whatever this game simulates: always our own player (and the car we drive); townspeople and props
// only in single player or as the multiplayer host (a joined player's copies of those are puppets of the host's).
import * as THREE from 'three';
import { RAPIER, G, groups } from '../physics.js';
import { getMat } from '../ragdoll.js';
import { NPC } from '../npc/npc.js';
import { sfx } from '../audio.js';
import { Gear } from './gear.js';

// trampolines
const TRAMP_R = 1.8;             // bed radius
const TRAMP_H = 0.45;            // bed height
const BOUNCE_FIRST = 11;         // m/s up on the first bounce (a normal jump is 6.4)
const BOUNCE_GROW = 1.2;         // each bounce in a streak is this much faster...
const BOUNCE_MAX = 24;           // ...up to this
const STREAK_SLACK = 0.8;         // s: land again within the last bounce's flight time plus this and the streak continues
// launch pads
const PAD_HALF = 1.2;
const PAD_FWD = 15, PAD_UP = 13; // m/s launch velocity
const PAD_FLOP = 2.2;            // s limp after a launch
// ski jump
const SKI_LEN = 14, SKI_ANGLE = 0.32, KICK_LEN = 3.2, KICK_ANGLE = 0.6, SKI_W = 3.6;
const SKI_MIN_SPEED = 4;         // m/s along the ramp to get launched off the lip
const SKI_ALONG = 17, SKI_UP = 10;
// merry-go-round
const MGR_R = 3.2;
const SPIN_MIN = 0.8, SPIN_MAX = 6.5, SPIN_UP = 1.1, SPIN_DOWN = 1.2;   // rad/s, rad/s²
const FLING_AT = 4.6;            // rad/s: faster than this and riders get flung off

const _a = new THREE.Vector3(), _q = new THREE.Quaternion(), _e = new THREE.Euler();

function canvasTex(w, h, draw) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}

export class Toys {
  constructor(game, fun) {
    this.game = game; this.fun = fun;
    this.tramps = []; this.pads = []; this.ski = null; this.mgr = null;
    this.cool = new WeakMap();      // body/ragdoll -> game time it can be launched again
    this.streak = new WeakMap();    // ragdoll/prop -> { n, t, v } trampoline bounce streak
    this.flight = null;             // our ski jump in progress: { x, z, t, car }
  }

  /** Build every toy. Spots are hand-picked open ground (plaza, parks, the north road); each one nudges a little if
   *  something is in the way, is skipped if there's no room, and is reserved so later placements avoid it. */
  build() {
    for (const [x, z, plaza] of [[8, 0, 1], [-8, 0, 1], [-23, -52], [21, -67], [62, 52]]) { const s = this._spot(x, z, TRAMP_R + 0.4, !!plaza); if (s) this._tramp(...s); }
    // launch pads, each aimed at something worth flying into
    for (const [x, z, ax, az] of [[-26, 9, 0, 0], [27, -50.5, 31, -61], [66, 58, 57, 65]]) {
      const s = this._spot(x, z, PAD_HALF + 0.5);
      if (!s) continue;
      const dx = ax - s[0], dz = az - s[1], d = Math.hypot(dx, dz);
      this._pad(s[0], s[1], dx / d, dz / d);
    }
    const m = this._spot(0, 8.5, MGR_R + 0.3, true);
    if (m) this._merryGoRound(...m);
    this._skiJump(-30, -75);   // down the middle of the north road: run, skate or drive at it
  }

  /** A free spot within a few metres of (ax, az), or null. `plaza`: allowed inside the plaza. */
  _spot(ax, az, r, plaza = false) {
    const w = this.game.world, C = this.fun.chaos;
    const roads = [-75, -45, -15, 15, 45, 75];
    const chests = Gear.defaultSpots(w, null);
    const free = (x, z) => !w._blocked(x, z, r)
      && !(w.breakables || []).some((b) => Math.hypot(b.x - x, b.z - z) < r + 1)
      && !C.pieces.some((p) => Math.hypot(p.x - x, p.z - z) < p.radius + r + 2)
      && !roads.some((v) => Math.abs(x - v) < 4 + r || Math.abs(z - v) < 4 + r)
      && !C.reserved.some((q, i) => (i > 0 || !plaza) && Math.hypot(q.x - x, q.z - z) < q.r + r)
      && !chests.some(([, cx, , cz]) => Math.hypot(cx - x, cz - z) < r + 2)   // gear chests go down after the toys
      && Math.hypot(x, z) > 3.4 + r;   // the fountain
    for (let d = 0; d <= 4; d += 1) {
      for (let k = 0; k < (d ? 12 : 1); k++) {
        const a = (k / 12) * Math.PI * 2, x = ax + Math.cos(a) * d, z = az + Math.sin(a) * d;
        if (free(x, z)) { C.reserved.push({ x, z, r }); return [x, z]; }
      }
    }
    console.warn('flopsim: no room for a toy near', ax, az);
    return null;
  }

  get list() {
    const out = this.tramps.map((t) => ({ x: t.x, z: t.z, icon: '🤸' })).concat(this.pads.map((p) => ({ x: p.x, z: p.z, icon: '🚀' })));
    if (this.ski) out.push({ x: this.ski.x, z: this.ski.z, icon: '⛷️' });
    if (this.mgr) out.push({ x: this.mgr.x, z: this.mgr.z, icon: '🎠' });
    return out;
  }

  // ---------------------------------------------------------------- building
  _static(desc, x, y, z, quat) {
    const w = this.game.physics.world;
    const body = w.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(x, y, z).setRotation(quat || { x: 0, y: 0, z: 0, w: 1 }));
    return w.createCollider(desc.setFriction(0.9).setCollisionGroups(groups(G.WORLD, 0xffff)), body);
  }

  _mesh(geo, mat, x, y, z, quat) {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z); if (quat) m.quaternion.copy(quat);
    m.castShadow = true; m.receiveShadow = true;
    this.game.scene.add(m);
    return m;
  }

  _tramp(x, z) {
    const frame = getMat(0x3a76d8, { roughness: 0.5, metalness: 0.3 }), pad = getMat(0xff5aa8, { roughness: 0.6 });
    this._mesh(new THREE.CylinderGeometry(TRAMP_R, TRAMP_R, 0.06, 32), getMat(0x1d1d24, { roughness: 0.9 }), x, TRAMP_H - 0.03, z);   // bed
    this._mesh(new THREE.TorusGeometry(TRAMP_R + 0.1, 0.13, 10, 40), pad, x, TRAMP_H, z).rotation.x = Math.PI / 2;       // padded rim
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      this._mesh(new THREE.CylinderGeometry(0.06, 0.06, TRAMP_H, 8), frame, x + Math.cos(a) * (TRAMP_R + 0.05), TRAMP_H / 2, z + Math.sin(a) * (TRAMP_R + 0.05));
    }
    this._static(RAPIER.ColliderDesc.cylinder(TRAMP_H / 2, TRAMP_R + 0.2), x, TRAMP_H / 2, z);
    this.tramps.push({ x, z });
  }

  _pad(x, z, dx, dz) {
    const yaw = Math.atan2(dx, dz);
    const tex = canvasTex(256, 256, (c, w, h) => {
      c.fillStyle = '#ffd23a'; c.fillRect(0, 0, w, h);
      c.fillStyle = '#222'; for (let i = -4; i < 8; i++) { c.beginPath(); c.moveTo(i * 40, 0); c.lineTo(i * 40 + 20, 0); c.lineTo(i * 40 - 236, h); c.lineTo(i * 40 - 256, h); c.fill(); }
      c.fillStyle = '#ffd23a'; c.fillRect(24, 24, w - 48, h - 48);
      c.fillStyle = '#ff3a3a'; c.beginPath(); c.moveTo(w / 2, 40); c.lineTo(w - 50, 140); c.lineTo(w / 2 + 34, 140); c.lineTo(w / 2 + 34, h - 40);
      c.lineTo(w / 2 - 34, h - 40); c.lineTo(w / 2 - 34, 140); c.lineTo(50, 140); c.closePath(); c.fill();
    });
    const top = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6, emissive: 0x331a00 });
    const side = getMat(0x444a52, { metalness: 0.5, roughness: 0.4 });
    const m = this._mesh(new THREE.BoxGeometry(PAD_HALF * 2, 0.12, PAD_HALF * 2), [side, side, top, side, side, side], x, 0.06, z);
    m.rotation.y = yaw + Math.PI;   // arrow (drawn pointing to -z in the texture) points along the launch direction
    this.pads.push({ x, z, dx, dz, mesh: m, glow: 0 });
  }

  _skiJump(x, z) {
    // runs along +x: a long slope up, a steeper kicker at the top, supports underneath
    const wood = getMat(0xd9d4cc, { roughness: 0.7 }), rail = getMat(0xe33b3b, { roughness: 0.5 }), post = getMat(0x6b6f76, { metalness: 0.5, roughness: 0.5 });
    const T = 0.5;
    const x0 = x - (SKI_LEN * Math.cos(SKI_ANGLE) + KICK_LEN * Math.cos(KICK_ANGLE)) / 2;   // bottom of the slope
    const slab = (sx, sy, len, ang, mat) => {   // a slab whose top surface starts at (sx, sy) and climbs at ang
      const cx = sx + Math.cos(ang) * len / 2 + Math.sin(ang) * T / 2, cy = sy + Math.sin(ang) * len / 2 - Math.cos(ang) * T / 2;
      _q.setFromEuler(_e.set(0, 0, ang));
      this._mesh(new THREE.BoxGeometry(len, T, SKI_W), mat, cx, cy, z, _q);
      this._static(RAPIER.ColliderDesc.cuboid(len / 2, T / 2, SKI_W / 2), cx, cy, z, { x: _q.x, y: _q.y, z: _q.z, w: _q.w });
      for (const s of [-1, 1]) this._mesh(new THREE.BoxGeometry(len, 0.25, 0.12), rail, cx - Math.sin(ang) * 0.3, cy + Math.cos(ang) * 0.38, z + s * (SKI_W / 2 - 0.06), _q);
      return [sx + Math.cos(ang) * len, sy + Math.sin(ang) * len];
    };
    const [kx, ky] = slab(x0, 0, SKI_LEN, SKI_ANGLE, wood);
    const [tx, ty] = slab(kx, ky, KICK_LEN, KICK_ANGLE, getMat(0x7ec8ff, { roughness: 0.4 }));
    for (const f of [0.45, 0.75, 1]) {   // supports
      const px = x0 + (kx - x0) * f, ph = ky * f;
      for (const s of [-1, 1]) this._mesh(new THREE.BoxGeometry(0.25, ph, 0.25), post, px, ph / 2, z + s * (SKI_W / 2 - 0.3));
    }
    for (const s of [-1, 1]) this._mesh(new THREE.BoxGeometry(0.25, ty, 0.25), post, tx - 0.4, ty / 2, z + s * (SKI_W / 2 - 0.3));
    this.ski = { x, z, x0, tipX: tx, tipY: ty };
    this.fun.chaos.reserved.push({ x, z, r: (tx - x0) / 2 + 1 });
    // parked cars in the way roll back to the foot of the ramp (same for every player, so multiplayer towns match)
    for (const p of this.game.world.props) {
      if (p.kind !== 'car') continue;
      const t = p.body.translation();
      if (t.x > x0 - 3 && t.x < tx + 3 && Math.abs(t.z - z) < SKI_W / 2 + 1.5) p.body.setTranslation({ x: x0 - 6 - Math.abs(t.z - z), y: t.y, z: t.z }, true);
    }
  }

  _merryGoRound(x, z) {
    const w = this.game.physics.world;
    const body = w.createRigidBody(RAPIER.RigidBodyDesc.kinematicVelocityBased().setTranslation(x, 0.3, z));
    w.createCollider(RAPIER.ColliderDesc.cylinder(0.15, MGR_R).setFriction(1.2).setCollisionGroups(groups(G.WORLD, 0xffff)), body);
    const grp = new THREE.Group(); grp.position.set(x, 0.3, z);
    const cols = [0xff5a5a, 0xffd23a, 0x4fc3ff, 0x7be36b];
    for (let i = 0; i < 8; i++) {
      const wedge = new THREE.Mesh(new THREE.CylinderGeometry(MGR_R, MGR_R, 0.3, 8, 1, false, (i / 8) * Math.PI * 2, Math.PI / 4), getMat(cols[i % 4], { roughness: 0.6 }));
      wedge.castShadow = true; wedge.receiveShadow = true; grp.add(wedge);
    }
    const bar = getMat(0xe8e8e8, { metalness: 0.7, roughness: 0.3 });
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 2.4, 10), bar); pole.position.y = 1.2; grp.add(pole);
    for (let i = 0; i < 4; i++) {   // handle bars from the pole out to the rim (decoration: no colliders, so nothing snags)
      const a = (i / 4) * Math.PI * 2, h = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, MGR_R - 0.4, 8), bar);
      h.rotation.z = Math.PI / 2; h.rotation.y = -a; h.position.set(Math.cos(a) * (MGR_R - 0.4) / 2, 1.0, Math.sin(a) * (MGR_R - 0.4) / 2);
      grp.add(h);
    }
    grp.traverse((o) => { o.castShadow = true; });
    this.game.scene.add(grp);
    this.mgr = { x, z, body, mesh: grp, w: SPIN_MIN, riders: new Set() };
  }

  // ---------------------------------------------------------------- per step
  /** Ragdolls and props this game simulates, near (x, z). */
  _near(x, z, r) {
    const g = this.game, out = [];
    const mine = (rd) => rd === g.player.ragdoll ? !g.driving.active : (rd.owner instanceof NPC && !g.net.isClient && !rd.owner.dormant);
    const rds = [g.player.ragdoll];
    for (const n of g.npcs) if (!n.dormant) rds.push(n.ragdoll);
    for (const rd of rds) {
      if (!mine(rd)) continue;
      const p = rd.getPos(_a);
      if (Math.abs(p.x - x) < r && Math.abs(p.z - z) < r) out.push({ rd, x: p.x, y: p.y, z: p.z, v: rd.pelvis.linvel() });
    }
    for (const pr of g.world.props) {
      if (pr.proxy || pr.ownedBy || !pr.body || pr.body.isFixed?.()) continue;
      if (pr.body.bodyType?.() !== RAPIER.RigidBodyType.Dynamic) continue;
      const t = pr.body.translation();
      if (Math.abs(t.x - x) < r && Math.abs(t.z - z) < r) out.push({ prop: pr, x: t.x, y: t.y, z: t.z, v: pr.body.linvel() });
    }
    return out;
  }

  /** Set the velocity of a whole ragdoll (every part) or a prop. */
  _setVel(o, vx, vy, vz) {
    if (o.rd) for (const k of Object.keys(o.rd.parts)) o.rd.parts[k].body.setLinvel({ x: vx, y: vy, z: vz }, true);
    else o.prop.body.setLinvel({ x: vx, y: vy, z: vz }, true);
  }

  _cooling(key, t) { return (this.cool.get(key) || 0) > this.game.time ? true : (this.cool.set(key, this.game.time + t), false); }
  _isMe(o) { return o.rd === this.game.player.ragdoll || (o.prop && o.prop === this.game.driving.car); }

  step(dt) {
    const g = this.game;
    const me = g.driving.active ? g.driving.car?.body.translation() : g.player.ragdoll.getPos(_a);
    for (const t of this.tramps) this._stepTramp(t);
    for (const p of this.pads) this._stepPad(p, dt);
    if (this.ski) this._stepSki();
    if (this.mgr) this._stepMgr(dt);
    if (this.flight && me) this._stepFlight(me);
  }

  _stepTramp(t) {
    const g = this.game;
    for (const o of this._near(t.x, t.z, TRAMP_R + 1.5)) {
      const d = Math.hypot(o.x - t.x, o.z - t.z);
      const big = o.prop?.kind === 'car';
      if (d > TRAMP_R + (big ? 1 : -0.1)) continue;
      const above = o.y - TRAMP_H;
      if (above < -0.1 || above > (o.rd ? 1.3 : big ? 1.6 : 1.2) || o.v.y > 1) continue;
      const key = o.rd || o.prop;
      if (this._cooling(key, 0.35)) continue;
      const s = this.streak.get(key);
      const grav = Math.max(1, -g.physics.world.gravity.y);
      const n = s && g.time - s.t < (2 * s.v) / grav + STREAK_SLACK ? s.n + 1 : 1;
      const v = n === 1 ? BOUNCE_FIRST : Math.min(BOUNCE_MAX, s.v * BOUNCE_GROW);
      this.streak.set(key, { n, t: g.time, v });
      this._setVel(o, o.v.x * 0.8 + (t.x - o.x) * 0.6, v, o.v.z * 0.8 + (t.z - o.z) * 0.6);   // nudge toward the middle so streaks last
      sfx.boing();
      if (this._isMe(o)) {
        if (n >= 2) this.fun.moves.trick('BOING', 10 * n);
        if (n >= 5) g.discovery.award('boing');
      }
    }
  }

  _stepPad(p, dt) {
    const g = this.game;
    p.glow = Math.max(0, p.glow - dt * 2);
    p.mesh.material[2].emissive.setRGB(0.2 + p.glow, 0.1 + p.glow * 0.6, 0);
    for (const o of this._near(p.x, p.z, PAD_HALF + 1)) {
      if (Math.abs(o.x - p.x) > PAD_HALF + 0.2 || Math.abs(o.z - p.z) > PAD_HALF + 0.2 || o.y > 2.2) continue;
      const key = o.rd || o.prop;
      if (this._cooling(key, 1.5)) continue;
      const k = o.prop?.kind === 'car' ? 0.8 : 1;
      this._setVel(o, p.dx * PAD_FWD * k, PAD_UP * k, p.dz * PAD_FWD * k);
      if (o.rd) { o.rd.knockout(PAD_FLOP); g.thrown.add({ ragdoll: o.rd, by: this._isMe(o) ? g.player : null }); }
      else g.thrown.add({ prop: o.prop, by: this._isMe(o) ? g.player : null });
      p.glow = 1;
      sfx.whoosh();
      g.effects.bonk(p.x, 0.3, p.z, 0.8, false);
      if (this._isMe(o)) { g.discovery.award('cannonball'); this.fun.moves.trick('HUMAN CANNONBALL', 60); }
    }
  }

  _stepSki() {
    const g = this.game, S = this.ski;
    for (const o of this._near(S.tipX - 1.5, S.z, 3)) {
      if (Math.abs(o.z - S.z) > SKI_W / 2 + 0.3 || o.x < S.tipX - 3.2 || o.x > S.tipX + 0.4 || o.y < S.tipY - 1.2) continue;
      if (o.v.x < SKI_MIN_SPEED) continue;   // has to be going up the ramp
      const key = o.rd || o.prop;
      if (this._cooling(key, 2)) continue;
      const along = Math.max(SKI_ALONG, o.v.x * 1.15), up = Math.max(o.v.y, SKI_UP);
      this._setVel(o, along, up, o.v.z * 0.5);
      if (o.rd) o.rd.knockout(1.6);
      sfx.whoosh();
      if (this._isMe(o)) {
        this.flight = { x: o.x, z: o.z, t: g.time, car: !!o.prop };
        g.hud.toast('⛷️ SKI JUMP!', 'unlock');
      }
    }
  }

  _stepFlight(me) {
    const g = this.game, F = this.flight;
    if (g.time - F.t < 0.6) return;
    const r = g.player.ragdoll;
    const body = F.car ? g.driving.car?.body : r.pelvis;
    if (!body) { this.flight = null; return; }
    const v = body.linvel();
    const own = F.car ? g.driving.car?.collider : null;   // (a car's ray starts inside the car)
    const low = g.physics.castRay(me.x, me.y, me.z, 0, -1, 0, F.car ? 2 : 1.6, groups(0xffff, G.WORLD | G.PROP), own ? (c) => c !== own : undefined);
    if (!low || Math.abs(v.y) > 1.5) { if (g.time - F.t > 8) this.flight = null; return; }
    const d = Math.hypot(me.x - F.x, me.z - F.z);
    this.flight = null;
    g.hud.toast(`⛷️ Ski jump: ${d.toFixed(1)} m!`, d >= 30 ? 'unlock' : '');
    if (!F.car) this.fun.moves.trick('SKI JUMP', Math.round(d * 5));
    if (d >= 30) g.discovery.award('skijump');
  }

  _stepMgr(dt) {
    const g = this.game, M = this.mgr;
    const riders = this._near(M.x, M.z, MGR_R + 0.5).filter((o) => o.y < 0.45 + (o.rd ? 1.6 : 1) && Math.hypot(o.x - M.x, o.z - M.z) < MGR_R - 0.1
      && !((this.cool.get(o.rd || o.prop) || 0) > g.time));
    M.w = riders.length ? Math.min(SPIN_MAX, M.w + SPIN_UP * dt) : Math.max(SPIN_MIN, M.w - SPIN_DOWN * dt);
    M.body.setAngvel({ x: 0, y: M.w, z: 0 }, true);
    const fling = M.w > FLING_AT;
    for (const o of riders) {
      const rx = o.x - M.x, rz = o.z - M.z, rr = Math.max(0.3, Math.hypot(rx, rz));
      const tx = -rz * M.w, tz = rx * M.w;          // ω × r (counter-clockwise from above)
      if (fling && Math.random() < dt * 2.5) {      // off you go
        const k = 1.25;
        this._setVel(o, tx * k + (rx / rr) * 4, 4.5, tz * k + (rz / rr) * 4);
        this.cool.set(o.rd || o.prop, g.time + 2);
        if (o.rd) { o.rd.knockout(2); g.thrown.add({ ragdoll: o.rd, by: this._isMe(o) ? g.player : null }); }
        sfx.whoosh();
        if (this._isMe(o)) { g.discovery.award('dizzy'); this.fun.moves.trick('SPIN CYCLE', Math.round(M.w * 12)); }
        continue;
      }
      if (!o.rd) continue;   // props ride on friction
      const blend = Math.min(1, 10 * dt);
      for (const k of Object.keys(o.rd.parts)) {
        const b = o.rd.parts[k].body, v = b.linvel();
        const pull = -Math.max(0, rr - 1.8) * 1.5;   // hang on: a gentle pull toward the pole until it's time to fly
        b.setLinvel({ x: v.x + (tx + (rx / rr) * pull - v.x) * blend, y: v.y, z: v.z + (tz + (rz / rr) * pull - v.z) * blend }, true);
      }
    }
  }

  /** Render frame: spin the merry-go-round's mesh with its body. */
  update() {
    const M = this.mgr;
    if (!M) return;
    const q = M.body.rotation();
    M.mesh.quaternion.set(q.x, q.y, q.z, q.w);
  }
}
