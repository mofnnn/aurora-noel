import qrcode from 'qrcode-generator'

const endpoint = '/api/gift'
const MAX_PHOTO_CHARS = 900 * 1024
const MAX_AUDIO_BYTES = 5 * 1024 * 1024

async function loadBitmap(file) {
  if (typeof createImageBitmap === 'function') {
    try { return await createImageBitmap(file) } catch {}
  }
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    return image
  } finally {
    URL.revokeObjectURL(url)
  }
}

export async function compressPhoto(file, max = 1440, quality = .82) {
  const source = await loadBitmap(file)
  const width = source.width || source.naturalWidth
  const height = source.height || source.naturalHeight
  const ratio = Math.min(1, max / Math.max(width, height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * ratio))
  canvas.height = Math.max(1, Math.round(height * ratio))
  canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height)
  source.close?.()
  let data = canvas.toDataURL('image/webp', quality)
  if (!data.startsWith('data:image/webp')) data = canvas.toDataURL('image/jpeg', quality)
  return data
}

const MAX_SHARE_PHOTOS = 12
const MAX_BG_CHARS = 700 * 1024
const MAX_BODY_CHARS = 5 * 1024 * 1024

// 微信的链接卡片只认 jpg/png 的 og:image（webp 时经常只剩文字），
// 所以分享时我们自己画一张 1200×630 的 JPEG 封面跟礼盒一起存上去。
const COVER_WIDTH = 1200
const COVER_HEIGHT = 630
const MAX_COVER_CHARS = 420 * 1024

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + rr, y)
  ctx.arcTo(x + w, y, x + w, y + h, rr)
  ctx.arcTo(x + w, y + h, x, y + h, rr)
  ctx.arcTo(x, y + h, x, y, rr)
  ctx.arcTo(x, y, x + w, y, rr)
  ctx.closePath()
}

function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = reject
    image.src = src
  })
}

function wrapLines(ctx, text, maxWidth, maxLines) {
  const chars = Array.from(String(text || '').replace(/\s+/g, ' ').trim())
  const lines = []
  let line = ''
  for (const ch of chars) {
    const next = line + ch
    if (line && ctx.measureText(next).width > maxWidth) {
      lines.push(line)
      if (lines.length === maxLines) return lines
      line = ch
    } else {
      line = next
    }
  }
  if (line) lines.push(line)
  return lines.slice(0, maxLines)
}

async function buildCover({ name, message, from, photo, url }) {
  const canvas = document.createElement('canvas')
  canvas.width = COVER_WIDTH
  canvas.height = COVER_HEIGHT
  const ctx = canvas.getContext('2d')
  if (!ctx) return ''

  const sky = ctx.createLinearGradient(0, 0, 0, COVER_HEIGHT)
  sky.addColorStop(0, '#050d16')
  sky.addColorStop(.55, '#0b2231')
  sky.addColorStop(1, '#132f41')
  ctx.fillStyle = sky
  ctx.fillRect(0, 0, COVER_WIDTH, COVER_HEIGHT)

  const aurora = ctx.createRadialGradient(790, 80, 10, 790, 120, 640)
  aurora.addColorStop(0, 'rgba(96,255,196,.30)')
  aurora.addColorStop(.55, 'rgba(46,150,160,.13)')
  aurora.addColorStop(1, 'rgba(8,18,28,0)')
  ctx.fillStyle = aurora
  ctx.fillRect(0, 0, COVER_WIDTH, COVER_HEIGHT)

  const warm = ctx.createRadialGradient(1020, 560, 10, 1020, 560, 340)
  warm.addColorStop(0, 'rgba(255,196,110,.20)')
  warm.addColorStop(1, 'rgba(0,0,0,0)')
  ctx.fillStyle = warm
  ctx.fillRect(0, 0, COVER_WIDTH, COVER_HEIGHT)

  let seed = 7
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  for (let index = 0; index < 150; index++) {
    ctx.fillStyle = `rgba(230,246,255,${.08 + rand() * .32})`
    ctx.beginPath()
    ctx.arc(rand() * COVER_WIDTH, rand() * COVER_HEIGHT * .84, .5 + rand() * 1.7, 0, Math.PI * 2)
    ctx.fill()
  }

  ctx.fillStyle = 'rgba(5,14,22,.9)'
  const tree = (bx, baseline, width, height) => {
    ctx.beginPath()
    ctx.moveTo(bx, baseline)
    ctx.lineTo(bx + width / 2, baseline - height)
    ctx.lineTo(bx + width, baseline)
    ctx.closePath()
    ctx.fill()
  }
  tree(880, 648, 250, 260)
  tree(1000, 648, 280, 360)
  tree(1100, 648, 210, 220)

  // 带二维码时，内容整体收进 1:1 中间安全区（微信卡片会裁掉两侧），二维码才不会被裁没
  const card = Boolean(url)
  const photoBox = photo ? (card ? { x: 296, y: 60, w: 196, h: 216 } : { x: 76, y: 96, w: 444, h: 440 }) : null
  if (photoBox) {
    const image = await loadImageElement(photo).catch(() => null)
    if (image) {
      const ratio = Math.max(photoBox.w / image.width, photoBox.h / image.height)
      const width = image.width * ratio
      const height = image.height * ratio
      ctx.save()
      roundRect(ctx, photoBox.x, photoBox.y, photoBox.w, photoBox.h, 20)
      ctx.clip()
      ctx.drawImage(image, photoBox.x + (photoBox.w - width) / 2, photoBox.y + (photoBox.h - height) / 2, width, height)
      ctx.restore()
      ctx.strokeStyle = 'rgba(255,214,138,.82)'
      ctx.lineWidth = 3
      roundRect(ctx, photoBox.x, photoBox.y, photoBox.w, photoBox.h, 20)
      ctx.stroke()
    }
  }

  const left = card ? 520 : photoBox ? 572 : 84
  const textRight = card ? 892 : COVER_WIDTH - 72
  const maxWidth = textRight - left
  const who = String(from || name || '有人').slice(0, 14)
  ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = 'rgba(150,200,185,.92)'
  ctx.font = '600 20px "PingFang SC","Microsoft YaHei",system-ui,sans-serif'
  try { ctx.letterSpacing = '6px' } catch {}
  ctx.fillText('AURORA NOËL · 圣诞分享', left, card ? 124 : 152)
  try { ctx.letterSpacing = '0px' } catch {}

  ctx.fillStyle = '#f3ead9'
  ctx.font = `500 ${card ? 38 : photoBox ? 44 : 50}px "Songti SC","Noto Serif SC",Georgia,serif`
  ctx.fillText(`${who} 给你留了一棵`, left, card ? 214 : 244)

  ctx.fillStyle = '#ffe3a8'
  ctx.font = `600 ${card ? 68 : photoBox ? 82 : 92}px "Songti SC","Noto Serif SC",Georgia,serif`
  ctx.fillText('圣诞树', left, card ? 300 : 340)

  ctx.fillStyle = '#cfe0da'
  ctx.font = `400 ${card ? 25 : photoBox ? 27 : 30}px "PingFang SC","Microsoft YaHei",system-ui,sans-serif`
  wrapLines(ctx, message || '愿今夜的星光，落在你身旁。', maxWidth, card ? 3 : 3)
    .forEach((line, index) => ctx.fillText(line, left, (card ? 352 : 408) + index * (card ? 30 : 42)))

  // 二维码里是最终分享链接；和文字二选一，不再把域名印在图上
  if (url) {
    try {
      const code = qrcode(0, 'M')
      code.addData(url)
      code.make()
      const count = code.getModuleCount()
      const panel = 178
      const px = card ? 511 : COVER_WIDTH - 56 - panel
      const py = card ? 408 : 398
      ctx.fillStyle = 'rgba(246,250,247,.97)'
      roundRect(ctx, px, py, panel, panel, 16)
      ctx.fill()
      const cell = Math.max(2, Math.floor((panel - 24) / count))
      const size = cell * count
      const ox = px + (panel - size) / 2
      const oy = py + (panel - size) / 2
      ctx.fillStyle = '#08131c'
      for (let row = 0; row < count; row++) {
        for (let col = 0; col < count; col++) {
          if (code.isDark(row, col)) ctx.fillRect(ox + col * cell, oy + row * cell, cell, cell)
        }
      }
      ctx.fillStyle = 'rgba(127,167,155,.95)'
      ctx.font = '400 18px "PingFang SC","Microsoft YaHei",system-ui,sans-serif'
      ctx.textAlign = 'center'
      ctx.fillText('扫码打开', px + panel / 2, py + panel + 26)
      ctx.textAlign = 'left'
    } catch {}
  }

  for (const quality of [.82, .72, .62]) {
    const data = canvas.toDataURL('image/jpeg', quality)
    if (data.startsWith('data:image/jpeg') && data.length <= MAX_COVER_CHARS) return data
  }
  return ''
}

async function uploadCover(id, dataUrl) {
  const comma = dataUrl.indexOf(',')
  if (comma < 0) return false
  const binary = atob(dataUrl.slice(comma + 1))
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  try {
    const response = await fetch(`${endpoint}?id=${encodeURIComponent(id)}&cover=1`, {
      method: 'PUT',
      headers: { 'content-type': 'image/jpeg' },
      body: bytes,
    })
    return response.ok
  } catch { return false }
}

export async function createShareLink({ name, message, from, removed, photos, audioFile, expose, scene, background, code, onProgress, onAudioProgress }) {
  if (location.protocol === 'file:') throw new Error('unavailable')
  if (audioFile && audioFile.size > MAX_AUDIO_BYTES) throw new Error('audio-too-large')

  const usable = photos.filter(item => item.blob)
  const candidates = usable.length > MAX_SHARE_PHOTOS ? usable.slice(-MAX_SHARE_PHOTOS) : usable
  const payloadPhotos = []
  let skipped = Math.max(0, usable.length - candidates.length)
  for (let index = 0; index < candidates.length; index++) {
    const item = candidates[index]
    let data = ''
    try {
      data = await compressPhoto(item.blob)
    } catch {
      skipped += 1
      onProgress?.(index + 1, candidates.length)
      continue
    }
    if (data.length > MAX_PHOTO_CHARS) {
      skipped += 1
      onProgress?.(index + 1, candidates.length)
      continue
    }
    payloadPhotos.push({ name: item.name, data })
    onProgress?.(index + 1, candidates.length)
  }

  // 上传的背景图（只有图片能跟着走，视频太大）压到 700KB 内塞进礼盒
  let payloadBg = null
  if (background?.blob && background.kind === 'image') {
    try {
      const data = await compressPhoto(background.blob, 1800, .8)
      if (data.length <= MAX_BG_CHARS) payloadBg = { name: background.name || '背景图', data }
    } catch {}
  }

  let body = ''
  for (;;) {
    body = JSON.stringify({
      name,
      message,
      from: from || '',
      removed,
      photos: payloadPhotos,
      audioName: audioFile?.name || '',
      hasAudio: Boolean(audioFile),
      expose: Boolean(expose),
      ...(scene ? { scene } : {}),
      ...(payloadBg ? { bg: payloadBg } : {}),
    })
    if (body.length <= MAX_BODY_CHARS) break
    if (payloadPhotos.length) {
      payloadPhotos.shift()
      skipped += 1
      continue
    }
    if (payloadBg) { payloadBg = null; continue }
    throw new Error('too-large')
  }

  let response
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(code ? { 'x-invite-code': code } : {}),
      },
      body,
    })
  } catch {
    throw new Error('network')
  }
  const type = response.headers.get('content-type') || ''
  if (!type.includes('application/json')) throw new Error('unavailable')
  const result = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(result.error || 'failed')

  let hasAudio = false
  if (audioFile) {
    onAudioProgress?.('正在上传音乐…')
    let audioResponse
    try {
      audioResponse = await fetch(`${endpoint}?id=${encodeURIComponent(result.id)}`, {
        method: 'PUT',
        headers: { 'content-type': audioFile.type || 'audio/mpeg' },
        body: audioFile,
      })
    } catch {
      await fetch(`${endpoint}?id=${encodeURIComponent(result.id)}`, { method: 'DELETE' }).catch(() => {})
      throw new Error('network')
    }
    if (!audioResponse.ok) {
      await fetch(`${endpoint}?id=${encodeURIComponent(result.id)}`, { method: 'DELETE' }).catch(() => {})
      throw new Error(audioResponse.status === 413 ? 'audio-too-large' : 'audio-failed')
    }
    hasAudio = true
    onAudioProgress?.('')
  }

  // 分享页：优先用 /gift/<id>（服务器会渲染带图文的预览卡片），
  // 静态托管（Netlify/Cloudflare）没有这个路由时退回 ?gift=<id>
  let url = `${location.origin}${location.pathname}?gift=${result.id}`
  try {
    const probe = await fetch(`/gift/${result.id}`, { method: 'HEAD' })
    if (probe.ok && probe.headers.get('x-gift-preview') === '1') url = `${location.origin}/gift/${result.id}`
  } catch {}

  // 二维码里是最终链接，所以封面要等 id 和链接都确定后再画，再用 PUT 补上去
  let hasCover = false
  try {
    const cover = await buildCover({ name, message, from, photo: payloadPhotos[0]?.data, url })
    if (cover) hasCover = await uploadCover(result.id, cover)
  } catch { hasCover = false }

  return {
    id: result.id,
    hasAudio,
    hasCover,
    url,
    photoCount: payloadPhotos.length,
    bgIncluded: Boolean(payloadBg),
    skipped,
    invite: result.invite || null,
  }
}

export async function fetchInvite(code) {
  if (!code) return null
  try {
    const response = await fetch(`/api/code/${encodeURIComponent(code)}`)
    if (!response.ok) return null
    const result = await response.json()
    return result && result.ok === false ? null : result
  } catch {
    return null
  }
}

async function fetchWithRetry(url, attempts = 3) {
  let response
  for (let index = 0; index < attempts; index++) {
    response = await fetch(url)
    if (response.status !== 404 || index === attempts - 1) return response
    await new Promise(resolve => setTimeout(resolve, 1500))
  }
  return response
}

export async function loadGift(id) {
  if (location.protocol === 'file:') throw new Error('unavailable')
  let response
  try {
    response = await fetchWithRetry(`${endpoint}?id=${encodeURIComponent(id)}`)
  } catch {
    throw new Error('network')
  }
  const type = response.headers.get('content-type') || ''
  if (!type.includes('application/json')) throw new Error('unavailable')
  const result = await response.json().catch(() => ({}))
  if (response.status === 404) throw new Error('not-found')
  if (response.status === 410) throw new Error('expired')
  if (!response.ok) throw new Error(result.error || 'failed')
  return result
}

export async function loadGiftAudio(id) {
  if (location.protocol === 'file:') throw new Error('unavailable')
  const response = await fetchWithRetry(`${endpoint}?id=${encodeURIComponent(id)}&audio=1`)
  if (!response.ok) throw new Error('audio-failed')
  return response.blob()
}
