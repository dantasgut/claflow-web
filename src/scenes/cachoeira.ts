// A cachoeira (spec 050 do motor), montada com o que o motor já tem: a rocha é um Grafo de Geometria (a grade, o
// deslocamento por regras e ruídos, as normais), as pedras e o capim são pontos distribuídos sobre ela e copiados como
// instâncias, a aparência é um grafo de material (a rocha em camadas, com musgo no úmido), e a água é fluido de
// partículas: uma torneira no alto do riacho, a queda de 3 m num nicho do paredão, o poço e a saída rio abaixo, com a
// espuma, o borrifo e as bolhas das partículas secundárias (o branco da queda). A rocha é colisor pela própria malha do
// grafo.
import {
    BoxEmitterShape,
    BoxGeometry,
    compareOps,
    DiffuseParticles,
    DiffuseMaterial,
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
    const bigH = op('big_h', m.mul, { a: big, b: value('big_k', 0.3) });
    const midH = op('mid_h', m.mul, { a: mid, b: value('mid_k', 0.12) });
    const fineH = op('fine_h', m.mul, { a: fine, b: value('fine_k', 0.025) });
    // O paredão de 3 m, com a linha dele irregular (anda 35 cm com o ruído médio).
    const ax = op('ax', m.abs, { x });
    // O nicho da queda: em volta de x = 0 o paredão recua 0,9 m (a água cai encaixada entre duas paredes).
    const niche = op('niche', m.mul, {
        a: op('in_niche', m.sub, {
            a: value('one', 1),
            b: op('niche_s', m.smoothstep, { edge0: value('n0', 0.4), edge1: value('n1', 0.95), x: ax }),
        }),
        b: value('niche_k', 0.9),
    });
    const zc = op('zc', m.add, {
        a: op('zn', m.add, { a: z, b: niche }),
        b: op('jag', m.mul, { a: mid, b: value('jag_k', 0.35) }),
    });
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
            dark: nodes.math.value3.with({ value: [0.2, 0.17, 0.14] }),
            pale: nodes.math.value3.with({ value: [0.52, 0.44, 0.34] }),
            band: nodes.map.range.with({ in_min: -0.35, in_max: 0.35 }),
            banded: nodes.math.mix3,
            shade: nodes.map.range.with({ in_min: -0.6, in_max: 0.6, out_min: 0.7, out_max: 1.15 }),
            tone: nodes.math.scale3,
            // A rocha úmida perto da água é mais escura (até 60% do tom a menos de 70 cm do eixo da queda e do riacho).
            wet: nodes.map.range.with({ in_min: 0, in_max: 1, out_min: 0.6, out_max: 1 }),
            // O fundo do poço, debaixo da água, é claro (a rocha lavada e a areia): a água fica verde-clara.
            bottom: nodes.map.range.with({ in_min: 0, in_max: 1, out_min: 0.9, out_max: 0 }),
            wash: nodes.math.add,
            toned: nodes.math.scale3,
            layer_relief: nodes.surface.solidRelief.with({ height: 30, level: 0.5 }),
            grit_relief: nodes.surface.solidRelief.with({ height: 2.5 }),
            relief: nodes.math.add3,
            bumped: nodes.surface.reliefNormal,
            stone: nodes.bsdf.diffuse.with({ roughness: 0.92 }),
            rough: nodes.closure.normal,
            up: nodes.math.split3,
            moss: nodes.bsdf.diffuse.with({ color: [0.1, 0.21, 0.045], roughness: 1 }),
            patch: nodes.noise.fbm3.with({ scale: 1.7, seed: 61, octaves: 4 }),
            // O musgo fica no úmido: perto do eixo da água (a queda e o riacho) cresce até na parede; longe, só no plano
            // e onde o ruído deixa; debaixo da água do poço, não (o fundo claro).
            at: nodes.math.split3,
            off: nodes.math.abs,
            far0: nodes.math.value.with({ value: 0.7 }),
            far1: nodes.math.value.with({ value: 2.6 }),
            far: nodes.math.smoothstep,
            damp: nodes.map.range.with({ in_min: 0, in_max: 1, out_min: 0.55, out_max: -0.1 }),
            flat_k: nodes.math.value.with({ value: 0.6 }),
            flat: nodes.math.mul,
            level0: nodes.math.add,
            level: nodes.math.add,
            mask0: nodes.map.range.with({ in_min: 0.72, in_max: 0.92 }),
            above0: nodes.math.value.with({ value: -0.6 }),
            above1: nodes.math.value.with({ value: -0.35 }),
            above: nodes.math.smoothstep,
            mask: nodes.math.mul,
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
            ['far.value', 'wet.x'],
            ['tone.value', 'toned.v'],
            ['above.value', 'bottom.x'],
            ['wet.value', 'wash.a'],
            ['bottom.value', 'wash.b'],
            ['wash.value', 'toned.s'],
            ['toned.value', 'stone.color'],
            ['stone.value', 'rough.c'],
            ['bumped.value', 'rough.normal'],
            ['s.normal', 'up.v'],
            ['s.world_position', 'patch.p'],
            ['s.world_position', 'at.v'],
            ['at.x', 'off.x'],
            ['off.value', 'far.x'],
            ['far0.value', 'far.edge0'],
            ['far1.value', 'far.edge1'],
            ['flat_k.value', 'flat.b'],
            ['above0.value', 'above.edge0'],
            ['above1.value', 'above.edge1'],
            ['far.value', 'damp.x'],
            ['up.y', 'flat.a'],
            ['flat.value', 'level0.a'],
            ['patch.value', 'level0.b'],
            ['level0.value', 'level.a'],
            ['damp.value', 'level.b'],
            ['level.value', 'mask0.x'],
            ['at.y', 'above.x'],
            ['mask0.value', 'mask.a'],
            ['above.value', 'mask.b'],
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
            .add(new StandardMaterial({ albedo: [0.2, 0.4, 0.08, 1], roughness: 0.8 }))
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
    // As secundárias não projetam sombra: com a sombra delas ligada, o paredão inteiro ficava na sombra depois que a
    // água caía (o borrifo ralo no ar fazia sombra cheia; ver o relato da cena).
    for (const part of white.attached) if (part instanceof DiffuseMaterial) part.castsShadow = false;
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
