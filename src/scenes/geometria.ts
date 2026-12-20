// A cena do Grafo de Geometria (spec 049 do motor): um chão por ruído com pedras nas encostas e a cor por altura — o mesmo
// exemplo do guia (`node-graphs.md`) e do caso `terreno` do smoke `geometryGraph`. O autor escreve o grafo (a grade, o ruído,
// o deslocamento, as normais, a distribuição das pedras onde o chão é inclinado, as cópias como instâncias) e o material
// (a rampa de cor pela altura); nenhum código de sombreamento.
import {
    compareOps,
    GraphGeometry,
    GraphInstances,
    graphArgument,
    InstanceRange,
    instanceOnPoints,
    instancesOutput,
    MaterialFunction,
    NodeGraph,
    nodes,
    SetGraph,
    SphereGeometry,
    StandardMaterial,
    Transform,
    type Application,
} from 'clayflow/web';
import type { Shot } from './catalog';
import { orbit, stageCamera, stageSun } from './support/stage';

function terrain(app: Application): void {
    const owner = new Transform();
    const rocks = new InstanceRange({ capacity: 4096, owner });
    const relief = new NodeGraph({
        nodes: {
            grid: nodes.set.grid.with({ resolution: [129, 129], size: [40, 40] }),
            at: graphArgument('position'),
            noise: nodes.noise.fbm3.with({ scale: 0.1, seed: 3, octaves: 4 }),
            lift: nodes.set.displace.with({ scale: 4 }),
            normals: nodes.set.recomputeNormals,
            n: graphArgument('normal'),
            ny: nodes.math.split3,
            flat: nodes.math.value.with({ value: 0.85 }),
            steep: nodes.condition.compare.with({ op: compareOps.less }),
            scatter: nodes.set.distributeSpaced.with({ per_triangle: 1, distance: 0.8 }),
            copies: instanceOnPoints(),
            ground: nodes.set.meshOutput,
            stones: instancesOutput(1),
        },
        links: [
            ['at.value', 'noise.p'],
            ['noise.value', 'lift.height'],
            ['grid.mesh', 'lift.mesh'],
            ['lift.mesh', 'normals.mesh'],
            ['normals.mesh', 'ground.mesh'],
            ['n.value', 'ny.v'],
            ['ny.y', 'steep.a'],
            ['flat.value', 'steep.b'],
            ['normals.mesh', 'scatter.mesh'],
            ['steep.value', 'scatter.density'],
            ['scatter.points', 'copies.points'],
            ['copies.instances', 'stones.instances'],
        ],
    });
    const paint = new NodeGraph({
        nodes: {
            s: nodes.input.surfaceSample(),
            y: nodes.math.split3,
            c: nodes.color.ramp4.with({
                stop0: [0.2, 0.4, 0.1, -1],
                stop1: [0.5, 0.4, 0.2, 0],
                stop2: [0.5, 0.5, 0.5, 1],
                stop3: [1, 1, 1, 2],
            }),
            out: nodes.output.surfaceParams,
        },
        links: [
            ['s.world_position', 'y.v'],
            ['y.y', 'c.t'],
            ['c.color', 'out.base_color'],
        ],
        output: 'out.value',
    });
    app.world.insert(
        new SetGraph({ graph: relief })
            .add(new GraphGeometry({ vertexCapacity: 129 * 129, indexCapacity: 2 * 128 * 128 * 3 }))
            .add(new GraphInstances([rocks]))
            .add(new StandardMaterial({ roughness: 0.9 }))
            .add(new MaterialFunction({ graph: paint }))
            .add(owner),
    );
    app.world.insert(
        new SphereGeometry({ radius: 0.25 })
            .add(new StandardMaterial())
            .add(new Transform())
            .add(rocks),
    );
}

export const GEOMETRY_SHOTS: Record<string, Shot> = {
    // O chão e as pedras de um grafo de geometria, vistos de uma câmera que gira.
    'terreno-grafo': {
        frames: 600,
        build(app) {
            stageSun(app, [-0.4, -1, -0.3], 3);
            terrain(app);
            const move = stageCamera(app, 0.9, [0, 18, 30], [0, 0, 0], 300);
            return orbit(move, [0, 0, 0], 32, 14, 900);
        },
    },
};
