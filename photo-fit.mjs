// 估算照片预览在屏幕上的占位：对比旧固定值 (0.10,-0.14,-5.4) 与新自适应距离
import * as THREE from 'three'

const W = 390
const H = 844
const dpr = 1.45

function makeCamera(w, h) {
  const ratio = w / h
  const camera = new THREE.PerspectiveCamera(40, ratio, 0.3, 150)
  // 上游 scene.js:214 相机位置
  camera.position.set(0, 3.45, Math.min(44, Math.max(40, 19.7 / ratio)))
  camera.lookAt(0, 0.74, 0)
  camera.updateMatrixWorld(true)
  return camera
}

const R = 1.34 * 1.3 // 相框外沿半径 × 选中放大 1.3

function ndcBox(camera, centerWorld) {
  const dir = camera.getWorldDirection(new THREE.Vector3())
  const right = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 1, 0)).normalize()
  const up = new THREE.Vector3().crossVectors(right, dir).normalize()
  let xs = [], ys = []
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      const p = centerWorld.clone().addScaledVector(right, sx * R).addScaledVector(up, sy * R)
      const v = p.project(camera)
      xs.push(v.x)
      ys.push(v.y)
    }
  }
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) }
}

function previewPoint(camera, mode) {
  if (mode === 'old') {
    return new THREE.Vector3(0.1, -0.14, -5.4).applyQuaternion(camera.quaternion).add(camera.position)
  }
  const halfH = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)
  const halfW = halfH * camera.aspect
  const d = Math.max(R / halfH, R / halfW) * 1.12
  return new THREE.Vector3(0, halfH * d * 0.04, -d).applyQuaternion(camera.quaternion).add(camera.position)
}

for (const [label, w, h] of [['桌面 1600×1000', 1600, 1000], ['手机竖屏 390×844', W, H], ['手机横屏 844×390', 844, 390]]) {
  const camera = makeCamera(w, h)
  for (const mode of ['old', 'new']) {
    const c = previewPoint(camera, mode)
    const b = ndcBox(camera, c)
    const overL = Math.max(0, -1 - b.x0)
    const overR = Math.max(0, b.x1 - 1)
    const overB = Math.max(0, -1 - b.y0)
    const overT = Math.max(0, b.y1 - 1)
    const drawnW = (Math.min(1, b.x1) - Math.max(-1, b.x0)) / 2
    const drawnH = (Math.min(1, b.y1) - Math.max(-1, b.y0)) / 2
    console.log(
      `${label} ${mode.padEnd(3)}  x:[${b.x0.toFixed(2)}, ${b.x1.toFixed(2)}]  y:[${b.y0.toFixed(2)}, ${b.y1.toFixed(2)}]  ` +
        `可见 ${(drawnW * 100).toFixed(0)}%×${(drawnH * 100).toFixed(0)}%  ` +
        `出界 L${(overL * 100).toFixed(0)}% R${(overR * 100).toFixed(0)}% B${(overB * 100).toFixed(0)}% T${(overT * 100).toFixed(0)}%`
    )
  }
}
