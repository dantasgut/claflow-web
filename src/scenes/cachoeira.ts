// A cachoeira (spec 050 do motor), montada com o que o motor já tem: a rocha é um Grafo de Geometria (a grade, o
// deslocamento por regras e ruídos, as normais), as pedras e o capim são pontos distribuídos sobre ela e copiados como
// instâncias, a aparência é um grafo de material (o arenito pronto com musgo onde a rocha é plana), e a água é fluido de
// partículas: uma torneira no alto do riacho, a queda de 3 m, o poço e a saída rio abaixo, com a espuma, o borrifo e as
// bolhas das partículas secundárias. A rocha é colisor pela própria malha do grafo.
import {
    BoxEmitterShape,
    BoxGeometry,
    compareOps,
    DiffuseParticles,
    DirectionalLight,
    FluidBody,
    GraphGeometry,
    GraphInstances,
    graphArgument,
    GravityField,
    InstanceRange,
    instanceOnPoints,
    instancesOutput,
    MaterialFunction,
    Materials,
    MeshCollider,
    NodeGraph,
    nodes,
    ParticlePhysics,
    ParticleSource,
    RayScene,
    SetGraph,
    Sky,
    StandardMaterial,
    Transform,
    type Application,
} from 'clayflow/web';
import type { Shot } from './catalog';
import { stageCamera } from './support/stage';
import { waterLook } from './support/waterScene';

/** O lado do chão (m), as amostras por lado da grade e o espaçamento das partículas da água (m). */
const [SIDE, GRID, SPACING] = [12, 193, 0.04];

type Nodes = Record<string, unknown>;
type Links = [string, string][];

/** Monta um grafo por expressões: cada nó ganha um nome e as entradas viram ligações. */
function builder(): {
    nodes: Nodes;
    links: Links;
    op: (name: string, def: unknown, inputs?: Record<string, string>) => string;
    value: (name: string, v: number) => string;
} {
    const all: Nodes = {};
    const links: Links = [];
    const op = (name: string, def: unknown, inputs: Record<string, string> = {}): string => {
        all[name] = def;
        for (const [port, from] of Object.entries(inputs)) links.push([from, `${name}.${port}`]);
        return `${name}.value`;
    };
    return {
        nodes: all,
        links,
        op,
        value: (name, v) => op(name, nodes.math.value.with({ value: v })),
    };
}

/** A rocha, as pedras e o capim: o grafo de geometria e as entidades dele. Devolve a geometria (para o colisor). */
function rock(app: Application): GraphGeometry {
    const g = builder();
    const { op, value } = g;
    const m = nodes.math;
    g.nodes.at = graphArgument('position');
    g.nodes.xyz = m.split3;
    g.links.push(['at.value', 'xyz.v']);
    const [x, z] = ['xyz.x', 'xyz.z'];
    // A rugosidade da rocha em três escalas (blocos de 2 m, saliências de 40 cm, grão de 10 cm).
    const big = op('big', nodes.noise.fbm3.with({ scale: 0.5, seed: 5, octaves: 5 }), { p: 'at.value' });
    const mid = op('mid', nodes.noise.fbm3.with({ scale: 2.3, seed: 9, octaves: 4 }), { p: 'at.value' });
    const fine = op('fine', nodes.noise.fbm3.with({ scale: 9, seed: 13, octaves: 3 }), { p: 'at.value' });
    const rough = op(
        'rough',
        m.add,
        {
            a: op('rough_a', m.add, {
                a: op('big_h', m.mul, { a: big, b: value('big_k', 0.45) }),
                b: op('mid_h', m.mul, { a: mid, b: value('mid_k', 0.12) }),
            }),
            b: op('fine_h', m.mul, { a: fine, b: value('fine_k', 0.025) }),
        },
    );
    // O paredão de 3 m, com a linha dele irregular (anda 35 cm com o ruído médio).
    const zc = op('zc', m.add, { a: z, b: op('jag', m.mul, { a: mid, b: value('jag_k', 0.35) }) });
    const step = op('step', m.smoothstep, { edge0: value('s0', -1.25), edge1: value('s1', -0.95), x: zc });
    const cliff = op('cliff', m.mul, {
        a: op('upper', m.sub, { a: value('one', 1), b: step }),
        b: value('tall', 3),
    });
    // O leito do riacho ao longo de x = 0: 40 cm de fundo, 60 cm de largura.
    const ax = op('ax', m.abs, { x });
    const bank = op('bank', m.smoothstep, { edge0: value('b0', 0.3), edge1: value('b1', 0.8), x: ax });
    const bed = op('bed', m.mul, {
        a: op('in_bed', m.sub, { a: 'one.value', b: bank }),
        b: value('bed_k', -0.4),
    });
    // O poço ao pé da queda: 80 cm de fundo, 2 m de raio.
    const dz = op('dz', m.sub, { a: z, b: value('pool_z', 0.9) });
    const r = op('r', m.sqrt, {
        x: op('r2', m.add, { a: op('x2', m.mul, { a: x, b: x }), b: op('z2', m.mul, { a: dz, b: dz }) }),
    });
    const bowl = op('bowl', m.smoothstep, { edge0: value('p0', 0.7), edge1: value('p1', 2.0), x: r });
    const pool = op('pool', m.mul, {
        a: op('in_pool', m.sub, { a: 'one.value', b: bowl }),
        b: value('pool_k', -0.8),
    });
    // As encostas dos lados e a descida do leito: para a queda, em cima; rio abaixo, depois do poço.
    const walls = op('walls', m.mul, {
        a: op('side', m.smoothstep, { edge0: value('w0', 2.2), edge1: value('w1', 5), x: ax }),
        b: value('walls_k', 1.6),
    });
    const down = op('down', m.mul, {
        a: op('past', m.max, { a: op('past_z', m.sub, { a: z, b: value('d0', 2.5) }), b: value('zero', 0) }),
        b: value('down_k', -0.12),
    });
    const up = op('up', m.mul, {
        a: op('before', m.max, {
            a: op('before_z', m.sub, { a: value('u0', -1), b: z }),
            b: 'zero.value',
        }),
        b: value('up_k', 0.08),
    });
    const height = [cliff, bed, pool, walls, down, up, rough].reduce((sum, term, k) =>
        op(`sum${k}`, m.add, { a: sum, b: term }),
    );
    g.nodes.grid = nodes.set.grid.with({ resolution: [GRID, GRID], size: [SIDE, SIDE] });
    g.nodes.lift = nodes.set.displace.with({ scale: 1 });
    g.nodes.normals = nodes.set.recomputeNormals;
    g.nodes.ground = nodes.set.meshOutput;
    g.links.push(
        ['grid.mesh', 'lift.mesh'],
        [height, 'lift.height'],
        ['lift.mesh', 'normals.mesh'],
        ['normals.mesh', 'ground.mesh'],
    );
    // As pedras e o capim: pontos a 7 cm uns dos outros onde a rocha é plana e fora do leito; um ruído sorteia, de cada
    // cem, três pedras — o resto é capim. O tamanho e o giro saem de ruídos da posição.
    g.nodes.n = graphArgument('normal');
    g.nodes.nxyz = m.split3;
    g.links.push(['n.value', 'nxyz.v']);
    const flat = op('flat', nodes.condition.compare.with({ op: compareOps.greater }), {
        a: 'nxyz.y',
        b: value('flat_k', 0.82),
    });
    const dry = op('dry', nodes.condition.compare.with({ op: compareOps.greater }), {
        a: ax,
        b: value('dry_k', 0.9),
    });
    const lot = op('lot', nodes.noise.value3.with({ scale: 37, seed: 21 }), { p: 'at.value' });
    const size = op('size_n', nodes.noise.value3.with({ scale: 23, seed: 33 }), { p: 'at.value' });
    const turn = op('turn_n', nodes.noise.value3.with({ scale: 29, seed: 47 }), { p: 'at.value' });
    const stone = op('stone', nodes.condition.compare.with({ op: compareOps.greater }), {
        a: lot,
        b: value('stone_k', 0.93),
    });
    // As pedras ficam também no leito e no poço; o capim, só no seco.
    const keep = op('keep', m.mul, {
        a: flat,
        b: op('where', m.max, { a: dry, b: stone }),
    });
    const scale = op('scale', m.mix, {
        a: op('blade', m.add, { a: value('blade0', 1), b: op('blade_v', m.mul, { a: size, b: value('blade_k', 0.5) }) }),
        b: op('boulder', m.add, {
            a: value('boulder0', 1.6),
            b: op('boulder_v', m.mul, { a: size, b: value('boulder_k', 1.3) }),
        }),
        t: stone,
    });
    g.nodes.sizes = m.combine3;
    g.nodes.turns = m.combine3;
    g.links.push(
        [scale, 'sizes.x'],
        // A pedra assenta achatada (a lâmina de capim não muda: o fator vale 1 para ela).
        [op('squat', m.mul, { a: scale, b: op('squat_k', m.mix, { a: 'one.value', b: value('flat_y', 0.6), t: stone }) }), 'sizes.y'],
        [scale, 'sizes.z'],
        [op('lean', m.mul, { a: size, b: value('lean_k', 0.35) }), 'turns.x'],
        [op('spin', m.mul, { a: turn, b: value('spin_k', Math.PI) }), 'turns.y'],
        ['zero.value', 'turns.z'],
    );
    g.nodes.scatter = nodes.set.distributeSpaced.with({ per_triangle: 1, distance: 0.07 });
    g.nodes.copies = instanceOnPoints();
    g.nodes.pieces = instancesOutput(2);
    g.links.push(
        ['normals.mesh', 'scatter.mesh'],
        [keep, 'scatter.density'],
        ['scatter.points', 'copies.points'],
        [stone, 'copies.piece'],
        ['sizes.value', 'copies.scale'],
        ['turns.value', 'copies.rotation'],
        ['copies.instances', 'pieces.instances'],
    );
    // A aparência, por grafo de material no espaço do volume (o padrão não estica no paredão): a rocha em camadas
    // deitadas (o grão fino ao longo de y), manchada em blocos, com o relevo das camadas e do grão na normal; e, onde a
    // rocha é plana e o ruído deixa, o musgo por cima.
    const paint = new NodeGraph({
        nodes: {
            s: nodes.input.surfaceSample(),
            solid: nodes.surface.solidSpace,
            strata: nodes.pattern.grain3.with({ scale: [0.5, 7, 0.5], octaves: 4, gain: 0.55, seed: 3 }),
            blotch: nodes.pattern.grain3.with({ scale: [1.3, 1.3, 1.3], octaves: 3, seed: 8 }),
            grit: nodes.pattern.grain3.with({ scale: [45, 45, 45], octaves: 2, seed: 15 }),
            dark: nodes.math.value3.with({ value: [0.3, 0.26, 0.21] }),
            pale: nodes.math.value3.with({ value: [0.62, 0.55, 0.45] }),
            band: nodes.map.range.with({ in_min: -0.35, in_max: 0.35 }),
            banded: nodes.math.mix3,
            shade: nodes.map.range.with({ in_min: -0.6, in_max: 0.6, out_min: 0.7, out_max: 1.15 }),
            tone: nodes.math.scale3,
            layer_relief: nodes.surface.solidRelief.with({ height: 30, level: 0.5 }),
            grit_relief: nodes.surface.solidRelief.with({ height: 2.5 }),
            relief: nodes.math.add3,
            bumped: nodes.surface.reliefNormal,
            stone: nodes.bsdf.diffuse.with({ roughness: 0.92 }),
            rough: nodes.closure.normal,
            up: nodes.math.split3,
            moss: nodes.bsdf.diffuse.with({ color: [0.07, 0.16, 0.03], roughness: 1 }),
            patch: nodes.noise.fbm3.with({ scale: 1.7, seed: 61, octaves: 4 }),
            level: nodes.math.add,
            mask: nodes.map.range.with({ in_min: 0.78, in_max: 0.95 }),
            mix: nodes.closure.mix,
            out: nodes.output.closure,
        } as never,
        links: [
            ['s.object_position', 'solid.position'],
            ['s.dodu', 'solid.dodu'],
            ['s.dodv', 'solid.dodv'],
            ['s.duvdx', 'solid.duvdx'],
            ['s.duvdy', 'solid.duvdy'],
            ['s.footprint', 'solid.footprint'],
            ...['strata', 'blotch', 'grit'].flatMap((id): [string, string][] => [
                ['solid.p', `${id}.p`],
                ['solid.width', `${id}.width`],
            ]),
            ['strata.value', 'band.x'],
            ['dark.value', 'banded.a'],
            ['pale.value', 'banded.b'],
            ['band.value', 'banded.t'],
            ['blotch.value', 'shade.x'],
            ['banded.value', 'tone.v'],
            ['shade.value', 'tone.s'],
            ['strata.value', 'layer_relief.value'],
            ['strata.gradient', 'layer_relief.gradient'],
            ['solid.du', 'layer_relief.du'],
            ['solid.dv', 'layer_relief.dv'],
            ['grit.value', 'grit_relief.value'],
            ['grit.gradient', 'grit_relief.gradient'],
            ['solid.du', 'grit_relief.du'],
            ['solid.dv', 'grit_relief.dv'],
            ['layer_relief.value', 'relief.a'],
            ['grit_relief.value', 'relief.b'],
            ['relief.value', 'bumped.relief'],
            ['tone.value', 'stone.color'],
            ['stone.value', 'rough.c'],
            ['bumped.value', 'rough.normal'],
            ['s.normal', 'up.v'],
            ['s.world_position', 'patch.p'],
            ['up.y', 'level.a'],
            ['patch.value', 'level.b'],
            ['level.value', 'mask.x'],
            ['rough.value', 'mix.a'],
            ['moss.value', 'mix.b'],
            ['mask.value', 'mix.t'],
            ['mix.value', 'out.closure'],
        ],
        output: 'out.value',
    });
    const owner = new Transform();
    const grass = new InstanceRange({ capacity: 60000, owner });
    const stones = new InstanceRange({ capacity: 4096, owner });
    const geometry = new GraphGeometry({
        vertexCapacity: GRID * GRID,
        indexCapacity: 2 * (GRID - 1) * (GRID - 1) * 3,
    });
    app.world.insert(
        new SetGraph({ graph: new NodeGraph({ nodes: g.nodes as never, links: g.links }) })
            .add(geometry)
            .add(new GraphInstances([grass, stones]))
            .add(new StandardMaterial({ roughness: 0.9 }))
            .add(new MaterialFunction({ graph: paint }))
            // O campo de distância do colisor com células de 6 cm (o padrão de 64³ daria 19 cm: a água atravessava).
            .add(MeshCollider.fromGraph(geometry, { resolution: [192, 96, 192] }))
            .add(owner),
    );
    // A lâmina de capim (14 cm) e a pedra (12 cm de raio, de arenito).
    app.world.insert(
        new BoxGeometry({ size: [0.012, 0.14, 0.003] })
            .add(new StandardMaterial({ albedo: [0.16, 0.34, 0.06, 1], roughness: 0.8 }))
            .add(new Transform())
            .add(grass),
    );
    // A pedra: uma esfera de 12 cm deformada por ruído (o grafo dela), de granito.
    const boulder = new NodeGraph({
        nodes: {
            ball: nodes.set.sphere.with({ radius: 0.12, segments: 24, rings: 16 }),
            at: graphArgument('position'),
            lumps: nodes.noise.fbm3.with({ scale: 7, seed: 77, octaves: 4 }),
            dent: nodes.set.displace.with({ scale: 0.05 }),
            normals: nodes.set.recomputeNormals,
            out: nodes.set.meshOutput,
        } as never,
        links: [
            ['at.value', 'lumps.p'],
            ['ball.mesh', 'dent.mesh'],
            ['lumps.value', 'dent.height'],
            ['dent.mesh', 'normals.mesh'],
            ['normals.mesh', 'out.mesh'],
        ],
    });
    app.world.insert(
        new SetGraph({ graph: boulder })
            .add(new GraphGeometry({ vertexCapacity: 1024, indexCapacity: 6144 }))
            .add(new StandardMaterial({ roughness: 0.9 }))
            .add(Materials.granite({ roughness: 0.85 }))
            .add(new Transform())
            .add(stones),
    );
    return geometry;
}

/** A água: o poço cheio, a torneira no alto do riacho e as partículas secundárias. */
function water(app: Application): void {
    app.world.insert(new GravityField({ acceleration: [0, -9.81, 0, 0] }));
    app.world.insert(
        new ParticlePhysics({
            ...ParticlePhysics.WATER,
            particleSpacing: SPACING,
            bounds: 'open',
            domainMin: [-5.5, -2.5, -5.5],
            domainMax: [5.5, 5, 5.9],
        }),
    );
    // O poço começa a encher com um bloco de 1,6 × 1,2 × 1,6 m solto sobre o meio dele (acima da rocha mais alta dali).
    const position: number[] = [];
    for (let y = 0; y < 30; y++)
        for (let k = 0; k < 40; k++)
            for (let i = 0; i < 40; i++)
                position.push(
                    -0.8 + SPACING * (i + 0.5),
                    0.1 + SPACING * (y + 0.5),
                    0.1 + SPACING * (k + 0.5),
                );
    const body = new FluidBody({ solver: 'PBF', position, capacity: 170_000 }).add(waterLook());
    app.world.insert(body);
    // O riacho: 0,2 m³/s entrando no leito, 2 m antes da queda (uma faixa de 60 × 24 cm a 1,4 m/s).
    app.world.insert(
        new ParticleSource({
            target: body,
            rate: 0.2 / SPACING ** 3,
            lifetime: 22,
            shape: new BoxEmitterShape([0, 3.75, -3.6], [0.3, 0.12, 0.05], [0, 0, 1.4]),
        }).add(new Transform()),
    );
    // A água branca: a espuma, o borrifo e as bolhas onde a água prende ar (a queda, o impacto no poço), no tamanho
    // desta escala.
    app.world.insert(
        new DiffuseParticles({
            source: body,
            maxParticles: 262_144,
            trappedAirRate: 200,
            waveCrestRate: 200,
            lifetime: 2.5,
            appearance: { foamRadius: 0.009, sprayRadius: 0.006, bubbleRadius: 0.006 },
        }),
    );
}

export const WATERFALL_SHOTS: Record<string, Shot> = {
    // A cachoeira: o riacho chega pelo alto, cai 3 m no poço e segue rio abaixo; a câmera gira devagar em volta do poço.
    cachoeira: {
        frames: 900,
        // A cena começa assentada: o poço cheio e o riacho correndo (sem o bloco de água caindo à vista).
        warmup: 600,
        build(app) {
            const sun = new DirectionalLight({ direction: [-0.35, -0.8, -0.45, 0], intensity: 3, castShadow: true });
            app.world.insert(sun);
            app.world.insert(new Sky({ sun }));
            app.world.insert(new RayScene());
            rock(app);
            water(app);
            const move = stageCamera(app, 0.8, [3.4, 2.4, 5.6], [0, 0.7, 0.4], 200);
            return (i) => {
                const a = 0.55 + 0.25 * Math.sin((2 * Math.PI * i) / 900);
                move([6.6 * Math.sin(a), 2.4, 6.6 * Math.cos(a)], [0, 0.7, 0.4]);
            };
        },
    },
};
