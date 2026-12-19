// O palco comum das cenas de física e de partículas (specs 045 a 047): a câmera, a luz do sol com sombra e o piso
// quadriculado.
import {
    Camera,
    DirectionalLight,
    MaterialFunction,
    PlaneGeometry,
    StandardMaterial,
    Transform,
    type Application,
} from 'clayflow/web';
import { H, W } from '../size';

export type Vec3 = readonly [number, number, number];

/** A câmera da cena; devolve quem a move (posição, alvo). */
export function stageCamera(
    app: Application,
    fovY: number,
    position: Vec3,
    target: Vec3,
    far = 200,
): (p: Vec3, t: Vec3) => void {
    const view = new Transform({
        position: [...position, 1],
        rotation: Transform.lookRotation(position, target),
    });
    app.world.insert(
        new Camera({ fov: fovY, aspect: W / H, aspectMode: 'fixed', near: 0.05, far }).add(view),
    );
    return (p, t) => {
        view.data.position = [...p, 1];
        view.data.rotation = Transform.lookRotation(p, t);
    };
}

/** A câmera dando a volta em `target`, a `radius` de distância e `height` acima dele, uma volta a cada `period` quadros. */
export function orbit(
    move: (p: Vec3, t: Vec3) => void,
    target: Vec3,
    radius: number,
    height: number,
    period: number,
    start = 0,
): (i: number) => void {
    return (i) => {
        const a = start + (2 * Math.PI * i) / period;
        move(
            [target[0] + radius * Math.sin(a), target[1] + height, target[2] + radius * Math.cos(a)],
            target,
        );
    };
}

/** A luz do sol com sombra. */
export function stageSun(app: Application, direction: Vec3 = [-0.4, -1, -0.3], intensity = 3): void {
    app.world.insert(
        new DirectionalLight({
            direction: [...direction, 0],
            intensity,
            castShadow: true,
            shadow: { size: [2048, 2048] },
        }),
    );
}

const CHECKER =
    'fn material_fn(s: SurfaceSample, m: StandardMaterial, data: MaterialFnParams) -> Closure {\n'
    + '    let c = (floor(s.world_position.x) + floor(s.world_position.z)) % 2.0;\n'
    + '    return closure_diffuse(mix(vec3f(0.32), vec3f(0.6), abs(c)), 0.0);\n'
    + '}';

/** O piso de `size` metros de lado em y = `height`; `checker`: quadriculado de 1 m. */
export function stageFloor(app: Application, size: number, height = 0, checker = true): void {
    const floor = new PlaneGeometry({ size: [size, size] })
        .add(new StandardMaterial({ albedo: [0.65, 0.65, 0.67, 1], roughness: 0.9 }))
        .add(new Transform({ position: [0, height, 0, 1] }));
    if (checker) floor.add(new MaterialFunction({ code: CHECKER }));
    app.world.insert(floor);
}
