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
import { fracturedRock, naturalTerrain, riverPebble } from './support/naturalMaterials';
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

/** As peças de pedra da cena: a forma (seixo ou bloco), a rocha dela e quantas cópias cabem. */
const STONES: readonly { shape: RockShape; look: NodeGraph; capacity: number }[] = [
    {
        shape: pebbleShape('granite', { seed: 77, aspect: [1.15, 0.7, 0.9], ...ROUND }),
        look: riverPebble('granite'),
        capacity: 1024,
    },
    {
        shape: pebbleShape('basalt', { seed: 83, aspect: [1, 0.8, 1.15], lumps: 0.17, ...ROUND }),
        look: riverPebble('basalt'),
        capacity: 1024,
    },
    {
        shape: pebbleShape('brown', { seed: 91, aspect: [1.25, 0.6, 1], lumps: 0.26, ...ROUND }),
        look: riverPebble('brown'),
        capacity: 1024,
    },
    {
        shape: pebbleShape('gray', { seed: 97, aspect: [0.95, 0.85, 1.05], lumps: 0.3, ...ROUND }),
        look: riverPebble('gray'),
        capacity: 1024,
    },
    {
        shape: blockShape('slab', { seed: 5, aspect: [1.2, 0.7, 0.95], ...SHARP }),
        look: fracturedRock({ chip: 0.09, rust: 0.6 }),
        capacity: 512,
    },
    {
        shape: blockShape('wedge', { seed: 11, aspect: [1, 0.85, 1.3], planes: 8, ...SHARP }),
        look: fracturedRock({ chip: 0.12, rust: 0.35, dip: [0.2, 0.6, 0.75] }),
        capacity: 1024,
    },
    {
        shape: blockShape('chip', { seed: 23, aspect: [1.1, 0.8, 0.9], planes: 7, segments: 8, rings: 5, rough: 0.03 }),
        look: riverPebble('gravel'),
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
        a: op('block_c', m.sub, { a: 'joints.cell', b: value('half', 0.5) }),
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
    // A face fraturada: onde a rocha é íngreme, cada vértice anda ao longo da normal. As camadas da ardósia mergulham
    // inclinadas: ao longo do mergulho a face sai em dente de serra (um plano inclinado que cresce e quebra de volta —
    // as lajes de ~60 cm, que um ruído largo entorta e junta, e os degraus de ~20 cm); por cima, as placas (células de
    // um ruído celular de 1 m por 35 cm de espessura, cada uma sai ou entra até 13 cm, com a fenda entre duas cavada)
    // e as lascas de 45 por 15 cm (até 3 cm). No nicho da queda quase não há relevo (a calha lisa, gasta pela água).
    g.nodes.n = graphArgument('normal');
    g.nodes.nxyz = m.split3;
    g.links.push(['n.value', 'nxyz.v']);
    g.nodes.dip_p = m.combine3;
    const rows3: [number, number, number][] = [
        [0.86, -0.5, 0],
        [1.5, 2.55, 0.45],
        [-0.08, -0.13, 0.99],
    ];
    rows3.forEach((row, k) => {
        g.nodes[`dip${k}`] = m.value3.with({ value: row });
        g.links.push([op(`dip_dot${k}`, m.dot, { a: 'at.value', b: `dip${k}.value` }), `dip_p.${'xyz'[k]}`]);
    });
    g.nodes.plates = nodes.noise.cellular3.with({ scale: 1, seed: 37 });
    g.nodes.flakes = nodes.noise.cellular3.with({ scale: 2.2, seed: 39 });
    g.links.push(['dip_p.value', 'plates.p'], ['dip_p.value', 'flakes.p']);
    const saw = (
        name: string,
        along: [number, number, number],
        bend: string,
        bendK: number,
        k: number,
        fall: number,
    ): string =>
        op(`${name}_out`, m.mul, {
            // O dente: sobe em quase todo o passo e quebra de volta na fração `fall` dele — larga o bastante para a
            // grade (um vértice a cada ~5 cm) desenhar a quebra como face, sem serrilhado.
            a: op(`${name}_tooth`, m.min, {
                a: op(`${name}_rise`, m.mul, { a: `${name}_f.value`, b: value(`${name}_rise_k`, 1 / (1 - fall)) }),
                b: op(`${name}_fall`, m.mul, {
                    a: op(`${name}_back`, m.sub, {
                        a: 'one.value',
                        b: op(`${name}_f`, m.fract, {
                            x: op(`${name}_u`, m.add, {
                                a: op(`${name}_dot`, m.dot, {
                                    a: 'at.value',
                                    b: op(`${name}_dir`, m.value3.with({ value: along })),
                                }),
                                b: op(`${name}_bend`, m.mul, { a: bend, b: value(`${name}_bend_k`, bendK) }),
                            }),
                        }),
                    }),
                    b: value(`${name}_fall_k`, 1 / fall),
                }),
            }),
            b: value(`${name}_k`, k),
        });
    const out = [
        saw('slab', [0.85, 1.45, 0.25], big, 1.6, 0.2, 0.2),
        saw('ledge', [-1.2, 3.2, 0.8], mid, 1.3, 0.06, 0.4),
        op('plate_out', m.mul, { a: op('plate_c', m.sub, { a: 'plates.cell', b: 'half.value' }), b: value('plate_k', 0.26) }),
        op('plate_cut', m.mul, {
            a: op('plate_groove', m.min, {
                a: op('plate_edge', m.sub, { a: 'plates.f2', b: 'plates.f1' }),
                b: value('plate_width', 0.2),
            }),
            b: value('plate_cut_k', 0.3),
        }),
        op('flake_out', m.mul, { a: op('flake_c', m.sub, { a: 'flakes.cell', b: 'half.value' }), b: value('flake_k', 0.06) }),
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
    // e as margens, a beira do poço, o pé do paredão (os blocos caídos) e manchas de cascalho pelo resto; o capim, em
    // tufos, no plano e no seco, fora do cascalho.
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
    // A pedra assenta onde o chão deixa (menos de uns 40° de inclinação) e fora da água — a calha do riacho e o poço:
    // com pedras copiadas dentro da água, a óptica da água do motor sai com blocos brancos e gotas pretas (medido nesta
    // cena: com elas dentro, em todas as rodadas; fora, nenhuma). As do fundo voltam quando o motor acertar isso.
    const ashore = [
        op('rest', greater, { a: 'nxyz.y', b: value('rest_k', 0.75) }),
        op('off_bed', greater, { a: ax, b: value('off_bed_k', 0.5) }),
        op('off_pool', greater, { a: r, b: value('off_pool_k', 2) }),
    ].reduce((all, term, k) => op(`ashore${k}`, m.mul, { a: all, b: term }));
    const keep = op('keep', nodes.condition.select, { if_false: lawn, if_true: ashore, condition: stone });
    // O tamanho da pedra: a metade de 6 a 11 cm; uma em quatro, de 12 a 25 cm; poucas, de 25 a 60 cm. (O cascalho
    // miúdo é do material do chão, em relevo.)
    const girth = op(
        'girth',
        nodes.map.curve4.with({ p0: [0, 0.3], p1: [0.5, 0.55], p2: [0.8, 1.25], p3: [1, 3] }),
        { x: size },
    );
    const large = op('large', greater, { a: size, b: value('large_k', 0.66) });
    // A peça: do cascalho, três em quatro são lascas (a última peça) e o resto seixos pequenos; das maiores, seixos e
    // blocos — e ao pé do paredão só os blocos angulosos (o que caiu dele).
    const last = STONES.length;
    const few = (name: string, first: number, count: number, v: string): string =>
        op(name, m.add, {
            a: value(`${name}_0`, first),
            b: op(`${name}_f`, m.floor, {
                x: op(`${name}_x`, m.mul, { a: op(`${name}_c`, m.clamp, { x: v, low: 'zero.value', high: value(`${name}_h`, 0.999) }), b: value(`${name}_n`, count) }),
            }),
        });
    const spread = op('spread', m.sub, { a: op('spread_k', m.mul, { a: pick, b: value('spread_m', 1.8) }), b: value('spread_0', 0.4) });
    const kind = op('kind', nodes.condition.select, {
        if_false: op('small_kind', nodes.condition.select, {
            if_false: few('pebble_kind', 1, 4, spread),
            if_true: value('chip_kind', last),
            condition: op('is_chip', greater, { a: value('chip_k', 0.6), b: turn }),
        }),
        if_true: op('large_kind', nodes.condition.select, {
            if_false: few('any_kind', 1, 6, spread),
            if_true: few('block_kind', 5, 2, spread),
            condition: op('fallen', greater, { a: talus, b: value('fallen_k', 0.35) }),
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
    g.links.push(
        [scale, 'sizes.x'],
        [scale, 'sizes.y'],
        [scale, 'sizes.z'],
        [op('lean', m.mul, { a: op('lean_n', m.sub, { a: size, b: 'half.value' }), b: value('lean_k', 0.7) }), 'turns.x'],
        [op('spin', m.mul, { a: turn, b: value('spin_k', 2 * Math.PI) }), 'turns.y'],
        // Só a pedra tomba de lado (a lâmina de capim fica em pé).
        [op('roll', m.mul, { a: op('roll_k', m.mul, { a: sway, b: stone }), b: value('roll_m', 0.9) }), 'turns.z'],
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
    // A aparência: o terreno natural (a rocha fraturada no íngreme, a terra com cascalho no plano, o musgo no úmido).
    // Úmido é perto do eixo da água (a queda e o riacho, a menos de 70 cm; nada a mais de 2,6 m); debaixo da água do
    // poço o fundo é lavado e claro (a água fica verde-clara) e sem musgo.
    const paint = naturalTerrain({
        chip: 0.4,
        damp: (p) => {
            p.op('at', nodes.math.split3, { v: 's.world_position' });
            p.op('off', nodes.math.abs, { x: 'at.x' });
            p.op('far', nodes.math.smoothstep, {
                edge0: `${p.op('far0', nodes.math.value.with({ value: 0.7 }))}.value`,
                edge1: `${p.op('far1', nodes.math.value.with({ value: 2.6 }))}.value`,
                x: 'off.value',
            });
            return `${p.op('near', nodes.map.range.with({ in_min: 0, in_max: 1, out_min: 1, out_max: 0 }), { x: 'far.value' })}.value`;
        },
        submerged: (p) =>
            `${p.op('below', nodes.map.range.with({ in_min: -0.6, in_max: -0.35, out_min: 1, out_max: 0 }), { x: 'at.y' })}.value`,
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
        appearance: {
            sprayColor: [0.95, 0.97, 1, 1],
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
