// Os materiais da natureza das cenas de terreno (spec 050 do motor), todos por grafo de material, sem imagem: a rocha
// fraturada (o paredão e os blocos caídos dele), os seixos de rio (cada um de uma rocha), o chão de terra com cascalho
// e o musgo. Os padrões são maciços e ficam no espaço do mundo (a pedra não se mexe): não esticam no paredão nem
// apertam nos polos das esferas, e cada pedra copiada corta um pedaço diferente do padrão — nenhuma sai igual à outra.
// Todo relevo entra na normal em milímetros (`surface.solidRelief` + `surface.reliefNormal`).
import { NodeGraph, nodes } from 'clayflow/web';

export type Link = [string, string];

/** Um grafo em montagem: os nós, as ligações e `op`, que põe um nó com as entradas ligadas e devolve o nome dele. */
export interface Sketch {
    readonly nodes: Record<string, unknown>;
    readonly links: Link[];
    op(name: string, def: unknown, inputs?: Record<string, string>): string;
}

export function sketch(): Sketch {
    const all: Record<string, unknown> = {};
    const links: Link[] = [];
    return {
        nodes: all,
        links,
        op(name, def, inputs = {}) {
            all[name] = def;
            for (const [port, from] of Object.entries(inputs)) links.push([from, `${name}.${port}`]);
            return name;
        },
    };
}

/** Uma camada de material: a cor (`vec3f`) e o relevo em milímetros (a saída de `surface.solidRelief`). */
export interface Layer {
    readonly color: string;
    readonly relief: string;
    /** O relevo está no referencial da planta (`plan`: u = x, v = z do mundo), e não no uv da malha. */
    readonly plan?: boolean;
}

/** Uma regra do grafo: põe os nós dela em `g` e devolve a saída (`f32`). */
export type Rule = (g: Sketch) => string;

type Vec3 = readonly [number, number, number];
const m = nodes.math;

/** A amostra (`s`) e o espaço maciço no mundo (`solid`); `axis` é a direção que vira o `p.y` do padrão. */
function space(g: Sketch, name = 'solid', axis: Vec3 = [0, 1, 0]): string {
    g.nodes.s ??= nodes.input.surfaceSample();
    if (name in g.nodes) return name;
    return g.op(name, nodes.surface.solidSpace.with({ axis: [...axis] }), {
        position: 's.world_position',
        dodu: 's.dpdu',
        dodv: 's.dpdv',
        duvdx: 's.duvdx',
        duvdy: 's.duvdy',
        footprint: 's.footprint',
    });
}

/** Um grão maciço (`pattern.grain3`) no espaço `at`: saídas `value` em [-1, 1] e `gradient`. */
function grain(
    g: Sketch,
    name: string,
    scale: Vec3 | number,
    octaves: number,
    seed: number,
    at = 'solid',
): string {
    const s = typeof scale === 'number' ? [scale, scale, scale] : [...scale];
    return g.op(name, nodes.pattern.grain3.with({ scale: s, octaves, seed }), {
        p: `${at}.p`,
        width: `${at}.width`,
    });
}

/** O relevo (mm) do padrão `from` (um nó com `value` e `gradient`): (`value` − `level`) · `height`. */
function relief(g: Sketch, from: string, height: number, level = 0, at = 'solid'): string {
    return `${g.op(`${from}_relief`, nodes.surface.solidRelief.with({ height, level }), {
        value: `${from}.value`,
        gradient: `${from}.gradient`,
        du: `${at}.du`,
        dv: `${at}.dv`,
    })}.value`;
}

/** A soma de relevos. */
function sum(g: Sketch, name: string, parts: readonly string[]): string {
    return parts.reduce((a, b, k) => `${g.op(`${name}${k}`, m.add3, { a, b })}.value`);
}

/** `x` de [a, b] para [c, d], presa. */
function range(g: Sketch, name: string, x: string, a: number, b: number, c = 0, d = 1): string {
    return `${g.op(name, nodes.map.range.with({ in_min: a, in_max: b, out_min: c, out_max: d }), { x })}.value`;
}

const color = (g: Sketch, name: string, value: Vec3): string =>
    `${g.op(name, m.value3.with({ value: [...value] }))}.value`;

const mix3 = (g: Sketch, name: string, a: string, b: string, t: string): string =>
    `${g.op(name, m.mix3, { a, b, t })}.value`;

const scale3 = (g: Sketch, name: string, v: string, s: string): string =>
    `${g.op(name, m.scale3, { v, s })}.value`;

/** O grafo pronto: a camada como difuso áspero, com o relevo dela na normal. */
function finish(g: Sketch, layer: Layer, roughness: number): NodeGraph {
    g.op('bumped', nodes.surface.reliefNormal, {
        relief: layer.relief,
        ...(layer.plan === true ? { dpdu: 'plan_tx.value', dpdv: 'plan_tz.value' } : {}),
    });
    return close(g, layer.color, 'bumped.value', roughness);
}

/** Fecha o grafo: o difuso áspero de cor `tint` com a normal `normal`. */
function close(g: Sketch, tint: string, normal: string, roughness: number): NodeGraph {
    g.op('body', nodes.bsdf.diffuse.with({ roughness }), { color: tint });
    g.op('shaped', nodes.closure.normal, { c: 'body.value', normal });
    g.op('out', nodes.output.closure, { closure: 'shaped.value' });
    return new NodeGraph({ nodes: g.nodes as never, links: g.links, output: 'out.value' });
}

/** O grão de areia comum a todas as pedras (1 cm): o relevo fino e uma variação leve do tom. */
function grit(g: Sketch, height = 1.5): { relief: string; tone: string } {
    if (!('grit' in g.nodes)) {
        grain(g, 'grit', 95, 1, 15);
        relief(g, 'grit', height);
        range(g, 'grit_tone', 'grit.value', -0.6, 0.6, 0.88, 1.12);
    }
    return { relief: 'grit_relief.value', tone: 'grit_tone.value' };
}

/** Opções da rocha fraturada. */
export interface FracturedRockOptions {
    /** O tamanho das lascas (m). Padrão 0,2. */
    readonly chip?: number;
    /** A direção do mergulho das camadas (os planos de clivagem são perpendiculares a ela). */
    readonly dip?: Vec3;
    /** Quanto da rocha leva mancha de ferrugem (0 a 1). Padrão 0,45. */
    readonly rust?: number;
    /** A cor da rocha no escuro e no claro. Padrão: ardósia cinza-azulada. */
    readonly dark?: Vec3;
    readonly pale?: Vec3;
}

/**
 * A camada da rocha fraturada (ardósia): lascas de `chip` metros achatadas ao longo do mergulho, cada uma de um tom,
 * separadas por fendas escuras (onde a distância às duas lascas vizinhas é quase igual: `f2 − f1` pequeno); as camadas
 * finas da clivagem e a face áspera em relevo; manchas de ferrugem. Deixa em `g` o nó `rock_crack` (1 na fenda).
 */
export function fracturedLayer(g: Sketch, options: FracturedRockOptions = {}): Layer {
    const dip = options.dip ?? [0.45, 0.8, 0.3];
    space(g);
    space(g, 'cleave', dip);
    const chip = 1 / (options.chip ?? 0.2);
    // As lascas: células achatadas três vezes ao longo do mergulho (placas), no espaço da clivagem.
    g.op('chip_stretch', m.value3.with({ value: [1, 3, 1] }));
    g.op('chip_p', m.mul3, { a: 'cleave.p', b: 'chip_stretch.value' });
    g.op('chips', nodes.noise.cellular3.with({ scale: chip, seed: 41 }), { p: 'chip_p.value' });
    g.op('chip_edge', m.sub, { a: 'chips.f2', b: 'chips.f1' });
    const open = range(g, 'rock_crack', 'chip_edge.value', 0.006, 0.04, 1, 0);
    // A clivagem (folhas finas ao longo do mergulho) e a face áspera.
    grain(g, 'folia', [2.5, 26, 2.5], 3, 3, 'cleave');
    grain(g, 'rough', 9, 2, 8);
    grain(g, 'stain', 0.9, 2, 19);
    const fine = grit(g);
    const base = mix3(
        g,
        'rock_base',
        color(g, 'rock_dark', options.dark ?? [0.07, 0.08, 0.095]),
        color(g, 'rock_pale', options.pale ?? [0.2, 0.215, 0.235]),
        range(g, 'rock_band', 'folia.value', -0.5, 0.5),
    );
    // O tom por lasca e por placa, e a face mais clara onde a aspereza sobe (a aresta gasta).
    g.op('tone_a', m.mul, {
        a: range(g, 'chip_tone', 'chips.cell', 0, 1, 0.78, 1.18),
        b: range(g, 'slab_tone', 'stain.value', -0.5, 0.5, 1.25, 0.75),
    });
    g.op('tone_b', m.mul, {
        a: 'tone_a.value',
        b: range(g, 'rough_tone', 'rough.value', -0.5, 0.5, 0.8, 1.2),
    });
    g.op('tone', m.mul, { a: 'tone_b.value', b: fine.tone });
    const toned = scale3(g, 'rock_toned', base, 'tone.value');
    const rusty = mix3(
        g,
        'rock_rusty',
        toned,
        color(g, 'rust', [0.26, 0.14, 0.06]),
        range(g, 'rust_t', 'stain.value', 0.05, 0.5, 0, options.rust ?? 0.45),
    );
    // As fendas: quase pretas.
    g.op('crack', m.add, { a: open });
    const cracked = scale3(
        g,
        'rock_color',
        rusty,
        range(g, 'crack_dark', 'crack.value', 0, 1, 1, 0.12),
    );
    return {
        color: cracked,
        relief: sum(g, 'rock_relief', [
            relief(g, 'folia', 16, 0, 'cleave'),
            relief(g, 'rough', 10),
            fine.relief,
        ]),
    };
}

/**
 * A planta do chão: `plan` = (x, z) do mundo, a coordenada dos padrões vistos de cima (o chão não depende do uv da
 * malha), e as tangentes da superfície ao longo de x e de z (`plan_tx`, `plan_tz`, da normal: o chão é um campo de
 * altura) — o referencial do relevo desses padrões.
 */
function plan(g: Sketch): void {
    if ('plan' in g.nodes) return;
    g.nodes.s ??= nodes.input.surfaceSample();
    g.op('plan_at', m.split3, { v: 's.world_position' });
    g.op('plan', m.combine2, { x: 'plan_at.x', y: 'plan_at.z' });
    g.op('plan_n', m.split3, { v: 's.normal' });
    g.op('plan_one', m.value.with({ value: 1 }));
    g.op('plan_wrap', m.value2.with({ value: [1, 1] }));
    g.op('plan_zero', m.value.with({ value: 0 }));
    // A inclinação fica presa (a normal a menos de ~70° da vertical): o chão íngreme é da rocha.
    g.op('plan_ny', m.max, { a: 'plan_n.y', b: `${g.op('plan_least', m.value.with({ value: 0.35 }))}.value` });
    g.op('plan_down', m.mul, { a: 'plan_ny.value', b: `${g.op('plan_minus', m.value.with({ value: -1 }))}.value` });
    g.op('plan_hx', m.div, { a: 'plan_n.x', b: 'plan_down.value' });
    g.op('plan_hz', m.div, { a: 'plan_n.z', b: 'plan_down.value' });
    g.op('plan_tx', m.combine3, { x: 'plan_one.value', y: 'plan_hx.value', z: 'plan_zero.value' });
    g.op('plan_tz', m.combine3, { x: 'plan_zero.value', y: 'plan_hz.value', z: 'plan_one.value' });
}

/** O relevo (mm) de um padrão da planta: `value` e `gradient` do nó `from`; `height` um número ou uma saída. */
function planRelief(g: Sketch, from: string, value: string, height: number | string, level = 0): string {
    return `${g.op(
        `${from}_relief`,
        nodes.surface.relief.with({ level, ...(typeof height === 'number' ? { height } : {}) }),
        {
            value: `${from}.${value}`,
            gradient: `${from}.gradient`,
            wrap: 'plan_wrap.value',
            ...(typeof height === 'string' ? { height } : {}),
        },
    )}.value`;
}

/**
 * A camada do chão: terra em torrões, com as pedras embutidas em relevo — os seixos de 15 cm, as pedrinhas de 7 cm e o
 * cascalho de 3 cm (três redes de células arredondadas, `pattern.areoles`; em cada uma só as células acima de um nível
 * são pedra, cada qual com o seu tamanho e o seu tom, abaulada, com a sombra do contato na borda). `gravel` em [0, 1]
 * diz quanto do chão é pedra (0: quase só terra; 1: o leito de cascalho). O relevo está no referencial da planta.
 */
export function gravelLayer(g: Sketch, gravel?: Rule): Layer {
    plan(g);
    const at = { p: 'plan.value', width: 's.footprint' };
    const amount = gravel?.(g) ?? `${g.op('gravel_amount', m.value.with({ value: 0.5 }))}.value`;
    g.op('soil', nodes.pattern.grain.with({ scale: [1.1, 1.1], octaves: 2, seed: 51 }), at);
    g.op('clod', nodes.pattern.grain.with({ scale: [9, 9], octaves: 2, seed: 52 }), at);
    g.op('sand', nodes.pattern.grain.with({ scale: [110, 110], octaves: 1, seed: 56 }), at);
    let tint = scale3(
        g,
        'earth',
        mix3(
            g,
            'earth_base',
            color(g, 'earth_dark', [0.15, 0.105, 0.065]),
            color(g, 'earth_pale', [0.3, 0.225, 0.145]),
            range(g, 'earth_t', 'soil.value', -0.45, 0.45),
        ),
        `${g.op('earth_tone', m.mul, {
            a: range(g, 'clod_tone', 'clod.value', -0.5, 0.5, 0.72, 1.2),
            b: range(g, 'sand_tone', 'sand.value', -0.6, 0.6, 0.85, 1.15),
        })}.value`,
    );
    const reliefs = [planRelief(g, 'clod', 'value', 14), planRelief(g, 'sand', 'value', 1.5)];
    // As três redes, da menor para a maior (a maior fica por cima): o tamanho da célula (1/m), a altura (mm), a semente, o nível
    // de célula que vira pedra sem cascalho nenhum e com o chão todo de cascalho, e a rampa de tons.
    const tiers: [string, number, number, number, number, number, [number, number, number, number][]][] = [
        ['gravel', 34, 81, 7, 0.8, 0.52, [
            [0.124, 0.081, 0.05, 0.5],
            [0.26, 0.192, 0.124, 0.65],
            [0.31, 0.285, 0.248, 0.8],
            [0.186, 0.186, 0.192, 1],
        ]],
        ['pebble', 14, 82, 20, 0.86, 0.55, [
            [0.205, 0.205, 0.211, 0.5],
            [0.322, 0.291, 0.248, 0.68],
            [0.248, 0.167, 0.105, 0.84],
            [0.149, 0.155, 0.167, 1],
        ]],
        ['cobble', 6.5, 83, 40, 0.92, 0.62, [
            [0.26, 0.186, 0.124, 0.6],
            [0.223, 0.223, 0.229, 0.75],
            [0.347, 0.322, 0.285, 0.88],
            [0.186, 0.124, 0.081, 1],
        ]],
    ];
    for (const [name, scale, seed, height, bare, full, stops] of tiers) {
        g.op(name, nodes.pattern.areoles.with({ scale, jitter: 0.8, seed }), at);
        g.op(`${name}_over`, m.sub, { a: `${name}.cell`, b: range(g, `${name}_level`, amount, 0, 1, bare, full) });
        const mask = range(g, `${name}_mask`, `${name}_over.value`, 0, 0.015);
        g.op(
            `${name}_ramp`,
            nodes.color.ramp4.with({ stop0: stops[0]!, stop1: stops[1]!, stop2: stops[2]!, stop3: stops[3]! }),
            { t: `${name}.cell` },
        );
        // A sombra do contato na borda da pedra e o tom dela pelo grão de areia.
        g.op(`${name}_shade`, m.mul, {
            a: range(g, `${name}_rim`, `${name}_over.value`, 0, 0.09, 0.4, 1.05),
            b: 'sand_tone.value',
        });
        tint = mix3(g, `${name}_on`, tint, scale3(g, `${name}_tint`, `${name}_ramp.color`, `${name}_shade.value`), mask);
        reliefs.push(
            planRelief(g, name, 'height', `${g.op(`${name}_tall`, m.mul, { a: mask, b: `${g.op(`${name}_mm`, m.value.with({ value: height }))}.value` })}.value`),
        );
    }
    return { color: tint, relief: sum(g, 'ground_relief', reliefs), plan: true };
}

/** A camada do musgo: almofadas de verde vivo, mais escuras no fundo, com o relevo fofo. */
export function mossLayer(g: Sketch): Layer {
    space(g);
    grain(g, 'cushion', 11, 2, 71);
    grain(g, 'fluff', 70, 1, 72);
    g.op('moss_t', m.add, {
        a: range(g, 'cushion_t', 'cushion.value', -0.5, 0.5, 0, 0.7),
        b: range(g, 'fluff_t', 'fluff.value', -0.6, 0.6, 0, 0.3),
    });
    return {
        color: mix3(
            g,
            'moss_color',
            color(g, 'moss_deep', [0.035, 0.1, 0.012]),
            color(g, 'moss_bright', [0.2, 0.37, 0.03]),
            'moss_t.value',
        ),
        relief: sum(g, 'moss_relief', [relief(g, 'cushion', 14), relief(g, 'fluff', 3)]),
    };
}

/** A rocha fraturada (o paredão, os blocos angulosos caídos dele). */
export function fracturedRock(options: FracturedRockOptions = {}): NodeGraph {
    const g = sketch();
    return finish(g, fracturedLayer(g, options), 0.9);
}

/** O chão de terra com cascalho em relevo. */
export function gravelGround(): NodeGraph {
    const g = sketch();
    return finish(g, gravelLayer(g), 0.95);
}

/** O musgo. */
export function moss(): NodeGraph {
    const g = sketch();
    return finish(g, mossLayer(g), 1);
}

/**
 * As rochas dos seixos: granito salpicado, basalto com poros, marrom com veios e rachaduras, cinza áspero, cascalho; e
 * `mixed`, para muitas pedras numa malha só: cada pedra de uma rocha (o tom escolhido por um ruído do lugar dela).
 */
export type PebbleKind = 'granite' | 'basalt' | 'brown' | 'gray' | 'gravel' | 'mixed';

/** A camada de um seixo da rocha `kind`. O tom muda de pedra para pedra (um ruído do lugar dela). */
export function pebbleLayer(g: Sketch, kind: PebbleKind): Layer {
    space(g);
    const fine = grit(g, kind === 'gray' ? 2.5 : 1.2);
    // O tom da pedra inteira: um ruído mais largo que as pedras pequenas e da ordem das grandes.
    g.op('lot', nodes.noise.value3.with({ scale: 3.1, seed: 91 }), { p: 's.world_position' });
    const each = range(g, 'each', 'lot.value', -0.7, 0.7, 0.72, 1.22);
    g.op('tone', m.mul, { a: each, b: fine.tone });
    if (kind === 'granite') {
        // Os cristais (6 mm): a biotita preta, o quartzo cinza, o feldspato bege e o claro.
        g.op('crystals', nodes.noise.cellular3.with({ scale: 300, seed: 121 }), { p: 'solid.p' });
        g.op(
            'mineral',
            nodes.color.ramp4.with({
                stop0: [0.034, 0.034, 0.037, 0.13],
                stop1: [0.245, 0.238, 0.224, 0.17],
                stop2: [0.422, 0.374, 0.299, 0.6],
                stop3: [0.53, 0.503, 0.449, 0.85],
            }),
            { t: 'crystals.cell' },
        );
        grain(g, 'vein', [3, 14, 3], 3, 122);
        const banded = scale3(
            g,
            'banded',
            'mineral.color',
            range(g, 'vein_t', 'vein.value', -0.5, 0.5, 0.8, 1.15),
        );
        return {
            color: scale3(g, 'pebble_color', banded, 'tone.value'),
            relief: sum(g, 'pebble_relief', [relief(g, 'vein', 3), fine.relief]),
        };
    }
    if (kind === 'basalt') {
        // Os poros (vesículas de 4 a 8 mm): onde o grão passa do nível, um furo escuro e fundo.
        grain(g, 'vesicles', 75, 2, 131);
        grain(g, 'mottle', 12, 3, 132);
        g.op('pore', nodes.pattern.threshold3.with({ low: 0.2, high: 0.32 }), {
            value: 'vesicles.value',
            gradient: 'vesicles.gradient',
        });
        const body = scale3(
            g,
            'body_color',
            color(g, 'basalt', [0.13, 0.13, 0.14]),
            range(g, 'mottle_t', 'mottle.value', -0.5, 0.5, 0.75, 1.25),
        );
        const holed = scale3(g, 'holed', body, range(g, 'pore_dark', 'pore.value', 0, 1, 1, 0.12));
        return {
            color: scale3(g, 'pebble_color', holed, 'tone.value'),
            relief: sum(g, 'pebble_relief', [relief(g, 'pore', -5), relief(g, 'mottle', 3), fine.relief]),
        };
    }
    if (kind === 'brown') {
        // Os veios (faixas largas de tom) e duas famílias de rachaduras finas que se cruzam.
        grain(g, 'veins', [2.5, 9, 2.5], 3, 141);
        g.op('cracks_a', nodes.pattern.creases3.with({ scale: [34, 5, 5], seed: 142, turn: 0.5, low: -0.3, high: -0.05 }), {
            p: 'solid.p',
            width: 'solid.width',
        });
        g.op('cracks_b', nodes.pattern.creases3.with({ scale: [28, 4, 4], seed: 143, turn: -0.9, low: -0.3, high: -0.05 }), {
            p: 'solid.p',
            width: 'solid.width',
        });
        const body = mix3(
            g,
            'body_color',
            color(g, 'brown_dark', [0.16, 0.085, 0.045]),
            color(g, 'brown_pale', [0.37, 0.26, 0.16]),
            range(g, 'veins_t', 'veins.value', -0.45, 0.45),
        );
        g.op('crack', m.mul, { a: 'cracks_a.value', b: 'cracks_b.value' });
        const cracked = scale3(g, 'cracked', body, range(g, 'crack_dark', 'crack.value', 0, 1, 0.3, 1));
        return {
            color: scale3(g, 'pebble_color', cracked, 'tone.value'),
            relief: sum(g, 'pebble_relief', [
                relief(g, 'cracks_a', 2.5, 1),
                relief(g, 'cracks_b', 2.5, 1),
                fine.relief,
            ]),
        };
    }
    if (kind === 'gray') {
        // O cinza áspero: a face picada em duas escalas, o tom manchado.
        grain(g, 'pits', 28, 4, 151);
        grain(g, 'mottle', 6, 3, 152);
        const body = mix3(
            g,
            'body_color',
            color(g, 'gray_dark', [0.13, 0.135, 0.14]),
            color(g, 'gray_pale', [0.34, 0.34, 0.33]),
            range(g, 'mottle_t', 'mottle.value', -0.5, 0.5),
        );
        const pitted = scale3(g, 'pitted', body, range(g, 'pit_t', 'pits.value', -0.5, 0.5, 0.75, 1.2));
        return {
            color: scale3(g, 'pebble_color', pitted, 'tone.value'),
            relief: sum(g, 'pebble_relief', [relief(g, 'pits', 5), relief(g, 'mottle', 6), fine.relief]),
        };
    }
    if (kind === 'mixed') {
        // Cada pedra de uma rocha: um ruído da ordem do tamanho delas escolhe entre o basalto, o cinza, o marrom e o
        // granito claro; os cristais salpicam o tom e a face é picada em relevo.
        g.op('which', nodes.noise.value3.with({ scale: 1.4, seed: 171 }), { p: 's.world_position' });
        g.op(
            'rock_of',
            nodes.color.ramp4.with({
                stop0: [0.1, 0.1, 0.11, -0.5],
                stop1: [0.25, 0.25, 0.25, -0.12],
                stop2: [0.3, 0.2, 0.12, 0.2],
                stop3: [0.42, 0.39, 0.33, 0.55],
            }),
            { t: 'which.value' },
        );
        g.op('crystals', nodes.noise.cellular3.with({ scale: 220, seed: 172 }), { p: 'solid.p' });
        grain(g, 'pits', 26, 2, 173);
        g.op('speck', m.mul, {
            a: range(g, 'crystal_t', 'crystals.cell', 0, 1, 0.72, 1.25),
            b: range(g, 'pit_t', 'pits.value', -0.5, 0.5, 0.8, 1.15),
        });
        const specked = scale3(g, 'specked', 'rock_of.color', 'speck.value');
        return {
            color: scale3(g, 'pebble_color', specked, 'tone.value'),
            relief: sum(g, 'pebble_relief', [relief(g, 'pits', 5), fine.relief]),
        };
    }
    // O cascalho: cada lasca de um tom entre o marrom, o bege e o cinza (um ruído da largura das lascas).
    g.op('pick', nodes.noise.value3.with({ scale: 13, seed: 161 }), { p: 's.world_position' });
    g.op(
        'chip_color',
        nodes.color.ramp4.with({
            stop0: [0.145, 0.085, 0.051, -0.55],
            stop1: [0.306, 0.212, 0.136, -0.15],
            stop2: [0.357, 0.315, 0.255, 0.2],
            stop3: [0.204, 0.204, 0.212, 0.6],
        }),
        { t: 'pick.value' },
    );
    grain(g, 'face', 30, 3, 162);
    const faced = scale3(
        g,
        'faced',
        'chip_color.color',
        range(g, 'face_t', 'face.value', -0.5, 0.5, 0.8, 1.2),
    );
    return {
        color: scale3(g, 'pebble_color', faced, 'tone.value'),
        relief: sum(g, 'pebble_relief', [relief(g, 'face', 3), fine.relief]),
    };
}

/** O seixo de rio da rocha `kind` (cada pedra da cena com o seu tom). */
export function riverPebble(kind: PebbleKind): NodeGraph {
    const g = sketch();
    return finish(g, pebbleLayer(g, kind), kind === 'granite' || kind === 'brown' ? 0.75 : 0.9);
}

/** Opções do terreno natural. */
export interface NaturalTerrainOptions extends FracturedRockOptions {
    /**
     * A umidade em [0, 1] (1 junto da água): escurece a rocha e o chão e faz crescer o musgo. Padrão: a marca do leito
     * no uv da malha (`uv.x`: 1 no leito, de 1 a 0 pela margem — o terreno com rede de água).
     */
    readonly damp?: Rule;
    /** Debaixo da água em [0, 1]: sem musgo, o fundo lavado e claro (areia). Padrão: nada. */
    readonly submerged?: Rule;
}

/**
 * O terreno inteiro num material: a rocha fraturada onde é íngreme, a terra com cascalho onde é plano, o musgo no
 * úmido, nas fendas e onde um ruído deixa, e tudo mais escuro perto da água.
 */
export function naturalTerrain(options: NaturalTerrainOptions = {}): NodeGraph {
    const g = sketch();
    const rock = fracturedLayer(g, options);
    let damp = '';
    if (options.damp !== undefined) damp = options.damp(g);
    else {
        g.op('mark', m.split2, { v: 's.uv' });
        damp = 'mark.x';
    }
    g.op('patch', nodes.noise.fbm3.with({ scale: 1.7, seed: 61, octaves: 3 }), { p: 's.world_position' });
    // O cascalho: o leito e as margens (o úmido) são de pedra; longe, manchas onde um ruído deixa.
    const ground = gravelLayer(g, () => {
        g.op('stony', m.add, {
            a: range(g, 'stony_damp', damp, 0, 1, 0.2, 0.95),
            b: range(g, 'stony_patch', 'rough.value', -0.5, 0.5, -0.25, 0.3),
        });
        return 'stony.value';
    });
    const green = mossLayer(g);
    const under = options.submerged?.(g) ?? `${g.op('dry_land', m.value.with({ value: 0 }))}.value`;
    g.op('up', m.split3, { v: 's.normal' });
    // Plano: o chão; íngreme (mais de uns 50°): a rocha.
    const level = range(g, 'level', 'up.y', 0.58, 0.8);
    const land = mix3(g, 'land', rock.color, ground.color, level);
    // Úmido: até 45% mais escuro; debaixo da água: o fundo lavado (areia clara por cima da terra e das pedras).
    const toned = mix3(
        g,
        'land_washed',
        scale3(g, 'land_toned', land, range(g, 'wet_dark', damp, 0, 1, 1, 0.55)),
        color(g, 'washed_sand', [0.62, 0.58, 0.47]),
        range(g, 'washed', under, 0, 1, 0, 0.8),
    );
    // O musgo: no úmido cresce até na parede; longe da água, só no plano, nas fendas e onde o ruído deixa.
    const terms = [
        range(g, 'moss_flat', 'up.y', 0, 1, 0, 0.5),
        'patch.value',
        range(g, 'moss_fine', 'rough.value', -1, 1, -0.45, 0.45),
        range(g, 'moss_damp', damp, 0, 1, -0.05, 0.6),
        range(g, 'moss_crack', 'crack.value', 0, 1, 0, 0.3),
    ].reduce((a, b, k) => `${g.op(`moss_sum${k}`, m.add, { a, b })}.value`);
    g.op('moss_mask', m.mul, {
        a: range(g, 'moss_level', terms, 0.72, 0.86),
        b: range(g, 'moss_dry', under, 0, 1, 1, 0),
    });
    g.op('unit', m.value.with({ value: 1 }));
    g.op('bare', m.sub, { a: 'unit.value', b: 'moss_mask.value' });
    // Duas normais: a da rocha com o musgo, no uv da malha, e a do chão, na planta; a do chão vale no plano sem musgo.
    g.op('rock_normal', nodes.surface.reliefNormal, {
        relief: sum(g, 'cover_relief', [
            scale3(g, 'rock_part', rock.relief, 'bare.value'),
            scale3(g, 'moss_part', green.relief, 'moss_mask.value'),
        ]),
    });
    g.op('ground_normal', nodes.surface.reliefNormal, {
        relief: ground.relief,
        dpdu: 'plan_tx.value',
        dpdv: 'plan_tz.value',
    });
    g.op('ground_w', m.mul, { a: level, b: 'bare.value' });
    g.op('normal_mix', m.mix3, { a: 'rock_normal.value', b: 'ground_normal.value', t: 'ground_w.value' });
    g.op('normal', m.normalize, { v: 'normal_mix.value' });
    return close(g, mix3(g, 'cover', toned, green.color, 'moss_mask.value'), 'normal.value', 0.93);
}

/**
 * A areia da praia e a terra atrás dela: a areia clara com manchas de tom em duas escalas e o grão em relevo; debaixo
 * da água e na faixa que a onda lava, as ondulações da areia (cristas ao longo da praia, a cada palmo); no seco, acima
 * do alcance da lâmina, a areia solta e revolvida; dos 2 m de altura para cima, a vegetação rasteira das dunas em
 * manchas. O molhado (mais escuro e liso por onde a água passou) vem do molhado da cena, não daqui.
 */
export function beachSand(): NodeGraph {
    const g = sketch();
    space(g);
    g.op('at', m.split3, { v: 's.world_position' });
    // O tom: manchas de 4 m e de um palmo, e o grão.
    grain(g, 'sand_patch', 0.25, 2, 31);
    grain(g, 'sand_mottle', 3.2, 2, 32);
    const fine = grit(g, 1.2);
    g.op('sand_tone_a', m.mul, {
        a: range(g, 'sand_patch_k', 'sand_patch.value', -0.5, 0.5, 0.9, 1.08),
        b: range(g, 'sand_mottle_k', 'sand_mottle.value', -0.5, 0.5, 0.95, 1.05),
    });
    g.op('sand_tone', m.mul, { a: 'sand_tone_a.value', b: fine.tone });
    const sand = scale3(g, 'sand', color(g, 'sand_base', [0.66, 0.59, 0.45]), 'sand_tone.value');
    // As ondulações: debaixo da água e até onde a onda lava (somem na areia seca).
    grain(g, 'ripple', [8.5, 0.4, 0.7], 2, 33);
    relief(g, 'ripple', 7);
    const low = range(g, 'ripple_low', 'at.y', -0.5, 0.35, 1, 0);
    // A areia solta do seco: lombas de um palmo.
    grain(g, 'loose', 4.5, 3, 34);
    relief(g, 'loose', 9);
    const high = range(g, 'loose_high', 'at.y', 0.45, 0.9);
    const bumps = sum(g, 'sand_relief', [
        scale3(g, 'ripple_part', 'ripple_relief.value', low),
        scale3(g, 'loose_part', 'loose_relief.value', high),
        fine.relief,
    ]);
    // A vegetação das dunas: em manchas, dos 2 m para cima.
    grain(g, 'dune', 0.6, 3, 35);
    g.op('dune_level', m.add, { a: 'at.y', b: range(g, 'dune_k', 'dune.value', -0.5, 0.5, -1.2, 1.2) });
    const grass = scale3(
        g,
        'dune_grass',
        color(g, 'dune_green', [0.16, 0.22, 0.08]),
        range(g, 'dune_tone', 'sand_mottle.value', -0.5, 0.5, 0.75, 1.25),
    );
    const tint = mix3(g, 'beach', sand, grass, range(g, 'dune_mask', 'dune_level.value', 2.2, 3.6));
    return finish(g, { color: tint, relief: bumps }, 0.9);
}
