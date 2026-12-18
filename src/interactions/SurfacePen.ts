import * as THREE from 'three';

const _plane = new THREE.Plane();
const _n = new THREE.Vector3();
const _p = new THREE.Vector3();
const _hit = new THREE.Vector3();
const _right = new THREE.Vector3();
const _upv = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _cam = new THREE.Vector3();

/**
 * A pen on a flat surface of an object, in the object's local coordinates.
 * With a free cursor it follows the mouse ray; under pointer lock it moves by
 * relative mouse motion projected onto the surface.
 */
export class SurfacePen {
  readonly local = new THREE.Vector3();
  active = false;
  private readonly normalLocal: THREE.Vector3;
  private readonly pointLocal: THREE.Vector3;

  constructor(normalLocal: THREE.Vector3, pointLocal: THREE.Vector3) {
    this.normalLocal = normalLocal.clone().normalize();
    this.pointLocal = pointLocal.clone();
  }

  private worldPlane(object: THREE.Object3D): THREE.Plane {
    object.updateMatrixWorld(true);
    _n.copy(this.normalLocal).transformDirection(object.matrixWorld);
    _p.copy(this.pointLocal).applyMatrix4(object.matrixWorld);
    return _plane.setFromNormalAndCoplanarPoint(_n, _p);
  }

  /** Place the pen where the ray meets the surface. Returns false if it misses. */
  fromRay(object: THREE.Object3D, ray: THREE.Ray): boolean {
    if (!ray.intersectPlane(this.worldPlane(object), _hit)) return false;
    this.local.copy(object.worldToLocal(_hit));
    this.active = true;
    return true;
  }

  /** Move the pen by relative mouse motion (pointer lock). */
  fromDelta(object: THREE.Object3D, camera: THREE.Camera, dx: number, dy: number): void {
    object.updateMatrixWorld(true);
    object.getWorldQuaternion(_q).invert();
    object.getWorldScale(_s);
    const scale = Math.max(1e-4, (_s.x + _s.y + _s.z) / 3);
    _right.setFromMatrixColumn(camera.matrixWorld, 0).applyQuaternion(_q);
    _upv.setFromMatrixColumn(camera.matrixWorld, 1).applyQuaternion(_q);
    _right.addScaledVector(this.normalLocal, -_right.dot(this.normalLocal)).normalize();
    _upv.addScaledVector(this.normalLocal, -_upv.dot(this.normalLocal)).normalize();
    _p.copy(this.local).applyMatrix4(object.matrixWorld);
    const dist = camera.getWorldPosition(_cam).distanceTo(_p);
    const k = (0.0016 * Math.max(0.3, dist)) / scale;
    this.local.addScaledVector(_right, dx * k).addScaledVector(_upv, -dy * k);
    // Stay on the surface plane.
    _p.copy(this.local).sub(this.pointLocal);
    this.local.addScaledVector(this.normalLocal, -_p.dot(this.normalLocal));
    this.active = true;
  }
}
