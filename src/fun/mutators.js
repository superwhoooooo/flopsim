// Mutators: rule-benders you can switch on and off any time from the journal (J > Mutators).
//   Low Gravity - everything falls at a third of normal speed (jumps go way higher)
//   Slow-Mo World - the whole town runs at half speed, all the time
//   Bouncy Town - the ground, walls and loose props bounce things off them
//   Turbo - you run twice as fast
//   Glass Jaw - townspeople go down from the slightest bump
// Mutators are local to your game: in multiplayer the host's town rules (gravity, bounce) apply to what the host simulates.
import { GRAVITY, G } from '../physics.js';
import { sfx } from '../audio.js';

export const MUTATORS = {
  lowgrav: { name: 'Low Gravity', icon: '🌙', blurb: 'Everything falls slowly. Jumps go sky high.' },
  slowworld: { name: 'Slow-Mo World', icon: '🐌', blurb: 'The whole town runs at half speed, all the time.' },
  bouncy: { name: 'Bouncy Town', icon: '🏀', blurb: 'The ground, walls and props are made of rubber.' },
  turbo: { name: 'Turbo', icon: '⚡', blurb: 'You run twice as fast.' },
  glassjaw: { name: 'Glass Jaw', icon: '🥚', blurb: 'Townspeople fall over at the slightest bump.' },
};
export const MUTATOR_IDS = Object.keys(MUTATORS);

const LOW_GRAVITY = 0.33;     // fraction of normal gravity
const SLOW_WORLD = 0.5;       // time scale
const BOUNCE = 0.85;          // restitution given to the world and props
const TURBO = 2;              // run speed multiplier
const GLASS_STUN = 4;         // stun multiplier for hits on townspeople
const GLASS_KNOCK = 1.5;      // knockback multiplier for hits on townspeople
const BOUNCY_RESCAN = 2;      // s between looks for new colliders (spawned props, debris) to make bouncy

export class Mutators {
  constructor(game, fun) {
    this.game = game;
    this.fun = fun;
    this.on = new Set();
    this.restitution = new Map();   // collider handle -> original restitution (while Bouncy Town is on)
    this.rescan = 0;
    this.badge = document.createElement('div');
    this.badge.id = 'mutatorBadge';
    document.body.appendChild(this.badge);
  }

  has(id) { return this.on.has(id); }
  get timeScale() { return this.has('slowworld') ? SLOW_WORLD : 1; }
  get speedMul() { return this.has('turbo') ? TURBO : 1; }
  get stunMul() { return this.has('glassjaw') ? GLASS_STUN : 1; }
  get knockMul() { return this.has('glassjaw') ? GLASS_KNOCK : 1; }

  toggle(id, announce = true) {
    if (!MUTATORS[id]) return;
    if (this.on.has(id)) this.on.delete(id); else this.on.add(id);
    this.apply();
    if (announce) {
      const m = MUTATORS[id], now = this.on.has(id);
      this.game.hud.toast(`${m.icon} ${m.name} ${now ? 'ON' : 'off'}`, now ? 'unlock' : '');
      if (now) sfx.unlock(); else sfx.pop();
    }
    this.fun.changed();
  }

  apply() {
    const w = this.game.physics.world;
    w.gravity = { x: 0, y: GRAVITY * (this.has('lowgrav') ? LOW_GRAVITY : 1), z: 0 };
    if (this.has('bouncy')) this._bounceAll(); else this._unbounceAll();
    this.badge.textContent = [...this.on].map((id) => MUTATORS[id].icon).join(' ');
    this.badge.title = [...this.on].map((id) => MUTATORS[id].name).join(', ');
    this.badge.classList.toggle('on', this.on.size > 0);
  }

  /** Ground, walls and props bounce (limbs are left alone so standing up still works). */
  _bounceAll() {
    this.game.physics.world.forEachCollider((c) => {
      if (this.restitution.has(c.handle)) return;
      const member = c.collisionGroups() >>> 16;
      if (!(member & (G.WORLD | G.PROP))) return;
      this.restitution.set(c.handle, c.restitution());
      c.setRestitution(BOUNCE);
    });
  }

  _unbounceAll() {
    if (!this.restitution.size) return;
    const w = this.game.physics.world;
    for (const [h, r] of this.restitution) { const c = w.getCollider(h); if (c) c.setRestitution(r); }
    this.restitution.clear();
  }

  step(dt) {
    if (!this.has('bouncy')) return;
    this.rescan -= dt;
    if (this.rescan <= 0) { this.rescan = BOUNCY_RESCAN; this._bounceAll(); }
  }

  render(el) {
    el.innerHTML = `<p class="jr-help">Bend the rules. Switch any mix on or off whenever you like. ${this.on.size}/${MUTATOR_IDS.length} on.</p>`
      + `<div class="jr-gears">${MUTATOR_IDS.map((id) => {
        const m = MUTATORS[id], on = this.on.has(id);
        return `<div class="jr-gear own ${on ? 'on' : ''}" data-mut="${id}"><span class="gi">${m.icon}</span><b>${m.name}</b><small>${m.blurb}</small><em>${on ? 'ON (click to switch off)' : 'Click to switch on'}</em></div>`;
      }).join('')}</div>`;
    el.querySelectorAll('[data-mut]').forEach((d) => d.addEventListener('click', () => { this.toggle(d.dataset.mut); this.render(el); }));
  }

  serialize() { return [...this.on]; }
  load(d) {
    this.on = new Set(Array.isArray(d) ? d.filter((id) => MUTATORS[id]) : []);
    this.apply();
  }
}
