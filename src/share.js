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
    if (!payloadPhotos.length) throw new Error('too-large')
    payloadPhotos.shift()
    skipped += 1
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

  return {
    id: result.id,
    hasAudio,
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
