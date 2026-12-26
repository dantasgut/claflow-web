// As cenas das partículas (spec 047 do motor): as partículas de efeito (a fonte com atributos e evolução, os cartões
// transparentes, os rastros, a malha por partícula), a fumaça e o fogo (o gás em grade), as brasas que iluminam, as
// moléculas (o líquido, a água, a cadeia com ligações) e os orbitais do hidrogênio (as partículas que amostram a
// densidade, a mistura de dois estados e o mesmo campo como névoa). Cada cena monta tudo pela API de autoria do motor,
// como os smokes dele (`particleEffects`, `smoke`, `embers`, `molecules`, `orbitals`).
import {
    BoxGeometry,
    DensitySurface,
    EmitFunction,
    ElectricLongRange,
    FogVolume,
    GasVolume,
    GlobalIllumination,
    GravityField,
    HydrogenOrbital,
    MaterialFunction,
    NodeGraph,
    nodes,
    OrbitalMix,
    PairBody,
    PairDomain,
    PairInteraction,
    ParticleDeposit,
    ParticleMeshMaterial,
    ParticleSource,
    ParticleSystem,
    ParticleTrailMaterial,
    ParticleTransparentMaterial,
    PointSpriteMaterial,
    Species,
    SphereEmitterShape,
    StandardMaterial,
    Thermostat,
    Transform,
    UpdateFunction,
    type Application,
    type DensityFieldFunction,
} from 'clayflow/web';
import type { Shot } from './catalog';
import { W, H } from './size';
import { buildGiScene, type GiScene } from './support/giScenes';
import { orbit, stageCamera, stageFloor, stageSun, type Vec3 } from './support/stage';

// ── Partículas de efeito ────────────────────────────────────────────────────────────────────────────────────────

/** O chafariz: nasce num cone para cima, com a cor sorteada entre o amarelo e o vermelho. */
const EMIT_FOUNTAIN = `
fn emit_fn(i: u32, time: f32, seed: u32, data: EmitFnParams) -> EmittedParticle {
    var p: EmittedParticle;
    let turn = 6.2831853 * emit_rand(i, seed, 0u);
    let spread = 0.3 * sqrt(emit_rand(i, seed, 1u));
    p.position = vec3f(0.0, 0.15, 0.0);
    p.velocity = vec3f(spread * cos(turn), 1.0, spread * sin(turn)) * (8.0 + 2.0 * emit_rand(i, seed, 2u));
    p.life = 4.0;
    p.color = vec4f(1.0, 0.25 + 0.7 * emit_rand(i, seed, 3u), 0.1, 1.0);
    emitted_attributes.size = 0.05;
    return p;
}`;

/** A partícula encolhe com a idade e escurece no fim da vida. */
const UPDATE_FADE = `
fn particle_update_fn(p: ParticleView, data: UpdateFnParams) -> ParticleChange {
    var c = particle_keep(p);
    let left = 1.0 - p.age / p.duration;
    c.attributes.size = 0.015 + 0.04 * left;
    c.attributes.color = vec4f(p.attributes.color.rgb * (0.985 + 0.015 * left), 1.0);
    return c;
}`;

/** As baforadas: nascem num disco no chão e sobem devagar, abrindo. */
const EMIT_PUFFS = `
fn emit_fn(i: u32, time: f32, seed: u32, data: EmitFnParams) -> EmittedParticle {
    var p: EmittedParticle;
    let turn = 6.2831853 * emit_rand(i, seed, 0u);
    let reach = 0.5 * sqrt(emit_rand(i, seed, 1u));
    p.position = vec3f(reach * cos(turn), 0.1, reach * sin(turn));
    p.velocity = vec3f(0.25 * cos(turn), 0.7 + 0.5 * emit_rand(i, seed, 2u), 0.25 * sin(turn));
    p.life = 5.0;
    p.color = vec4f(0.9, 0.9, 0.95, 0.35);
    emitted_attributes.size = 0.15;
    emitted_attributes.rotation = turn;
    return p;
}`;

/** A baforada cresce, gira e some com a idade. */
const UPDATE_PUFFS = `
fn particle_update_fn(p: ParticleView, data: UpdateFnParams) -> ParticleChange {
    var c = particle_keep(p);
    let t = p.age / p.duration;
    c.attributes.size = 0.15 + 0.6 * t;
    c.attributes.rotation = p.attributes.rotation + 0.01;
    c.attributes.color = vec4f(0.9, 0.9, 0.95, 0.35 * (1.0 - t));
    c.velocity = p.velocity * 0.995;
    return c;
}`;

/** As faíscas: saem de um ponto em todas as direções, rápidas. */
const EMIT_SPARKS = `
fn emit_fn(i: u32, time: f32, seed: u32, data: EmitFnParams) -> EmittedParticle {
    var p: EmittedParticle;
    let direction = sample_sphere(vec2f(emit_rand(i, seed, 0u), emit_rand(i, seed, 1u)));
    p.position = vec3f(0.0, 1.2, 0.0);
    p.velocity = direction * (2.5 + 2.5 * emit_rand(i, seed, 2u)) + vec3f(0.0, 2.0, 0.0);
    p.life = 2.5;
    p.color = vec4f(1.0, 0.6, 0.2, 1.0);
    return p;
}`;

/** Os cubinhos: caem de uma faixa no alto, com a cor sorteada. */
const EMIT_CUBES = `
fn emit_fn(i: u32, time: f32, seed: u32, data: EmitFnParams) -> EmittedParticle {
    var p: EmittedParticle;
    p.position = vec3f(-1.5 + 3.0 * emit_rand(i, seed, 0u), 3.0, -0.6 + 1.2 * emit_rand(i, seed, 1u));
    p.velocity = vec3f(0.6 * (emit_rand(i, seed, 2u) - 0.5), 0.0, 0.0);
    p.life = 8.0;
    p.color = vec4f(emit_rand(i, seed, 3u), 0.4 + 0.6 * emit_rand(i, seed, 4u), 1.0 - emit_rand(i, seed, 3u), 1.0);
    return p;
}`;

// ── Fumaça e fogo ───────────────────────────────────────────────────────────────────────────────────────────────

/** As fontes da fumaça: partículas paradas numa bola perto do chão, à temperatura `data.kelvin`. */
const EMIT_HEARTH = `
fn emit_fn(i: u32, time: f32, seed: u32, data: EmitFnParams) -> EmittedParticle {
    var p: EmittedParticle;
    let direction = sample_sphere(vec2f(emit_rand(i, seed, 0u), emit_rand(i, seed, 1u)));
    let radius = 0.12 * pow(emit_rand(i, seed, 2u), 1.0 / 3.0);
    p.position = direction * radius + vec3f(0.0, 0.35, 0.0);
    p.velocity = vec3f(0.0);
    p.life = 1000.0;
    p.color = vec4f(1.0);
    emitted_attributes.temperature = data.kelvin;
    return p;
}`;

/** A coluna de gás numa caixa de 2 × 3 × 2 m sobre o piso: a névoa, o gás e as partículas que o alimentam. */
function plume(
    app: Application,
    options: {
        readonly kelvin: number;
        readonly extinction: number;
        readonly incandescence: number;
        readonly buoyancy?: number;
        readonly cooling: number;
    },
): void {
    const COUNT = 512;
    const fog = new FogVolume({
        shape: { box: [2, 3, 2] },
        center: [0, 1.5, 0],
        density: { grid: { size: [33, 49, 33], full: true } },
        extinction: options.extinction,
        albedo: [0.9, 0.9, 0.9],
        incandescence: options.incandescence,
    });
    app.world.insert(fog);
    const gas = new GasVolume({
        volume: fog,
        voxel: 2 / 32,
        occupancy: 1,
        cooling: options.cooling,
        ...(options.buoyancy === undefined ? {} : { buoyancy: options.buoyancy }),
    });
    app.world.insert(gas);
    const system = new ParticleSystem({
        capacity: COUNT,
        whenFull: 'wait',
        collision: false,
        attributes: ['temperature'],
    });
    // O material só põe o sistema na cena desenhável; quem aparece é a névoa.
    app.world.insert(system.add(new PointSpriteMaterial({ radius: 0.0005 })).add(new Transform()));
    app.world.insert(
        new ParticleSource({ target: system, rate: COUNT * 8, lifetime: 1000 })
            .add(new Transform())
            .add(
                new EmitFunction({
                    code: EMIT_HEARTH,
                    params: { kelvin: 'f32' },
                    values: { kelvin: options.kelvin },
                }),
            ),
    );
    app.world.insert(
        new ParticleDeposit({
            from: system,
            to: gas,
            fields: ['density', 'temperature'],
            amount: 0.02 / COUNT,
        }),
    );
}

// ── Brasas ──────────────────────────────────────────────────────────────────────────────────────────────────────

const T = 0.15;

/** Um quarto de 2 m aberto na frente: o chão e as paredes claros, sem luz nenhuma. */
function darkRoom(): GiScene {
    const wall: Vec3 = [0.7, 0.7, 0.7];
    return {
        slabs: [
            { id: 1, min: [-1, -T, -1], max: [1, 0, 1], color: wall },
            { id: 2, min: [-1, -T, -1 - T], max: [1, 2 + T, -1], color: wall },
            { id: 3, min: [-1 - T, -T, -1 - T], max: [-1, 2 + T, 1], color: [0.63, 0.065, 0.05] },
            { id: 4, min: [1, -T, -1 - T], max: [1 + T, 2 + T, 1], color: [0.14, 0.45, 0.091] },
            { id: 5, min: [-1, 2, -1], max: [1, 2 + T, 1], color: wall },
        ],
        camera: { position: [0, 1.2, 4.2], target: [0, 0.9, 0], fovY: (40 * Math.PI) / 180 },
        probeCenter: [0, 1, 0],
        regions: new Map(),
    };
}

/** As brasas: sobem devagar de um canto do chão, girando em volta do centro, à temperatura `data.kelvin`. */
const EMIT_EMBERS = `
fn emit_fn(i: u32, time: f32, seed: u32, data: EmitFnParams) -> EmittedParticle {
    var p: EmittedParticle;
    let turn = 6.2831853 * emit_rand(i, seed, 0u);
    let reach = 0.25 * sqrt(emit_rand(i, seed, 1u));
    p.position = vec3f(reach * cos(turn), 0.1, reach * sin(turn));
    p.velocity = vec3f(0.25 * cos(turn + 1.6), 0.25 + 0.3 * emit_rand(i, seed, 2u), 0.25 * sin(turn + 1.6));
    p.life = 6.0;
    p.color = vec4f(1.0);
    emitted_attributes.temperature = data.kelvin;
    return p;
}`;

/** A brasa esfria com a idade: de `data.kelvin` até 1500 K (ainda acesa). */
const UPDATE_COOL = `
fn particle_update_fn(p: ParticleView, data: UpdateFnParams) -> ParticleChange {
    var c = particle_keep(p);
    c.attributes.temperature = 1500.0 + (data.kelvin - 1500.0) * exp(-p.age / 3.0);
    return c;
}`;

// ── Moléculas ───────────────────────────────────────────────────────────────────────────────────────────────────

/** Um sorteio com semente (mulberry32) e a gaussiana por cima dele. */
function gaussianOf(seed: number): () => number {
    let state = seed >>> 0;
    const uniform = (): number => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    return () => Math.sqrt(-2 * Math.log(1 - uniform())) * Math.cos(2 * Math.PI * uniform());
}

/** A caixa de arame de um domínio (12 barras finas), para se ver onde as partículas dão a volta. */
function wireBox(app: Application, center: Vec3, side: number): void {
    const half = side / 2;
    const thin = side / 300;
    for (let axis = 0; axis < 3; axis++)
        for (const a of [-half, half])
            for (const b of [-half, half]) {
                const size = [thin, thin, thin];
                size[axis] = side;
                const offset = [0, 0, 0];
                offset[(axis + 1) % 3] = a;
                offset[(axis + 2) % 3] = b;
                app.world.insert(
                    new BoxGeometry({ size })
                        .add(new StandardMaterial({ albedo: [0.9, 0.9, 0.9, 1], roughness: 0.8 }))
                        .add(
                            new Transform({
                                position: [
                                    center[0] + offset[0]!,
                                    center[1] + offset[1]!,
                                    center[2] + offset[2]!,
                                    1,
                                ],
                            }),
                        ),
                );
            }
}

/** A água flexível SPC/Fw (Wu, Tepper e Voth 2006), em Å, u e kcal/mol (a unidade de tempo: 48,888 fs). */
const WATER = {
    bond: 1.012,
    bondStiffness: 1059.162,
    angle: (113.24 * Math.PI) / 180,
    angleStiffness: 75.9,
    epsilon: 0.1554253,
    sigma: 3.165492,
    coulomb: 332.0637,
    boltzmann: 0.0019872041,
    femtosecond: 1 / 48.888,
} as const;

// ── Orbitais ────────────────────────────────────────────────────────────────────────────────────────────────────

/** Um sistema de `count` partículas que amostra `field`, cheio numa rajada sobre uma esfera de raio `radius`. */
function sampler(
    app: Application,
    field: DensityFieldFunction,
    count: number,
    radius: number,
    steps: number,
    dot: number,
): void {
    app.world.insert(new GravityField({ acceleration: [0, 0, 0, 0] }));
    stageSun(app, [-0.3, -1, -0.6], 3);
    const system = new ParticleSystem({
        capacity: count,
        collision: false,
        sample: { stepSize: 0.5 * radius, steps },
    });
    app.world.insert(
        system.add(field).add(new PointSpriteMaterial({ radius: dot })).add(new Transform()),
    );
    app.world.insert(
        new ParticleSource({
            target: system,
            rate: 0,
            lifetime: 1e6,
            burst: { count, at: 0.1 },
            shape: new SphereEmitterShape(radius, [0, 0, 0], 0),
        }).add(new Transform()),
    );
}

/** Um orbital do hidrogênio amostrado por partículas, com a câmera dando a volta. */
function orbitalShot(n: number, l: number, m: number, real: boolean): Shot {
    return {
        frames: 600,
        build(app) {
            const orbital = new HydrogenOrbital({ n, l, m, real });
            const radius = orbital.meanRadius;
            sampler(app, orbital, 400_000, radius, 2, radius / 250);
            const move = stageCamera(app, 0.7, [0, radius, 9 * radius], [0, 0, 0], 60 * radius);
            return orbit(move, [0, 0, 0], 9 * radius, 2 * radius, 600);
        },
    };
}

export const PARTICLE_SHOTS: Record<string, Shot> = {
    // A fonte com atributos e evolução (047, fases A e B): um chafariz de partículas que quicam no chão, com a cor
    // sorteada no nascimento e o tamanho caindo com a idade.
    'particulas-chafariz': {
        frames: 600,
        build(app) {
            stageSun(app);
            stageFloor(app, 12);
            const system = new ParticleSystem({ capacity: 16384, attributes: ['color', 'size'] });
            const dots = new PointSpriteMaterial({ radius: 0.04 });
            dots.castsShadow = true;
            app.world.insert(
                system
                    .add(dots)
                    .add(new Transform())
                    .add(new UpdateFunction({ code: UPDATE_FADE })),
            );
            app.world.insert(
                new ParticleSource({ target: system, rate: 3000, lifetime: 4 })
                    .add(new Transform())
                    .add(new EmitFunction({ code: EMIT_FOUNTAIN })),
            );
            const move = stageCamera(app, 0.8, [0, 3, 11], [0, 2.2, 0]);
            return orbit(move, [0, 2.2, 0], 11, 1, 900);
        },
    },
    // Os cartões transparentes (047, fase C): baforadas que sobem, crescem, giram e somem, misturadas de trás para a
    // frente.
    'particulas-baforadas': {
        frames: 600,
        build(app) {
            stageSun(app);
            stageFloor(app, 12);
            app.world.insert(new GravityField({ acceleration: [0, 0, 0, 0] }));
            const system = new ParticleSystem({
                capacity: 4096,
                collision: false,
                attributes: ['color', 'size', 'rotation'],
            });
            app.world.insert(
                system
                    .add(new ParticleTransparentMaterial({ color: [1, 1, 1, 0.35], radius: 0.15 }))
                    .add(new Transform())
                    .add(new UpdateFunction({ code: UPDATE_PUFFS })),
            );
            app.world.insert(
                new ParticleSource({ target: system, rate: 120, lifetime: 5 })
                    .add(new Transform())
                    .add(new EmitFunction({ code: EMIT_PUFFS })),
            );
            const move = stageCamera(app, 0.8, [0, 2, 8], [0, 2, 0]);
            return orbit(move, [0, 2, 0], 8, 0.5, 1200);
        },
    },
    // Os rastros (047, fase C): faíscas que saem de um ponto, caem e quicam, cada uma com a fita do caminho dela.
    'particulas-rastros': {
        frames: 600,
        build(app) {
            stageSun(app, [-0.4, -1, -0.3], 1);
            stageFloor(app, 12);
            const system = new ParticleSystem({ capacity: 2048 });
            app.world.insert(
                system
                    .add(
                        new ParticleTrailMaterial({
                            color: [1, 0.45, 0.1, 1],
                            radius: 0.015,
                            duration: 0.35,
                            emission: 4,
                        }),
                    )
                    .add(new Transform()),
            );
            app.world.insert(
                new ParticleSource({ target: system, rate: 300, lifetime: 2.5 })
                    .add(new Transform())
                    .add(new EmitFunction({ code: EMIT_SPARKS })),
            );
            const move = stageCamera(app, 0.8, [0, 2, 7], [0, 1.2, 0]);
            return orbit(move, [0, 1.2, 0], 7, 0.8, 900);
        },
    },
    // A malha por partícula (047, fase C): cubinhos coloridos que caem e quicam no chão.
    'particulas-cubinhos': {
        frames: 600,
        build(app) {
            stageSun(app);
            stageFloor(app, 12);
            // A malha empresta os vértices: entra na cena sozinha, sem material nem transformação.
            const cube = new BoxGeometry({ size: [1, 1, 1] });
            app.world.insert(cube);
            const system = new ParticleSystem({ capacity: 4096, attributes: ['color'] });
            app.world.insert(
                system
                    .add(
                        new ParticleMeshMaterial({
                            geometry: cube,
                            color: [1, 1, 1, 1],
                            radius: 0.12,
                        }),
                    )
                    .add(new Transform()),
            );
            app.world.insert(
                new ParticleSource({ target: system, rate: 400, lifetime: 8 })
                    .add(new Transform())
                    .add(new EmitFunction({ code: EMIT_CUBES })),
            );
            const move = stageCamera(app, 0.8, [0, 2, 6], [0, 1, 0]);
            return orbit(move, [0, 1, 0], 6, 1, 1200);
        },
    },
    // A fumaça (047, fase E): a coluna de gás morno sobe da fonte, recebe a luz do sol e faz sombra no chão.
    fumaca: {
        frames: 900,
        build(app) {
            stageSun(app, [-0.5, -1, -0.2], 3);
            stageFloor(app, 12);
            app.world.insert(new GravityField({ acceleration: [0, 0, 0, 0] }));
            plume(app, { kelvin: 450, extinction: 20, incandescence: 0, cooling: 0.3 });
            const move = stageCamera(app, 0.8, [0, 1.6, 6], [0, 1.4, 0]);
            return orbit(move, [0, 1.4, 0], 6, 0.2, 1800);
        },
    },
    // O fogo (047, fases D e E): o gás a 2200 K emite a luz do corpo negro e esfria subindo.
    fogo: {
        frames: 900,
        build(app) {
            stageSun(app, [-0.5, -1, -0.2], 0.2);
            stageFloor(app, 12);
            app.world.insert(new GravityField({ acceleration: [0, 0, 0, 0] }));
            plume(app, {
                kelvin: 2200,
                extinction: 6,
                incandescence: 20,
                buoyancy: 0.002,
                cooling: 2,
            });
            const move = stageCamera(app, 0.8, [0, 1.4, 5], [0, 1.2, 0]);
            return orbit(move, [0, 1.2, 0], 5, 0.2, 1800);
        },
    },
    // As brasas que iluminam (047, fase F): um quarto sem luz; só as brasas o iluminam, pela temperatura delas, e
    // esfriam subindo.
    brasas: {
        frames: 900,
        build(app) {
            const scene = darkRoom();
            buildGiScene(app, scene, W / H);
            app.world.remove(app.defaults.ambient);
            app.world.insert(new GravityField({ acceleration: [0, 0, 0, 0] }));
            const system = new ParticleSystem({
                capacity: 2048,
                collision: false,
                attributes: ['temperature'],
            });
            app.world.insert(
                system
                    .add(
                        new PointSpriteMaterial({
                            radius: 0.012,
                            color: [1, 1, 1, 1],
                            emission: 0.6,
                            emissionFrom: 1,
                        }),
                    )
                    .add(new Transform())
                    .add(
                        new UpdateFunction({
                            code: UPDATE_COOL,
                            params: { kelvin: 'f32' },
                            values: { kelvin: 1900 },
                        }),
                    ),
            );
            app.world.insert(
                new ParticleSource({ target: system, rate: 250, lifetime: 6 })
                    .add(new Transform())
                    .add(
                        new EmitFunction({
                            code: EMIT_EMBERS,
                            params: { kelvin: 'f32' },
                            values: { kelvin: 1900 },
                        }),
                    ),
            );
            app.world.insert(
                new GlobalIllumination({
                    quality: 'high',
                    bounces: 3,
                    probeSpacing: 0.3,
                    cascades: 1,
                    center: scene.probeCenter,
                }),
            );
            return () => undefined;
        },
    },
    // O líquido de Lennard-Jones (047, fase G): mil átomos numa caixa periódica, que partem de uma rede e derretem
    // com o termostato na temperatura do líquido.
    'moleculas-liquido': {
        frames: 900,
        build(app) {
            const PER_SIDE = 10;
            const side = Math.cbrt(PER_SIDE ** 3 / 0.776);
            const gaussian = gaussianOf(7);
            const positions: number[] = [];
            const velocities: number[] = [];
            for (let i = 0; i < PER_SIDE ** 3; i++) {
                const cell = [i % PER_SIDE, Math.floor(i / PER_SIDE) % PER_SIDE, Math.floor(i / PER_SIDE ** 2)];
                for (let k = 0; k < 3; k++) {
                    positions.push(((cell[k]! + 0.5) * side) / PER_SIDE);
                    velocities.push(Math.sqrt(0.85) * gaussian());
                }
            }
            const center: Vec3 = [side / 2, side / 2, side / 2];
            stageSun(app, [-0.4, -1, -0.5], 3);
            const argon = new Species({ mass: 1 });
            const domain = new PairDomain({
                species: [argon],
                size: [side, side, side],
                center,
                periodic: true,
                timeStep: 0.005,
                stepsPerFrame: 4,
                skin: 0.6,
            });
            app.world.insert(domain);
            app.world.insert(
                new PairInteraction({
                    a: argon,
                    b: argon,
                    kind: 'lennardJones',
                    epsilon: 1,
                    sigma: 1,
                    cutoff: 3,
                }),
            );
            const atoms = new PointSpriteMaterial({ color: [0.35, 0.6, 1, 1], radius: 0.45 });
            atoms.castsShadow = true;
            app.world.insert(
                new PairBody({ domain, species: argon, positions, velocities }).add(atoms),
            );
            app.world.insert(new Thermostat({ temperature: 0.85, friction: 2, boltzmann: 1 }));
            wireBox(app, center, side);
            const move = stageCamera(app, 0.8, [center[0], center[1] + 4, center[2] + 24], center);
            return orbit(move, center, 24, 4, 1200);
        },
    },
    // A água (047, fase H): 216 moléculas flexíveis (ligações e ângulos) numa caixa periódica, com a força elétrica de
    // longo alcance somada por árvore, a 298 K. Os três átomos de cada molécula têm a mesma cor (o desenho ainda não
    // distingue as espécies).
    'moleculas-agua': {
        frames: 900,
        build(app) {
            const PER_SIDE = 6;
            const n = PER_SIDE ** 3;
            const side = Math.cbrt(n / 0.0334);
            const gaussian = gaussianOf(9);
            const positions: number[] = [];
            const pairs: number[] = [];
            const triples: number[] = [];
            const half = WATER.angle / 2;
            const wrap = (x: number): number => x - side * Math.floor(x / side);
            for (let m = 0; m < n; m++) {
                const cell = [m % PER_SIDE, Math.floor(m / PER_SIDE) % PER_SIDE, Math.floor(m / PER_SIDE ** 2)];
                // Cada molécula virada ao acaso.
                const u = [gaussian(), gaussian(), gaussian()];
                const lu = Math.hypot(...u);
                const v = [gaussian(), gaussian(), gaussian()];
                const uv = (u[0]! * v[0]! + u[1]! * v[1]! + u[2]! * v[2]!) / (lu * lu);
                const w = v.map((x, k) => x - uv * u[k]!);
                const lw = Math.hypot(...w);
                const atoms: number[][] = [[], [], []];
                for (let k = 0; k < 3; k++) {
                    const o = ((cell[k]! + 0.5) * side) / PER_SIDE;
                    const along = (Math.cos(half) * WATER.bond * u[k]!) / lu;
                    const across = (Math.sin(half) * WATER.bond * w[k]!) / lw;
                    atoms[0]!.push(wrap(o));
                    atoms[1]!.push(wrap(o + along + across));
                    atoms[2]!.push(wrap(o + along - across));
                }
                positions.push(...atoms[0]!, ...atoms[1]!, ...atoms[2]!);
                pairs.push(3 * m, 3 * m + 1, 3 * m, 3 * m + 2);
                triples.push(3 * m + 1, 3 * m, 3 * m + 2);
            }
            const center: Vec3 = [side / 2, side / 2, side / 2];
            stageSun(app, [-0.4, -1, -0.5], 3);
            // A cor de cada espécie no desenho: o oxigênio vermelho, o hidrogênio branco.
            const oxygen = new Species({
                mass: 15.9994,
                charge: -0.82,
                radius: 1.5,
                color: [0.9, 0.12, 0.08],
            });
            const hydrogen = new Species({
                mass: 1.008,
                charge: 0.41,
                radius: 1.5,
                color: [0.95, 0.95, 0.95],
            });
            const domain = new PairDomain({
                species: [oxygen, hydrogen],
                size: [side, side, side],
                center,
                periodic: true,
                timeStep: 0.5 * WATER.femtosecond,
                stepsPerFrame: 8,
                skin: 2,
            });
            app.world.insert(domain);
            app.world.insert(
                new PairInteraction({
                    a: oxygen,
                    b: oxygen,
                    kind: 'lennardJones',
                    epsilon: WATER.epsilon,
                    sigma: WATER.sigma,
                    cutoff: 9,
                }),
            );
            app.world.insert(new ElectricLongRange({ constant: WATER.coulomb, openingAngle: 0.3 }));
            const atoms = new PointSpriteMaterial({ color: [1, 1, 1, 1], radius: 0.55 });
            atoms.castsShadow = true;
            app.world.insert(
                new PairBody({
                    domain,
                    species: Array.from({ length: 3 * n }, (_, i) => (i % 3 === 0 ? oxygen : hydrogen)),
                    positions,
                    bonds: { pairs, restLength: WATER.bond, stiffness: WATER.bondStiffness },
                    angles: { triples, restAngle: WATER.angle, stiffness: WATER.angleStiffness },
                    exclusionReach: 2,
                }).add(atoms),
            );
            app.world.insert(
                new Thermostat({
                    temperature: 298,
                    friction: 10 / (1000 * WATER.femtosecond),
                    boltzmann: WATER.boltzmann,
                }),
            );
            wireBox(app, center, side);
            const move = stageCamera(app, 0.8, [center[0], center[1] + 6, center[2] + 40], center);
            return orbit(move, center, 40, 6, 1200);
        },
    },
    // A cadeia (047, fase H): mil unidades ligadas em hélice — ligações, ângulos e torções — que se dobra sobre si
    // mesma pela atração entre as unidades distantes na cadeia.
    'moleculas-cadeia': {
        frames: 900,
        build(app) {
            const N = 1000;
            const radius = 1.2;
            const turn = Math.PI / 4;
            const chord = 2 * radius * Math.sin(turn / 2);
            const rise = Math.sqrt(1 - chord * chord);
            const length = N * rise;
            const positions: number[] = [];
            const velocities: number[] = [];
            const gaussian = gaussianOf(21);
            for (let i = 0; i < N; i++) {
                positions.push((i + 0.5) * rise - length / 2, radius * Math.cos(i * turn), radius * Math.sin(i * turn));
                for (let k = 0; k < 3; k++) velocities.push(Math.sqrt(0.3) * gaussian());
            }
            const at = (i: number): Vec3 => [positions[3 * i]!, positions[3 * i + 1]!, positions[3 * i + 2]!];
            const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
            const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
            const cross = (a: Vec3, b: Vec3): Vec3 => [
                a[1] * b[2] - a[2] * b[1],
                a[2] * b[0] - a[0] * b[2],
                a[0] * b[1] - a[1] * b[0],
            ];
            // O ângulo e a torção de repouso são os da própria hélice.
            const u = sub(at(0), at(1));
            const v = sub(at(2), at(1));
            const angle = Math.acos(dot(u, v) / Math.sqrt(dot(u, u) * dot(v, v)));
            const b1 = sub(at(1), at(0));
            const b2 = sub(at(2), at(1));
            const b3 = sub(at(3), at(2));
            const torsion = Math.atan2(
                Math.sqrt(dot(b2, b2)) * dot(b1, cross(b2, b3)),
                dot(cross(b1, b2), cross(b2, b3)),
            );
            const pairs: number[] = [];
            const triples: number[] = [];
            const quads: number[] = [];
            for (let i = 0; i + 1 < N; i++) pairs.push(i, i + 1);
            for (let i = 0; i + 2 < N; i++) triples.push(i, i + 1, i + 2);
            for (let i = 0; i + 3 < N; i++) quads.push(i, i + 1, i + 2, i + 3);
            stageSun(app, [-0.3, -1, -0.5], 3);
            const bead = new Species({ mass: 1 });
            const domain = new PairDomain({
                species: [bead],
                size: [length + 12, 24, 24],
                timeStep: 0.004,
                stepsPerFrame: 10,
                skin: 1,
            });
            app.world.insert(domain);
            app.world.insert(
                new PairInteraction({ a: bead, b: bead, kind: 'lennardJones', epsilon: 1, sigma: 1, cutoff: 3.5 }),
            );
            const beads = new PointSpriteMaterial({ color: [1, 0.75, 0.2, 1], radius: 0.5 });
            beads.castsShadow = true;
            app.world.insert(
                new PairBody({
                    domain,
                    species: bead,
                    positions,
                    velocities,
                    bonds: { pairs, restLength: 1, stiffness: 400 },
                    angles: { triples, restAngle: angle, stiffness: 40 },
                    torsions: { quads, phase: 3 * torsion - Math.PI, stiffness: 1, multiplicity: 3 },
                    exclusionReach: 3,
                }).add(beads),
            );
            // Um trecho da cadeia de perto, com a câmera andando ao longo dela.
            const move = stageCamera(app, 0.8, [-40, 6, 30], [-40, 0, 0], 600);
            return (i) => {
                const x = -40 + (80 * i) / 900;
                move([x, 6, 30], [x, 0, 0]);
            };
        },
    },
    // Os orbitais do hidrogênio (047, fase I): 400 mil partículas amostram |ψ|²; a cor é a fase de ψ.
    'orbital-1s': orbitalShot(1, 0, 0, true),
    // O 2p real: dois lobos de fases opostas (vermelho e ciano).
    'orbital-2p': orbitalShot(2, 1, 0, true),
    // O 3d com m = 1, complexo: a fase dá duas voltas de cor em torno do eixo.
    'orbital-3d': orbitalShot(3, 2, 1, false),
    // A mistura de 1s e 2p: a nuvem vai de um lado ao outro do núcleo, um ciclo a cada 4 s.
    'orbital-mistura': {
        frames: 900,
        build(app) {
            const mix = new OrbitalMix({
                a: { n: 1, l: 0, m: 0 },
                b: { n: 2, l: 1, m: 0 },
                rate: (2 * Math.PI) / (0.375 * 4),
            });
            sampler(app, mix, 400_000, 5, 8, 0.02);
            // De lado: o eixo z (o da oscilação) na horizontal.
            stageCamera(app, 0.7, [0, 48, 0.01], [0, 0, 0], 300);
            return () => undefined;
        },
    },
    // O mesmo campo como névoa (047, fase I): o orbital 2p como a densidade de um volume que emite luz.
    'orbital-nevoa': {
        frames: 600,
        build(app) {
            app.world.remove(app.defaults.ambient);
            const orbital = new HydrogenOrbital({ n: 2, l: 1, m: 0, real: true });
            app.world.insert(
                new FogVolume({
                    shape: { sphere: 16 },
                    center: [0, 0, 0],
                    density: orbital.fog(100),
                    extinction: 0.05,
                    albedo: [0, 0, 0],
                    emission: [0.4, 0.7, 1],
                }),
            );
            const move = stageCamera(app, 0.9, [0, 6, 36], [0, 0, 0], 200);
            return orbit(move, [0, 0, 0], 36, 6, 600);
        },
    },
    // O mesmo campo como superfície de nível (047, T104): o 3d (m = 0) de vidro azul sobre o chão — os dois lobos e o
    // anel —, a superfície onde a densidade vale 10 % do pico. O raio de Bohr mede 7 cm; o pico de |ψ|² fica no eixo, a
    // 6 raios do núcleo, e vale 4 · 6⁴ e⁻⁴ / (81² · 6π a³).
    'orbital-superficie': {
        frames: 600,
        build(app) {
            const BOHR = 0.07;
            const peak = (4 * 6 ** 4 * Math.exp(-4)) / (81 ** 2 * 6 * Math.PI * BOHR ** 3);
            stageSun(app);
            stageFloor(app, 12);
            app.world.insert(
                new HydrogenOrbital({ n: 3, l: 2, m: 0, bohr: BOHR, real: true })
                    .add(
                        new DensitySurface({
                            level: 0.1 * peak,
                            size: [2, 2, 2.4],
                            center: [0, 1.2, 0],
                        }),
                    )
                    .add(
                        new MaterialFunction({
                            graph: new NodeGraph({
                                nodes: {
                                    reflect: nodes.bsdf.dielectric.with({ ior: 1.45, roughness: 0.02 }),
                                    transmit: nodes.bsdf.transmission.with({
                                        ior: 1.45,
                                        color: [0.35, 0.6, 0.95],
                                        depth: 0.3,
                                    }),
                                    glass: nodes.closure.add,
                                    material_out: nodes.output.closure,
                                },
                                links: [
                                    ['reflect.value', 'glass.a'],
                                    ['transmit.value', 'glass.b'],
                                    ['glass.value', 'material_out.closure'],
                                ],
                                output: 'material_out.value',
                            }),
                        }),
                    ),
            );
            const move = stageCamera(app, 0.8, [0, 1.6, 3.4], [0, 1.1, 0], 100);
            return orbit(move, [0, 1.1, 0], 3.4, 1.6, 600);
        },
    },
};

