// As cenas do terreno e das águas (spec 050 do motor): o mar por espectro até o horizonte, a costa — o relevo escavado
// pela água, com os rios e os lagos da rede, e o mar —, caixas que boiam no mar, e o vale: um relevo procedural com um
// rio, a queda dele num degrau de rocha e o lago abaixo dela (com a água de partículas acionada pelo toque de uma pedra). O autor declara o vento, a
// chuva, o nível do mar e o relevo; nenhum código de sombreamento.
import {
    BoxGeometry,
    DirectionalLight,
    freshWater,
    freshWaters,
    GlobalIllumination,
    GraphGeometry,
    GravityField,
    MaterialFunction,
    nodes,
    ocean,
    particleWater,
    RayScene,
    RigidBody,
    seaWater,
    riverReach,
    surfZone,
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
    type FreshWaterOptions,
    type RiverReach,
    type TerrainHeightRule,
    type TerrainOptions,
} from 'clayflow/web';
import type { Shot } from './catalog';
import { groundCover } from './support/groundCover';
import { beachSand } from './support/naturalMaterials';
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

/** Um número fixo como nó. */
const value = (v: number): unknown => nodes.math.value.with({ value: v });

/**
 * O relevo da costa, por regras: o mar a oeste (x < 0) e a terra a leste. A praia sobe 1 m a cada 20 (do fundo de 40 m,
 * a 800 m da linha da água, até a areia), com a linha da água ondulando uns 8 m para lá e para cá ao longo dela; da
 * berma para dentro, as dunas e os morros de ruído em camadas. Um ruído fino de 5 cm faz as lombas da areia.
 */
function beach(): TerrainOptions {
    const hills = terrainRelief({
        seed: 7,
        layers: [
            { amplitude: 34, wavelength: 700, octaves: 5 },
            { amplitude: 3, wavelength: 60, octaves: 4 },
        ],
    });
    const fine = terrainRelief({ seed: 23, layers: [{ amplitude: 0.05, wavelength: 6, octaves: 2 }] });
    const detail: TerrainHeightRule = {
        nodes: Object.fromEntries(
            Object.entries(fine.nodes).map(([id, node]) => [id === 'at' || id === 'size' ? id : `f_${id}`, node]),
        ) as TerrainHeightRule['nodes'],
        links: fine.links.map(([from, to]) => {
            const fix = (port: string): string =>
                port.startsWith('at.') || port.startsWith('size.') ? port : `f_${port}`;
            return [fix(from), fix(to)] as [string, string];
        }),
        output: `f_${fine.output}`,
    };
    return {
        cells: 128,
        extent: 16_000,
        nearResolution: 0.25,
        height: {
            nodes: {
                ...hills.nodes,
                ...detail.nodes,
                b_xyz: nodes.math.split3,
                // A linha da água ondula ao longo da praia.
                b_wave: value(1 / 60),
                b_phase: nodes.math.mul,
                b_sin: nodes.math.sin,
                b_swing: value(8),
                b_bend: nodes.math.mul,
                b_x: nodes.math.add,
                // A praia: 1:20, até o fundo de 40 m.
                b_slope: value(1 / 20),
                b_ramp: nodes.math.mul,
                b_floor: value(-40),
                b_shore: nodes.math.max,
                // A terra: das dunas (a 24 m da linha da água) aos morros.
                b_l0: value(24),
                b_l1: value(180),
                b_land: nodes.math.smoothstep,
                b_base: value(20),
                b_high: nodes.math.add,
                b_rise: nodes.math.mul,
                b_a: nodes.math.add,
                b_out: nodes.math.add,
            } as never,
            links: [
                ...hills.links,
                ...detail.links,
                ['at.value', 'b_xyz.v'],
                ['b_xyz.z', 'b_phase.a'],
                ['b_wave.value', 'b_phase.b'],
                ['b_phase.value', 'b_sin.x'],
                ['b_sin.value', 'b_bend.a'],
                ['b_swing.value', 'b_bend.b'],
                ['b_xyz.x', 'b_x.a'],
                ['b_bend.value', 'b_x.b'],
                ['b_x.value', 'b_ramp.a'],
                ['b_slope.value', 'b_ramp.b'],
                ['b_ramp.value', 'b_shore.a'],
                ['b_floor.value', 'b_shore.b'],
                ['b_l0.value', 'b_land.edge0'],
                ['b_l1.value', 'b_land.edge1'],
                ['b_x.value', 'b_land.x'],
                ['b_base.value', 'b_high.a'],
                [hills.output, 'b_high.b'],
                ['b_land.value', 'b_rise.a'],
                ['b_high.value', 'b_rise.b'],
                ['b_shore.value', 'b_a.a'],
                ['b_rise.value', 'b_a.b'],
                ['b_a.value', 'b_out.a'],
                [detail.output, 'b_out.b'],
            ],
            output: 'b_out.value',
        },
    };
}

/**
 * A costa: a praia do relevo `beach`, o mar por espectro ao largo e, ao longo de 192 m de praia, a zona de arrebentação
 * em águas rasas (do fundo de 4 m até a areia seca): as ondas do mar entram pela borda dela, empinam, quebram e
 * correm pela areia; a espuma nasce na frente que quebra e na da lâmina.
 */
function coast(app: Application): void {
    const relief = beach();
    app.world.insert(
        // Sem corpos na cena: o relevo não precisa de colisão.
        terrain({ ...relief, collider: false })
            .add(new StandardMaterial())
            .add(new MaterialFunction({ graph: beachSand() }))
            .add(new Transform()),
    );
    // Do fundo de 4 m (três alturas de onda: a onda entra inteira e quebra mais adiante, cada uma no seu ponto) até
    // a areia a 1,3 m do nível do mar, em células de 30 cm.
    const surf = surfZone(relief, { center: [-27.2, 20], resolution: [352, 640], cell: 0.3, seaFootprint: 3 });
    app.world.insert(surf.water);
    app.world.insert(
        surf.surface
            .add(new StandardMaterial())
            .add(seaWater({ surf: true }))
            .add(new Transform({ position: [...surf.water.center, 1] })),
    );
    app.world.insert(
        // A malha do mar começa a mais de 60 m da areia: a célula de 1 m sob a vista basta.
        ocean({
            wind: 7,
            fetch: 150_000,
            level: 0,
            seed: 2,
            shallows: surf.water,
            // Fora da zona de arrebentação, a onda do mar some na linha da água em vez de atravessar a praia.
            bed: terrainRelief(relief),
            nearResolution: 1,
        })
            .add(new StandardMaterial())
            .add(seaWater())
            .add(new Transform()),
    );
}

/**
 * O relevo do vale, por regras (o Grafo de Geometria): um vale em meandro (o eixo em z = 35 sen(x / 90)) que desce
 * 0,6 % para +x, com o fundo plano de uns 25 m e as encostas que sobem até os morros de ruído em camadas; um paredão de
 * rocha de 14 m atravessa o vale em x ≈ 0 (onde o rio cai), com um poço de 2 m ao pé da queda, e, abaixo dele, uma bacia
 * de 7 m (onde a água se junta num lago).
 */
function valley(): TerrainOptions {
    const base = terrainRelief({
        seed: 11,
        layers: [
            { amplitude: 70, wavelength: 500, octaves: 5 },
            { amplitude: 6, wavelength: 60, octaves: 4 },
        ],
    });
    const fine = terrainRelief({ seed: 23, layers: [{ amplitude: 0.35, wavelength: 9, octaves: 3 }] });
    const rename = (rule: TerrainHeightRule, tag: string): TerrainHeightRule => ({
        nodes: Object.fromEntries(
            Object.entries(rule.nodes).map(([id, node]) => [id === 'at' || id === 'size' ? id : `${tag}${id}`, node]),
        ) as TerrainHeightRule['nodes'],
        links: rule.links.map(([from, to]) => {
            const fix = (port: string): string =>
                port.startsWith('at.') || port.startsWith('size.') ? port : `${tag}${port}`;
            return [fix(from), fix(to)] as [string, string];
        }),
        output: `${tag}${rule.output}`,
    });
    const detail = rename(fine, 'f_');
    return {
        cells: 128,
        extent: 3200,
        nearResolution: 0.25,
        height: {
            nodes: {
                ...base.nodes,
                ...detail.nodes,
                v_xyz: nodes.math.split3,
                // O eixo do vale (o meandro) e a distância a ele.
                v_wave: value(1 / 90),
                v_phase: nodes.math.mul,
                v_sin: nodes.math.sin,
                v_swing: value(35),
                v_axis: nodes.math.mul,
                v_off: nodes.math.sub,
                v_d: nodes.math.abs,
                // O fundo: o declive geral para +x.
                v_tilt: value(-0.006),
                v_down: nodes.math.mul,
                // As encostas: sobem 60 m dos 12 aos 220 m do eixo; os morros só fora do fundo do vale.
                v_w0: value(12),
                v_w1: value(220),
                v_wall: nodes.math.smoothstep,
                v_high: value(60),
                v_rise: nodes.math.mul,
                v_h0: value(10),
                v_h1: value(160),
                v_hills: nodes.math.smoothstep,
                v_rough: nodes.math.mul,
                // O degrau de rocha (14 m em 1,6 m), atravessado em viés.
                v_skew: value(0.2),
                v_lean: nodes.math.mul,
                v_u: nodes.math.add,
                // A linha do paredão não é reta: anda uns 3 m para lá e para cá com o ruído fino.
                v_jagged: value(8),
                v_jag: nodes.math.mul,
                v_uj: nodes.math.add,
                v_from: value(-0.8),
                v_to: value(0.8),
                v_step: nodes.math.smoothstep,
                v_drop: value(-14),
                v_scarp: nodes.math.mul,
                // A bacia do lago, abaixo do degrau.
                v_cx: value(150),
                v_dx: nodes.math.sub,
                v_dx2: nodes.math.mul,
                v_d2: nodes.math.mul,
                v_r2: nodes.math.add,
                v_r: nodes.math.sqrt,
                v_zero: value(0),
                v_rim: value(80),
                v_bowl: nodes.math.smoothstep,
                v_one: value(1),
                v_in: nodes.math.sub,
                v_deep: value(-3),
                v_basin: nodes.math.mul,
                v_a: nodes.math.add,
                v_b: nodes.math.add,
                v_c: nodes.math.add,
                v_e: nodes.math.add,
                v_out: nodes.math.add,
                // O entalhe: nos 30 m antes do paredão a rocha sobe 2,5 m dos dois lados do eixo e o rio passa por uma
                // fenda de uns 4 m — a queda sai estreita, encaixada na rocha.
                n_a0: value(-34),
                n_a1: value(-26),
                n_enter: nodes.math.smoothstep,
                n_b0: value(-1),
                n_b1: value(1),
                n_leave: nodes.math.smoothstep,
                n_zone: nodes.math.sub,
                n_s0: value(1.5),
                n_s1: value(5),
                n_side: nodes.math.smoothstep,
                n_high: value(2.5),
                n_part: nodes.math.mul,
                n_lip: nodes.math.mul,
                n_final: nodes.math.add,
                // O poço ao pé da queda: uma bacia de 2 m escavada na rocha, de 7 m de raio, onde a água que cai se
                // junta antes de seguir.
                p_cx: value(5.5),
                p_cz: value(-1.5),
                p_dx: nodes.math.sub,
                p_dz: nodes.math.sub,
                p_dx2: nodes.math.mul,
                p_dz2: nodes.math.mul,
                p_r2: nodes.math.add,
                p_r: nodes.math.sqrt,
                p_r0: value(2.5),
                p_r1: value(7),
                p_bowl: nodes.math.smoothstep,
                p_in: nodes.math.sub,
                p_deep: value(-2),
                p_pool: nodes.math.mul,
                p_final: nodes.math.add,
            } as never,
            links: [
                ...base.links,
                ...detail.links,
                ['at.value', 'v_xyz.v'],
                ['v_xyz.x', 'v_phase.a'],
                ['v_wave.value', 'v_phase.b'],
                ['v_phase.value', 'v_sin.x'],
                ['v_sin.value', 'v_axis.a'],
                ['v_swing.value', 'v_axis.b'],
                ['v_xyz.z', 'v_off.a'],
                ['v_axis.value', 'v_off.b'],
                ['v_off.value', 'v_d.x'],
                ['v_xyz.x', 'v_down.a'],
                ['v_tilt.value', 'v_down.b'],
                ['v_w0.value', 'v_wall.edge0'],
                ['v_w1.value', 'v_wall.edge1'],
                ['v_d.value', 'v_wall.x'],
                ['v_wall.value', 'v_rise.a'],
                ['v_high.value', 'v_rise.b'],
                ['v_h0.value', 'v_hills.edge0'],
                ['v_h1.value', 'v_hills.edge1'],
                ['v_d.value', 'v_hills.x'],
                ['v_hills.value', 'v_rough.a'],
                [base.output, 'v_rough.b'],
                ['v_xyz.z', 'v_lean.a'],
                ['v_skew.value', 'v_lean.b'],
                ['v_xyz.x', 'v_u.a'],
                ['v_lean.value', 'v_u.b'],
                ['v_from.value', 'v_step.edge0'],
                ['v_to.value', 'v_step.edge1'],
                [detail.output, 'v_jag.a'],
                ['v_jagged.value', 'v_jag.b'],
                ['v_u.value', 'v_uj.a'],
                ['v_jag.value', 'v_uj.b'],
                ['v_uj.value', 'v_step.x'],
                ['v_step.value', 'v_scarp.a'],
                ['v_drop.value', 'v_scarp.b'],
                ['v_xyz.x', 'v_dx.a'],
                ['v_cx.value', 'v_dx.b'],
                ['v_dx.value', 'v_dx2.a'],
                ['v_dx.value', 'v_dx2.b'],
                ['v_off.value', 'v_d2.a'],
                ['v_off.value', 'v_d2.b'],
                ['v_dx2.value', 'v_r2.a'],
                ['v_d2.value', 'v_r2.b'],
                ['v_r2.value', 'v_r.x'],
                ['v_zero.value', 'v_bowl.edge0'],
                ['v_rim.value', 'v_bowl.edge1'],
                ['v_r.value', 'v_bowl.x'],
                ['v_one.value', 'v_in.a'],
                ['v_bowl.value', 'v_in.b'],
                ['v_in.value', 'v_basin.a'],
                ['v_deep.value', 'v_basin.b'],
                ['v_down.value', 'v_a.a'],
                ['v_rise.value', 'v_a.b'],
                ['v_a.value', 'v_b.a'],
                ['v_rough.value', 'v_b.b'],
                ['v_b.value', 'v_c.a'],
                ['v_scarp.value', 'v_c.b'],
                ['v_c.value', 'v_e.a'],
                ['v_basin.value', 'v_e.b'],
                ['v_e.value', 'v_out.a'],
                [detail.output, 'v_out.b'],
                ['n_a0.value', 'n_enter.edge0'],
                ['n_a1.value', 'n_enter.edge1'],
                ['v_uj.value', 'n_enter.x'],
                ['n_b0.value', 'n_leave.edge0'],
                ['n_b1.value', 'n_leave.edge1'],
                ['v_uj.value', 'n_leave.x'],
                ['n_enter.value', 'n_zone.a'],
                ['n_leave.value', 'n_zone.b'],
                ['n_s0.value', 'n_side.edge0'],
                ['n_s1.value', 'n_side.edge1'],
                ['v_d.value', 'n_side.x'],
                ['n_zone.value', 'n_part.a'],
                ['n_side.value', 'n_part.b'],
                ['n_part.value', 'n_lip.a'],
                ['n_high.value', 'n_lip.b'],
                ['v_out.value', 'n_final.a'],
                ['n_lip.value', 'n_final.b'],
                ['v_xyz.x', 'p_dx.a'],
                ['p_cx.value', 'p_dx.b'],
                ['v_xyz.z', 'p_dz.a'],
                ['p_cz.value', 'p_dz.b'],
                ['p_dx.value', 'p_dx2.a'],
                ['p_dx.value', 'p_dx2.b'],
                ['p_dz.value', 'p_dz2.a'],
                ['p_dz.value', 'p_dz2.b'],
                ['p_dx2.value', 'p_r2.a'],
                ['p_dz2.value', 'p_r2.b'],
                ['p_r2.value', 'p_r.x'],
                ['p_r0.value', 'p_bowl.edge0'],
                ['p_r1.value', 'p_bowl.edge1'],
                ['p_r.value', 'p_bowl.x'],
                ['v_one.value', 'p_in.a'],
                ['p_bowl.value', 'p_in.b'],
                ['p_in.value', 'p_pool.a'],
                ['p_deep.value', 'p_pool.b'],
                ['n_final.value', 'p_final.a'],
                ['p_pool.value', 'p_final.b'],
            ],
            output: 'p_final.value',
        },
    };
}

/**
 * A resistência da rocha do vale à água: 40 m de escavação no máximo, e só meio metro do entalhe até a saída do poço ao
 * pé do paredão (a rocha dura: a queda e o poço ficam) e em volta da bacia do lago (a soleira não é rebaixada). Lê os nós da regra do relevo (`valley`).
 */
function valleyRock(): TerrainHeightRule {
    return {
        nodes: {
            r_off: value(5),
            r_mid: nodes.math.add,
            r_across: nodes.math.abs,
            r_s0: value(31),
            r_s1: value(37),
            r_step: nodes.math.smoothstep,
            r_l0: value(90),
            r_l1: value(120),
            r_lake: nodes.math.smoothstep,
            r_soft: nodes.math.min,
            r_span: value(40),
            r_cut: nodes.math.mul,
            r_least: value(0.5),
            r_out: nodes.math.add,
        } as never,
        links: [
            ['v_u.value', 'r_mid.a'],
            ['r_off.value', 'r_mid.b'],
            ['r_mid.value', 'r_across.x'],
            ['r_s0.value', 'r_step.edge0'],
            ['r_s1.value', 'r_step.edge1'],
            ['r_across.value', 'r_step.x'],
            ['r_l0.value', 'r_lake.edge0'],
            ['r_l1.value', 'r_lake.edge1'],
            ['v_r.value', 'r_lake.x'],
            ['r_step.value', 'r_soft.a'],
            ['r_lake.value', 'r_soft.b'],
            ['r_soft.value', 'r_cut.a'],
            ['r_span.value', 'r_cut.b'],
            ['r_cut.value', 'r_out.a'],
            ['r_least.value', 'r_out.b'],
        ],
        output: 'r_out.value',
    };
}

/**
 * O vale com o rio: o relevo procedural, a rede de água sobre ele (uma nascente de 6 m³/s no alto; o rio desce o vale,
 * cai no degrau e enche o lago da bacia), a água doce da rede e, no trecho pedido (`center`, o lado em metros), as águas
 * rasas — o rio de verdade, com a correnteza, a queda e a espuma. `look.channelWidth` e `look.channelDepth`: a largura
 * e a profundidade do leito de um rio de 1 m³/s (m; os padrões da rede são 7 e 0,6); `look.water`: a água (a cor que a luz toma nela); `look.bed`: a cor do leito.
 * Devolve o trecho.
 */
function valleyRiver(
    app: Application,
    center: readonly [number, number],
    cells: number,
    cell: number,
    look: {
        channelWidth?: number;
        channelDepth?: number;
        water?: FreshWaterOptions;
        bed?: readonly [number, number, number];
    } = {},
): RiverReach {
    const relief = valley();
    const network = waterNetwork(terrainRelief(relief), {
        resolution: 512,
        extent: 1600,
        seaLevel: -500,
        // A chuva escava os sulcos das encostas e o leito do rio; a rocha dura do paredão e da soleira do lago resiste.
        rain: 20,
        resistance: valleyRock(),
        springs: [{ at: [-600, -13], flow: 6 }],
        ...(look.channelWidth === undefined ? {} : { channelWidth: look.channelWidth }),
        ...(look.channelDepth === undefined ? {} : { channelDepth: look.channelDepth }),
    });
    app.world.insert(network);
    const land = terrain({ ...relief, water: network })
            .add(new StandardMaterial())
            // O vale fica longe do mar: sem areia de praia; a vegetação até os 70 m, a terra alta acima.
            .add(
                terrainMaterial({
                    water: true,
                    seaLevel: -500,
                    treeLine: 70,
                    snowLine: 400,
                    ...(look.bed === undefined ? {} : { bed: look.bed }),
                }),
            )
            .add(new Transform());
    app.world.insert(land);
    // O capim e as pedras do trecho perto da vista, pelo Grafo de Geometria sobre a malha do terreno.
    const ground = land.attached.find((r): r is GraphGeometry => r instanceof GraphGeometry);
    if (ground !== undefined) groundCover(app, ground, { center, side: 44 });
    const reach = riverReach(network, relief, { center: [center[0], center[1]], resolution: [cells, cells], cell });
    app.world.insert(reach.water);
    app.world.insert(
        reach.surface
            .add(new StandardMaterial())
            .add(freshWater({ ...look.water, foam: true }))
            .add(new Transform({ position: [...reach.water.center, 1] })),
    );
    app.world.insert(
        freshWaters(network, { skip: reach.box })
            .add(new StandardMaterial())
            .add(freshWater(look.water))
            .add(new Transform()),
    );
    return reach;
}

/** Uma pedra de 15 cm de raio solta no ponto dado. */
function stone(app: Application, at: Vec3): void {
    app.world.insert(
        new RigidBody({
            shape: 'sphere',
            radius: 0.15,
            mass: 2500 * (4 / 3) * Math.PI * 0.15 ** 3,
            position: [at[0], at[1], at[2]],
        })
            .add(new SphereGeometry({ radius: 0.15 }))
            .add(new StandardMaterial({ albedo: [0.4, 0.38, 0.36, 1], roughness: 0.8 })),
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
    // A costa: a praia vista da areia, a 2 m do chão, olhando o mar em ângulo — as ondas chegam do largo, empinam,
    // quebram e correm pela areia; ao longe, o mar por espectro com o brilho do sol.
    costa: {
        frames: 900,
        // A cena começa com as ondas já chegando à praia.
        warmup: 600,
        build(app) {
            // O sol baixo (26°) ao longo da praia, um pouco para o lado do mar: ilumina de lado a frente das ondas e
            // deixa o brilho dele no mar ao longe.
            daylight(app, [0.3, -0.45, -0.85]);
            coast(app);
            // As cáusticas só no fundo raso perto de quem olha (12 m em volta da vista, com 4 096 fótons: um a cada
            // 37 cm, mais fino que os 64 cm dos 65 536 fótons na janela padrão de 80 m); além disso a luz atravessa a
            // água em linha reta. Medido: o transporte dos fótons passa de 45 ms para 1 ms por quadro.
            app.defaults.renderer.caustics.reach = 12;
            app.defaults.renderer.caustics.photons = 4096;
            const move = stageCamera(app, 1.0, [17, 2.85, -6], [-27, 0, 34], 60_000);
            return (i) => {
                // A câmera anda devagar pela areia, ao longo da praia.
                const z = -6 + i * 0.01;
                move([17, 2.85, z], [-27, 0, z + 40]);
            };
        },
    },
    // O rio no vale: o relevo procedural, o rio que a rede de água traçou nele, e um trecho de 96 m em águas rasas.
    rio: {
        frames: 900,
        // A cena começa com a rede de água calculada e o rio correndo.
        warmup: 420,
        build(app) {
            daylight(app, [-0.4, -0.7, -0.3]);
            app.world.insert(new GravityField({ acceleration: [0, -9.81, 0, 0] }));
            const reach = valleyRiver(app, [-340, 20], 192, 0.5);
            // Perto da vista o rio é fluido de partículas: a caixa de 8 m acompanha a câmera ao longo dele.
            const wet = particleWater(reach.water, {
                follow: 14,
                radius: 4,
                capacity: 110000,
                depth: 1.2,
                look: freshWater(),
            });
            for (const e of wet.entities) app.world.insert(e);
            // A câmera anda rio abaixo pela margem, a 2 m do chão.
            const move = stageCamera(app, 0.9, [-362, 4.2, 8], [-340, 1.8, 19], 4000);
            return (i) => {
                const x = -362 + i * 0.02;
                move([x, 4.2, 8], [x + 22, 1.8, 19]);
            };
        },
    },
    // O rio e a cachoeira: onde o vale cruza o degrau de rocha o riacho passa por um entalhe e cai 14 m num poço; a
    // água da queda é de partículas, branca de espuma e de borrifo, e o rio segue adiante.
    'rio-e-cachoeira': {
        frames: 900,
        // A cena começa com a rede de água calculada e o rio correndo.
        warmup: 420,
        build(app) {
            // O sol do meio da manhã (48° de elevação), de frente para o paredão e um pouco da direita da vista, em lux
            // reais; o céu físico, a luz rebatida da cena e a exposição do ar livre ao sol (o molde da `cachoeira`).
            const up = (48 * Math.PI) / 180;
            const sun = new DirectionalLight({
                direction: [-0.944 * Math.cos(up), -Math.sin(up), 0.33 * Math.cos(up), 0],
                intensity: 100000,
                angularRadius: 0.004675,
                castShadow: true,
                shadow: { size: [4096, 4096] },
            });
            app.world.insert(sun);
            app.world.insert(new Sky({ sun, sunDisk: true }));
            app.world.insert(new GlobalIllumination({ probeSpacing: 2 }));
            app.defaults.renderer.output.data.exposure = -14;
            app.defaults.renderer.lightPaths.transmission = 8;
            app.world.insert(new RayScene());
            app.world.insert(new GravityField({ acceleration: [0, -9.81, 0, 0] }));
            // A água de serra, clara (a luz verde-clara depois de 1 m: o fundo do poço de 2 m fica à vista), sobre
            // cascalho claro.
            const clear: FreshWaterOptions = { color: [0.68, 0.87, 0.74], depth: 1 };
            const reach = valleyRiver(app, [5, -12], 192, 0.5, {
                // Um riacho de montanha encaixado: o leito de 4 m para os 6 m³/s (o padrão da rede daria 17 m: a queda
                // saía uma cortina larga e rasa).
                channelWidth: 1.6,
                // Fundo: 1,9 m. No leito estreito com o fundo padrão (1,1 m) as águas rasas traziam uns 1,5 m³/s (medido
                // na entrada da caixa: 1,1 m de água a 0,5 m/s) e a queda afinava em 20 s até um fio.
                channelDepth: 1.0,
                water: clear,
                bed: [0.5, 0.47, 0.4],
            });
            // Perto da vista a água da queda é de partículas: a borda pede a região, a água do rio entra nela por
            // cima, cai, bate no poço e volta às águas rasas rio abaixo.
            const wet = particleWater(reach.water, {
                capacity: 200000,
                perSide: 3,
                // A caixa de 28 m: do rio acima da borda até a saída do poço (o poço inteiro é de partículas).
                radius: 14,
                reach: 90,
                depth: 2,
                look: freshWater(clear),
                // A água branca: a espuma, o borrifo e as bolhas onde a água prende ar (a queda, o impacto no poço), no
                // tamanho desta escala (partículas de 17 cm). Só a água que corre faz espuma (acima de 1,7 m/s).
                spray: {
                    maxParticles: 524_288,
                    trappedAir: [1, 6],
                    kinetic: [1.5, 8],
                    trappedAirRate: 300,
                    waveCrestRate: 300,
                    lifetime: 2,
                    sprayAging: 2,
                    // Na queda a água é rala: com 3 vizinhos o branco é espuma levada pela água (o véu).
                    sprayNeighbors: 3,
                    appearance: {
                        sprayColor: [0.95, 0.97, 1, 1],
                        bubbleColor: [0.95, 0.97, 1, 1],
                        foamRadius: 0.07,
                        sprayRadius: 0.03,
                        bubbleRadius: 0.045,
                    },
                },
            });
            for (const e of wet.entities) app.world.insert(e);
            // A câmera do alto da margem, de frente para o paredão: o rio chegando pelo entalhe, a queda inteira, o poço
            // e o rio que segue.
            const move = stageCamera(app, 0.9, [28, 4, 15], [3, -9.5, -2], 4000);
            return () => move([28, 4, 15], [3, -9.5, -2]);
        },
    },
    // O lago de montanha: o lago que o rio enche na bacia abaixo da queda (o trecho perto da margem por onde o rio
    // entra, com 1 m de água). Aos 1,5 s uma pedra cai nele a poucos
    // metros da câmera: a água em volta do toque vira partículas (o respingo), a onda segue pelo lago, e a caixa volta a
    // ser do lago quando acalma; aos 8 s cai outra.
    'lago-de-montanha': {
        frames: 900,
        // A cena começa com a rede de água calculada e o rio correndo.
        warmup: 420,
        build(app) {
            daylight(app, [-0.4, -0.7, -0.3]);
            app.world.insert(new GravityField({ acceleration: [0, -9.81, 0, 0] }));
            const reach = valleyRiver(app, [112, 33], 192, 0.25);
            app.world.insert(new WaterBodies({ water: 'shallow' }));
            const wet = particleWater(reach.water, {
                capacity: 40000,
                radius: 1,
                calm: 1.5,
                depth: 1.5,
                look: freshWater(),
            });
            for (const e of wet.entities) app.world.insert(e);
            const move = stageCamera(app, 0.9, [118, -13.6, 38], [112, -15.4, 33], 4000);
            let dropped = 0;
            return (i) => {
                // O quadro pedido pode pular números (a cena segue o tempo): cada pedra cai uma vez, passado o quadro dela.
                if (dropped === 0 && i >= 90) {
                    stone(app, [112, -14.6, 33]);
                    dropped = 1;
                }
                if (dropped === 1 && i >= 480) {
                    stone(app, [112.2, -14.6, 32.9]);
                    dropped = 2;
                }
                move([118, -13.6, 38], [112, -15.4, 33]);
            };
        },
    },
};
