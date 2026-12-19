// As cenas de física do catálogo (specs 045 e 046 do motor): as formas de colisão, a pilha, os corpos rápidos, a malha
// como colisor, as juntas, o corpo articulado, a haste, a casca, o plástico, a ruptura, o granular e o corpo mole com
// o rígido. Cada corpo é montado pelo caminho de autoria, com as opções dos smokes do motor (`bodyTypes`, `mechanics`,
// `joints`, `shapePairs`, `stacking`, `fastBodies`, `meshCollider`). O palco é o de `support/stage.ts`.
import {
    ArticulatedBody,
    BoxGeometry,
    Cloth,
    fillPositions,
    GranularBody,
    GravityField,
    JointConstraint,
    MechanicalMaterial,
    MeshCollider,
    MeshGeometry,
    ParticlePhysics,
    PointSpriteMaterial,
    RigidBody,
    Rod,
    SoftBody,
    SphereGeometry,
    SpringConstraint,
    StandardMaterial,
    Transform,
    type Application,
    type MechanicalMaterialOptions,
    type RigidBodyDomainOptions,
    type RigidBodyPart,
    type RigidBodyPartShape,
    type RigidBodyShape,
} from 'clayflow/web';
import type { Shot } from './catalog';
import { orbit, stageCamera, stageFloor, stageSun, type Vec3 } from './support/stage';

type Quat = readonly [number, number, number, number];
type Color = readonly [number, number, number];

/** As cores dos corpos: uma por corpo, bem diferentes entre si. */
const COLORS: readonly Color[] = [
    [0.85, 0.05, 0.05],
    [0.05, 0.25, 0.85],
    [0.9, 0.6, 0.0],
    [0.05, 0.55, 0.15],
    [0.9, 0.3, 0.0],
    [0.45, 0.1, 0.7],
    [0.0, 0.55, 0.6],
    [0.85, 0.1, 0.45],
];
const GRAY: Color = [0.25, 0.25, 0.28];
const color = (k: number): Color => COLORS[k % COLORS.length]!;

/** O material de desenho de um corpo. */
const paint = (c: Color, doubleSided = false): StandardMaterial =>
    new StandardMaterial({ albedo: [c[0], c[1], c[2], 1], roughness: 0.6, doubleSided });

/** As partículas de um corpo desenhadas como esferas de raio `radius`, com sombra. */
function beads(c: Color, radius: number): PointSpriteMaterial {
    const material = new PointSpriteMaterial({ color: [c[0], c[1], c[2], 1], radius });
    material.castsShadow = true;
    return material;
}

/** A rotação de `angle` radianos em volta de z e em volta de x. */
const rotZ = (angle: number): Quat => [0, 0, Math.sin(angle / 2), Math.cos(angle / 2)];
const rotX = (angle: number): Quat => [Math.sin(angle / 2), 0, 0, Math.cos(angle / 2)];

/** A gravidade e o chão físico: uma caixa parada com o topo em y = 0 (o piso desenhado é o do palco). */
function world(app: Application, half = 20): void {
    app.world.insert(new GravityField({ acceleration: [0, -9.81, 0, 0] }));
    app.world.insert(
        new RigidBody({
            shape: 'box',
            motion: 'static',
            halfExtents: [half, 0.5, half],
            position: [0, -0.5, 0],
        }),
    );
}

/** Um material mecânico já na cena (ele entra antes dos corpos que o usam). */
function matter(app: Application, options: MechanicalMaterialOptions): MechanicalMaterial {
    const material = new MechanicalMaterial(options);
    app.world.insert(material);
    return material;
}

// ── As malhas de desenho das formas (o motor tem geometria pronta só de esfera, caixa e plano) ──

/** Os triângulos soltos (9 números cada) virados para fora de `center`; os de área zero saem. */
function oriented(triangles: readonly number[], center: Vec3 = [0, 0, 0]): number[] {
    const out: number[] = [];
    for (let t = 0; t + 8 < triangles.length; t += 9) {
        const [a, b, c] = [0, 3, 6].map((k) => triangles.slice(t + k, t + k + 3));
        const u = [0, 1, 2].map((k) => b![k]! - a![k]!);
        const v = [0, 1, 2].map((k) => c![k]! - a![k]!);
        const n = [
            u[1]! * v[2]! - u[2]! * v[1]!,
            u[2]! * v[0]! - u[0]! * v[2]!,
            u[0]! * v[1]! - u[1]! * v[0]!,
        ];
        if (Math.hypot(...n) < 1e-12) continue;
        let side = 0;
        for (let k = 0; k < 3; k++)
            side += n[k]! * ((a![k]! + b![k]! + c![k]!) / 3 - center[k]!);
        out.push(...a!, ...(side > 0 ? [...b!, ...c!] : [...c!, ...b!]));
    }
    return out;
}

/** A forma de revolução em volta de y do perfil `[raio, altura]`, em `segments` gomos. */
function revolve(profile: readonly (readonly [number, number])[], segments = 24): number[] {
    const out: number[] = [];
    const at = (j: number, i: number): number[] => {
        const angle = (2 * Math.PI * i) / segments;
        const [r, y] = profile[j]!;
        return [r * Math.cos(angle), y, r * Math.sin(angle)];
    };
    for (let i = 0; i < segments; i++)
        for (let j = 0; j + 1 < profile.length; j++) {
            const [a, b, c, d] = [at(j, i), at(j, i + 1), at(j + 1, i + 1), at(j + 1, i)];
            out.push(...a, ...b, ...c, ...a, ...c, ...d);
        }
    return oriented(out);
}

/** O arco de raio `r` de `from` a `to` radianos (do equador), com o centro na altura `y`. */
const arc = (r: number, from: number, to: number, y: number): [number, number][] =>
    Array.from({ length: 9 }, (_, k) => {
        const a = from + ((to - from) * k) / 8;
        return [r * Math.cos(a), y + r * Math.sin(a)];
    });

/** A caixa de meias medidas `half` em triângulos soltos. */
function boxSoup(half: Vec3): number[] {
    const out: number[] = [];
    for (let axis = 0; axis < 3; axis++)
        for (const side of [-1, 1]) {
            const corner = (su: number, sv: number): number[] => {
                const p = [0, 0, 0];
                p[axis] = side * half[axis]!;
                p[(axis + 1) % 3] = su * half[(axis + 1) % 3]!;
                p[(axis + 2) % 3] = sv * half[(axis + 2) % 3]!;
                return p;
            };
            const [a, b, c, d] = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
            out.push(...a, ...b, ...c, ...a, ...c, ...d);
        }
    return oriented(out);
}

/** Os triângulos de uma forma convexa, com o centro em `center` (sem orientação própria). */
function partSoup(part: RigidBodyPartShape, center: Vec3 = [0, 0, 0]): number[] {
    const half = Math.PI / 2;
    let local: number[];
    switch (part.shape) {
        case 'sphere':
            local = revolve(arc(part.radius, -half, half, 0));
            break;
        case 'box':
            local = boxSoup(part.halfExtents);
            break;
        case 'capsule':
            local = revolve([
                ...arc(part.radius, -half, 0, -part.halfHeight),
                ...arc(part.radius, 0, half, part.halfHeight),
            ]);
            break;
        case 'cylinder':
            local = revolve(prismProfile(part.radius, part.halfHeight));
            break;
        case 'cone':
            local = revolve([
                [0, -part.halfHeight],
                [part.radius, -part.halfHeight],
                [0, part.halfHeight],
            ]);
            break;
        case 'convex':
            throw new Error('fisica: o casco convexo recebe a geometria de desenho à parte.');
    }
    return local.map((v, k) => v + center[k % 3]!);
}

/** O perfil de um cilindro (ou de um prisma, com poucos gomos) de raio `r` e meia altura `h`. */
const prismProfile = (r: number, h: number): [number, number][] => [
    [0, -h],
    [r, -h],
    [r, h],
    [0, h],
];

/** A malha de desenho de triângulos soltos: um vértice por canto, a normal da face. */
function soupGeometry(triangles: ArrayLike<number>): MeshGeometry {
    return new MeshGeometry({
        positions: triangles,
        indices: Array.from({ length: triangles.length / 3 }, (_, i) => i),
    });
}

/** A geometria de desenho da forma de um corpo rígido, no referencial da forma (o da entidade). */
function geometryOf(shape: RigidBodyShape): SphereGeometry | BoxGeometry | MeshGeometry {
    switch (shape.shape) {
        case 'sphere':
            return new SphereGeometry({ radius: shape.radius });
        case 'box':
            return new BoxGeometry({ size: shape.halfExtents.map((h) => 2 * h) });
        case 'compound':
            return soupGeometry(
                shape.parts.flatMap((p: RigidBodyPart) => partSoup(p, p.center ?? [0, 0, 0])),
            );
        case 'mesh':
            return soupGeometry(shape.triangles);
        default:
            return soupGeometry(partSoup(shape));
    }
}

/** O que acompanha um corpo rígido: a geometria (se não é a da forma), a velocidade e o giro iniciais. */
interface Look {
    readonly geometry?: MeshGeometry;
    readonly velocity?: Vec3;
    readonly spin?: Vec3;
}

/** O corpo rígido com a geometria e a cor, ainda fora da cena (os elos de um articulado entram com ele). */
function dressed(options: RigidBodyDomainOptions, c: Color, look: Look = {}): RigidBody {
    const body = new RigidBody(options);
    // A velocidade inicial vai no dado do corpo antes de ele entrar (como no smoke `fastBodies`).
    const data = body.data as { vel: number[]; omega: number[] };
    if (look.velocity !== undefined) data.vel = [...look.velocity, 0];
    if (look.spin !== undefined) data.omega = [...look.spin, 0];
    body.add(look.geometry ?? geometryOf(options)).add(paint(c));
    return body;
}

/** O corpo rígido desenhado, já na cena. */
function rigid(app: Application, options: RigidBodyDomainOptions, c: Color, look: Look = {}): RigidBody {
    const body = dressed(options, c, look);
    app.world.insert(body);
    return body;
}

/** Uma caixa só de desenho (um poste, um trilho): não colide. */
function prop(app: Application, size: Vec3, position: Vec3, rotation: Quat = [0, 0, 0, 1]): void {
    app.world.insert(
        new BoxGeometry({ size: [...size] })
            .add(paint(GRAY))
            .add(new Transform({ position: [...position, 1], rotation: [...rotation] })),
    );
}

// ── As malhas dos corpos moles ──

/** O bloco de `nx × ny × nz` células de lado `h` com o canto em `origin`: os nós, os tetraedros e a casca. */
function gridMesh(
    nx: number,
    ny: number,
    nz: number,
    h: number,
    origin: Vec3,
): { position: number[]; tetrahedra: number[]; skin: number[] } {
    const id = (x: number, y: number, z: number): number => x + (nx + 1) * (y + (ny + 1) * z);
    const position: number[] = [];
    for (let z = 0; z <= nz; z++)
        for (let y = 0; y <= ny; y++)
            for (let x = 0; x <= nx; x++)
                position.push(origin[0] + x * h, origin[1] + y * h, origin[2] + z * h);
    // Seis tetraedros por célula (os mesmos do `cubeMesh` dos smokes do motor).
    const tetrahedra: number[] = [];
    for (let z = 0; z < nz; z++)
        for (let y = 0; y < ny; y++)
            for (let x = 0; x < nx; x++)
                for (const order of [
                    [0, 1, 2],
                    [0, 2, 1],
                    [1, 0, 2],
                    [1, 2, 0],
                    [2, 0, 1],
                    [2, 1, 0],
                ]) {
                    const p = [x, y, z];
                    tetrahedra.push(id(p[0]!, p[1]!, p[2]!));
                    for (const axis of order) {
                        p[axis]!++;
                        tetrahedra.push(id(p[0]!, p[1]!, p[2]!));
                    }
                }
    // A casca: os quadrados das seis faces, anti-horários vistos de fora.
    const skin: number[] = [];
    const n = [nx, ny, nz];
    for (let a = 0; a < 3; a++) {
        const [u, v] = [(a + 1) % 3, (a + 2) % 3];
        for (const s of [0, n[a]!])
            for (let i = 0; i < n[u]!; i++)
                for (let j = 0; j < n[v]!; j++) {
                    const at = (di: number, dj: number): number => {
                        const p = [0, 0, 0];
                        p[a] = s;
                        p[u] = i + di;
                        p[v] = j + dj;
                        return id(p[0]!, p[1]!, p[2]!);
                    };
                    const [p00, p10, p11, p01] = [at(0, 0), at(1, 0), at(1, 1), at(0, 1)];
                    skin.push(
                        ...(s > 0
                            ? [p00, p10, p11, p00, p11, p01]
                            : [p00, p11, p10, p00, p01, p11]),
                    );
                }
    }
    return { position, tetrahedra, skin };
}

/** A massa de cada nó pela densidade (um quarto de cada tetraedro de volume h³/6 em volta dele). */
function lumped(mesh: { position: number[]; tetrahedra: number[] }, h: number, density: number): number[] {
    const mass = new Array<number>(mesh.position.length / 3).fill(0);
    for (const node of mesh.tetrahedra) mass[node]! += (density * h * h * h) / 24;
    return mass;
}

/** O corpo mole de tetraedros desenhado como malha (a casca dele), já na cena. */
function softBlock(
    app: Application,
    mesh: ReturnType<typeof gridMesh>,
    solver: 'FEM' | 'XPBD',
    material: MechanicalMaterial,
    c: Color,
): SoftBody {
    const body = new SoftBody({
        solver,
        position: mesh.position,
        tetrahedra: mesh.tetrahedra,
        material,
        surface: { triangles: mesh.skin },
    });
    app.world.insert(body.add(paint(c)).add(new Transform()));
    return body;
}

/** A folha de `n × n` quadrados de lado `h` no plano xz, centrada em (`cx`, `y`, `cz`). */
function sheet(n: number, h: number, cx: number, y: number, cz: number): { position: number[]; triangles: number[] } {
    const position: number[] = [];
    const triangles: number[] = [];
    for (let j = 0; j <= n; j++)
        for (let i = 0; i <= n; i++) position.push(cx + (i - n / 2) * h, y, cz + (j - n / 2) * h);
    for (let j = 0; j < n; j++)
        for (let i = 0; i < n; i++) {
            const a = i + (n + 1) * j;
            const [b, c, d] = [a + 1, a + n + 1, a + n + 2];
            triangles.push(a, c, b, b, c, d);
        }
    return { position, triangles };
}

/** Um retângulo (dois triângulos) de cantos `a, b, c, d` em volta, virado para `out`. */
function quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3, out: Vec3): number[] {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const front =
        (u[1]! * v[2]! - u[2]! * v[1]!) * out[0]
            + (u[2]! * v[0]! - u[0]! * v[2]!) * out[1]
            + (u[0]! * v[1]! - u[1]! * v[0]!) * out[2]
        > 0;
    return front ? [...a, ...b, ...c, ...a, ...c, ...d] : [...a, ...c, ...b, ...a, ...d, ...c];
}

/**
 * A bacia (a do smoke `meshCollider`): um bloco de `±o` por `rim` de altura, com uma cavidade de `±i` aberta em cima e
 * o fundo em `top`. Uma superfície fechada só, côncava.
 */
function basin(o: number, i: number, rim: number, top: number): number[] {
    const t = quad([-o, 0, -o], [o, 0, -o], [o, 0, o], [-o, 0, o], [0, -1, 0]);
    for (const [sx, sz] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
    ] as const) {
        // Os dois cantos da parede do lado (sx, sz).
        const [ax, az] = [sx !== 0 ? sx : -1, sz !== 0 ? sz : -1];
        const [bx, bz] = [sx !== 0 ? sx : 1, sz !== 0 ? sz : 1];
        t.push(
            // A parede de fora, a de dentro (virada para a cavidade) e a borda de cima.
            ...quad([ax * o, 0, az * o], [bx * o, 0, bz * o], [bx * o, rim, bz * o], [ax * o, rim, az * o], [sx, 0, sz]),
            ...quad([ax * i, top, az * i], [bx * i, top, bz * i], [bx * i, rim, bz * i], [ax * i, rim, az * i], [-sx, 0, -sz]),
            ...quad([ax * o, rim, az * o], [bx * o, rim, bz * o], [bx * i, rim, bz * i], [ax * i, rim, az * i], [0, 1, 0]),
        );
    }
    t.push(...quad([-i, top, -i], [i, top, -i], [i, top, i], [-i, top, i], [0, 1, 0]));
    return t;
}

/**
 * O boneco do smoke `mechanics` (caso `articulado`): tronco, cabeça, dois braços e duas pernas; esféricas no pescoço e
 * nos ombros, dobradiças nos quadris. Os pés em `origin`, inclinado `tilt` radianos em volta de x.
 */
function puppet(app: Application, origin: Vec3, tilt: number, first: number): void {
    const at = (x: number, y: number): Vec3 => [
        origin[0] + x,
        origin[1] + Math.cos(tilt) * (y - 0.37),
        origin[2] + Math.sin(tilt) * (y - 0.37),
    ];
    const rotation = rotX(tilt);
    const limb = (x: number, y: number, radius: number, halfHeight: number, mass: number, k: number): RigidBody =>
        dressed({ shape: 'capsule', radius, halfHeight, position: at(x, y), rotation, mass }, color(first + k));
    app.world.insert(
        new ArticulatedBody({
            links: [
                dressed(
                    { shape: 'box', halfExtents: [0.1, 0.15, 0.06], position: at(0, 1.0), rotation, mass: 20 },
                    color(first),
                ),
                dressed({ shape: 'sphere', radius: 0.08, position: at(0, 1.24), rotation, mass: 4 }, color(first + 1)),
                limb(-0.14, 0.98, 0.03, 0.12, 3, 2),
                limb(0.14, 0.98, 0.03, 0.12, 3, 2),
                limb(-0.06, 0.6, 0.04, 0.18, 8, 3),
                limb(0.06, 0.6, 0.04, 0.18, 8, 3),
            ],
            joints: [
                { a: 0, b: 1, kind: 'ball', anchor: at(0, 1.16) },
                { a: 0, b: 2, kind: 'ball', anchor: at(-0.14, 1.13) },
                { a: 0, b: 3, kind: 'ball', anchor: at(0.14, 1.13) },
                { a: 0, b: 4, kind: 'hinge', anchor: at(-0.06, 0.84), axis: [1, 0, 0] },
                { a: 0, b: 5, kind: 'hinge', anchor: at(0.06, 0.84), axis: [1, 0, 0] },
            ],
        }),
    );
}

/**
 * O palco dos grãos (o `grainStage` do smoke `mechanics`): a gravidade, o domínio das partículas de 1 cm em volta da
 * origem (1 m × 0,55 m × 1 m) e o chão rígido parado com o topo em y = 0. Com o domínio mais largo a areia escorreu
 * como líquido; fica o do smoke.
 */
function grainStage(app: Application): ParticlePhysics {
    app.world.insert(new GravityField({ acceleration: [0, -9.81, 0, 0] }));
    const physics = new ParticlePhysics({
        particleSpacing: 0.01,
        domainMin: [-0.5, -0.05, -0.5],
        domainMax: [0.5, 0.5, 0.5],
    });
    app.world.insert(physics);
    app.world.insert(
        new RigidBody({ shape: 'box', motion: 'static', halfExtents: [0.6, 0.05, 0.6], position: [0, -0.05, 0] }),
    );
    return physics;
}

/** Um número entre −1 e 1 que só depende de `k` (as posições espalhadas sem sorteio). */
const scatter = (k: number, seed: number): number => 2 * ((k * seed) % 1) - 1;

export const PHYSICS_SHOTS: Record<string, Shot> = {
    'formas-colisao': {
        frames: 300,
        build(app) {
            // Uma de cada forma do corpo rígido (spec 046): esfera, caixa, cápsula, cilindro, cone, casco convexo (um
            // prisma de seis lados) e composição (um T de duas caixas).
            world(app);
            stageSun(app);
            stageFloor(app, 24);
            const prism = revolve(prismProfile(0.28, 0.2), 6);
            const shapes: readonly { shape: RigidBodyShape; hull?: boolean }[] = [
                { shape: { shape: 'sphere', radius: 0.28 } },
                { shape: { shape: 'box', halfExtents: [0.28, 0.2, 0.22] } },
                { shape: { shape: 'capsule', radius: 0.16, halfHeight: 0.24 } },
                { shape: { shape: 'cylinder', radius: 0.22, halfHeight: 0.2 } },
                { shape: { shape: 'cone', radius: 0.26, halfHeight: 0.26 } },
                // O casco: os doze cantos do prisma (os mesmos pontos da malha de desenho).
                { shape: { shape: 'convex', points: prismPoints(0.28, 0.2) }, hull: true },
                {
                    shape: {
                        shape: 'compound',
                        parts: [
                            { shape: 'box', halfExtents: [0.3, 0.07, 0.07], center: [0, 0.25, 0] },
                            { shape: 'box', halfExtents: [0.07, 0.25, 0.07], center: [0, -0.07, 0] },
                        ],
                    },
                },
            ];
            // Em fila, de frente para a câmera, soltas de pouca altura e pouco inclinadas: cada uma assenta onde caiu.
            shapes.forEach((s, k) => {
                rigid(
                    app,
                    {
                        ...s.shape,
                        mass: 2,
                        position: [(k - 3) * 0.75, 0.7 + 0.12 * k, 0],
                        rotation: rotZ(0.25 + 0.1 * k),
                    },
                    color(k),
                    s.hull === true ? { geometry: soupGeometry(prism) } : {},
                );
            });
            stageCamera(app, 0.7, [0, 1.5, 4.9], [0, 0.35, 0]);
            return () => undefined;
        },
    },
    pilha: {
        frames: 480,
        build(app) {
            // Um muro de tijolos em fiadas desencontradas, que fica de pé (smoke `stacking`), e uma esfera pesada que
            // chega rolando depois de pouco mais de 1 s e o derruba.
            world(app);
            stageSun(app);
            stageFloor(app, 40);
            for (let row = 0; row < 7; row++)
                for (let col = 0; col < 5; col++)
                    rigid(
                        app,
                        {
                            shape: 'box',
                            halfExtents: [0.15, 0.15, 0.3],
                            mass: 2,
                            position: [0, 0.15 + 0.3 * row, (col - 2 + (row % 2) * 0.5) * 0.61],
                        },
                        color(row + col),
                    );
            const [radius, speed] = [0.4, 7];
            rigid(
                app,
                {
                    shape: 'sphere',
                    radius,
                    mass: 60,
                    position: [-9, radius, 0.15],
                    linearDamping: 0,
                    angularDamping: 0,
                },
                [0.15, 0.15, 0.17],
                // Já rolando: o giro que casa com a velocidade.
                { velocity: [speed, 0, 0], spin: [0, 0, -speed / radius] },
            );
            stageCamera(app, 0.8, [4.5, 2.6, 6.5], [-0.8, 0.9, 0]);
            return () => undefined;
        },
    },
    'corpos-rapidos': {
        frames: 360,
        build(app) {
            // Esferas de 16 cm a 40, 70 e 100 m/s (até 1,7 m por quadro) contra uma parede de 4 cm: o contato contínuo
            // (smoke `fastBodies`) não deixa nenhuma passar. Elas partem de longe e chegam uma a cada 0,5 s, a partir de
            // 1 s, num arco que chega à parede na altura de saída; batem e caem do lado de cá.
            world(app);
            stageSun(app);
            stageFloor(app, 30);
            const wall = 2;
            rigid(
                app,
                { shape: 'box', motion: 'static', halfExtents: [0.02, 1.0, 1.2], position: [wall, 1.0, 0] },
                [0.2, 0.5, 0.85],
            );
            for (let k = 0; k < 9; k++) {
                const time = 1 + 0.5 * k;
                const speed = [40, 70, 100][k % 3]!;
                rigid(
                    app,
                    {
                        shape: 'sphere',
                        radius: 0.08,
                        mass: 0.5,
                        restitution: 0.05,
                        rollingFriction: 0.03,
                        linearDamping: 0,
                        position: [wall - 0.1 - speed * time, 0.5 + 0.3 * (k % 4), -0.8 + 0.2 * k],
                    },
                    color(k),
                    { velocity: [speed, (9.81 * time) / 2, 0] },
                );
            }
            stageCamera(app, 0.8, [0.4, 1.5, 4.3], [1.3, 0.8, 0]);
            return () => undefined;
        },
    },
    'malha-colisor': {
        frames: 480,
        build(app) {
            // Esferas, caixas e cápsulas caem numa bacia côncava que é um colisor de malha parado, com o contato pelos
            // triângulos (smoke `meshCollider`). A malha desenhada é a mesma lista de triângulos, noutra entidade.
            world(app);
            stageSun(app);
            stageFloor(app, 24);
            const triangles = basin(1.0, 0.8, 0.7, 0.15);
            app.world.insert(new MeshCollider({ triangles, contact: 'triangles' }).add(new Transform()));
            app.world.insert(soupGeometry(triangles).add(paint([0.55, 0.5, 0.42])).add(new Transform()));
            const shapes: readonly RigidBodyPartShape[] = [
                { shape: 'sphere', radius: 0.13 },
                { shape: 'box', halfExtents: [0.12, 0.12, 0.12] },
                { shape: 'capsule', radius: 0.08, halfHeight: 0.14 },
            ];
            for (let k = 0; k < 16; k++)
                rigid(
                    app,
                    {
                        ...shapes[k % 3]!,
                        mass: 1,
                        // Dois deles caem na borda; os outros, dentro da cavidade.
                        position: [
                            k % 8 === 7 ? 0.9 : 0.5 * scatter(k, 0.618),
                            1.2 + 0.35 * k,
                            0.5 * scatter(k, 0.381),
                        ],
                        rotation: rotZ(0.7 * k),
                    },
                    color(k),
                );
            return orbit(stageCamera(app, 0.8, [0, 2.8, 3.6], [0, 0.4, 0]), [0, 0.4, 0], 3.6, 2.4, 960);
        },
    },
    juntas: {
        frames: 480,
        build(app) {
            // Os quatro tipos de junta e a mola (smoke `joints`), da esquerda para a direita: uma corrente de esferas em
            // juntas esféricas; uma barra em dobradiça com limite; uma barra em dobradiça com motor; uma caixa num
            // trilho inclinado (deslizante com limite); uma caixa pendurada numa mola.
            world(app);
            stageSun(app);
            stageFloor(app, 24);
            const free = { linearDamping: 0, angularDamping: 0 } as const;
            // O apoio: um corpo de massa zero prende a junta ao mundo.
            const pin = (position: Vec3): RigidBody =>
                rigid(app, { shape: 'sphere', radius: 0.06, mass: 0, position }, GRAY);
            // A corrente: cada esfera gira em volta do centro da anterior; começa na horizontal.
            let previous = pin([-2.9, 1.75, 0]);
            for (let k = 0; k < 4; k++) {
                const bob = rigid(
                    app,
                    { shape: 'sphere', radius: 0.14, mass: 1, position: [-2.56 + 0.34 * k, 1.75, 0], ...free },
                    color(k),
                );
                app.world.insert(
                    new JointConstraint({ a: previous, b: bob, kind: 'ball', anchor: [-2.9 + 0.34 * k, 1.75, 0] }),
                );
                previous = bob;
            }
            // As duas barras presas pela ponta, eixo z: uma cai até o limite de 1 rad, a outra gira pelo motor.
            const bar = (
                x: number,
                k: number,
                joint: { limits?: readonly [number, number]; motor?: { speed: number; maxForce: number } },
            ): void => {
                const base = pin([x, 1.3, 0]);
                const body = rigid(
                    app,
                    { shape: 'box', halfExtents: [0.4, 0.07, 0.07], mass: 1, position: [x + 0.4, 1.3, 0], ...free },
                    color(k),
                );
                app.world.insert(
                    new JointConstraint({ a: base, b: body, kind: 'hinge', anchor: [x, 1.3, 0], axis: [0, 0, 1], ...joint }),
                );
            };
            bar(-1.35, 4, { limits: [-1, 1] });
            bar(-0.1, 5, { motor: { speed: 2, maxForce: 50 } });
            // A deslizante: a caixa desce 90 cm pelo trilho inclinado e para no limite.
            const rail: Vec3 = [0.8, -0.6, 0];
            const top: Vec3 = [1.1, 1.75, 0];
            const slide = rigid(app, { shape: 'box', halfExtents: [0.15, 0.15, 0.15], mass: 1, position: top }, color(6));
            app.world.insert(
                new JointConstraint({ a: pin(top), b: slide, kind: 'slider', anchor: top, axis: rail, limits: [0, 0.9] }),
            );
            prop(app, [1.3, 0.04, 0.04], [top[0] + 0.36, top[1] - 0.27, -0.25], rotZ(Math.atan2(rail[1], rail[0])));
            // A mola de 40 N/m com repouso de 40 cm: a caixa de 1 kg começa 80 cm abaixo do apoio e oscila.
            const weight = rigid(
                app,
                { shape: 'box', halfExtents: [0.15, 0.15, 0.15], mass: 1, position: [2.6, 1.0, 0], ...free },
                color(7),
            );
            app.world.insert(
                new SpringConstraint({ a: pin([2.6, 1.8, 0]), b: weight, stiffness: 40, damping: 0.3, restLength: 0.4 }),
            );
            stageCamera(app, 0.75, [-0.1, 1.3, 5.2], [-0.1, 0.95, 0]);
            return () => undefined;
        },
    },
    articulado: {
        frames: 480,
        build(app) {
            // Corpos articulados (`ArticulatedBody`): três bonecos — um em pé que tomba, um solto do alto e um caindo
            // de costas — e, atrás, uma corrente de cápsulas em dobradiças presa a uma base parada (o braço do smoke
            // `bodyTypes`, com quatro elos).
            world(app);
            stageSun(app);
            stageFloor(app, 24);
            puppet(app, [-0.9, 0.01, -0.8], 0.15, 0);
            puppet(app, [0.2, 0.5, -0.8], 0.7, 3);
            puppet(app, [1.3, 0.3, 0.6], -0.4, 5);
            const base: Vec3 = [-2.2, 2.1, -1.0];
            const sideways: Quat = [0, 0, Math.SQRT1_2, Math.SQRT1_2];
            const x = (k: number): number => base[0] + 0.3 + 0.5 * k;
            app.world.insert(
                new ArticulatedBody({
                    links: [
                        dressed({ shape: 'box', halfExtents: [0.07, 0.07, 0.07], position: base, motion: 'static' }, GRAY),
                        ...Array.from({ length: 4 }, (_, k) =>
                            dressed(
                                {
                                    shape: 'capsule',
                                    radius: 0.07,
                                    halfHeight: 0.16,
                                    position: [x(k), base[1], base[2]],
                                    rotation: sideways,
                                    mass: 1,
                                },
                                color(k),
                            ),
                        ),
                    ],
                    joints: Array.from({ length: 4 }, (_, k) => ({
                        a: k,
                        b: k + 1,
                        kind: 'hinge' as const,
                        anchor: [k === 0 ? base[0] + 0.07 : x(k) - 0.25, base[1], base[2]] as const,
                        axis: [0, 0, 1] as const,
                    })),
                }),
            );
            stageCamera(app, 0.75, [-0.3, 2.0, 4.8], [-0.3, 0.7, 0]);
            return () => undefined;
        },
    },
    haste: {
        frames: 480,
        build(app) {
            // Hastes de Cosserat (`Rod`, smoke `mechanics`, caso `corda`), todas saindo na horizontal de um poste: a
            // corda sem material (não resiste a dobrar: cai e balança), a de borracha engastada (verga), a de náilon
            // engastada (quase não verga) e o quadro em L de náilon (a torção do primeiro braço). Cada ponto é
            // desenhado como uma esfera de 2 cm; o raio físico da seção é o de `radius`.
            world(app);
            stageSun(app);
            stageFloor(app, 24);
            const nylon = matter(app, { density: 1150, youngModulus: 2e9, poissonRatio: 0.3, linearDamping: 2 });
            const rubber = matter(app, { density: 1100, youngModulus: 5e6, poissonRatio: 0.3, linearDamping: 2 });
            const line = (x: number, y: number, n: number, step: number): number[] =>
                Array.from({ length: n }, (_, i) => [x + i * step, y, 0]).flat();
            const rods: readonly { x: number; y: number; position: number[]; radius: number; material?: MechanicalMaterial; pinned: number[] }[] = [
                { x: -3.2, y: 1.9, position: line(-3.2, 1.9, 31, 0.04), radius: 0.004, pinned: [0] },
                { x: -1.4, y: 1.7, position: line(-1.4, 1.7, 26, 0.04), radius: 0.01, material: rubber, pinned: [0, 1] },
                { x: 0.3, y: 1.7, position: line(0.3, 1.7, 16, 0.04), radius: 0.004, material: nylon, pinned: [0, 1] },
                {
                    x: 1.7,
                    y: 1.7,
                    // O quadro em L: oito segmentos ao longo de x e oito ao longo de z.
                    position: [
                        ...line(1.7, 1.7, 9, 0.0375),
                        ...Array.from({ length: 8 }, (_, j) => [2.0, 1.7, (j + 1) * 0.0375]).flat(),
                    ],
                    radius: 0.004,
                    material: nylon,
                    pinned: [0, 1],
                },
            ];
            rods.forEach((r, k) => {
                const rod = new Rod({
                    position: r.position,
                    radius: r.radius,
                    pinned: r.pinned,
                    ...(r.material === undefined ? {} : { material: r.material }),
                });
                app.world.insert(rod.add(beads(color(k), 0.02)));
                prop(app, [0.08, r.y + 0.1, 0.08], [r.x - 0.06, (r.y + 0.1) / 2, 0]);
            });
            stageCamera(app, 0.75, [-0.5, 1.6, 5.2], [-0.5, 1.2, 0]);
            return () => undefined;
        },
    },
    casca: {
        frames: 480,
        build(app) {
            // Três folhas de 80 cm (`Cloth`, com a flexão que vem do material e da espessura) soltas sobre esferas
            // paradas: o algodão de 0,5 mm se amolda, a borracha de 3 mm faz dobras mais largas e a de 5 mm mais ainda.
            // A chapa rígida do smoke `mechanics` (plástico de 2 mm, a casca resolvida pelo gradiente conjugado) ficou
            // de fora: com ela, ou com a borracha de 7 mm para cima, o passo passava de 16 ms.
            world(app);
            stageSun(app);
            stageFloor(app, 24);
            const sheets: readonly { x: number; shift: number; thickness: number; material: MechanicalMaterialOptions }[] = [
                { x: -1.1, shift: 0, thickness: 0.0005, material: { density: 1500, youngModulus: 5e6, poissonRatio: 0.3, linearDamping: 2 } },
                { x: 0, shift: 0, thickness: 0.003, material: { density: 1100, youngModulus: 5e6, poissonRatio: 0.3, linearDamping: 2 } },
                { x: 1.1, shift: 0, thickness: 0.005, material: { density: 1100, youngModulus: 5e6, poissonRatio: 0.3, linearDamping: 2 } },
            ];
            sheets.forEach((s, k) => {
                rigid(app, { shape: 'sphere', radius: 0.3, motion: 'static', position: [s.x, 0.3, 0] }, GRAY);
                const cloth = new Cloth({
                    ...sheet(20, 0.04, s.x + s.shift, 0.75, 0),
                    material: matter(app, s.material),
                    thickness: s.thickness,
                });
                // A folha é de dois lados: a face de baixo também é desenhada.
                app.world.insert(cloth.add(paint(color(k), true)).add(new Transform()));
            });
            return orbit(stageCamera(app, 0.75, [0, 1.7, 3.8], [0, 0.3, 0]), [0, 0.3, 0], 3.8, 1.4, 1920);
        },
    },
    plastico: {
        frames: 360,
        build(app) {
            // Dois blocos de 16 cm de massa de modelar no MPM, em grãos de 1 cm (smoke `mechanics`, caso `plastico`),
            // soltos lado a lado: o da esquerda escoa a 10 kPa e fica amassado; o da direita, o mesmo material sem
            // escoamento, quica e volta à forma. No FEM o mesmo cubo (3072 tetraedros) custa ~60 ms por passo: fica o MPM.
            const physics = grainStage(app);
            stageSun(app);
            stageFloor(app, 8);
            const clay = { density: 1500, youngModulus: 2e5, poissonRatio: 0.3, friction: 0.5 } as const;
            const drop = 0.3;
            const block = (x: number, material: MechanicalMaterial, c: Color): void => {
                const body = new SoftBody({
                    solver: 'MPM',
                    position: fillPositions({
                        shape: { box: { center: [x, drop, 0], halfExtents: [0.08, 0.08, 0.08] } },
                        physics,
                    }),
                    material,
                });
                app.world.insert(body.add(beads(c, 0.0055)));
            };
            block(-0.2, matter(app, { ...clay, yieldStress: 1e4 }), color(0));
            block(0.2, matter(app, clay), color(1));
            stageCamera(app, 0.7, [0, 0.3, 1.25], [0, 0.12, 0]);
            return () => undefined;
        },
    },
    ruptura: {
        frames: 360,
        build(app) {
            // O que rompe (spec 045, fase H). À esquerda, duas barras finas do XPBD e duas hastes, de borracha frágil,
            // penduradas pelo topo: rompem pelo próprio peso (smoke `mechanics`, caso `ruptura`). À direita, duas caixas
            // penduradas por juntas esféricas, cada uma atingida por uma esfera: a junta com `breakForce` quebra, a
            // outra segura. A placa que estilhaça (caso `custoruptura`) ficou de fora: mesmo com 384 tetraedros o
            // passo passava de 16 ms; a barra de 288 tetraedros também, enquanto rompe.
            world(app);
            stageSun(app);
            stageFloor(app, 16);
            const brittle = { density: 1000, youngModulus: 1e5, poissonRatio: 0.3, fractureStress: 1.5e3 } as const;
            const weak = matter(app, brittle);
            const top = 0.9;
            for (let k = 0; k < 2; k++) {
                const mesh = gridMesh(1, 12, 1, 0.02, [-0.75 + 0.18 * k, top - 0.24, 0]);
                // Os nós de cima presos (massa zero).
                const mass = lumped(mesh, 0.02, brittle.density).map((m, i) =>
                    mesh.position[3 * i + 1]! > top - 1e-6 ? 0 : m,
                );
                const bar = new SoftBody({
                    solver: 'XPBD',
                    position: mesh.position,
                    tetrahedra: mesh.tetrahedra,
                    mass,
                    material: weak,
                });
                app.world.insert(bar.add(beads(color(k), 0.012)));
            }
            for (let k = 0; k < 2; k++) {
                const rod = new Rod({
                    position: Array.from({ length: 13 }, (_, i) => [-0.36 + 0.14 * k, top - i * 0.02, 0]).flat(),
                    radius: 0.01,
                    material: weak,
                    pinned: [0],
                });
                app.world.insert(rod.add(beads(color(2 + k), 0.012)));
            }
            prop(app, [0.8, 0.03, 0.1], [-0.5, top + 0.03, 0.01]);
            // As caixas de 10 kg: a junta da esquerda nunca quebra; a da direita quebra a 150 N (o peso é 98 N).
            [0.2, 0.7].forEach((x, k) => {
                const support = rigid(app, { shape: 'sphere', radius: 0.02, mass: 0, position: [x, 0.95, 0] }, GRAY);
                const box = rigid(
                    app,
                    { shape: 'box', halfExtents: [0.15, 0.08, 0.15], mass: 10, position: [x, 0.7, 0] },
                    color(5 + k),
                );
                app.world.insert(
                    new JointConstraint({
                        a: support,
                        b: box,
                        kind: 'ball',
                        anchor: [x, 0.95, 0],
                        ...(k === 1 ? { breakForce: 150 } : {}),
                    }),
                );
                // A esfera de 5 kg cai ao lado do apoio, no tampo da caixa (chega depois de ~1 s).
                rigid(app, { shape: 'sphere', radius: 0.05, mass: 5, position: [x, 5.5, 0.09] }, color(k));
            });
            stageCamera(app, 0.75, [0, 1.0, 2.5], [0, 0.4, 0]);
            return () => undefined;
        },
    },
    granular: {
        frames: 480,
        build(app) {
            // Areia no MPM (`GranularBody`, smoke `mechanics`, caso `areia`): duas colunas de grãos de 1 cm desmoronam em
            // montes; a da esquerda com ângulo de atrito interno de 40° (flanco íngreme), a da direita com 20° (monte
            // baixo e largo). A neve (`MechanicalMaterial.SNOW`) ficou de fora: o bloco de 4096 grãos custa ~30 ms por
            // passo (o passo estável dela é muito menor).
            const physics = grainStage(app);
            stageSun(app);
            stageFloor(app, 8);
            const s = physics.particleSpacing;
            [40, 20].forEach((phi, k) => {
                // A coluna de 20 cm de diâmetro e 22 cm de altura, no espaçamento do domínio.
                const position: number[] = [];
                for (let x = -0.1 + s / 2; x < 0.1; x += s)
                    for (let z = -0.1 + s / 2; z < 0.1; z += s)
                        if (Math.hypot(x, z) <= 0.1)
                            for (let y = s / 2; y < 0.22; y += s) position.push(x + (k === 0 ? -0.24 : 0.22), y, z);
                const material = matter(app, { ...MechanicalMaterial.SAND, frictionAngle: phi });
                app.world.insert(
                    new GranularBody({ position, material }).add(beads(k === 0 ? [0.85, 0.7, 0.35] : [0.8, 0.4, 0.25], 0.0055)),
                );
            });
            return orbit(stageCamera(app, 0.7, [0, 0.5, 1.3], [0, 0.07, 0]), [0, 0.07, 0], 1.3, 0.45, 1920);
        },
    },
    'mole-e-rigido': {
        frames: 480,
        build(app) {
            // Cubos de gelatina de 30 cm no XPBD (tetraedros; o material da gelatina do smoke `bodyTypes`) com corpos
            // rígidos: uma caixa rígida cai num cubo; um cubo cai numa esfera rígida parada; um cubo cai na quina de um
            // degrau parado; e um cubo cai sobre outro (o contato entre corpos do mesmo solver, spec 046 T075). Sem um
            // cubo do FEM junto: com o contato entre solvers o passo passava de 16 ms.
            world(app);
            stageSun(app);
            stageFloor(app, 24);
            const jelly = matter(app, { density: 1050, youngModulus: 3e4, linearDamping: 2 });
            const cube = (origin: Vec3): ReturnType<typeof gridMesh> => gridMesh(4, 4, 4, 0.075, origin);
            softBlock(app, cube([-1.15, 0.3, -0.15]), 'XPBD', jelly, color(1));
            rigid(
                app,
                { shape: 'box', halfExtents: [0.1, 0.1, 0.1], mass: 4, position: [-1.0, 0.95, 0], rotation: rotZ(0.3) },
                color(4),
            );
            rigid(app, { shape: 'sphere', radius: 0.2, motion: 'static', position: [0, 0.2, 0] }, GRAY);
            softBlock(app, cube([-0.15, 0.5, -0.15]), 'XPBD', jelly, color(3));
            rigid(app, { shape: 'box', motion: 'static', halfExtents: [0.25, 0.15, 0.25], position: [1.0, 0.15, 0] }, GRAY);
            softBlock(app, cube([0.98, 0.45, -0.15]), 'XPBD', jelly, color(2));
            // Cubo contra cubo do mesmo solver: um pousado no chão, outro solto 15 cm acima, meio deslocado.
            softBlock(app, cube([1.85, 0.0, -0.15]), 'XPBD', jelly, color(5));
            softBlock(app, cube([1.95, 0.45, -0.15]), 'XPBD', jelly, color(6));
            return orbit(stageCamera(app, 0.75, [0.4, 1.3, 3.8], [0.4, 0.3, 0]), [0.4, 0.3, 0], 3.8, 1.2, 1920);
        },
    },
};

/** Os doze cantos de um prisma de seis lados de raio `radius` e meia altura `half` (o casco do smoke `shapePairs`). */
function prismPoints(radius: number, half: number): number[] {
    return Array.from({ length: 12 }, (_, i) => [
        radius * Math.cos((i % 6) * (Math.PI / 3)),
        i < 6 ? -half : half,
        radius * Math.sin((i % 6) * (Math.PI / 3)),
    ]).flat();
}
