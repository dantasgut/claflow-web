// O capim e as pedras sobre um terreno (spec 050 do motor), pelo Grafo de Geometria: uma grade levada ao chão por um
// raio vertical contra a geometria do terreno, pontos distribuídos sobre ela por regras (o capim no plano e no seco, em
// tufos; as pedras no leito e nas encostas), e as cópias de uma peça em cada ponto realizadas numa malha só — uma
// geometria repetida milhares de vezes, com tamanho e giro por ruído, que entra no desenho, na sombra e nos raios como
// qualquer malha. O terreno com rede de água leva no uv a marca do leito (1 no leito, de 1 a 0 pela margem). As formas
// das pedras são as de `naturalRocks` e a rocha delas a de `naturalMaterials`.
import {
    attributeInput,
    compareOps,
    GraphGeometry,
    graphArgument,
    instanceOnPoints,
    MaterialFunction,
    NodeGraph,
    nodes,
    SetGraph,
    StandardMaterial,
    storeAttribute,
    Transform,
    type Application,
} from 'clayflow/web';
import { riverPebble } from './naturalMaterials';
import { blockShape, pebbleShape, type RockShape } from './naturalRocks';

type Links = [string, string][];

/** Opções de `groundCover`. */
export interface GroundCoverOptions {
    /** O centro do trecho coberto, no plano (x, z). */
    readonly center: readonly [number, number];
    /** O lado do trecho coberto (m). Padrão 40. */
    readonly side?: number;
    /** A distância entre as lâminas de capim (m). Padrão 0,1. */
    readonly grassSpacing?: number;
    /** A distância entre as pedras (m). Padrão 1,3. */
    readonly rockSpacing?: number;
    /**
     * A parte dos pontos do trecho que o capim ocupa no máximo (as regras tiram o leito, o chão inclinado e os vãos
     * entre os tufos): dá a capacidade da malha realizada — memória de malha por cópia, no desenho e nos raios. Padrão
     * 0,8: nos trechos das cenas do vale o capim ocupa de 65 % a 72 % (medido: 124 922, 134 138 e 138 886 lâminas de
     * 193 600 pontos). Um trecho que passa disso perde as lâminas a mais, e o motor avisa (`graphCapacityExceeded`).
     */
    readonly grassFill?: number;
    /**
     * A parte dos pontos do trecho que as pedras ocupam no máximo. Padrão 0,125: nas cenas do vale, de 7 % a 8 %
     * (medido: 76, 79 e 91 pedras de 1146 pontos).
     */
    readonly rockFill?: number;
}

/** O trecho de grade levado ao chão do terreno `ground`, com a marca do leito guardada em cada ponto (`wet`). */
function patch(
    ground: GraphGeometry,
    center: readonly [number, number],
    side: number,
    samples: number,
): { nodes: Record<string, unknown>; links: Links; mesh: string } {
    const m = nodes.math;
    return {
        nodes: {
            grid: nodes.set.grid.with({ resolution: [samples, samples], size: [side, side] }),
            at: graphArgument('position'),
            centre: m.value3.with({ value: [center[0], 0, center[1]] }),
            world: m.add3,
            xyz: m.split3,
            high: m.value.with({ value: 2000 }),
            zero: m.value.with({ value: 0 }),
            minus: m.value.with({ value: -1 }),
            from: m.combine3,
            aim: m.combine3,
            hit: nodes.query.raycast(ground),
            reach: m.value.with({ value: 6000 }),
            hxyz: m.split3,
            lift: nodes.set.displace.with({ scale: 1 }),
            mark: m.split2,
            wet: storeAttribute('wet', 'f32', 'point', 'mesh'),
            normals: nodes.set.recomputeNormals,
        },
        links: [
            ['at.value', 'world.a'],
            ['centre.value', 'world.b'],
            // O raio sai no espaço local do grafo (o dono está no centro do trecho): o ponto da grade, do alto.
            ['at.value', 'xyz.v'],
            ['xyz.x', 'from.x'],
            ['high.value', 'from.y'],
            ['xyz.z', 'from.z'],
            ['zero.value', 'aim.x'],
            ['minus.value', 'aim.y'],
            ['zero.value', 'aim.z'],
            ['from.value', 'hit.origin'],
            ['aim.value', 'hit.direction'],
            ['reach.value', 'hit.reach'],
            ['hit.position', 'hxyz.v'],
            ['hxyz.y', 'lift.height'],
            ['grid.mesh', 'lift.mesh'],
            ['hit.uv', 'mark.v'],
            ['lift.mesh', 'wet.mesh'],
            ['mark.x', 'wet.value'],
            ['wet.mesh', 'normals.mesh'],
        ],
        mesh: 'normals.mesh',
    };
}

/** As regras comuns às cópias: a inclinação do chão, a marca do leito e os ruídos do sorteio. */
function sorting(): { nodes: Record<string, unknown>; links: Links } {
    const m = nodes.math;
    return {
        nodes: {
            n: graphArgument('normal'),
            up: m.split3,
            damp: attributeInput('wet', 'f32', 'point').with({}),
            lot: nodes.noise.value3.with({ scale: 31, seed: 21 }),
            clump: nodes.noise.fbm3.with({ scale: 0.35, seed: 27, octaves: 3 }),
            size_n: nodes.noise.value3.with({ scale: 23, seed: 33 }),
            turn_n: nodes.noise.value3.with({ scale: 29, seed: 47 }),
            pi: m.value.with({ value: Math.PI }),
            spin: m.mul,
        },
        links: [
            ['n.value', 'up.v'],
            ['at.value', 'lot.p'],
            ['world.value', 'clump.p'],
            ['at.value', 'size_n.p'],
            ['at.value', 'turn_n.p'],
            ['turn_n.value', 'spin.a'],
            ['pi.value', 'spin.b'],
        ],
    };
}

/**
 * Põe na cena o capim e as pedras do trecho `center` do terreno de geometria `ground` (a `GraphGeometry` do `terrain`).
 * A cena precisa da `RayScene` (o raio até o chão é uma consulta a ela).
 */
export function groundCover(app: Application, ground: GraphGeometry, options: GroundCoverOptions): void {
    const side = options.side ?? 40;
    const m = nodes.math;
    const greater = nodes.condition.compare.with({ op: compareOps.greater });
    const less = nodes.condition.compare.with({ op: compareOps.less });
    const origin = new Transform({ position: [options.center[0], 0, options.center[1], 1] });

    // O capim: lâminas de 24 cm (um cone de três lados) no chão plano e seco, em tufos.
    {
        const spacing = options.grassSpacing ?? 0.1;
        const samples = Math.min(513, Math.max(17, Math.round(side / (2 * spacing)) + 1));
        const base = patch(ground, options.center, side, samples);
        const sort = sorting();
        const copies = Math.ceil((options.grassFill ?? 0.8) * (side / spacing) ** 2);
        const graph = new NodeGraph({
            nodes: {
                ...base.nodes,
                ...sort.nodes,
                flat: greater,
                flat_k: m.value.with({ value: 0.8 }),
                dry: less,
                dry_k: m.value.with({ value: 0.12 }),
                tuft: greater,
                tuft_k: m.value.with({ value: -0.12 }),
                keep_a: m.mul,
                keep: m.mul,
                scatter: nodes.set.distributeSpaced.with({ per_triangle: 3, distance: spacing }),
                tall: m.add,
                tall_0: m.value.with({ value: 1 }),
                tall_v: m.mul,
                tall_k: m.value.with({ value: 0.6 }),
                sizes: m.combine3,
                lean: m.mul,
                lean_k: m.value.with({ value: 0.4 }),
                turns: m.combine3,
                blades: instanceOnPoints(),
                blade: nodes.set.cone.with({ radius: 0.016, height: 0.24, segments: 3 }),
                stand: nodes.set.transform.with({ translation: [0, 0.12, 0] }),
                real: nodes.set.realizeCopies.with({ piece: 0, max_copies: copies }),
                out: nodes.set.meshOutput,
            } as never,
            links: [
                ...base.links,
                ...sort.links,
                ['up.y', 'flat.a'],
                ['flat_k.value', 'flat.b'],
                ['damp.value', 'dry.a'],
                ['dry_k.value', 'dry.b'],
                ['clump.value', 'tuft.a'],
                ['tuft_k.value', 'tuft.b'],
                ['flat.value', 'keep_a.a'],
                ['dry.value', 'keep_a.b'],
                ['keep_a.value', 'keep.a'],
                ['tuft.value', 'keep.b'],
                [base.mesh, 'scatter.mesh'],
                ['keep.value', 'scatter.density'],
                ['size_n.value', 'tall_v.a'],
                ['tall_k.value', 'tall_v.b'],
                ['tall_0.value', 'tall.a'],
                ['tall_v.value', 'tall.b'],
                ['tall_0.value', 'sizes.x'],
                ['tall.value', 'sizes.y'],
                ['tall_0.value', 'sizes.z'],
                ['lot.value', 'lean.a'],
                ['lean_k.value', 'lean.b'],
                ['lean.value', 'turns.x'],
                ['spin.value', 'turns.y'],
                ['zero.value', 'turns.z'],
                ['scatter.points', 'blades.points'],
                ['sizes.value', 'blades.scale'],
                ['turns.value', 'blades.rotation'],
                ['blade.mesh', 'stand.mesh'],
                ['blades.instances', 'real.instances'],
                ['stand.mesh', 'real.piece'],
                ['real.mesh', 'out.mesh'],
            ],
        });
        app.world.insert(
            new SetGraph({ graph })
                .add(new GraphGeometry({ vertexCapacity: copies * 8, indexCapacity: copies * 6 * 3 }))
                .add(new StandardMaterial({ albedo: [0.17, 0.33, 0.07, 1], roughness: 0.75 }))
                .add(origin),
        );
    }

    // As pedras: quatro formas (dois seixos arredondados e dois blocos angulosos, de 22 cm de raio) — no leito e na
    // margem, e espalhadas pelo resto onde um ruído deixa —, cada cópia de um tamanho, girada e tombada; as cópias de
    // cada forma viram malha (`realizeCopies`) e as quatro malhas juntam-se numa só. O material dá a cada pedra a
    // rocha dela (`riverPebble('mixed')`).
    {
        const spacing = options.rockSpacing ?? 1.3;
        const samples = Math.min(257, Math.max(17, Math.round(side / spacing) + 1));
        const base = patch(ground, options.center, side, samples);
        const sort = sorting();
        const copies = Math.ceil((options.rockFill ?? 0.125) * (side / spacing) ** 2);
        const shapes: RockShape[] = [
            pebbleShape('round', { radius: 0.22, seed: 77, aspect: [1.15, 0.65, 0.9], segments: 16, rings: 10 }),
            pebbleShape('oval', { radius: 0.22, seed: 91, aspect: [1, 0.8, 1.25], lumps: 0.28, segments: 16, rings: 10 }),
            blockShape('slab', { radius: 0.22, seed: 5, aspect: [1.2, 0.65, 0.95], segments: 20, rings: 12 }),
            blockShape('wedge', { radius: 0.22, seed: 11, aspect: [1, 0.85, 1.3], planes: 8, segments: 20, rings: 12 }),
        ];
        // Cada forma fica com até a metade das cópias (o sorteio dá perto de um quarto a cada uma).
        const each = Math.ceil(copies / 2);
        const pieces: Record<string, unknown> = {};
        const joins: Links = [];
        let joined = '';
        shapes.forEach((shape, k) => {
            Object.assign(pieces, shape.nodes);
            pieces[`real${k}`] = nodes.set.realizeCopies.with({ piece: k, max_copies: each });
            joins.push(...shape.links, ['stones.instances', `real${k}.instances`], [shape.mesh, `real${k}.piece`]);
            if (k === 0) joined = 'real0.mesh';
            else {
                pieces[`join${k}`] = nodes.set.joinGeometry;
                joins.push([joined, `join${k}.a`], [`real${k}.mesh`, `join${k}.b`]);
                joined = `join${k}.mesh`;
            }
        });
        const graph = new NodeGraph({
            nodes: {
                ...base.nodes,
                ...sort.nodes,
                ...pieces,
                bed: greater,
                bed_k: m.value.with({ value: 0.35 }),
                rare: greater,
                rare_k: m.value.with({ value: 0.72 }),
                where: m.max,
                // Pedra solta não fica em paredão: só onde o chão é menos inclinado que uns 50°.
                rest: greater,
                rest_k: m.value.with({ value: 0.62 }),
                keep: m.mul,
                scatter: nodes.set.distributeSpaced.with({ per_triangle: 1, distance: spacing }),
                big: m.add,
                big_0: m.value.with({ value: 1.1 }),
                big_v: m.mul,
                big_k: m.value.with({ value: 0.9 }),
                sizes: m.combine3,
                // A forma: um ruído do lugar escolhe uma das quatro.
                form_n: nodes.noise.value3.with({ scale: 17, seed: 59 }),
                form: nodes.map.range.with({ in_min: -0.6, in_max: 0.6, out_min: 0, out_max: 3.999 }),
                // A pedra tomba até uns 25° para cada lado.
                tilt_k: m.value.with({ value: 0.45 }),
                tilt_x: m.mul,
                tilt_z: m.mul,
                turns: m.combine3,
                stones: instanceOnPoints().with({ align: 0 }),
                out: nodes.set.meshOutput,
            } as never,
            links: [
                ...base.links,
                ...sort.links,
                ...joins,
                ['damp.value', 'bed.a'],
                ['bed_k.value', 'bed.b'],
                ['lot.value', 'rare.a'],
                ['rare_k.value', 'rare.b'],
                ['bed.value', 'where.a'],
                ['rare.value', 'where.b'],
                ['up.y', 'rest.a'],
                ['rest_k.value', 'rest.b'],
                ['where.value', 'keep.a'],
                ['rest.value', 'keep.b'],
                [base.mesh, 'scatter.mesh'],
                ['keep.value', 'scatter.density'],
                ['size_n.value', 'big_v.a'],
                ['big_k.value', 'big_v.b'],
                ['big_0.value', 'big.a'],
                ['big_v.value', 'big.b'],
                ['big.value', 'sizes.x'],
                ['big.value', 'sizes.y'],
                ['big.value', 'sizes.z'],
                ['at.value', 'form_n.p'],
                ['form_n.value', 'form.x'],
                ['size_n.value', 'tilt_x.a'],
                ['tilt_k.value', 'tilt_x.b'],
                ['lot.value', 'tilt_z.a'],
                ['tilt_k.value', 'tilt_z.b'],
                ['tilt_x.value', 'turns.x'],
                ['spin.value', 'turns.y'],
                ['tilt_z.value', 'turns.z'],
                ['scatter.points', 'stones.points'],
                ['form.value', 'stones.piece'],
                ['sizes.value', 'stones.scale'],
                ['turns.value', 'stones.rotation'],
                [joined, 'out.mesh'],
            ],
        });
        app.world.insert(
            new SetGraph({ graph })
                .add(
                    new GraphGeometry({
                        vertexCapacity: each * shapes.reduce((n, shape) => n + shape.vertices, 0),
                        indexCapacity: each * shapes.reduce((n, shape) => n + shape.triangles, 0) * 3,
                    }),
                )
                .add(new StandardMaterial({ roughness: 0.9 }))
                .add(new MaterialFunction({ graph: riverPebble('mixed') }))
                .add(new Transform({ position: [options.center[0], 0, options.center[1], 1] })),
        );
    }
}
