// As formas das pedras das cenas de terreno (spec 050 do motor), pelo Grafo de Geometria: o seixo arredondado (uma
// esfera com calombos largos, achatada) e o bloco anguloso (a esfera cortada por planos de quebra: faces planas e
// arestas, depois a face áspera). Cada função devolve um trecho de grafo — os nós, as ligações e a saída da malha —,
// para uma peça própria (`rockGraph`) ou para dentro de um grafo maior (as cópias realizadas do `groundCover`).
import { graphArgument, NodeGraph, nodes } from 'clayflow/web';
import { mulberry32 } from './random';
import type { Link } from './naturalMaterials';

type Vec3 = readonly [number, number, number];

/** Um trecho de grafo de geometria que termina numa malha (`mesh`), com as contagens dela. */
export interface RockShape {
    readonly nodes: Record<string, unknown>;
    readonly links: Link[];
    readonly mesh: string;
    readonly vertices: number;
    readonly triangles: number;
}

/** Opções comuns das formas. */
export interface RockShapeOptions {
    /** O raio médio (m). Padrão 0,1. */
    readonly radius?: number;
    /** As proporções (x, y, z); y é a altura da pedra assentada. */
    readonly aspect?: Vec3;
    /** A semente da forma. */
    readonly seed?: number;
    /** As fatias e os anéis da esfera de partida. */
    readonly segments?: number;
    readonly rings?: number;
}

/**
 * O seixo: a esfera com calombos largos (`lumps`, a fração do raio; padrão 0,22) e uma ondulação menor, nas proporções
 * `aspect`. `tag` é o prefixo dos nós.
 */
export function pebbleShape(tag: string, options: RockShapeOptions & { lumps?: number } = {}): RockShape {
    const [segments, rings] = [options.segments ?? 20, options.rings ?? 12];
    const radius = options.radius ?? 0.1;
    const aspect = options.aspect ?? [1.1, 0.7, 0.9];
    const seed = options.seed ?? 77;
    const m = nodes.math;
    const id = (name: string): string => `${tag}_${name}`;
    return {
        nodes: {
            [id('ball')]: nodes.set.sphere.with({ radius: 1, segments, rings }),
            [id('at')]: graphArgument('position'),
            [id('wide')]: nodes.noise.fbm3.with({ scale: 0.8, seed, octaves: 2 }),
            [id('small')]: nodes.noise.fbm3.with({ scale: 2.6, seed: seed + 7, octaves: 2 }),
            [id('small_k')]: m.value.with({ value: 0.25 }),
            [id('small_h')]: m.mul,
            [id('height')]: m.add,
            [id('lumps')]: nodes.set.displace.with({ scale: options.lumps ?? 0.22 }),
            [id('size')]: nodes.set.transform.with({
                scale: [radius * aspect[0], radius * aspect[1], radius * aspect[2]],
            }),
            [id('normals')]: nodes.set.recomputeNormals,
        },
        links: [
            [`${id('at')}.value`, `${id('wide')}.p`],
            [`${id('at')}.value`, `${id('small')}.p`],
            [`${id('small')}.value`, `${id('small_h')}.a`],
            [`${id('small_k')}.value`, `${id('small_h')}.b`],
            [`${id('wide')}.value`, `${id('height')}.a`],
            [`${id('small_h')}.value`, `${id('height')}.b`],
            [`${id('ball')}.mesh`, `${id('lumps')}.mesh`],
            [`${id('height')}.value`, `${id('lumps')}.height`],
            [`${id('lumps')}.mesh`, `${id('size')}.mesh`],
            [`${id('size')}.mesh`, `${id('normals')}.mesh`],
        ],
        mesh: `${id('normals')}.mesh`,
        vertices: (segments + 1) * (rings + 1),
        triangles: 2 * segments * rings,
    };
}

/**
 * O bloco anguloso: cada vértice da esfera vai, na direção dele, até o mais próximo de `planes` planos de quebra
 * (padrão 10; as normais espalhadas pela esfera e a distância de cada um sorteadas pela semente) — o poliedro de faces
 * planas e arestas —, depois a face áspera (`rough`, a fração do raio; padrão 0,04), nas proporções `aspect`.
 */
export function blockShape(
    tag: string,
    options: RockShapeOptions & { planes?: number; rough?: number } = {},
): RockShape {
    const [segments, rings] = [options.segments ?? 32, options.rings ?? 20];
    const radius = options.radius ?? 0.1;
    const aspect = options.aspect ?? [1.1, 0.75, 0.9];
    const seed = options.seed ?? 5;
    const count = options.planes ?? 10;
    const m = nodes.math;
    const id = (name: string): string => `${tag}_${name}`;
    const random = mulberry32(seed);
    const all: Record<string, unknown> = {
        [id('ball')]: nodes.set.sphere.with({ radius: 1, segments, rings }),
        [id('at')]: graphArgument('position'),
        [id('dir')]: m.normalize,
        [id('least')]: m.value.with({ value: 0.06 }),
        [id('cut')]: nodes.set.setPosition,
        [id('to')]: m.scale3,
        [id('grit')]: nodes.noise.fbm3.with({ scale: 2.4, seed: seed + 3, octaves: 3 }),
        [id('face')]: nodes.set.displace.with({ scale: options.rough ?? 0.04 }),
        [id('size')]: nodes.set.transform.with({
            scale: [radius * aspect[0], radius * aspect[1], radius * aspect[2]],
        }),
        [id('normals')]: nodes.set.recomputeNormals,
    };
    const links: Link[] = [[`${id('at')}.value`, `${id('dir')}.v`]];
    // A distância até cada plano ao longo da direção do vértice: d / max(dir · n, mínimo); fica a menor.
    let nearest = '';
    for (let k = 0; k < count; k++) {
        // As normais: a espiral de Fibonacci na esfera, cada uma desviada ao acaso.
        const y = 1 - (2 * (k + 0.5)) / count;
        const ring = Math.sqrt(1 - y * y);
        const turn = k * Math.PI * (3 - Math.sqrt(5)) + random() * 6.28;
        const n = [
            ring * Math.cos(turn) + 0.5 * (random() - 0.5),
            y + 0.5 * (random() - 0.5),
            ring * Math.sin(turn) + 0.5 * (random() - 0.5),
        ];
        const length = Math.hypot(n[0]!, n[1]!, n[2]!);
        all[id(`n${k}`)] = m.value3.with({ value: n.map((v) => v / length) });
        all[id(`d${k}`)] = m.value.with({ value: 0.55 + 0.35 * random() });
        all[id(`dot${k}`)] = m.dot;
        all[id(`facing${k}`)] = m.max;
        all[id(`reach${k}`)] = m.div;
        links.push(
            [`${id('dir')}.value`, `${id(`dot${k}`)}.a`],
            [`${id(`n${k}`)}.value`, `${id(`dot${k}`)}.b`],
            [`${id(`dot${k}`)}.value`, `${id(`facing${k}`)}.a`],
            [`${id('least')}.value`, `${id(`facing${k}`)}.b`],
            [`${id(`d${k}`)}.value`, `${id(`reach${k}`)}.a`],
            [`${id(`facing${k}`)}.value`, `${id(`reach${k}`)}.b`],
        );
        if (nearest === '') nearest = `${id(`reach${k}`)}.value`;
        else {
            all[id(`near${k}`)] = m.min;
            links.push([nearest, `${id(`near${k}`)}.a`], [`${id(`reach${k}`)}.value`, `${id(`near${k}`)}.b`]);
            nearest = `${id(`near${k}`)}.value`;
        }
    }
    // Onde nenhum plano corta (a direção entre as normais), a pedra fica na esfera de raio 1,15.
    all[id('cap')] = m.value.with({ value: 1.15 });
    all[id('capped')] = m.min;
    links.push(
        [nearest, `${id('capped')}.a`],
        [`${id('cap')}.value`, `${id('capped')}.b`],
        [`${id('dir')}.value`, `${id('to')}.v`],
        [`${id('capped')}.value`, `${id('to')}.s`],
        [`${id('ball')}.mesh`, `${id('cut')}.mesh`],
        [`${id('to')}.value`, `${id('cut')}.position`],
        [`${id('at')}.value`, `${id('grit')}.p`],
        [`${id('cut')}.mesh`, `${id('face')}.mesh`],
        [`${id('grit')}.value`, `${id('face')}.height`],
        [`${id('face')}.mesh`, `${id('size')}.mesh`],
        [`${id('size')}.mesh`, `${id('normals')}.mesh`],
    );
    return {
        nodes: all,
        links,
        mesh: `${id('normals')}.mesh`,
        vertices: (segments + 1) * (rings + 1),
        triangles: 2 * segments * rings,
    };
}

/** O grafo de geometria de uma peça só: a forma e a saída da malha. */
export function rockGraph(shape: RockShape): NodeGraph {
    return new NodeGraph({
        nodes: { ...shape.nodes, out: nodes.set.meshOutput } as never,
        links: [...shape.links, [shape.mesh, 'out.mesh']],
    });
}
