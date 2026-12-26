// A cachoeira (spec 050 do motor), montada com o que o motor já tem: a rocha é um Grafo de Geometria (a grade com as
// fileiras juntas no paredão, o deslocamento por regras e ruídos, a face fraturada ao longo da normal), as pedras e o
// capim são pontos distribuídos sobre ela e copiados como instâncias (sete peças de pedra, cada uma com a forma e a
// rocha dela: `naturalRocks` e `naturalMaterials`), a aparência é o terreno natural por grafo de material (a rocha
// fraturada, a terra com cascalho em relevo, o musgo no úmido), e a água é fluido de partículas: uma torneira no alto
// do riacho, a queda de 3 m num nicho do paredão, o poço e a saída rio abaixo, com a espuma, o borrifo e as bolhas das
// partículas secundárias (o branco da queda). A rocha é colisor pela própria malha do grafo.
import {
    BoxEmitterShape,
    BoxGeometry,
    compareOps,
    DiffuseParticles,
    DirectionalLight,
    FluidBody,
    GlobalIllumination,
    GraphGeometry,
    GraphInstances,
    graphArgument,
    GravityField,
    InstanceRange,
    instanceOnPoints,
    instancesOutput,
    MaterialFunction,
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
import {
    fracturedRock,
    jointBlocks,
    naturalTerrain,
    riverPebble,
    type Sketch,
    type WaterInfluence,
} from './support/naturalMaterials';
import { blockShape, pebbleShape, rockGraph, type RockShape } from './support/naturalRocks';
import { waterLook } from './support/waterScene';

/** O lado do chão (m), as amostras da grade ao longo de x e de z e o espaçamento das partículas da água (m). */
const [SIDE, GRID_X, GRID_Z, SPACING] = [12, 257, 321, 0.04];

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

/** As fatias e os anéis das peças: o seixo (320 triângulos) e o bloco (480). */
const ROUND = { segments: 16, rings: 10 };
const SHARP = { segments: 20, rings: 12 };

/** Os blocos das juntas do paredão (m; x, y, z): lajes de 1,3 m por 50 cm de altura (e, dentro delas, as lâminas de um terço da altura). */
const JOINTS = [1.3, 0.5, 1.3] as const;

/**
 * A água da cena para os materiais (as regras do terreno em `rock`, sem os ruídos): o nível dela em cada lugar — o
 * riacho de cima (o entalhe no alto do paredão), o poço e a saída rio abaixo —, a distância para os lados até ela, a
 * queda (o respingo) e onde ela corre (o leito, a calha da queda).
 */
const WATER: WaterInfluence = {
    above: (g) => {
        const v = (name: string, value: number): string => `${g.op(name, nodes.math.value.with({ value }))}.value`;
        const m = nodes.math;
        g.op('w_at', m.split3, { v: 's.world_position' });
        g.op('w_ax', m.abs, { x: 'w_at.x' });
        g.op('w_dz', m.sub, { a: 'w_at.z', b: v('w_pool_z', 0.2) });
        g.op('w_r', m.sqrt, {
            x: `${g.op('w_r2', m.add, {
                a: `${g.op('w_x2', m.mul, { a: 'w_at.x', b: 'w_at.x' })}.value`,
                b: `${g.op('w_z2', m.mul, { a: 'w_dz.value', b: 'w_dz.value' })}.value`,
            })}.value`,
        });
        // Em cima do paredão (a linha dele recua 0,9 m no nicho da queda).
        g.op('w_niche', m.smoothstep, { edge0: v('w_n0', 0.4), edge1: v('w_n1', 0.95), x: 'w_ax.value' });
        g.op('w_zc', m.add, {
            a: 'w_at.z',
            b: `${g.op('w_recess', m.mul, {
                a: `${g.op('w_in_niche', m.sub, { a: v('w_one', 1), b: 'w_niche.value' })}.value`,
                b: v('w_niche_k', 0.9),
            })}.value`,
        });
        g.op('w_upper', m.sub, {
            a: 'w_one.value',
            b: `${g.op('w_step', m.smoothstep, { edge0: v('w_s0', -1.25), edge1: v('w_s1', -0.95), x: 'w_zc.value' })}.value`,
        });
        // O nível: em cima, 12 cm de água no entalhe de 50 cm (o chão sobe 8 cm por metro para trás); embaixo, o poço
        // a 20 cm abaixo da beira e a saída descendo 12 cm por metro depois dos 2,5 m.
        g.op('w_up', m.add, {
            a: v('w_up_0', 2.62),
            b: `${g.op('w_rise', m.mul, {
                a: `${g.op('w_before', m.max, {
                    a: `${g.op('w_before_z', m.sub, { a: v('w_u0', -1), b: 'w_at.z' })}.value`,
                    b: v('w_zero', 0),
                })}.value`,
                b: v('w_up_k', 0.08),
            })}.value`,
        });
        g.op('w_low', m.add, {
            a: v('w_low_0', -0.2),
            b: `${g.op('w_fall', m.mul, {
                a: `${g.op('w_past', m.max, {
                    a: `${g.op('w_past_z', m.sub, { a: 'w_at.z', b: v('w_d0', 2.5) })}.value`,
                    b: 'w_zero.value',
                })}.value`,
                b: v('w_down_k', -0.12),
            })}.value`,
        });
        g.op('w_level', m.mix, { a: 'w_low.value', b: 'w_up.value', t: 'w_upper.value' });
        // Para os lados: além dos 42 cm do eixo do riacho e, embaixo, dos 2,15 m do centro do poço.
        g.op('w_off_bed', m.max, {
            a: `${g.op('w_off_bed0', m.sub, { a: 'w_ax.value', b: v('w_bed_half', 0.42) })}.value`,
            b: 'w_zero.value',
        });
        g.op('w_off_pool', m.max, {
            a: `${g.op('w_off_pool0', m.sub, { a: 'w_r.value', b: v('w_pool_r', 2.15) })}.value`,
            b: 'w_zero.value',
        });
        g.op('w_aside', m.mix, {
            a: `${g.op('w_aside_low', m.min, { a: 'w_off_bed.value', b: 'w_off_pool.value' })}.value`,
            b: 'w_off_bed.value',
            t: 'w_upper.value',
        });
        g.op('w_above', m.add, {
            a: `${g.op('w_over', m.sub, { a: 'w_at.y', b: 'w_level.value' })}.value`,
            b: `${g.op('w_aside_m', m.mul, { a: 'w_aside.value', b: v('w_aside_k', 0.8) })}.value`,
        });
        return 'w_above.value';
    },
    // O respingo: a menos de 0,6 m do eixo da queda (nada a 1,5 m), do pé dela até a soleira.
    splash: (g) => {
        const v = (name: string, value: number): string => `${g.op(name, nodes.math.value.with({ value }))}.value`;
        const m = nodes.math;
        g.op('w_fz', m.sub, { a: 'w_at.z', b: v('w_fall_z', -1.35) });
        g.op('w_fall_r', m.sqrt, {
            x: `${g.op('w_fr2', m.add, {
                a: 'w_x2.value',
                b: `${g.op('w_fz2', m.mul, { a: 'w_fz.value', b: 'w_fz.value' })}.value`,
            })}.value`,
        });
        g.op('w_splash', m.mul, {
            a: `${g.op('w_near_fall', nodes.map.range.with({ in_min: 0.6, in_max: 1.5, out_min: 1, out_max: 0 }), { x: 'w_fall_r.value' })}.value`,
            b: `${g.op('w_below_lip', nodes.map.range.with({ in_min: 2.5, in_max: 3.1, out_min: 1, out_max: 0 }), { x: 'w_at.y' })}.value`,
        });
        return 'w_splash.value';
    },
    // A corrente: o leito do riacho e a calha da queda (a menos de 30 cm do eixo; nada a 60 cm).
    flow: (g) =>
        `${g.op('w_flow', nodes.map.range.with({ in_min: 0.3, in_max: 0.6, out_min: 1, out_max: 0 }), { x: 'w_ax.value' })}.value`,
};

/** A rocha do paredão e dos blocos caídos dele: a mesma, com as juntas e a água da cena. */
const ROCK = { rust: 0.5, joints: JOINTS, water: WATER } as const;

/**
 * As peças de pedra da cena: a forma (o seixo deitado ou o bloco anguloso), a rocha dela e quantas cópias cabem. Os
 * seixos são achatados (a altura de 45 a 60% da largura): assentam deitados no leito.
 */
const STONES: readonly { shape: RockShape; look: NodeGraph; capacity: number }[] = [
    {
        shape: pebbleShape('granite', { seed: 77, aspect: [1.15, 0.55, 0.9], ...ROUND }),
        look: riverPebble('granite', WATER),
        capacity: 1024,
    },
    {
        shape: pebbleShape('basalt', { seed: 83, aspect: [1, 0.6, 1.2], lumps: 0.17, ...ROUND }),
        look: riverPebble('basalt', WATER),
        capacity: 1024,
    },
    {
        shape: pebbleShape('brown', { seed: 91, aspect: [1.25, 0.45, 1], lumps: 0.2, ...ROUND }),
        look: riverPebble('brown', WATER),
        capacity: 1024,
    },
    {
        shape: pebbleShape('gray', { seed: 97, aspect: [0.95, 0.6, 1.1], lumps: 0.24, ...ROUND }),
        look: riverPebble('gray', WATER),
        capacity: 1024,
    },
    {
        shape: blockShape('slab', { seed: 5, aspect: [1.25, 0.6, 0.95], planes: 7, ...SHARP }),
        look: fracturedRock({ ...ROCK, joints: [0.4, 0.15, 0.4] }),
        capacity: 512,
    },
    {
        shape: blockShape('wedge', { seed: 11, aspect: [1, 0.8, 1.3], planes: 8, ...SHARP }),
        look: fracturedRock({ ...ROCK, joints: [0.4, 0.15, 0.4], rust: 0.35 }),
        capacity: 1024,
    },
    {
        shape: blockShape('chip', { seed: 23, aspect: [1.1, 0.7, 0.9], planes: 7, segments: 8, rings: 5, rough: 0.03 }),
        look: riverPebble('gravel', WATER),
        capacity: 4096,
    },
];

/** A rocha, as pedras e o capim: o grafo de geometria e as entidades dele. Devolve a geometria (para o colisor). */
function rock(app: Application): GraphGeometry {
    const g = builder();
    const { op, value } = g;
    const m = nodes.math;
    const greater = nodes.condition.compare.with({ op: compareOps.greater });
    g.nodes.at = graphArgument('position');
    g.nodes.xyz = m.split3;
    g.links.push(['at.value', 'xyz.v']);
    const [x, z] = ['xyz.x', 'xyz.z'];
    // A rugosidade da rocha em três escalas (blocos de 2 m, saliências de 40 cm, grão de 10 cm).
    const big = op('big', nodes.noise.fbm3.with({ scale: 0.5, seed: 5, octaves: 5 }), { p: 'at.value' });
    const mid = op('mid', nodes.noise.fbm3.with({ scale: 2.3, seed: 9, octaves: 4 }), { p: 'at.value' });
    const fine = op('fine', nodes.noise.fbm3.with({ scale: 9, seed: 13, octaves: 3 }), { p: 'at.value' });
    const bigH = op('big_h', m.mul, { a: big, b: value('big_k', 0.3) });
    const midH = op('mid_h', m.mul, { a: mid, b: value('mid_k', 0.12) });
    const fineH = op('fine_h', m.mul, { a: fine, b: value('fine_k', 0.025) });
    // O paredão de 3 m, com a linha dele irregular (anda 35 cm com um ruído ao longo dele).
    const ax = op('ax', m.abs, { x });
    // O nicho da queda: em volta de x = 0 o paredão recua 0,9 m (a água cai encaixada entre duas paredes).
    const niche = op('niche', m.mul, {
        a: op('in_niche', m.sub, {
            a: value('one', 1),
            b: op('niche_s', m.smoothstep, { edge0: value('n0', 0.4), edge1: value('n1', 0.95), x: ax }),
        }),
        b: value('niche_k', 0.9),
    });
    g.nodes.along = m.combine3;
    g.links.push([x, 'along.x'], [value('zero', 0), 'along.y'], [value('line_z', -2), 'along.z']);
    const recess = op('recess', m.add, {
        a: niche,
        b: op('jag', m.mul, {
            a: op('line', nodes.noise.fbm3.with({ scale: 2.3, seed: 9, octaves: 4 }), { p: 'along.value' }),
            b: value('jag_k', 0.35),
        }),
    });
    const zc = op('zc', m.add, { a: z, b: recess });
    const step = op('step', m.smoothstep, { edge0: value('s0', -1.25), edge1: value('s1', -0.95), x: zc });
    const cliff = op('cliff', m.mul, {
        a: op('upper', m.sub, { a: 'one.value', b: step }),
        b: value('tall', 3),
    });
    // O leito do riacho ao longo de x = 0: um entalhe de 50 cm de fundo e 40 cm de largura.
    const bank = op('bank', m.smoothstep, { edge0: value('b0', 0.2), edge1: value('b1', 0.55), x: ax });
    // Depois do poço o leito é mais raso (30 cm): a soleira que segura a água do poço.
    const sill = op('sill', m.mix, {
        a: value('bed_k', -0.5),
        b: value('sill_k', -0.3),
        t: op('sill_t', m.smoothstep, { edge0: value('l0', 1.9), edge1: value('l1', 2.7), x: z }),
    });
    const bed = op('bed', m.mul, { a: op('in_bed', m.sub, { a: 'one.value', b: bank }), b: sill });
    // O poço ao pé da queda (a água cai dentro dele): 70 cm de fundo, 2,4 m de raio.
    const dz = op('dz', m.sub, { a: z, b: value('pool_z', 0.2) });
    const r = op('r', m.sqrt, {
        x: op('r2', m.add, { a: op('x2', m.mul, { a: x, b: x }), b: op('z2', m.mul, { a: dz, b: dz }) }),
    });
    const bowl = op('bowl', m.smoothstep, { edge0: value('p0', 1.0), edge1: value('p1', 2.4), x: r });
    const pool = op('pool', m.mul, {
        a: op('in_pool', m.sub, { a: 'one.value', b: bowl }),
        b: value('pool_k', -0.7),
    });
    // As encostas dos lados e a descida do leito: para a queda, em cima; rio abaixo, depois do poço.
    const walls = op('walls', m.mul, {
        a: op('side', m.smoothstep, { edge0: value('w0', 2.2), edge1: value('w1', 5), x: ax }),
        b: value('walls_k', 1.6),
    });
    const down = op('down', m.mul, {
        a: op('past', m.max, { a: op('past_z', m.sub, { a: z, b: value('d0', 2.5) }), b: 'zero.value' }),
        b: value('down_k', -0.12),
    });
    const up = op('up', m.mul, {
        a: op('before', m.max, {
            a: op('before_z', m.sub, { a: value('u0', -1), b: z }),
            b: 'zero.value',
        }),
        b: value('up_k', 0.08),
    });
    // Os degraus: as encostas e os blocos grandes em patamares de 30 cm (a rocha em camadas), 70% do desnível no degrau.
    // Dentro do poço e na beira dele a rocha é mais lisa (um quarto dos blocos grandes): a água aparece inteira.
    const calm = op('calm', m.mix, {
        a: value('calm_k', 0.25),
        b: 'one.value',
        t: op('calm_t', m.smoothstep, { edge0: value('c0', 1.8), edge1: value('c1', 3.2), x: r }),
    });
    const base = [walls, down, up, op('big_calm', m.mul, { a: bigH, b: calm })].reduce((sum, term, k) =>
        op(`base${k}`, m.add, { a: sum, b: term }),
    );
    const q = op('q', m.div, { a: base, b: value('tread', 0.3) });
    const q0 = op('q0', m.floor, { x: q });
    const riser = op('riser', m.smoothstep, {
        edge0: value('r0', 0.72),
        edge1: 'one.value',
        x: op('qf', m.sub, { a: q, b: q0 }),
    });
    const stepped = op('stepped', m.mix, {
        a: base,
        b: op('terrace', m.mul, { a: op('q1', m.add, { a: q0, b: riser }), b: 'tread.value' }),
        t: value('stepped_k', 0.7),
    });
    // Os blocos: cada célula de 1 m de um ruído celular sobe ou desce até 12 cm (as juntas da rocha).
    g.nodes.joints = nodes.noise.cellular3.with({ scale: 1.1, seed: 31 });
    g.links.push(['at.value', 'joints.p']);
    const blocks = op('blocks', m.mul, {
        a: op('lump_c', m.sub, { a: 'joints.cell', b: value('half', 0.5) }),
        b: op('blocks_calm', m.mul, { a: calm, b: value('blocks_k', 0.24) }),
    });
    const height = [cliff, bed, pool, stepped, blocks, midH, fineH].reduce((sum, term, k) =>
        op(`sum${k}`, m.add, { a: sum, b: term }),
    );
    // A grade com as fileiras juntas no paredão: das 321 fileiras ao longo de z, 120 ficam na faixa de 50 cm em que o
    // chão sobe os 3 m (a face do paredão ganha um vértice a cada ~4 cm de altura, em vez de um a cada 60 cm), e a
    // faixa acompanha a linha do paredão (o nicho e o ruído dela). Longe do paredão as fileiras voltam à grade reta.
    const rows = op(
        'rows',
        nodes.map.curve4.with({
            p0: [-SIDE / 2, -SIDE / 2],
            p1: [-2.967, -1.35],
            p2: [1.533, -0.85],
            p3: [SIDE / 2, SIDE / 2],
        }),
        { x: z },
    );
    const near = op('near', m.sub, {
        a: 'one.value',
        b: op('near_s', m.smoothstep, {
            edge0: 'one.value',
            edge1: value('near_1', 4),
            x: op('near_d', m.abs, { x: op('near_z', m.sub, { a: rows, b: value('line_0', -1.1) }) }),
        }),
    });
    g.nodes.warped = m.combine3;
    g.links.push(
        [x, 'warped.x'],
        ['zero.value', 'warped.y'],
        [op('row_z', m.sub, { a: rows, b: op('row_shift', m.mul, { a: near, b: recess }) }), 'warped.z'],
    );
    // A face do paredão: onde a rocha é íngreme, cada vértice anda ao longo da normal. A rocha é cortada por duas
    // famílias de juntas quase perpendiculares, de espaçamento regular (as camadas quase horizontais de 50 cm e as
    // juntas verticais a cada 1,3 m, desencontradas de uma camada para a outra): cada bloco sai ou entra até 13 cm, com
    // a junta entre dois cavada, e a camada inteira até 9 cm (as lâminas dentro do bloco são do material: menores que
    // a grade da malha, em relevo saíam como quadrados de sombra). No nicho da queda quase não há relevo (a calha
    // lisa, gasta pela água). Os mesmos blocos do material (`jointBlocks`).
    g.nodes.n = graphArgument('normal');
    g.nodes.nxyz = m.split3;
    g.links.push(['n.value', 'nxyz.v']);
    const shape: Sketch = {
        nodes: g.nodes,
        links: g.links,
        op: (name, def, inputs = {}) => {
            op(name, def, inputs);
            return name;
        },
    };
    const blocks1 = jointBlocks(shape, 'joint', 'at.value', 'n.value', JOINTS, 0.07);
    const out = [
        op('block_out', m.mul, { a: op('block_c', m.sub, { a: blocks1.cell, b: 'half.value' }), b: value('block_k', 0.26) }),
        op('block_cut', m.mul, { a: blocks1.edge, b: value('block_cut_k', -0.07) }),
        // A camada inteira sai ou entra até 9 cm: as prateleiras do paredão.
        op('ledge_out', m.mul, { a: blocks1.ledge, b: value('ledge_k', 0.09) }),
    ].reduce((sum, term, k) => op(`out${k}`, m.add, { a: sum, b: term }));
    const sheer = op('sheer', m.sub, {
        a: 'one.value',
        b: op('sheer_s', m.smoothstep, { edge0: value('sheer_0', 0.35), edge1: value('sheer_1', 0.75), x: 'nxyz.y' }),
    });
    const chute = op('chute', m.mix, {
        a: value('chute_k', 0.1),
        b: 'one.value',
        t: op('chute_t', m.smoothstep, { edge0: value('chute_0', 0.5), edge1: value('chute_1', 1.1), x: ax }),
    });
    g.nodes.push = m.scale3;
    g.links.push(
        ['n.value', 'push.v'],
        [op('push_k', m.mul, { a: out, b: op('push_w', m.mul, { a: sheer, b: chute }) }), 'push.s'],
    );
    g.nodes.grid = nodes.set.grid.with({ resolution: [GRID_X, GRID_Z], size: [SIDE, SIDE] });
    g.nodes.gather = nodes.set.setPosition;
    g.nodes.lift = nodes.set.displace.with({ scale: 1 });
    g.nodes.smooth = nodes.set.recomputeNormals;
    g.nodes.fracture = nodes.set.setPosition;
    g.nodes.normals = nodes.set.recomputeNormals;
    g.nodes.ground = nodes.set.meshOutput;
    g.links.push(
        ['grid.mesh', 'gather.mesh'],
        ['warped.value', 'gather.position'],
        ['gather.mesh', 'lift.mesh'],
        [height, 'lift.height'],
        ['lift.mesh', 'smooth.mesh'],
        ['smooth.mesh', 'fracture.mesh'],
        ['push.value', 'fracture.offset'],
        ['fracture.mesh', 'normals.mesh'],
        ['normals.mesh', 'ground.mesh'],
    );
    // As pedras e o capim: pontos a 7 cm uns dos outros. As pedras juntam-se onde a água e a queda as deixam — o leito
    // e o poço (dentro da água), as margens, o pé do paredão (os blocos caídos) e manchas de cascalho pelo resto; o
    // capim, em tufos, no plano e no seco, fora do cascalho.
    const noise = (name: string, scale: number, seed: number): string =>
        op(`${name}_u`, m.add, {
            a: op(`${name}_half`, m.mul, {
                a: op(name, nodes.noise.value3.with({ scale, seed }), { p: 'at.value' }),
                b: 'half.value',
            }),
            b: 'half.value',
        });
    const fade = (name: string, from: number, to: number, v: string): string =>
        op(name, m.sub, {
            a: 'one.value',
            b: op(`${name}_s`, m.smoothstep, { edge0: value(`${name}_0`, from), edge1: value(`${name}_1`, to), x: v }),
        });
    const [lot, size, turn, pick] = [noise('lot', 37, 21), noise('size_n', 23, 33), noise('turn_n', 29, 47), noise('pick_n', 41, 53)];
    const talus = op('talus', m.mul, { a: fade('foot', -0.7, 0.5, zc), b: step });
    const scree = op('scree', m.mul, {
        a: op('scree_s', m.smoothstep, {
            edge0: value('scree_0', 0.08),
            edge1: value('scree_1', 0.3),
            x: op('scree_n', nodes.noise.fbm3.with({ scale: 0.55, seed: 71, octaves: 3 }), { p: 'at.value' }),
        }),
        b: value('scree_k', 0.5),
    });
    const zone = op('zone', m.max, {
        a: op('zone_water', m.max, { a: fade('shore', 0.6, 1.8, ax), b: fade('rim', 1.7, 3.1, r) }),
        b: op('zone_dry', m.max, { a: talus, b: scree }),
    });
    const stone = op('stone', greater, { a: op('zone_k', m.mul, { a: zone, b: value('fill', 0.15) }), b: lot });
    const tuft = op('tuft', greater, {
        a: op('tuft_n', nodes.noise.fbm3.with({ scale: 2.2, seed: 27, octaves: 3 }), { p: 'at.value' }),
        b: value('tuft_k', -0.12),
    });
    const lawn = [
        op('flat', greater, { a: 'nxyz.y', b: value('flat_k', 0.82) }),
        op('dry', greater, { a: ax, b: value('dry_k', 0.9) }),
        tuft,
        op('clear', greater, { a: value('clear_k', 0.45), b: zone }),
    ].reduce((all, term, k) => op(`lawn${k}`, m.mul, { a: all, b: term }));
    // A pedra assenta onde o chão deixa (menos de uns 40° de inclinação), também dentro da água: o leito e o poço.
    const ashore = op('rest', greater, { a: 'nxyz.y', b: value('rest_k', 0.75) });
    const keep = op('keep', nodes.condition.select, { if_false: lawn, if_true: ashore, condition: stone });
    // O tamanho da pedra: a metade de 6 a 11 cm; uma em quatro, de 12 a 25 cm; poucas, de 25 a 60 cm (o cascalho miúdo
    // é do material do chão, em relevo) — selecionado pela água: grosso onde ela corre (o leito fora do poço, até 1,5
    // vez), fino no poço e nas margens (0,7), e os blocos maiores ao pé do paredão.
    const coarse = op('coarse', m.mul, {
        a: fade('in_bed_s', 0.3, 0.6, ax),
        b: op('past_pool', m.smoothstep, { edge0: value('pp0', 1.2), edge1: value('pp1', 2), x: r }),
    });
    const girth = op('girth', m.mul, {
        a: op('girth_0', nodes.map.curve4.with({ p0: [0, 0.3], p1: [0.5, 0.55], p2: [0.8, 1.25], p3: [1, 3] }), { x: size }),
        b: op('sorted', m.add, {
            a: op('sorted_0', m.add, { a: value('sorted_k', 0.7), b: op('sorted_bed', m.mul, { a: coarse, b: value('sorted_bed_k', 0.8) }) }),
            b: op('sorted_foot', m.mul, { a: talus, b: value('sorted_foot_k', 0.7) }),
        }),
    });
    const large = op('large', greater, { a: size, b: value('large_k', 0.66) });
    // A peça: os seixos arredondados só onde a água os rolou (o leito, as margens, a beira do poço) — das pedras
    // pequenas dali, uma em três é lasca; no seco e ao pé do paredão, só pedra angulosa: os blocos caídos e as lascas.
    const last = STONES.length;
    const few = (name: string, first: number, count: number, v: string): string =>
        op(name, m.add, {
            a: value(`${name}_0`, first),
            b: op(`${name}_f`, m.floor, {
                x: op(`${name}_x`, m.mul, { a: op(`${name}_c`, m.clamp, { x: v, low: 'zero.value', high: value(`${name}_h`, 0.999) }), b: value(`${name}_n`, count) }),
            }),
        });
    const spread = op('spread', m.sub, { a: op('spread_k', m.mul, { a: pick, b: value('spread_m', 1.8) }), b: value('spread_0', 0.4) });
    const rolled = op('rolled', greater, {
        a: op('rolled_by', m.sub, { a: 'zone_water.value', b: talus }),
        b: value('rolled_k', 0.3),
    });
    const kind = op('kind', nodes.condition.select, {
        if_false: op('small_kind', nodes.condition.select, {
            if_false: few('pebble_kind', 1, 4, spread),
            if_true: value('chip_kind', last),
            condition: op('is_chip', greater, {
                a: op('chip_share', nodes.condition.select, { if_false: 'one.value', if_true: value('chip_k', 0.33), condition: rolled }),
                b: turn,
            }),
        }),
        if_true: op('large_kind', nodes.condition.select, {
            if_false: few('block_kind', 5, 2, spread),
            if_true: few('cobble_kind', 1, 4, spread),
            condition: rolled,
        }),
        condition: large,
    });
    const piece = op('piece', m.mul, { a: kind, b: stone });
    const scale = op('scale', nodes.condition.select, {
        if_false: op('blade', m.add, { a: 'one.value', b: op('blade_v', m.mul, { a: op('blade_n', m.sub, { a: size, b: 'half.value' }), b: 'one.value' }) }),
        if_true: girth,
        condition: stone,
    });
    g.nodes.sizes = m.combine3;
    g.nodes.turns = m.combine3;
    const sway = op('sway', m.sub, { a: pick, b: 'half.value' });
    // O seixo deitado e imbricado: o plano dele mergulha rio acima (a ponta de jusante levantada uns 20°, apoiada na
    // pedra seguinte; a água corre para +z), o eixo maior atravessado na corrente (gira pouco em volta da vertical) e
    // quase sem tombar de lado. A pedra angulosa cai de qualquer jeito.
    const lay = (name: string, loose: string, laid: string): string =>
        op(name, nodes.condition.select, { if_false: loose, if_true: laid, condition: rolled });
    g.links.push(
        [scale, 'sizes.x'],
        [scale, 'sizes.y'],
        [scale, 'sizes.z'],
        [
            lay(
                'lean',
                op('lean_loose', m.mul, { a: op('lean_n', m.sub, { a: size, b: 'half.value' }), b: value('lean_k', 0.7) }),
                op('lean_laid', m.sub, { a: op('lean_var', m.mul, { a: sway, b: value('lean_var_k', 0.24) }), b: value('dip_up', 0.36) }),
            ),
            'turns.x',
        ],
        [
            lay(
                'spin',
                op('spin_loose', m.mul, { a: turn, b: value('spin_k', 2 * Math.PI) }),
                op('spin_laid', m.mul, { a: op('spin_n', m.sub, { a: turn, b: 'half.value' }), b: value('spin_laid_k', 1.1) }),
            ),
            'turns.y',
        ],
        // Só a pedra tomba de lado (a lâmina de capim fica em pé).
        [
            op('roll', m.mul, {
                a: op('roll_k', m.mul, { a: sway, b: stone }),
                b: lay('roll_m', value('roll_loose', 0.9), value('roll_laid', 0.2)),
            }),
            'turns.z',
        ],
    );
    g.nodes.scatter = nodes.set.distributeSpaced.with({ per_triangle: 1, distance: 0.07 });
    g.nodes.copies = instanceOnPoints();
    g.nodes.pieces = instancesOutput(1 + STONES.length);
    g.links.push(
        ['normals.mesh', 'scatter.mesh'],
        [keep, 'scatter.density'],
        ['scatter.points', 'copies.points'],
        [piece, 'copies.piece'],
        ['sizes.value', 'copies.scale'],
        ['turns.value', 'copies.rotation'],
        ['copies.instances', 'pieces.instances'],
    );
    // A aparência: o terreno natural (a rocha em blocos no íngreme, a terra com cascalho no plano, o musgo), sob a
    // influência da água da cena (`WATER`: o molhado, a linha d'água, o respingo, o polido da corrente, o sedimento no
    // fundo). O cascalho do chão é do leito e das margens: perto do eixo da água (a menos de 70 cm; nada a 2,6 m).
    const paint = naturalTerrain({
        ...ROCK,
        damp: (p) => {
            p.op('off', nodes.math.abs, { x: 'w_at.x' });
            p.op('far', nodes.math.smoothstep, {
                edge0: `${p.op('far0', nodes.math.value.with({ value: 0.7 }))}.value`,
                edge1: `${p.op('far1', nodes.math.value.with({ value: 2.6 }))}.value`,
                x: 'off.value',
            });
            return `${p.op('near', nodes.map.range.with({ in_min: 0, in_max: 1, out_min: 1, out_max: 0 }), { x: 'far.value' })}.value`;
        },
    });
    const owner = new Transform();
    const grass = new InstanceRange({ capacity: 60000, owner });
    const stones = STONES.map((s) => new InstanceRange({ capacity: s.capacity, owner }));
    const geometry = new GraphGeometry({
        vertexCapacity: GRID_X * GRID_Z,
        indexCapacity: 2 * (GRID_X - 1) * (GRID_Z - 1) * 3,
    });
    app.world.insert(
        new SetGraph({ graph: new NodeGraph({ nodes: g.nodes as never, links: g.links }) })
            .add(geometry)
            .add(new GraphInstances([grass, ...stones]))
            .add(new StandardMaterial({ roughness: 0.9 }))
            .add(new MaterialFunction({ graph: paint }))
            // O campo de distância do colisor com células de 6 cm (o padrão de 64³ daria 19 cm: a água atravessava). O
            // contato é pelo campo: pelos triângulos, cada partícula perto do paredão percorria as fileiras juntas da
            // face (milhares de triângulos finos) e o passo da água custava o dobro (PBFFlow de 137 para 240 ms).
            .add(MeshCollider.fromGraph(geometry, { resolution: [192, 96, 192], contact: 'field' }))
            .add(owner),
    );
    // A lâmina de capim (14 cm).
    app.world.insert(
        new BoxGeometry({ size: [0.012, 0.14, 0.003] })
            .add(new StandardMaterial({ albedo: [0.2, 0.4, 0.08, 1], roughness: 0.8 }))
            .add(new Transform())
            .add(grass),
    );
    // As pedras: cada peça com a forma e a rocha dela.
    STONES.forEach((s, k) => {
        app.world.insert(
            new SetGraph({ graph: rockGraph(s.shape) })
                .add(new GraphGeometry({ vertexCapacity: s.shape.vertices, indexCapacity: s.shape.triangles * 3 }))
                .add(new StandardMaterial({ roughness: 0.9 }))
                .add(new MaterialFunction({ graph: s.look }))
                .add(new Transform())
                .add(stones[k]!),
        );
    });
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
    // O poço começa cheio: colunas de água da rocha (as regras do poço e do leito em `rock`, sem os ruídos, com 20 cm de
    // folga para eles) até 15 cm abaixo da beira, a menos de 2 m do centro e fora do paredão. A água assenta de perto:
    // um bloco solto do alto batia no fundo e se espalhava pelo ar (o poço ficava vazio).
    const smooth = (a: number, b: number, v: number): number => {
        const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
        return t * t * (3 - 2 * t);
    };
    const position: number[] = [];
    const side = Math.round(4 / SPACING);
    for (let k = 0; k < side; k++)
        for (let i = 0; i < side; i++) {
            const [px, pz] = [-2 + SPACING * (i + 0.5), -1.8 + SPACING * (k + 0.5)];
            const reach = Math.hypot(px, pz - 0.2);
            if (reach > 2 || pz < -0.7) continue;
            const bed = (1 - smooth(0.2, 0.55, Math.abs(px))) * (-0.5 + 0.2 * smooth(1.9, 2.7, pz));
            const ground = -0.7 * (1 - smooth(1, 2.4, reach)) + bed + 0.2;
            for (let py = ground + SPACING * 0.5; py < -0.15; py += SPACING) position.push(px, py, pz);
        }
    // A água do poço: verde-clara (o vermelho e parte do azul absorvidos no fundo do poço), o fundo à vista.
    const body = new FluidBody({ solver: 'PBF', position, capacity: 100_000 }).add(
        waterLook({ absorption: [0.5, 0.08, 0.25] }),
    );
    app.world.insert(body);
    // O riacho: 0,12 m³/s entrando no entalhe, 1,6 m antes da queda (uma faixa de 36 × 24 cm a 1,4 m/s).
    app.world.insert(
        new ParticleSource({
            target: body,
            rate: 0.12 / SPACING ** 3,
            lifetime: 20,
            shape: new BoxEmitterShape([0, 3.3, -3.6], [0.18, 0.12, 0.05], [0, 0, 1.4]),
        }).add(new Transform()),
    );
    // A água branca: a espuma, o borrifo e as bolhas onde a água prende ar (a queda, o impacto no poço), no tamanho
    // desta escala.
    const white = new DiffuseParticles({
        source: body,
        maxParticles: 262_144,
        // Só a água que corre faz espuma (acima de 1,7 m/s: a queda e onde ela bate); a do poço, lenta, fica limpa.
        trappedAir: [1, 6],
        kinetic: [1.5, 8],
        trappedAirRate: 300,
        waveCrestRate: 300,
        lifetime: 2,
        sprayAging: 2,
        // Na queda a água é rala: com o limiar padrão (6 vizinhos) quase tudo ali seria borrifo solto; com 3, o
        // branco da queda é espuma, levada pela água (o véu), e borrifo é só a gota isolada.
        sprayNeighbors: 3,
        // A espuma natural é creme, não branca pura (a que roda no poço abaixo da queda); o borrifo e as bolhas, brancos.
        appearance: {
            sprayColor: [0.95, 0.97, 1, 1],
            foamColor: [0.9, 0.86, 0.74, 1],
            bubbleColor: [0.95, 0.97, 1, 1],
            foamRadius: 0.02,
            sprayRadius: 0.008,
            bubbleRadius: 0.012,
        },
    });
    app.world.insert(white);
}

export const WATERFALL_SHOTS: Record<string, Shot> = {
    // A cachoeira: o riacho chega pelo alto, cai 3 m no poço e segue rio abaixo; a câmera gira devagar em volta do poço.
    cachoeira: {
        frames: 900,
        // A cena começa assentada: o poço cheio e o riacho correndo (sem o bloco de água caindo à vista).
        warmup: 600,
        build(app) {
            // O sol do meio da manhã (48° de elevação), de frente e um pouco da direita do paredão, em lux reais; o céu
            // físico, a luz rebatida da cena e a exposição do ar livre ao sol.
            const [e, a] = [(48 * Math.PI) / 180, (95 * Math.PI) / 180];
            const sun = new DirectionalLight({
                direction: [-Math.cos(e) * Math.cos(a), -Math.sin(e), -Math.cos(e) * Math.sin(a), 0],
                intensity: 100000,
                angularRadius: 0.004675,
                castShadow: true,
                shadow: { size: [4096, 4096] },
            });
            app.world.insert(sun);
            app.world.insert(new Sky({ sun, sunDisk: true }));
            app.world.insert(new GlobalIllumination({ probeSpacing: 0.5 }));
            app.defaults.renderer.output.data.exposure = -14;
            app.defaults.renderer.lightPaths.transmission = 8;
            app.world.insert(new RayScene());
            rock(app);
            water(app);
            // A câmera de frente para a queda, um pouco da direita: a queda inteira e o poço no quadro.
            const target = [-0.6, 0.4, 0.2] as const;
            const eye = (i: number): [number, number, number] => {
                const turn = 0.3 + 0.1 * Math.sin((2 * Math.PI * i) / 900);
                return [7 * Math.sin(turn), 4, 0.2 + 7 * Math.cos(turn)];
            };
            const move = stageCamera(app, 0.9, eye(0), target, 200);
            return (i) => move(eye(i), target);
        },
    },
};
