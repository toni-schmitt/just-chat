import { waterside } from './waterside.ts';
import { createWater } from './water.ts';
import { createShore } from './shore.ts';
import { createBoats } from './boats.ts';
import { createSky } from './sky.ts';
import { createWildlife } from './wildlife.ts';
import { type Art, type Painting } from './art.ts';
const { hypot, max } = Math;
export function waterfront(art: Art): Painting {
  const env = waterside(art);
  const { lake, horizon, state, wind } = env;
  const { blow, springStep, treesPass, move } = wind;
  const water = createWater(env);
  const shore = createShore(env, water);
  const boats = createBoats(env, water);
  const sky = createSky(env, water);
  const wildlife = createWildlife(env, water, shore, boats);
  function interact(x: number, y: number) {
    if (!lake && hypot(x - 1269, y - 467) < 120) {
      sky.signal();
      return;
    }
    const boat = boats.sailAt(x, y);
    if (boat) {
      boats.lightSail(boat);
      return;
    }
    if (shore.inReeds(x, y)) {
      blow(x, y, 1.08);
      return;
    }
    if (water.inWater(x, y)) {
      wildlife.jump(x, y);
      return;
    }
    if (
      y > horizon + 110 ||
      (x > 920 && y < 230 && lake) ||
      (lake && y > 344 && (x < 240 || x > 1290))
    ) {
      blow(x, max(y, 610), 1.08);
      return;
    }
    sky.fly(x, y);
  }

  wind.initTrees();
  function advance(seconds: number) {
    const count = Math.ceil(seconds * 60);
    for (let i = 0; i < count; i++) {
      const dt = seconds / count;
      state.time += dt;
      springStep(dt);
      shore.stepShore(dt);
    }
  }
  advance(1.4);
  return {
    move(p) {
      state.pointer = p;
      move(p && p.y > horizon ? p : null);
    },
    tap: interact,
    draw(seconds, light) {
      state.dusk = light;
      advance(seconds);
      treesPass();
      water.sea.draw();
      sky.skyPass();
      wildlife.drawRings();
      boats.boatsPass(seconds);
      wildlife.wildlifePass();
      shore.shorePass();
    },
  };
}
