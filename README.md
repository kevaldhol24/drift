# DRIFT

A three.js drift prototype: a dirt loop on a tropical island. No build step, just static files.

**Play:** https://kevaldhol24.github.io/drift/

## Controls
- Keyboard: `W`/`↑` gas, `S`/`↓` brake/reverse, `A`/`D` steer, `Space` handbrake, `R` reset, `C` camera, `M` mute, `F` fps
- Touch: drag on the left half to steer; GAS / BRAKE / DRIFT buttons on the right
- Gamepad: left stick steer, RT gas, LT brake, A/RB handbrake, Y reset

## Run locally
```sh
python3 -m http.server 8080   # then open http://localhost:8080 (add ?debug for car/wheel info)
```

## Code
- `src/car.js` physics: bicycle model with slip-angle tyres, weight transfer, power oversteer, plus drift assists (auto counter-steer, spin guard, drift boost). All tuning lives in `DEFAULT_TUNING`.
- `src/joltCar.js` **Jolt physics mode (beta)**, enabled with `?physics=jolt` or the link on the start menu. A 4-wheel [Jolt](https://github.com/jrouwe/JoltPhysics.js) `WheeledVehicleController` (suspension, engine and auto gearbox, rear limited-slip diff, anti-roll bars, tyre grip curves) driving on a mesh of the real terrain, with trees and rocks as static cylinders. The same drift assists sit on top (counter-steer, spin guard, drift boost) plus a friction circle on the rear tyres in the tyre-impulse callback. Tuning lives in `JOLT_TUNING`; per-car classic tuning is mapped onto it, and a car can override Jolt values with `tune.jolt`.
- `src/trackdata.js` track control points; `src/track.js` road, terrain, island.
- `src/scenery.js` instanced Synty props with wind sway and simple colliders.
- `src/fx.js` dust and skid marks, `src/audio.js` synthesized engine and gravel.

## Credits and licences
- Cars: [Polyfork](https://polyfork.dev) free low-poly models, mesh files CC BY 4.0, loaded from the Polyfork CDN.
- Environment: POLYGON Nature Biomes – Tropical Jungle by [Synty Studios](https://syntystore.com). `assets/synty/` holds a small optimized subset used by this game. It is a licensed asset and is **not** covered by any open licence; do not reuse it outside this game.
- [three.js](https://threejs.org) (MIT), vendored in `lib/`.
- [JoltPhysics.js](https://github.com/jrouwe/JoltPhysics.js) 1.1.2 (MIT), single-threaded wasm build vendored in `lib/jolt/`.
