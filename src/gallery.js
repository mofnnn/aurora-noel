import * as T from 'three'

const turn = Math.PI * 2
// 相框外沿半宽（metalRing 的 1.34）× 选中时的放大倍数，用来算竖屏下的预览距离
const FRAME_RADIUS = 1.34 * 1.3
// 照片被点到镜头前、定格放大时，金属框离镜头很近，反射加泛光会让整框发白发蓝；
// 按这个系数把"正在预览的这一张"单独压暗，其余相框不受影响。
const ACTIVE_FRAME = .5

function roundedOutline(path, width, height, radius) {
  const x = width / 2, y = height / 2
  path.moveTo(-x + radius, -y)
  path.lineTo(x - radius, -y)
  path.quadraticCurveTo(x, -y, x, -y + radius)
  path.lineTo(x, y - radius)
  path.quadraticCurveTo(x, y, x - radius, y)
  path.lineTo(-x + radius, y)
  path.quadraticCurveTo(-x, y, -x, y - radius)
  path.lineTo(-x, -y + radius)
  path.quadraticCurveTo(-x, -y, -x + radius, -y)
  return path
}

function metalRing(width, height, opening, depth, bevel, z) {
  const shape = roundedOutline(new T.Shape(), width, height, .044)
  shape.holes.push(roundedOutline(new T.Path(), opening, opening, .024))
  const ring = new T.ExtrudeGeometry(shape, {
    depth, bevelEnabled: true, bevelSegments: 2,
    bevelSize: bevel, bevelThickness: bevel, curveSegments: 4,
  })
  ring.translate(0, 0, z)
  return ring
}

// 专供相框使用的反射环境：暖主光 + 冷补光 + 细长灯条，金属边缘才会有锐利高光
function frameEnvironment(renderer) {
  const pmrem = new T.PMREMGenerator(renderer)
  const studio = new T.Scene()
  studio.background = new T.Color('#0a111c')
  const panel = (width, height, position, color, power) => {
    const mesh = new T.Mesh(
      new T.PlaneGeometry(width, height),
      new T.MeshBasicMaterial({ color: new T.Color(color).multiplyScalar(power), side: T.DoubleSide })
    )
    mesh.position.set(...position)
    mesh.lookAt(0, 0, 0)
    studio.add(mesh)
  }
  panel(7.2, 3.4, [-4.6, 2.7, 5.4], '#fff2d8', 5.4)
  panel(4.4, 5.6, [5.1, .9, 4.4], '#cfe2ff', 2.1)
  panel(.62, 7.4, [-1.1, 3.4, -4.9], '#ffffff', 9)
  panel(.34, 6.2, [3.6, -1.4, -3.8], '#ffe4b4', 6.5)
  panel(6.4, 1.1, [0, -3.9, 2.7], '#ffd6a1', 2.8)
  const texture = pmrem.fromScene(studio, .015).texture
  studio.traverse(object => {
    object.geometry?.dispose()
    object.material?.dispose()
  })
  pmrem.dispose()
  return texture
}

// 细密横向拉丝，让平面反射带一点真实金属的粗糙感
function brushedMetal() {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 512
  const context = canvas.getContext('2d')
  context.fillStyle = '#8f8f8f'
  context.fillRect(0, 0, 512, 512)
  for (let i = 0; i < 12000; i++) {
    const value = 95 + Math.floor(Math.random() * 110)
    context.fillStyle = `rgba(${value},${value},${value},.22)`
    context.fillRect(0, Math.random() * 512, 512, 1)
  }
  const texture = new T.CanvasTexture(canvas)
  texture.wrapS = texture.wrapT = T.RepeatWrapping
  texture.repeat.set(2, 2)
  return texture
}

function metalFrame(envMap, brushed) {
  const rail = metalRing(1.34, 1.34, 1.182, .102, .025, -.052)
  const lip = metalRing(1.208, 1.208, 1.154, .020, .008, .054)
  const plate = new T.BoxGeometry(1.196, 1.196, .087)
  const artPlane = new T.PlaneGeometry(1.159, 1.159)
  const gold = new T.MeshPhysicalMaterial({
    color: '#e7bd82', metalness: 1, roughness: .33, roughnessMap: brushed,
    envMap, envMapIntensity: 3.1, clearcoat: .65, clearcoatRoughness: .07,
  })
  const polished = new T.MeshPhysicalMaterial({
    color: '#fff0c8', metalness: 1, roughness: .10, envMap, envMapIntensity: 3.4,
  })
  const backing = new T.MeshStandardMaterial({
    color: '#292e34', metalness: .92, roughness: .3, envMap, envMapIntensity: 1.7,
  })
  const sealPoints = []
  for(let arm = 0; arm < 6; arm++) {
    const angle = arm * turn / 6 + Math.PI / 2
    const x = Math.cos(angle), y = Math.sin(angle)
    sealPoints.push(0, 0, -.046, x * .135, y * .135, -.046)
    sealPoints.push(x * .086, y * .086, -.046, x * .114 - y * .036, y * .114 + x * .036, -.046)
    sealPoints.push(x * .086, y * .086, -.046, x * .114 + y * .036, y * .114 - x * .036, -.046)
  }
  const seal = new T.BufferGeometry()
  seal.setAttribute('position', new T.Float32BufferAttribute(sealPoints, 3))
  const engraving = new T.LineBasicMaterial({ color: '#ad9471', transparent: true, opacity: .75 })

  const baseGold = 3.1, basePolished = 3.4, baseBacking = 1.7

  return {
    make() {
      const pivot = new T.Group()
      // 每张卡用自己的金属材质：照片被点到画面中间放大时，只把这一张的反射压下去，
      // 后面的相框保持原样，不会一片一起变暗。
      const ownGold = gold.clone(), ownPolished = polished.clone(), ownBacking = backing.clone()
      const ownEngraving = engraving.clone()
      const box = new T.Mesh(plate, ownBacking)
      const art = new T.Mesh(artPlane, new T.MeshBasicMaterial({ color: '#b5ac95', toneMapped: false, fog: false }))
      art.position.z = .053
      pivot.add(new T.Mesh(rail, ownGold), new T.Mesh(lip, ownPolished), box, new T.LineSegments(seal, ownEngraving), art)
      const frame = { pivot, box, art, ownGold, ownPolished, ownBacking, ownEngraving, intensity: 1 }
      frame.setIntensity = value => {
        const k = Number.isFinite(value) ? T.MathUtils.clamp(value, .15, 1.8) : 1
        if (Math.abs(k - frame.intensity) < .002) return
        frame.intensity = k
        ownGold.envMapIntensity = baseGold * k
        ownPolished.envMapIntensity = basePolished * k
        ownBacking.envMapIntensity = baseBacking * k
        ownEngraving.opacity = .75 * Math.min(1, k)
      }
      return frame
    },
    // 相框的“亮”主要来自金属对环境的反射强度，压这个倍数就能整体变暗/变亮而不改颜色
    setBrightness(value) {
      const k = Number.isFinite(value) ? T.MathUtils.clamp(value, .3, 1.8) : 1
      gold.envMapIntensity = baseGold * k
      polished.envMapIntensity = basePolished * k
      backing.envMapIntensity = baseBacking * k
      engraving.opacity = .75 * Math.min(1, k)
    },
    dispose() {
      for (const resource of [rail, lip, plate, artPlane, seal, gold, polished, backing, engraving, brushed, envMap])resource.dispose()
    },
  }
}

export function makeGallery(reduce, renderer) {
  const root = new T.Group()
  const cards = new Map()
  const ray = new T.Raycaster()
  const pointer = new T.Vector2(), anchor = new T.Vector2()
  const releasePoint = new T.Vector2()
  const desired = new T.Vector3(), preview = new T.Vector3()
  const tmpWorld = new T.Vector3(), tmpNdc = new T.Vector3()
  const facing = new T.Quaternion(), desiredRotation = new T.Quaternion(), pitch = new T.Quaternion()
  const up = new T.Vector3(0, 1, 0)
  const envMap = frameEnvironment(renderer)
  const maxAnisotropy = renderer.capabilities.getMaxAnisotropy()
  const frameModel = metalFrame(envMap, brushedMetal())
  const loader = new T.TextureLoader()
  const results = []
  let lastOrbit = null
  let hitTargets = [], hovered = null, grabbed = null, tapped = null, selected = null
  let grabbedByHand = false, releasedPhoto = null, pinchLostAt = null
  let lastHitAt = 0
  let flipCard = null, flipAt = -1
  // 放大预览卡在屏幕上的包围盒（NDC），用来把“悬停”钉在它身上
  let previewBox = null
  let holdClock = 0
  let settleAt = 0
  let nextPosition = 0
  let bright = 1

  function update(items) {
    const current = new Set(items.map(item => item.id))
    for (const [id, card] of cards) {
      if (current.has(id)) continue
      root.remove(card.group)
      card.art.material.map?.dispose()
      card.art.material.dispose()
      card.ownGold.dispose()
      card.ownPolished.dispose()
      card.ownBacking.dispose()
      card.ownEngraving.dispose()
      cards.delete(id)
    }
    for (const item of items) {
      if (cards.has(item.id)) continue
      const index = nextPosition++
      const angle = index * 2.399963 + .53
      const radius = 8 + Math.floor(index / 8) % 3 * .47
      const home = new T.Vector3(Math.sin(angle) * radius, -3.67 + (index * 7 % 9) * .60, Math.cos(angle) * radius)
      const group = new T.Group()
      group.position.copy(home)
      group.scale.setScalar(.87)
      const frame = frameModel.make()
      frame.box.userData.id = item.id
      group.add(frame.pivot)
      root.add(group)
      const card = {...frame, group, home, index, angle, id: item.id, flipTime: 1}
      cards.set(item.id, card)
      loader.load(item.url, texture => {
        if (cards.get(item.id) !== card) {
          texture.dispose()
          return
        }
        texture.colorSpace = T.SRGBColorSpace
        texture.anisotropy = maxAnisotropy
        const ratio = texture.image.width / texture.image.height
        if (ratio > 1) {
          texture.repeat.x = 1 / ratio
          texture.offset.x = (1 - texture.repeat.x) / 2
        } else if (ratio > 0) {
          texture.repeat.y = ratio
          texture.offset.y = (1 - ratio) / 2
        }
        card.art.material.color.setRGB(bright, bright, bright)
        card.art.material.map = texture
        card.art.material.needsUpdate = true
      }, undefined, () => {})
    }
    hitTargets = [...cards.values()].map(card => card.box)
    if (!cards.has(tapped)) tapped = null
    if (!cards.has(hovered)) hovered = null
    if (!cards.has(grabbed)) grabbed = null
    if (!cards.has(releasedPhoto)) releasedPhoto = null
    if (!cards.has(selected)) selected = null
  }

  function hitTest(camera, x, y) {
    root.updateWorldMatrix(true, true)
    ray.setFromCamera(pointer.set(x, y), camera)
    results.length = 0
    ray.intersectObjects(hitTargets, false, results)
    return results[0]?.object.userData.id ?? null
  }

  function tap(camera, x, y) {
    const hit = hitTest(camera, x, y)
    tapped = hit && hit !== tapped ? hit : null
    return Boolean(hit)
  }

  function frame(camera, input, time, dt, orbitAngle) {
    // time 在“减少动效”模式下不推进，抓取宽限单独计时
    holdClock += dt
    if (grabbedByHand) {
      if (input.pinch) pinchLostAt = null
      else if (pinchLostAt === null) pinchLostAt = holdClock
    }
    // 手势识别偶尔会漏掉一帧捏合，短暂宽限内仍视为抓着照片
    const pinchGrace = grabbedByHand && pinchLostAt !== null && holdClock - pinchLostAt < .1
    const holding = grabbedByHand
      ? input.hand && (input.pinch || pinchGrace)
      : !input.hand && input.pinch
    if (grabbed && !holding) {
      if (grabbedByHand) {
        releasedPhoto = grabbed
        releasePoint.set(input.x, input.y)
        hovered = null
      }
      grabbed = null
      grabbedByHand = false
      pinchLostAt = null
    }
    const target = !grabbed && input.active ? hitTest(camera, input.x, input.y) : null
    if (input.hand && releasedPhoto && (input.pinch || (input.active && target !== releasedPhoto && releasePoint.distanceToSquared(pointer) > .14**2))) {
      releasedPhoto = null
    }
    const canHover = input.active && !grabbed && !(input.hand && releasedPhoto)
    const hit = canHover ? target : null
    // 卡片被选中后会飞向镜头前放大，光标下的射线随即落空（或者落到旁边另一张卡上）。
    // 只要指针还在放大后的那张照片范围内，就认为“仍然悬停在它上面”：既不取消，
    // 也不切到别的卡——否则照片会在原位和预览之间来回弹，每次重放翻牌，看起来就是不停抖动。
    const holdingPreview = Boolean(hovered && previewBox && previewBox.id === hovered && input.active
      && Math.abs(pointer.x - previewBox.cx) <= previewBox.hw
      && Math.abs(pointer.y - previewBox.cy) <= previewBox.hh)
    if (!canHover) {
      hovered = null
    } else if (hit) {
      if (hit !== hovered && !holdingPreview) {
        hovered = hit
        anchor.copy(pointer)
      }
      lastHitAt = holdClock
    } else if (hovered && !holdingPreview) {
      // 手部光标天生有抖动，只给鼠标看“真的移开”，手部再留 0.25s 宽限
      const slack = input.hand ? .2 : .06
      const drifted = anchor.distanceTo(pointer) > slack
      const lostLong = input.hand && holdClock - lastHitAt > .25
      if (drifted || lostLong) hovered = null
    }
    if (input.pinch && hovered && !grabbed) {
      grabbed = hovered
      grabbedByHand = Boolean(input.hand)
      pinchLostAt = null
    }
    const selection = tapped || grabbed || hovered
    if (selection !== selected) settleAt = holdClock
    if (selection && selection !== selected && !reduce && (selection !== flipCard || holdClock - flipAt > .6)) {
      cards.get(selection).flipTime = 0
      flipCard = selection
      flipAt = holdClock
    }
    selected = selection

    root.getWorldQuaternion(facing).invert().multiply(camera.quaternion)
    if (selected) {
      // 桌面 5.4 的距离是按 40° 垂直视角配 16:10 画幅定的；竖屏时横向视野会收窄到
      // 桌面的一半以下，同一个距离下相框比屏幕还宽一倍，只能露出中间一条，看起来
      // 就是「照片跑到右边、被切掉一半」。这里按当前 fov 与宽高比算一个刚好装得下
      // 相框的距离，并放回画面中间。
      if (camera.aspect < 1) {
        const halfH = Math.tan(T.MathUtils.degToRad(camera.fov) / 2)
        const halfW = halfH * camera.aspect
        const dist = Math.max(FRAME_RADIUS / halfH, FRAME_RADIUS / halfW) * 1.12
        preview.set(0, halfH * dist * .04, -dist).applyQuaternion(camera.quaternion).add(camera.position)
      } else {
        preview.set(.10, -.14, -5.4).applyQuaternion(camera.quaternion).add(camera.position)
      }
      root.worldToLocal(preview)
    }

    const orbitStep = lastOrbit === null
      ? 0
      : Math.atan2(Math.sin(orbitAngle - lastOrbit), Math.cos(orbitAngle - lastOrbit))
    lastOrbit = orbitAngle
    const movement = 1 - Math.exp(-dt * 5.6)
    const alignment = 1 - Math.exp(-dt * 9)
    for (const card of cards.values()) {
      const active = card.id === selected
      desired.copy(card.home)
      if (!reduce) desired.y += Math.sin(time * .92 + card.index * 1.3) * .16
      if (active) desired.copy(preview)
      const tilt = active ? 0 : Math.sin(orbitAngle + card.angle) * .36
      desiredRotation.copy(facing).multiply(pitch.setFromAxisAngle(up, tilt))
      // 飞过去的那段用插值；落位后直接吸附到目标，避免「追着一个随相机移动的目标跑」
      // 留下的滞后随帧间隔抖动——这正是点击/捏合放大后照片左右轻微发抖的原因。
      const settled = active && holdClock - settleAt > .8
      if (!settled) {
        if (active) {
          // 相册挂在随圣诞树一起自转的 tree.root 下面：本地坐标每帧都会被父级转走一点，
          // 直接插值到「相机前的固定点」会留下一个恒定的角度残差，照片就稳定偏在画面
          // 一侧（竖屏上还会被切掉半张）。先把本地位置按本帧转角反向转回去，再插值。
          card.group.position.applyAxisAngle(up, -orbitStep)
        }
        card.group.position.lerp(desired, movement)
        card.group.quaternion.slerp(desiredRotation, alignment)
      } else {
        card.group.position.copy(desired)
        card.group.quaternion.copy(desiredRotation)
      }
      card.group.scale.setScalar(T.MathUtils.damp(card.group.scale.x, active ? 1.3 : .87, 5.6, dt))
      card.setIntensity(bright * (active ? ACTIVE_FRAME : 1))
      if (card.art.material.map) card.art.material.color.setRGB(bright, bright, bright)

      if (card.flipTime < 1) {
        card.flipTime = Math.min(1, card.flipTime + dt / 1.05)
        const eased = T.MathUtils.smoothstep(card.flipTime, 0, 1)
        card.pivot.rotation.y = eased < 1 ? eased * turn : 0
      }
    }
    // 记录放大预览卡的屏幕包围盒，供下一帧判断“指针是否还压在它上面”
    if (selected) {
      const card = cards.get(selected)
      card.group.getWorldPosition(tmpWorld)
      const dist = Math.max(camera.position.distanceTo(tmpWorld), .001)
      tmpNdc.copy(tmpWorld).project(camera)
      const halfH = Math.max(Math.tan(T.MathUtils.degToRad(camera.fov) / 2) * dist, .001)
      const halfW = Math.max(halfH * camera.aspect, .001)
      const radius = (card.box.geometry?.parameters?.width || 1.196) / 2 * card.group.scale.x * 1.05
      previewBox = {
        id: selected,
        cx: tmpNdc.x,
        cy: tmpNdc.y,
        hw: radius / halfW,
        hh: radius / halfH,
      }
    } else {
      previewBox = null
    }

    return Boolean(selected)
  }

  return {
    root, update, frame, tap,
    setBrightness(value) {
      bright = Number.isFinite(value) ? T.MathUtils.clamp(value, .3, 1.8) : 1
      frameModel.setBrightness(bright)
      for (const card of cards.values()) {
        card.setIntensity(bright * (card.id === selected ? ACTIVE_FRAME : 1))
        card.art.material.color.setRGB(bright, bright, bright)
      }
    },
    dispose() {
      update([])
      frameModel.dispose()
    },
  }
}
