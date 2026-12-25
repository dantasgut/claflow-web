// As cenas do terreno e das águas (spec 050 do motor): o mar por espectro até o horizonte, a costa — o relevo escavado
// pela água, com os rios e os lagos da rede, e o mar —, o rio de águas rasas num canal, caixas que boiam no mar e a
// pedra no lago (a água de partículas acionada pelo toque). O autor declara o vento, a
// chuva, o nível do mar e o relevo; nenhum código de sombreamento.
import {
    BoxGeometry,
    DirectionalLight,
    freshWater,
    freshWaters,
    graphArgument,
    GravityField,
    nodes,
    ocean,
    particleWater,
    RayScene,
    RigidBody,
    seaWater,
    shallowWater,
    shallowWaterSurface,
    Sky,
    SphereGeometry,
    StandardMaterial,
    terrain,
    terrainMaterial,
    terrainRelief,
    Transform,
    WaterBodies,
    waterNetwork,
    type Application,
    type ShallowWaterRules,
} from 'clayflow/web';
import type { Shot } from './catalog';
import { stageCamera, type Vec3 } from './support/stage';

/** O sol e o céu físico: o sol na direção `direction` (para onde a luz vai). */
function daylight(app: Application, direction: Vec3): void {
    const sun = new DirectionalLight({ direction: [...direction, 0], intensity: 3, castShadow: true });
    app.world.insert(sun);
    app.world.insert(new Sky({ sun }));
    app.world.insert(new RayScene());
}

/** O mar aberto: vento de 9 m/s com 150 km de pista. */
function openSea(app: Application, level = 0): void {
    app.world.insert(
        ocean({ wind: 9, fetch: 150_000, level, seed: 2 })
            .add(new StandardMaterial())
            .add(seaWater())
            .add(new Transform()),
    );
}

/** A costa: o relevo de 16 km com a rede de água (os vales, os rios, os lagos), a água doce e o mar no nível 0. */
function coast(app: Application): void {
    const options = { seed: 7 };
    const network = waterNetwork(terrainRelief(options), { seaLevel: 0, rain: 1.5 });
    app.world.insert(network);
    app.world.insert(
        terrain({ ...options, water: network })
            .add(new StandardMaterial())
            .add(terrainMaterial({ water: true }))
            .add(new Transform()),
    );
    app.world.insert(
        freshWaters(network).add(new StandardMaterial()).add(freshWater()).add(new Transform()),
    );
    openSea(app);
}

/** Um número fixo como nó. */
const value = (id: string, v: number): Record<string, unknown> => ({
    [id]: nodes.math.value.with({ value: v }),
});

/**
 * O canal do rio de águas rasas: 80 m com declive de 0,5 %, fundo de 4 m e margens a 45° de 1,5 m de altura; `t` prefixa os nós da regra.
 * Devolve os nós, as ligações e a porta do chão; `x` e `|z|` ficam em `<t>_xyz.x` e `<t>_abs.value`.
 */
/** O fundo do canal: inclinado, com as margens; com `drop`, cai essa altura de uma vez em x = 0 (a queda). */
function channel(
    t: string,
    drop = 0,
): { nodes: Record<string, unknown>; links: [string, string][] } {
    return {
        nodes: {
            [`${t}_at`]: graphArgument('position'),
            [`${t}_xyz`]: nodes.math.split3,
            [`${t}_abs`]: nodes.math.abs,
            ...value(`${t}_half`, 2),
            [`${t}_over`]: nodes.math.sub,
            ...value(`${t}_zero`, 0),
            [`${t}_bank`]: nodes.math.max,
            // As margens sobem 1,5 m e viram chão plano.
            ...value(`${t}_top`, 1.5),
            [`${t}_rise`]: nodes.math.min,
            ...value(`${t}_slope`, -0.005),
            [`${t}_fall`]: nodes.math.mul,
            [`${t}_slab`]: nodes.math.add,
            // A queda: −drop onde x > 0.
            ...value(`${t}_sharp`, 1e6),
            [`${t}_ramp`]: nodes.math.mul,
            [`${t}_step`]: nodes.math.clamp,
            ...value(`${t}_drop`, -drop),
            [`${t}_down`]: nodes.math.mul,
            [`${t}_bed`]: nodes.math.add,
        },
        links: [
            [`${t}_at.value`, `${t}_xyz.v`],
            [`${t}_xyz.z`, `${t}_abs.x`],
            [`${t}_abs.value`, `${t}_over.a`],
            [`${t}_half.value`, `${t}_over.b`],
            [`${t}_over.value`, `${t}_bank.a`],
            [`${t}_zero.value`, `${t}_bank.b`],
            [`${t}_xyz.x`, `${t}_fall.a`],
            [`${t}_slope.value`, `${t}_fall.b`],
            [`${t}_bank.value`, `${t}_rise.a`],
            [`${t}_top.value`, `${t}_rise.b`],
            [`${t}_fall.value`, `${t}_slab.a`],
            [`${t}_rise.value`, `${t}_slab.b`],
            [`${t}_xyz.x`, `${t}_ramp.a`],
            [`${t}_sharp.value`, `${t}_ramp.b`],
            [`${t}_ramp.value`, `${t}_step.x`],
            [`${t}_step.value`, `${t}_down.a`],
            [`${t}_drop.value`, `${t}_down.b`],
            [`${t}_slab.value`, `${t}_bed.a`],
            [`${t}_down.value`, `${t}_bed.b`],
        ],
    };
}

/** 1 de um lado de `edge` (`sign` 1: abaixo; −1: acima), 0 do outro. */
function side(
    t: string,
    port: string,
    edge: number,
    sign: number,
): { nodes: Record<string, unknown>; links: [string, string][]; out: string } {
    return {
        nodes: {
            ...value(`${t}_edge`, edge),
            [`${t}_d`]: nodes.math.sub,
            ...value(`${t}_k`, sign * 1e6),
            [`${t}_s`]: nodes.math.mul,
            [`${t}_c`]: nodes.math.clamp,
        },
        links: [
            [`${t}_edge.value`, `${t}_d.a`],
            [port, `${t}_d.b`],
            [`${t}_d.value`, `${t}_s.a`],
            [`${t}_k.value`, `${t}_s.b`],
            [`${t}_s.value`, `${t}_c.x`],
        ],
        out: `${t}_c.value`,
    };
}

/**
 * O rio: águas rasas num canal de 80 m, com uma fonte de 3 m³/s na cabeceira e o nível imposto na foz. A água desce o
 * canal seco, a frente avança, e o rio chega ao regime.
 */
function river(app: Application, drop = 0): void {
    const [NX, NZ, CELL] = [160, 32, 0.5];
    const head = -0.5 * (NX - 1) * CELL + 3.5 * CELL;
    const mouth = 0.5 * (NX - 1) * CELL - 2.5 * CELL;
    const bedRule = channel('bed', drop);
    const src = channel('src', drop);
    const up = side('src_up', 'src_xyz.x', head, 1);
    const within = side('src_in', 'src_abs.value', 2, 1);
    const lvl = channel('lvl', drop);
    const down = side('lvl_down', 'lvl_xyz.x', mouth, -1);
    // A água de começo: meio metro sobre o fundo do canal (o canal seco levaria um minuto para encher).
    const wet = channel('wet', drop);
    const rules = {
        bed: { nodes: bedRule.nodes, links: bedRule.links, output: 'bed_bed.value' },
        depth: {
            nodes: {
                ...wet.nodes,
                ...value('wet_full', 0.5),
                wet_left: nodes.math.sub,
                wet_out: nodes.math.max,
            },
            links: [
                ...wet.links,
                ['wet_full.value', 'wet_left.a'],
                ['wet_bank.value', 'wet_left.b'],
                ['wet_left.value', 'wet_out.a'],
                ['wet_zero.value', 'wet_out.b'],
            ],
            output: 'wet_out.value',
        },
        source: {
            nodes: {
                ...src.nodes,
                ...up.nodes,
                ...within.nodes,
                src_both: nodes.math.mul,
                // 3 m³/s sobre as 32 células da cabeceira (8 m²).
                ...value('src_rate', 3 / 8),
                src_out: nodes.math.mul,
            },
            links: [
                ...src.links,
                ...up.links,
                ...within.links,
                [up.out, 'src_both.a'],
                [within.out, 'src_both.b'],
                ['src_both.value', 'src_out.a'],
                ['src_rate.value', 'src_out.b'],
            ],
            output: 'src_out.value',
        },
        level: {
            nodes: {
                ...lvl.nodes,
                ...down.nodes,
                ...value('lvl_depth', 0.5 - drop),
                lvl_surface: nodes.math.add,
                ...value('lvl_none', -3e38),
                lvl_out: nodes.math.mix,
            },
            links: [
                ...lvl.links,
                ...down.links,
                ['lvl_fall.value', 'lvl_surface.a'],
                ['lvl_depth.value', 'lvl_surface.b'],
                ['lvl_none.value', 'lvl_out.a'],
                ['lvl_surface.value', 'lvl_out.b'],
                [down.out, 'lvl_out.t'],
            ],
            output: 'lvl_out.value',
        },
    } as unknown as ShallowWaterRules;
    const water = shallowWater({ resolution: [NX, NZ], cell: CELL, stepsPerFrame: 2 }, rules);
    app.world.insert(water);
    app.world.insert(
        shallowWaterSurface(water)
            .add(new StandardMaterial())
            .add(freshWater({ foam: true }))
            .add(new Transform({ position: [...water.center, 1] })),
    );
    // O leito: a mesma forma do chão das águas rasas, como relevo de um terreno pequeno.
    const ground = channel('ground', drop);
    app.world.insert(
        terrain({
            cells: 64,
            nearResolution: 0.25,
            extent: 400,
            collider: false,
            height: {
                nodes: ground.nodes as never,
                links: ground.links,
                output: 'ground_bed.value',
            },
        })
            .add(new StandardMaterial({ albedo: [0.42, 0.38, 0.3, 1], roughness: 0.9 }))
            .add(new Transform()),
    );
}

/** Caixas de densidades diferentes soltas sobre o mar: boiam mais fundo ou mais alto, e sobem e descem com as ondas. */
function floating(app: Application): void {
    app.world.insert(new GravityField({ acceleration: [0, -9.81, 0, 0] }));
    app.world.insert(new WaterBodies({ water: 'ocean', density: 1025 }));
    const crates: readonly (readonly [number, number, readonly [number, number, number]])[] = [
        [0.25, -3, [0.85, 0.62, 0.3]],
        [0.5, 0, [0.7, 0.3, 0.2]],
        [0.85, 3, [0.25, 0.4, 0.6]],
    ];
    for (const [ratio, x, color] of crates) {
        const half: [number, number, number] = [0.6, 0.4, 0.6];
        app.world.insert(
            new RigidBody({
                shape: 'box',
                halfExtents: half,
                mass: 1025 * ratio * 8 * half[0] * half[1] * half[2],
                position: [18 + x, 2.5, 10 + 0.6 * x],
            })
                .add(new BoxGeometry({ size: [2 * half[0], 2 * half[1], 2 * half[2]] }))
                .add(new StandardMaterial({ albedo: [...color, 1], roughness: 0.7 })),
        );
    }
}

/** O fundo de um lago com praia: plano até 8 m do centro, depois sobe 0,5 m por metro. `level` 0 dá o fundo; outro valor, a profundidade da água nesse nível. */
function pond(t: string, level: number): { nodes: Record<string, unknown>; links: [string, string][]; output: string } {
    return {
        nodes: {
            [`${t}_at`]: graphArgument('position'),
            [`${t}_xyz`]: nodes.math.split3,
            [`${t}_ax`]: nodes.math.abs,
            [`${t}_az`]: nodes.math.abs,
            [`${t}_far`]: nodes.math.max,
            ...value(`${t}_from`, 8),
            [`${t}_past`]: nodes.math.sub,
            ...value(`${t}_zero`, 0),
            [`${t}_beach`]: nodes.math.max,
            ...value(`${t}_slope`, level === 0 ? 0.5 : -0.5),
            [`${t}_rise`]: nodes.math.mul,
            ...value(`${t}_base`, level),
            [`${t}_sum`]: nodes.math.add,
            [`${t}_out`]: nodes.math.max,
        },
        links: [
            [`${t}_at.value`, `${t}_xyz.v`],
            [`${t}_xyz.x`, `${t}_ax.x`],
            [`${t}_xyz.z`, `${t}_az.x`],
            [`${t}_ax.value`, `${t}_far.a`],
            [`${t}_az.value`, `${t}_far.b`],
            [`${t}_far.value`, `${t}_past.a`],
            [`${t}_from.value`, `${t}_past.b`],
            [`${t}_past.value`, `${t}_beach.a`],
            [`${t}_zero.value`, `${t}_beach.b`],
            [`${t}_beach.value`, `${t}_rise.a`],
            [`${t}_slope.value`, `${t}_rise.b`],
            [`${t}_rise.value`, `${t}_sum.a`],
            [`${t}_base.value`, `${t}_sum.b`],
            [`${t}_sum.value`, `${t}_out.a`],
            [`${t}_zero.value`, `${t}_out.b`],
        ],
        output: `${t}_out.value`,
    };
}

/** Uma pedra de 15 cm de raio solta sobre o ponto (x, z) do lago. */
function stone(app: Application, x: number, z: number): void {
    app.world.insert(
        new RigidBody({
            shape: 'sphere',
            radius: 0.15,
            mass: 2500 * (4 / 3) * Math.PI * 0.15 ** 3,
            position: [x, 2.2, z],
        })
            .add(new SphereGeometry({ radius: 0.15 }))
            .add(new StandardMaterial({ albedo: [0.4, 0.38, 0.36, 1], roughness: 0.8 })),
    );
}

/**
 * Um lago de 1 m de fundo com praia, e a água de partículas acionada: onde a pedra toca, a água de uma caixa em volta
 * vira partículas (o respingo, a coroa), a onda segue pelo lago, e a caixa volta a ser do lago quando acalma.
 */
function lake(app: Application): void {
    app.world.insert(new GravityField({ acceleration: [0, -9.81, 0, 0] }));
    const rules = { bed: pond('bed', 0), depth: pond('depth', 1) } as unknown as ShallowWaterRules;
    const water = shallowWater({ resolution: [96, 96], cell: 0.25 }, rules);
    app.world.insert(water);
    app.world.insert(
        shallowWaterSurface(water)
            .add(new StandardMaterial())
            .add(freshWater({ foam: true }))
            .add(new Transform({ position: [...water.center, 1] })),
    );
    app.world.insert(new WaterBodies({ water: 'shallow' }));
    const wet = particleWater(water, { capacity: 20000, radius: 1, calm: 1.5, depth: 1, look: freshWater() });
    for (const e of wet.entities) app.world.insert(e);
    const ground = pond('ground', 0);
    app.world.insert(
        terrain({
            cells: 64,
            nearResolution: 0.25,
            extent: 200,
            collider: false,
            height: { nodes: ground.nodes as never, links: ground.links, output: ground.output },
        })
            .add(new StandardMaterial({ albedo: [0.5, 0.45, 0.36, 1], roughness: 0.9 }))
            .add(new Transform()),
    );
}

export const WATER_SHOTS: Record<string, Shot> = {
    // O mar por espectro até o horizonte, com o céu e o sol: a câmera a 6 m da água, andando devagar.
    mar: {
        frames: 600,
        build(app) {
            daylight(app, [-0.5, -0.45, -0.3]);
            openSea(app);
            const move = stageCamera(app, 1.0, [0, 6, 0], [60, 2, 35], 60_000);
            return (i) => {
                const x = i * 0.05;
                move([x, 6, 0.6 * x], [x + 60, 2, 0.6 * x + 35]);
            };
        },
    },
    // Objetos na água: três caixas de densidades diferentes soltas sobre o mar.
    'objeto-na-agua': {
        frames: 600,
        build(app) {
            daylight(app, [-0.5, -0.45, -0.3]);
            openSea(app);
            floating(app);
            const move = stageCamera(app, 0.8, [4, 3.5, 2], [18, 0.3, 10], 60_000);
            return () => move([4, 3.5, 2], [18, 0.3, 10]);
        },
    },
    // A costa: o relevo que a água escavou, os rios e os lagos da rede, e o mar. A câmera sobrevoa devagar.
    costa: {
        frames: 900,
        warmup: 240,
        build(app) {
            daylight(app, [-0.5, -0.45, -0.3]);
            coast(app);
            const move = stageCamera(app, 1.0, [0, 120, 0], [400, 20, 240], 60_000);
            return (i) => {
                const x = i * 0.6;
                move([x, 120, 0.5 * x], [x + 400, 20, 0.5 * x + 240]);
            };
        },
    },
    // A pedra no lago: um lago parado com praia; aos 1,5 s uma pedra cai nele a 6 m da câmera, a água em volta do
    // toque vira partículas (o respingo) e a onda segue pelo lago; aos 8 s cai outra.
    'pedra-no-lago': {
        frames: 900,
        build(app) {
            daylight(app, [-0.4, -0.7, -0.3]);
            lake(app);
            const move = stageCamera(app, 0.9, [3.2, 2.0, 3.2], [0, 0.9, 0], 500);
            // O quadro pedido pode pular números (a cena segue o tempo): cada pedra cai uma vez, passado o quadro dela.
            let dropped = 0;
            return (i) => {
                if (dropped === 0 && i >= 90) {
                    stone(app, 0, 0);
                    dropped = 1;
                }
                if (dropped === 1 && i >= 480) {
                    stone(app, 0.2, -0.1);
                    dropped = 2;
                }
                move([3.2, 2.0, 3.2], [0, 0.9, 0]);
            };
        },
    },
    // O rio e a cachoeira: o canal cai 5 m de uma vez; a água sai pela borda, a base da queda fica branca de espuma, e a
    // espuma desce o rio e se desfaz.
    'rio-e-cachoeira': {
        frames: 900,
        build(app) {
            daylight(app, [-0.4, -0.7, -0.3]);
            river(app, 5);
            const move = stageCamera(app, 0.9, [14, 1.5, 10], [0, -2.5, 0], 2000);
            return () => move([14, 1.5, 10], [0, -2.5, 0]);
        },
    },
    // O rio de águas rasas num canal: a água entra na cabeceira e sai na foz.
    rio: {
        frames: 900,
        build(app) {
            daylight(app, [-0.4, -0.7, -0.3]);
            river(app);
            const move = stageCamera(app, 0.9, [-30, 5, 9], [-8, -0.2, 0], 2000);
            return (i) => {
                const x = -30 + i * 0.03;
                move([x, 5, 9], [x + 22, -0.2, 0]);
            };
        },
    },
};
