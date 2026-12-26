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

/** O brilho de uma superfície: o peso (0 a 1) e a rugosidade do filme liso por cima do difuso (saídas `f32`). */
export interface Gloss {
    readonly weight: string;
    readonly roughness: string;
}

/** O grafo pronto: a camada como difuso áspero, com o relevo dela na normal e, com `gloss`, o filme liso por cima. */
function finish(g: Sketch, layer: Layer, roughness: number, gloss?: Gloss): NodeGraph {
    g.op('bumped', nodes.surface.reliefNormal, {
        relief: layer.relief,
        ...(layer.plan === true ? { dpdu: 'plan_tx.value', dpdv: 'plan_tz.value' } : {}),
    });
    return close(g, layer.color, 'bumped.value', roughness, gloss);
}

/**
 * Fecha o grafo: o difuso áspero de cor `tint` com a normal `normal`; com `gloss`, uma camada dielétrica por cima (a
 * película de água, índice 1,33; a rocha polida pela corrente) com o peso e a rugosidade dele.
 */
function close(g: Sketch, tint: string, normal: string, roughness: number, gloss?: Gloss): NodeGraph {
    g.op('body', nodes.bsdf.diffuse.with({ roughness }), { color: tint });
    let surface = 'body.value';
    if (gloss !== undefined) {
        g.op('film', nodes.bsdf.dielectric.with({ ior: 1.33 }), { roughness: gloss.roughness });
        g.op('coated', nodes.closure.layer, { top: 'film.value', base: 'body.value', top_weight: gloss.weight });
        surface = 'coated.value';
    }
    g.op('shaped', nodes.closure.normal, { c: surface, normal });
    g.op('out', nodes.output.closure, { closure: 'shaped.value' });
    return new NodeGraph({ nodes: g.nodes as never, links: g.links, output: 'out.value' });
}

const scalar = (g: Sketch, name: string, value: number): string =>
    `${g.op(name, m.value.with({ value }))}.value`;

/**
 * As juntas da rocha em duas famílias quase perpendiculares, de espaçamento regular (spec 050, a pesquisa de rochas): a
 * rocha em blocos retangulares de `size` metros (x, y, z) — as camadas quase horizontais, levemente inclinadas, e as
 * juntas verticais desencontradas de uma camada para a outra. No ponto `position` (`vec3f`) de normal `normal`:
 * `cell`, o número do bloco em [0, 1]; `edge`, 1 na linha da junta (a `width` metros dela, 0), só das juntas que
 * cortam a face (a junta paralela à face não aparece nela); `bed`, os metros abaixo da junta horizontal de cima;
 * `ledge`, um número por camada em [−1, 1] (a saliência dela). As camadas ondulam e o comprimento dos blocos varia. Serve
 * ao grafo de geometria (o relevo dos blocos) e ao de material (a fenda, o tom de cada bloco), com as mesmas células.
 */
export function jointBlocks(
    g: Sketch,
    name: string,
    position: string,
    normal: string,
    size: Vec3,
    width: number,
    seed = 37,
): { cell: string; edge: string; bed: string; ledge: string } {
    const id = (n: string): string => `${name}_${n}`;
    g.op(id('at'), m.split3, { v: position });
    g.op(id('n'), m.split3, { v: normal });
    // As camadas: a altura mais um pouco de x e de z (o mergulho de uns 4°).
    g.op(id('dip_x'), m.mul, { a: `${id('at')}.x`, b: scalar(g, id('dip_xk'), 0.07) });
    g.op(id('dip_z'), m.mul, { a: `${id('at')}.z`, b: scalar(g, id('dip_zk'), 0.04) });
    g.op(id('h0'), m.add, { a: `${id('at')}.y`, b: `${id('dip_x')}.value` });
    g.op(id('h1'), m.add, { a: `${id('h0')}.value`, b: `${id('dip_z')}.value` });
    // As camadas ondulam e mudam de espessura (um ruído largo, até uma camada): a rocha não é parede de tijolo.
    g.op(id('wave'), nodes.noise.fbm3.with({ scale: 0.4 / size[0], seed: seed + 5, octaves: 2 }), { p: position });
    g.op(id('h'), m.add, {
        a: `${id('h1')}.value`,
        b: `${g.op(id('wave_m'), m.mul, { a: `${id('wave')}.value`, b: scalar(g, id('wave_k'), 0.9 * size[1]) })}.value`,
    });
    g.op(id('qy'), m.div, { a: `${id('h')}.value`, b: scalar(g, id('sy'), size[1]) });
    g.op(id('row'), m.floor, { x: `${id('qy')}.value` });
    // A camada inteira: um número por camada (a saliência dela) e o comprimento dos blocos, que varia ao longo dela.
    g.op(id('row_y'), m.mul, { a: `${id('row')}.value`, b: scalar(g, id('row_k'), 7.31) });
    g.op(id('row_p'), m.combine3, { x: scalar(g, id('row_x'), 0.37), y: `${id('row_y')}.value`, z: scalar(g, id('row_z'), 0.61) });
    g.op(id('ledge'), nodes.noise.value3.with({ scale: 1, seed: seed + 9 }), { p: `${id('row_p')}.value` });
    g.op(id('run_p'), m.combine3, {
        x: `${g.op(id('run_x'), m.mul, { a: `${id('at')}.x`, b: scalar(g, id('run_k'), 0.45 / size[0]) })}.value`,
        y: `${id('row_y')}.value`,
        z: `${g.op(id('run_z'), m.mul, { a: `${id('at')}.z`, b: `${id('run_k')}.value` })}.value`,
    });
    g.op(id('run'), nodes.noise.gradient3.with({ scale: 1, seed: seed + 11 }), { p: `${id('run_p')}.value` });
    g.op(id('run_m'), m.mul, { a: `${id('run')}.value`, b: scalar(g, id('run_mk'), 1.6) });
    // O desencontro das juntas verticais: cada camada deslocada por uma fração irracional do bloco.
    const axes: [string, number, number][] = [
        ['x', size[0], 0.618],
        ['z', size[2], 0.382],
    ];
    for (const [axis, length, shift] of axes) {
        g.op(id(`bond_${axis}`), m.fract, {
            x: `${g.op(id(`bond_${axis}0`), m.mul, { a: `${id('row')}.value`, b: scalar(g, id(`bond_${axis}k`), shift) })}.value`,
        });
        g.op(id(`q${axis}`), m.add, {
            a: `${g.op(id(`q${axis}0`), m.div, { a: `${id('at')}.${axis}`, b: scalar(g, id(`s${axis}`), length) })}.value`,
            b: `${g.op(id(`shift_${axis}`), m.add, { a: `${id(`bond_${axis}`)}.value`, b: `${id('run_m')}.value` })}.value`,
        });
    }
    g.op(id('q'), m.combine3, { x: `${id('qx')}.value`, y: `${id('qy')}.value`, z: `${id('qz')}.value` });
    g.op(id('cells'), nodes.noise.cellular3.with({ scale: 1, jitter: 0, seed }), { p: `${id('q')}.value` });
    const one = scalar(g, id('one'), 1);
    const zero = scalar(g, id('zero'), 0);
    const reach = scalar(g, id('width'), width);
    let edge = '';
    for (const [axis, length] of [['x', size[0]], ['y', size[1]], ['z', size[2]]] as const) {
        g.op(id(`f${axis}`), m.fract, { x: `${id(`q${axis}`)}.value` });
        g.op(id(`g${axis}`), m.sub, { a: one, b: `${id(`f${axis}`)}.value` });
        g.op(id(`d${axis}`), m.mul, {
            a: `${g.op(id(`near${axis}`), m.min, { a: `${id(`f${axis}`)}.value`, b: `${id(`g${axis}`)}.value` })}.value`,
            b: scalar(g, id(`len${axis}`), length),
        });
        g.op(id(`line${axis}`), m.sub, {
            a: one,
            b: `${g.op(id(`step${axis}`), m.smoothstep, { edge0: zero, edge1: reach, x: `${id(`d${axis}`)}.value` })}.value`,
        });
        // A junta perpendicular ao eixo só aparece na face que ela corta: o peso 1 − n².
        g.op(id(`w${axis}`), m.sub, {
            a: one,
            b: `${g.op(id(`nn${axis}`), m.mul, { a: `${id('n')}.${axis}`, b: `${id('n')}.${axis}` })}.value`,
        });
        g.op(id(`e${axis}`), m.mul, { a: `${id(`line${axis}`)}.value`, b: `${id(`w${axis}`)}.value` });
        edge = edge === '' ? `${id(`e${axis}`)}.value` : `${g.op(id(`max${axis}`), m.max, { a: edge, b: `${id(`e${axis}`)}.value` })}.value`;
    }
    g.op(id('bed'), m.mul, { a: `${id('gy')}.value`, b: `${id('leny')}.value` });
    return { cell: `${id('cells')}.cell`, edge, bed: `${id('bed')}.value`, ledge: `${id('ledge')}.value` };
}

/** A influência da água numa superfície: regras por posição, da cena (o nível da água, a queda, a corrente). */
export interface WaterInfluence {
    /** A altura (m) acima da água mais próxima: negativa debaixo dela, grande longe dela (também para os lados). */
    readonly above: Rule;
    /** O respingo em [0, 1] (1 junto da queda): sempre escuro e úmido. Padrão: nenhum. */
    readonly splash?: Rule;
    /** Onde a água corre em [0, 1] (o leito, a face da queda): a rocha polida. Padrão: nenhum. */
    readonly flow?: Rule;
}

/**
 * As faixas da água para cima, pela altura acima dela com a borda irregular (um ruído de 6 cm) — deixadas em `g`:
 * `wet` (o molhado: 1 da água até 3 cm acima, 0 a 28 cm; 1 no respingo), `wet_gloss` (o brilho da película: some a
 * 10 cm — ao secar o brilho vai antes do escuro, a borda da zona molhada fica escura e fosca), `wet_line` (a linha
 * d'água), `wet_under` (debaixo da água), `wet_moss` (a faixa de mais musgo, de 8 a 35 cm acima da água, e o respingo)
 * e `wet_flow` (a corrente).
 */
function waterBands(g: Sketch, water: WaterInfluence): void {
    if ('wet' in g.nodes) return;
    g.nodes.s ??= nodes.input.surfaceSample();
    const above = water.above(g);
    g.op('wet_ragged', nodes.noise.fbm3.with({ scale: 3.1, seed: 211, octaves: 3 }), { p: 's.world_position' });
    g.op('wet_h', m.add, {
        a: above,
        b: `${g.op('wet_ragged_m', m.mul, { a: 'wet_ragged.value', b: scalar(g, 'wet_ragged_k', 0.06) })}.value`,
    });
    const splash = water.splash?.(g) ?? scalar(g, 'wet_no_splash', 0);
    g.op('wet', m.max, { a: range(g, 'wet_band', 'wet_h.value', 0.03, 0.28, 1, 0), b: splash });
    g.op('wet_gloss', m.max, {
        a: range(g, 'wet_film', 'wet_h.value', 0, 0.1, 1, 0),
        b: `${g.op('wet_spray', m.mul, { a: splash, b: scalar(g, 'wet_spray_k', 0.7) })}.value`,
    });
    g.op('wet_off', m.abs, { x: `${g.op('wet_line_h', m.sub, { a: 'wet_h.value', b: scalar(g, 'wet_line_0', 0.012) })}.value` });
    range(g, 'wet_line', 'wet_off.value', 0.004, 0.035, 1, 0);
    range(g, 'wet_under', 'wet_h.value', -0.04, 0, 1, 0);
    g.op('wet_moss', m.max, {
        a: `${g.op('wet_moss_band', m.mul, {
            a: range(g, 'wet_moss_low', 'wet_h.value', 0.03, 0.1),
            b: range(g, 'wet_moss_high', 'wet_h.value', 0.3, 0.6, 1, 0),
        })}.value`,
        b: `${g.op('wet_moss_spray', m.mul, { a: splash, b: scalar(g, 'wet_moss_spray_k', 0.8) })}.value`,
    });
    g.op('wet_flow', m.add, { a: water.flow?.(g) ?? scalar(g, 'wet_no_flow', 0) });
}

/**
 * A cor `tint` molhada (Lagarde, *Water drop 3b*): escurecida pela porosidade — `difuso *= mix(1, mix(1, 0.2,
 * porosidade), molhado)` —, mais saturada, com a linha d'água mais escura. `name` é o prefixo dos nós.
 */
function wetColor(g: Sketch, name: string, tint: string, porosity: number): string {
    const dark = scale3(g, `${name}_dark`, tint, `${g.op(`${name}_dim`, m.mul, {
        a: range(g, `${name}_pores`, 'wet.value', 0, 1, 1, 1 - 0.8 * porosity),
        b: range(g, `${name}_line`, 'wet_line.value', 0, 1, 1, 0.72),
    })}.value`);
    g.op(`${name}_luma`, nodes.color.luminance, { c: dark });
    g.op(`${name}_gray`, m.combine3, { x: `${name}_luma.value`, y: `${name}_luma.value`, z: `${name}_luma.value` });
    // A saturação: a cor afastada do cinza dela (até 35% a mais no molhado).
    return mix3(g, `${name}_wet`, `${name}_gray.value`, dark, range(g, `${name}_sat`, 'wet.value', 0, 1, 1, 1.35));
}

/**
 * O brilho de uma superfície sob a influência da água: a película (o peso `wet_gloss`, lisa) e a rocha polida pela
 * corrente (`polish`, de 0 a 1, o peso no seco onde a água corre; `dry`, o peso em todo o resto) — áspero acima da água.
 */
function wetGloss(g: Sketch, polish: number, dry = 0): Gloss {
    g.op('gloss_base', m.max, {
        a: `${g.op('gloss_polish', m.mul, { a: 'wet_flow.value', b: scalar(g, 'gloss_polish_k', polish) })}.value`,
        b: scalar(g, 'gloss_dry', dry),
    });
    g.op('gloss', m.max, { a: 'wet_gloss.value', b: 'gloss_base.value' });
    // A película de água é lisa (0,24: acima do limiar do reflexo traçado do motor); a rocha polida, menos (0,5).
    return { weight: 'gloss.value', roughness: range(g, 'gloss_rough', 'wet_gloss.value', 0, 1, 0.5, 0.24) };
}

/**
 * A variação de cor em escala grande (spec 050, a pesquisa de rochas): três ruídos em coordenadas do mundo (8 m, 2 m e
 * 60 cm) que atravessam o paredão, o chão e as pedras — o conjunto fica uma formação só — e um desvio leve entre o
 * quente e o frio. Devolve a cor `tint` com ela.
 */
function formation(g: Sketch, name: string, tint: string, amount = 1): string {
    g.nodes.s ??= nodes.input.surfaceSample();
    if (!('form_tone' in g.nodes)) {
        g.op('form_a', nodes.noise.fbm3.with({ scale: 0.13, seed: 201, octaves: 2 }), { p: 's.world_position' });
        g.op('form_b', nodes.noise.fbm3.with({ scale: 0.5, seed: 202, octaves: 2 }), { p: 's.world_position' });
        g.op('form_c', nodes.noise.fbm3.with({ scale: 1.7, seed: 203, octaves: 2 }), { p: 's.world_position' });
        g.op('form_ab', m.mul, {
            a: range(g, 'form_at', 'form_a.value', -0.5, 0.5, 1 - 0.24 * amount, 1 + 0.24 * amount),
            b: range(g, 'form_bt', 'form_b.value', -0.5, 0.5, 1 - 0.16 * amount, 1 + 0.16 * amount),
        });
        g.op('form_tone', m.mul, {
            a: 'form_ab.value',
            b: range(g, 'form_ct', 'form_c.value', -0.5, 0.5, 1 - 0.09 * amount, 1 + 0.09 * amount),
        });
        g.op('form_hue_n', nodes.noise.fbm3.with({ scale: 0.21, seed: 204, octaves: 2 }), { p: 's.world_position' });
        mix3(
            g,
            'form_hue',
            color(g, 'form_warm', [1.07, 1, 0.9]),
            color(g, 'form_cool', [0.93, 1, 1.08]),
            range(g, 'form_hue_t', 'form_hue_n.value', -0.4, 0.4),
        );
    }
    g.op(`${name}_formed`, m.mul3, { a: scale3(g, `${name}_form`, tint, 'form_tone.value'), b: 'form_hue.value' });
    return `${name}_formed.value`;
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
    /** A cor da rocha no escuro e no claro. Padrão: ardósia cinza (a rocha seca reflete de 0,2 a 0,4). */
    readonly dark?: Vec3;
    readonly pale?: Vec3;
    /**
     * Os blocos das juntas (m; x, y, z): a rocha em blocos retangulares (`jointBlocks`), com a fenda nas juntas e o tom
     * de cada bloco, no lugar das lascas irregulares. Os mesmos blocos do relevo da malha.
     */
    readonly joints?: Vec3;
    /** A influência da água (o molhado, o brilho, o musgo da faixa úmida). Padrão: nenhuma. */
    readonly water?: WaterInfluence;
}

/**
 * A camada da rocha fraturada (ardósia). Sem `joints`: lascas de `chip` metros achatadas ao longo do mergulho, cada uma
 * de um tom, separadas por fendas escuras (onde a distância às duas lascas vizinhas é quase igual: `f2 − f1` pequeno).
 * Com `joints`: os blocos retangulares das duas famílias de juntas, e dentro de cada um as lâminas (um terço da altura) —
 * a fenda na junta, o tom por bloco; a ferrugem escorre das juntas horizontais (a mancha de ferro nasce na fenda e
 * desce uns 20 cm), em vez de espalhada. As camadas finas da clivagem e a face áspera em relevo. Deixa em `g` o nó
 * `rock_crack` (1 na fenda) e, com `joints`, `rock_bed` (os metros abaixo da junta horizontal de cima).
 */
export function fracturedLayer(g: Sketch, options: FracturedRockOptions = {}): Layer {
    const dip = options.dip ?? [0.45, 0.8, 0.3];
    space(g);
    space(g, 'cleave', dip);
    let open = '';
    let tone = '';
    let seep = '';
    if (options.joints !== undefined) {
        const [sx, sy, sz] = options.joints;
        const big = jointBlocks(g, 'joint', 's.world_position', 's.normal', options.joints, 0.022);
        const small = jointBlocks(g, 'chink', 's.world_position', 's.normal', [sx / 2, sy / 3, sz / 2], 0.008, 39);
        g.op('rock_crack', m.max, {
            a: big.edge,
            b: `${g.op('chink_faint', m.mul, { a: small.edge, b: scalar(g, 'chink_k', 0.4) })}.value`,
        });
        g.op('rock_bed', m.add, { a: big.bed });
        open = 'rock_crack.value';
        tone = `${g.op('block_tone', m.mul, {
            a: range(g, 'joint_tone', big.cell, 0, 1, 0.8, 1.2),
            b: range(g, 'chink_tone', small.cell, 0, 1, 0.9, 1.1),
        })}.value`;
        // A ferrugem nasce na junta horizontal e desce: forte logo abaixo dela, nada a 22 cm.
        seep = range(g, 'rust_seep', big.bed, 0.01, 0.22, 1, 0);
    } else {
        const chip = 1 / (options.chip ?? 0.2);
        // As lascas: células achatadas três vezes ao longo do mergulho (placas), no espaço da clivagem.
        g.op('chip_stretch', m.value3.with({ value: [1, 3, 1] }));
        g.op('chip_p', m.mul3, { a: 'cleave.p', b: 'chip_stretch.value' });
        g.op('chips', nodes.noise.cellular3.with({ scale: chip, seed: 41 }), { p: 'chip_p.value' });
        g.op('chip_edge', m.sub, { a: 'chips.f2', b: 'chips.f1' });
        open = range(g, 'rock_crack', 'chip_edge.value', 0.006, 0.04, 1, 0);
        tone = range(g, 'chip_tone', 'chips.cell', 0, 1, 0.78, 1.18);
    }
    // A clivagem (folhas finas ao longo do mergulho) e a face áspera.
    grain(g, 'folia', [2.5, 26, 2.5], 3, 3, 'cleave');
    grain(g, 'rough', 9, 2, 8);
    grain(g, 'stain', 0.9, 2, 19);
    const fine = grit(g);
    const base = mix3(
        g,
        'rock_base',
        color(g, 'rock_dark', options.dark ?? [0.13, 0.13, 0.135]),
        color(g, 'rock_pale', options.pale ?? [0.3, 0.295, 0.28]),
        range(g, 'rock_band', 'folia.value', -0.5, 0.5),
    );
    // O tom por lasca (ou por bloco) e por placa, e a face mais clara onde a aspereza sobe (a aresta gasta).
    g.op('tone_a', m.mul, {
        a: tone,
        b: range(g, 'slab_tone', 'stain.value', -0.5, 0.5, 1.2, 0.8),
    });
    g.op('tone_b', m.mul, {
        a: 'tone_a.value',
        b: range(g, 'rough_tone', 'rough.value', -0.5, 0.5, 0.82, 1.18),
    });
    g.op('tone', m.mul, { a: 'tone_b.value', b: fine.tone });
    const toned = scale3(g, 'rock_toned', base, 'tone.value');
    let rust = range(g, 'rust_t', 'stain.value', 0.05, 0.5, 0, options.rust ?? 0.45);
    if (seep !== '') {
        // Onde a mancha larga deixa (o ferro não está em toda junta), a que escorre da junta; o resto, um terço.
        rust = `${g.op('rust_caused', m.mul, { a: rust, b: range(g, 'rust_at', seep, 0, 1, 0.3, 1.5) })}.value`;
    }
    const rusty = mix3(g, 'rock_rusty', toned, color(g, 'rust', [0.3, 0.19, 0.1]), rust);
    // As fendas: quase pretas.
    g.op('crack', m.add, { a: open });
    const cracked = scale3(
        g,
        'rock_color',
        rusty,
        range(g, 'crack_dark', 'crack.value', 0, 1, 1, 0.18),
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

/** A camada do musgo: almofadas de verde-oliva (o musgo de verdade é pouco saturado), mais escuras no fundo, com o relevo fofo. */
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
            color(g, 'moss_deep', [0.022, 0.05, 0.013]),
            color(g, 'moss_bright', [0.085, 0.14, 0.035]),
            'moss_t.value',
        ),
        relief: sum(g, 'moss_relief', [relief(g, 'cushion', 14), relief(g, 'fluff', 3)]),
    };
}

/**
 * A rocha fraturada (o paredão, os blocos angulosos caídos dele), com a variação de cor da formação. Com `water`: molhada
 * e escura junto da água, a película lisa, e o musgo nas faces de cima do bloco na faixa úmida (o bloco caído é
 * substrato estável; debaixo da água, nenhum).
 */
export function fracturedRock(options: FracturedRockOptions = {}): NodeGraph {
    const g = sketch();
    const rock = fracturedLayer(g, options);
    const formed = formation(g, 'block', rock.color);
    if (options.water === undefined) return finish(g, { color: formed, relief: rock.relief }, 0.9);
    waterBands(g, options.water);
    const wet = wetColor(g, 'block', formed, 0.6);
    const green = mossLayer(g);
    g.op('up', m.split3, { v: 's.normal' });
    g.op('moss_n', nodes.noise.fbm3.with({ scale: 6, seed: 63, octaves: 3 }), { p: 's.world_position' });
    g.op('moss_grow', m.add, {
        a: `${g.op('moss_top', m.mul, { a: range(g, 'moss_up', 'up.y', 0.35, 0.8), b: 'wet_moss.value' })}.value`,
        b: `${g.op('moss_var', m.mul, { a: 'moss_n.value', b: scalar(g, 'moss_var_k', 0.6) })}.value`,
    });
    g.op('moss_mask', m.mul, {
        a: range(g, 'moss_level', 'moss_grow.value', 0.55, 0.8),
        b: range(g, 'moss_dry', 'wet_under.value', 0, 1, 1, 0),
    });
    g.op('unit', m.value.with({ value: 1 }));
    g.op('bare', m.sub, { a: 'unit.value', b: 'moss_mask.value' });
    return finish(
        g,
        {
            color: mix3(g, 'cover', wet, green.color, 'moss_mask.value'),
            relief: sum(g, 'cover_relief', [
                scale3(g, 'rock_part', rock.relief, 'bare.value'),
                scale3(g, 'moss_part', green.relief, 'moss_mask.value'),
            ]),
        },
        0.9,
        // O musgo não brilha: a película só na rocha nua.
        glossOf(g, wetGloss(g, 0.25), 'bare.value'),
    );
}

/** O brilho `gloss` com o peso multiplicado por `by` (onde a superfície é outra coisa — o musgo — não há película). */
function glossOf(g: Sketch, gloss: Gloss, by: string): Gloss {
    return { weight: `${g.op('gloss_on', m.mul, { a: gloss.weight, b: by })}.value`, roughness: gloss.roughness };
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
    const each = range(g, 'each', 'lot.value', -0.7, 0.7, 0.8, 1.16);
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

/**
 * O seixo de rio da rocha `kind` (cada pedra da cena com o seu tom), com a variação de cor da formação. O seixo é liso (a
 * água o poliu): um brilho leve no seco. Com `water`: molhado e escuro junto da água e debaixo dela, com a película; sem
 * musgo (o seixo rola).
 */
export function riverPebble(kind: PebbleKind, water?: WaterInfluence): NodeGraph {
    const g = sketch();
    const layer = pebbleLayer(g, kind);
    const formed = formation(g, 'pebble', layer.color, 0.7);
    const smooth = kind === 'granite' || kind === 'brown' || kind === 'basalt';
    if (water === undefined) return finish(g, { color: formed, relief: layer.relief }, smooth ? 0.75 : 0.9);
    waterBands(g, water);
    return finish(
        g,
        { color: wetColor(g, 'pebble', formed, smooth ? 0.35 : 0.55), relief: layer.relief },
        smooth ? 0.75 : 0.9,
        wetGloss(g, 0, smooth ? 0.3 : 0.08),
    );
}

/** Opções do terreno natural. */
export interface NaturalTerrainOptions extends FracturedRockOptions {
    /**
     * A umidade do chão em [0, 1] (1 junto da água): quanto do chão é cascalho (o leito e as margens são de pedra).
     * Padrão: a marca do leito no uv da malha (`uv.x`: 1 no leito, de 1 a 0 pela margem — o terreno com rede de água).
     */
    readonly damp?: Rule;
}

/**
 * Os escorridos da face íngreme (spec 050, a pesquisa de rochas): listras escuras verticais de biofilme onde a água
 * escorre de vez em quando — nascem numa junta horizontal (uma linha a cada `every` metros de altura, no mergulho das
 * camadas), só em algumas colunas (um ruído liso de 11 cm ao longo da face), e descem afinando até sumir antes da linha de
 * baixo. Só cor. Devolve a máscara em [0, 1].
 */
function streaks(g: Sketch, every: number): string {
    g.op('streak_at', m.split3, { v: 's.world_position' });
    g.op('streak_h', m.add, {
        a: `${g.op('streak_h0', m.add, {
            a: 'streak_at.y',
            b: `${g.op('streak_dx', m.mul, { a: 'streak_at.x', b: scalar(g, 'streak_dxk', 0.07) })}.value`,
        })}.value`,
        b: `${g.op('streak_dz', m.mul, { a: 'streak_at.z', b: scalar(g, 'streak_dzk', 0.04) })}.value`,
    });
    g.op('streak_q', m.div, { a: 'streak_h.value', b: scalar(g, 'streak_every', every) });
    g.op('streak_row', m.floor, { x: 'streak_q.value' });
    // A fração da descida: 0 na junta de onde nasce, 1 na de baixo.
    g.op('streak_down', m.sub, {
        a: scalar(g, 'streak_one', 1),
        b: `${g.op('streak_f', m.fract, { x: 'streak_q.value' })}.value`,
    });
    // As colunas: o ruído ao longo da face (x e z), outro em cada linha de nascença.
    g.op('streak_p', m.combine3, {
        x: `${g.op('streak_px', m.mul, { a: 'streak_at.x', b: scalar(g, 'streak_wide', 9) })}.value`,
        y: `${g.op('streak_py', m.mul, { a: 'streak_row.value', b: scalar(g, 'streak_jump', 5.37) })}.value`,
        z: `${g.op('streak_pz', m.mul, { a: 'streak_at.z', b: 'streak_wide.value' })}.value`,
    });
    g.op('streak_col', nodes.noise.gradient3.with({ scale: 1, seed: 221 }), { p: 'streak_p.value' });
    // Afinando: o nível que a coluna tem de passar sobe com a descida (a listra estreita e some).
    g.op('streak_over', m.sub, {
        a: 'streak_col.value',
        b: range(g, 'streak_level', 'streak_down.value', 0, 1, 0.02, 0.42),
    });
    g.op('streak', m.mul, {
        a: range(g, 'streak_in', 'streak_over.value', 0, 0.12),
        b: range(g, 'streak_start', 'streak_down.value', 0, 0.05),
    });
    return 'streak.value';
}

/**
 * O terreno inteiro num material: a rocha fraturada onde é íngreme, a terra com cascalho onde é plano, e o musgo. A
 * mesma variação de cor da formação atravessa tudo. Com `water` (a influência da água, pelas regras da cena):
 *  - o contato: a faixa molhada escura e mais saturada (pela porosidade), a película lisa só perto da água (a borda da
 *    zona molhada fica escura e fosca), a linha d'água, o respingo escuro junto da queda;
 *  - debaixo da água: a rocha com a película de algas nos trechos calmos e o sedimento fino claro nos vãos entre as
 *    pedras do fundo (menos onde a água corre);
 *  - a rugosidade: polida onde a água corre (o leito, a face da queda), áspera acima;
 *  - o musgo: mais denso na faixa de 8 a 35 cm acima da água e no respingo, em linhas ao longo das juntas, e em
 *    manchas no plano — nenhum debaixo da água e pouco na corrente;
 *  - na face íngreme: os escorridos escuros que nascem das juntas e descem afinando.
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
    const water = options.water ?? { above: (k) => scalar(k, 'dry_above', 100) };
    waterBands(g, water);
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
    g.op('up', m.split3, { v: 's.normal' });
    // Plano: o chão; íngreme (mais de uns 50°): a rocha.
    const level = range(g, 'level', 'up.y', 0.58, 0.8);
    g.op('unit', m.value.with({ value: 1 }));
    g.op('steep', m.sub, { a: 'unit.value', b: level });
    // Os escorridos: na rocha íngreme, o biofilme quase preto.
    g.op('streak_on', m.mul, { a: streaks(g, 2 * (options.joints?.[1] ?? 0.45)), b: 'steep.value' });
    const streaked = mix3(
        g,
        'rock_streaked',
        rock.color,
        color(g, 'biofilm', [0.04, 0.045, 0.036]),
        range(g, 'streak_t', 'streak_on.value', 0, 1, 0, 0.5),
    );
    // Debaixo da água, nos vãos entre as pedras do fundo (onde nenhuma das três redes é pedra), o sedimento fino claro:
    // em manchas, e menos onde a água corre.
    g.op('sediment_n', nodes.noise.fbm3.with({ scale: 2.6, seed: 231, octaves: 3 }), { p: 's.world_position' });
    g.op('gaps', m.mul, {
        a: range(g, 'gap_cobble', 'cobble_mask.value', 0, 1, 1, 0),
        b: range(g, 'gap_pebble', 'pebble_mask.value', 0, 1, 1, 0.15),
    });
    g.op('sediment_a', m.mul, { a: 'wet_under.value', b: 'gaps.value' });
    g.op('sediment_b', m.mul, {
        a: range(g, 'sediment_patch', 'sediment_n.value', -0.25, 0.2),
        b: range(g, 'sediment_calm', 'wet_flow.value', 0, 1, 1, 0.35),
    });
    g.op('sediment', m.mul, { a: 'sediment_a.value', b: 'sediment_b.value' });
    const bed = mix3(
        g,
        'ground_silted',
        ground.color,
        scale3(g, 'silt', color(g, 'silt_color', [0.47, 0.42, 0.33]), 'sand_tone.value'),
        range(g, 'silt_t', 'sediment.value', 0, 1, 0, 0.85),
    );
    const land = formation(g, 'land', mix3(g, 'land', streaked, bed, level));
    // O molhado (a terra é mais porosa que a rocha) e, debaixo da água parada, a película de algas na rocha.
    const wet = wetColor(g, 'land', land, 0.75);
    g.op('algae_a', m.mul, { a: 'wet_under.value', b: 'steep.value' });
    g.op('algae', m.mul, { a: 'algae_a.value', b: range(g, 'algae_calm', 'wet_flow.value', 0, 1, 0.4, 0.1) });
    const toned = mix3(g, 'land_algae', wet, color(g, 'algae_color', [0.07, 0.085, 0.04]), 'algae.value');
    // O musgo: a faixa úmida acima da água e o respingo; as linhas ao longo das juntas (mais no úmido); as manchas no
    // plano, onde um ruído deixa.
    g.op('moss_joint', m.mul, {
        a: 'crack.value',
        b: range(g, 'moss_joint_k', 'wet_moss.value', 0, 1, 0.3, 0.5),
    });
    const terms = [
        range(g, 'moss_flat', 'up.y', 0, 1, 0, 0.28),
        range(g, 'moss_patch', 'patch.value', -1, 1, -0.5, 0.5),
        range(g, 'moss_fine', 'rough.value', -1, 1, -0.3, 0.3),
        // A faixa úmida em manchas (um tapete contínuo em volta da água não existe): onde o ruído deixa.
        `${g.op('moss_damp', m.mul, { a: 'wet_moss.value', b: range(g, 'moss_damp_k', 'patch.value', -0.35, 0.3, 0.12, 0.62) })}.value`,
        'moss_joint.value',
    ].reduce((a, b, k) => `${g.op(`moss_sum${k}`, m.add, { a, b })}.value`);
    g.op('moss_keep', m.mul, {
        a: range(g, 'moss_dry', 'wet_under.value', 0, 1, 1, 0),
        b: range(g, 'moss_washed', 'wet_flow.value', 0, 1, 1, 0.35),
    });
    g.op('moss_mask', m.mul, { a: range(g, 'moss_level', terms, 0.62, 0.8), b: 'moss_keep.value' });
    g.op('bare', m.sub, { a: 'unit.value', b: 'moss_mask.value' });
    // A rocha polida onde a água corre: o relevo dela cai a um terço.
    g.op('worn', m.mul, { a: 'bare.value', b: range(g, 'worn_t', 'wet_flow.value', 0, 1, 1, 0.33) });
    // Duas normais: a da rocha com o musgo, no uv da malha, e a do chão, na planta; a do chão vale no plano sem musgo.
    g.op('rock_normal', nodes.surface.reliefNormal, {
        relief: sum(g, 'cover_relief', [
            scale3(g, 'rock_part', rock.relief, 'worn.value'),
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
    return close(
        g,
        mix3(g, 'cover', toned, green.color, 'moss_mask.value'),
        'normal.value',
        0.93,
        glossOf(g, wetGloss(g, 0.45), 'bare.value'),
    );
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
