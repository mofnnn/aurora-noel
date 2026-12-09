#!/usr/bin/env node
/**
 * 极光圣诞树 · 自托管服务（零依赖，Node >= 20）
 *
 * 两个职责：
 *   1) /api/gift   —— 与上游 Cloudflare/Netlify 版完全同契约的分享接口
 *                     POST {name,message,removed,photos[{name,data}],audioName,hasAudio} -> {id}
 *                     PUT  ?id=&<raw audio body>            （content-type: audio/*）
 *                     GET  ?id=                             （JSON）
 *                     GET  ?id=&audio=1                     （音频字节）
 *                     DELETE ?id=
 *   2) 静态托管    —— SERVE_STATIC=1 时顺带托管站点（前面没有 Caddy 时用；
 *                     有 Caddy/Nginx 建议让它们托静态，本进程只跑 /api 更快）
 *
 * 存储：DATA_DIR/gifts/<id>.json    原始 payload（GET 直接回，零转换）
 *       DATA_DIR/gifts/<id>.meta.json  {createdAt, hasAudio, audioType, audioName, bytes}
 *       DATA_DIR/gifts/<id>.audio     音频原始字节
 *     过期（默认 30 天）在 GET 时判定并删除，另有每小时清扫。
 */
import http from 'node:http'
import { promises as fs, createReadStream } from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import crypto from 'node:crypto'

const PORT = Number(process.env.PORT || 8787)
const HOST = process.env.HOST || '127.0.0.1'
const PUBLIC_DIR = path.resolve(process.env.PUBLIC_DIR || './public')
const DATA_DIR = path.resolve(process.env.DATA_DIR || './data')
const GIFTS_DIR = path.join(DATA_DIR, 'gifts')
const TTL_MS = Number(process.env.TTL_DAYS || 30) * 86400_000
const MAX_BODY = Number(process.env.MAX_BODY_MB || 6) * 1024 * 1024
const MAX_AUDIO = Number(process.env.MAX_AUDIO_MB || 8) * 1024 * 1024
const SERVE_STATIC = process.env.SERVE_STATIC !== '0'
const TRUST_PROXY = process.env.TRUST_PROXY !== '0'
const ALLOW_ORIGIN = process.env.ALLOW_ORIGIN || ''
const RATE_MAX = Number(process.env.RATE_MAX || 30)      // 每窗口最多几次建分享
const RATE_WINDOW = Number(process.env.RATE_WINDOW_MS || 3600_000)
const APP_ORIGIN = (process.env.APP_ORIGIN || 'https://ggtips.xyz').replace(/\/+$/, '')
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || ''        // 为空 = 关闭 /admin
const WALL_FILE = path.join(DATA_DIR, 'wall.jsonl')
const SITE_PASSWORD = process.env.SITE_PASSWORD || ''      // 为空 = 站点不设口令
const SESSION_MS = Number(process.env.SESSION_DAYS || 30) * 86400_000
const SITE_SECRET = process.env.SITE_SECRET || (SITE_PASSWORD ? crypto.createHash('sha256').update(`aurora:${SITE_PASSWORD}`).digest('hex') : crypto.randomBytes(16).toString('hex'))
const CODES_FILE = path.join(DATA_DIR, 'codes.json')
const INVITE_QUOTA = Number(process.env.INVITE_QUOTA || 3)   // 每个码能生成几份礼盒
const NEED_CODE = process.env.NEED_CODE !== '0'              // 建礼盒是否必须邀请码
const DAILY_CREATE_MAX = Number(process.env.DAILY_CREATE_MAX || 50)

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.gif': 'image/gif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.wav': 'audio/wav',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
  '.wasm': 'application/wasm', '.data': 'application/octet-stream',
  '.tflite': 'application/octet-stream', '.binarypb': 'application/octet-stream',
  '.txt': 'text/plain; charset=utf-8',
}

const started = Date.now()
const log = (o) => process.stdout.write(JSON.stringify(o) + '\n')

/* ---------------- 小工具 ---------------- */

async function ensureDirs() {
  await fs.mkdir(GIFTS_DIR, { recursive: true })
}

const giftPath = (id, ext) => path.join(GIFTS_DIR, `${id}${ext}`)
const validId = (id) => /^[a-f0-9]{16}$/.test(id)
const newId = () => crypto.randomUUID().replace(/-/g, '').slice(0, 16)

function sendJSON(res, status, body, extra = {}) {
  const buf = Buffer.from(JSON.stringify(body))
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': buf.length,
    ...cors(),
    ...extra,
  })
  res.end(buf)
}

const cors = () => (ALLOW_ORIGIN
  ? { 'access-control-allow-origin': ALLOW_ORIGIN, 'access-control-allow-headers': 'content-type', 'access-control-allow-methods': 'GET,POST,PUT,DELETE,OPTIONS' }
  : {})

function clientIp(req) {
  if (TRUST_PROXY) {
    const xff = req.headers['x-forwarded-for']
    if (typeof xff === 'string' && xff) return xff.split(',')[0].trim()
  }
  return req.socket.remoteAddress || '-'
}

/** 读请求体，超过 limit 立刻中断（不把攻击流量读进内存） */
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length'] || 0)
    if (declared > limit) {
      const err = new Error('too-large'); err.status = 413; reject(err); return
    }
    const chunks = []
    let size = 0
    req.on('data', (c) => {
      size += c.length
      if (size > limit) {
        const err = new Error('too-large'); err.status = 413
        req.destroy(); reject(err); return
      }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

/** 写文件先落 .tmp 再 rename，断电不会留下半截 json */
async function writeAtomic(file, data) {
  const tmp = `${file}.${process.pid}.tmp`
  await fs.writeFile(tmp, data)
  await fs.rename(tmp, file)
}

async function readMeta(id) {
  try {
    return JSON.parse(await fs.readFile(giftPath(id, '.meta.json'), 'utf8'))
  } catch { return null }
}

async function removeGift(id) {
  await Promise.all(['.json', '.meta.json', '.audio', '.cover.jpg'].map(async (ext) => {
    try { await fs.unlink(giftPath(id, ext)) } catch {}
  }))
}

/* ---------------- 限流 ---------------- */

const buckets = new Map()
function allowPost(ip) {
  const now = Date.now()
  const b = buckets.get(ip)
  if (!b || now > b.reset) {
    buckets.set(ip, { count: 1, reset: now + RATE_WINDOW })
    return true
  }
  if (b.count >= RATE_MAX) return false
  b.count += 1
  return true
}

/* ---------------- 站点口令与会话 ---------------- */

const parseCookies = (req) => {
  const out = {}
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=')
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim())
  }
  return out
}

const hmac = (value) => crypto.createHmac('sha256', SITE_SECRET).update(value).digest('hex')

function makeSession() {
  const ts = String(Date.now())
  return `${ts}.${hmac(ts)}`
}

function sessionOk(req) {
  if (!SITE_PASSWORD) return true
  const raw = parseCookies(req).site_session || ''
  const [ts, sig] = raw.split('.')
  if (!ts || !sig) return false
  if (Date.now() - Number(ts) > SESSION_MS) return false
  const a = Buffer.from(sig), b = Buffer.from(hmac(ts))
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

function requestProto(req) {
  const header = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase()
  if (header) return header
  return req.socket && req.socket.encrypted ? 'https' : 'http'
}

function setSessionCookie(req, res) {
  const secure = requestProto(req) === 'https' ? '; Secure' : ''
  res.setHeader('set-cookie', `site_session=${makeSession()}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(SESSION_MS / 1000)}${secure}`)
}

function passwordOk(given) {
  const a = crypto.createHash('sha256').update(String(given || '')).digest()
  const b = crypto.createHash('sha256').update(SITE_PASSWORD).digest()
  return crypto.timingSafeEqual(a, b)
}

const loginTries = new Map()
function loginAllowed(ip) {
  const now = Date.now()
  const row = loginTries.get(ip)
  if (!row || now > row.until) return true
  return row.count < 3
}
function noteLoginFail(ip) {
  const now = Date.now()
  const row = loginTries.get(ip)
  if (!row || now > row.until) loginTries.set(ip, { count: 1, until: now + 300_000 })
  else row.count += 1
}

async function handleSession(req, res) {
  if (req.method === 'OPTIONS') { res.writeHead(204, cors()); return res.end() }
  if (req.method === 'GET' || req.method === 'HEAD') {
    return sendJSON(res, 200, { ok: sessionOk(req), required: Boolean(SITE_PASSWORD), owner: Boolean(ADMIN_TOKEN) && Boolean(SITE_PASSWORD) && sessionOk(req) })
  }
  if (req.method !== 'POST') return sendJSON(res, 405, { error: 'method' })
  if (!SITE_PASSWORD) { setSessionCookie(req, res); return sendJSON(res, 200, { ok: true, required: false }) }
  const ip = clientIp(req)
  if (!loginAllowed(ip)) return sendJSON(res, 429, { error: 'too-many-tries' })
  let raw
  try { raw = await readBody(req, 4096) } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }) }
  let body
  try { body = JSON.parse(raw.toString('utf8') || '{}') } catch { return sendJSON(res, 400, { error: 'bad-json' }) }
  if (!passwordOk(body.password)) {
    noteLoginFail(ip)
    log({ ev: 'login-fail', ip })
    return sendJSON(res, 401, { error: 'bad-password' })
  }
  loginTries.delete(ip)
  setSessionCookie(req, res)
  log({ ev: 'login-ok', ip })
  return sendJSON(res, 200, { ok: true })
}

async function handleAuth(req, res, url) {
  if (!SITE_PASSWORD) { res.writeHead(204); return res.end() }
  const gift = url.searchParams.get('gift') || ''
  if (gift) { res.writeHead(204); return res.end() }
  const code = url.searchParams.get('code') || ''
  if (code) {
    const row = await findCode(code)
    if (row && row.status !== 'revoked') { res.writeHead(204); return res.end() }
  }
  if (sessionOk(req)) { res.writeHead(204); return res.end() }
  res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
  res.end('auth required')
}

function handleLoginPage(req, res) {
  const html = pageShell('圣诞快乐', '私密站点', `
<p class="brand">✦ AURORA NOËL</p>
<h1>这里是我的<em>圣诞树</em></h1>
<p class="sub">这是一个私人小站。有邀请码可以直接用 <code>?code=…</code> 打开；访客请输入口令。</p>
<form class="login" method="post" onsubmit="return doLogin(event)">
  <input id="pw" type="password" autocomplete="current-password" placeholder="访问口令" aria-label="访问口令" />
  <button type="submit">进入</button>
  <p class="login-msg" id="msg"></p>
  <p class="login-alt">我有邀请码：<a href="#" id="code-entry">用邀请码进入</a></p>
</form>
<script>
async function doLogin (event) {
  event.preventDefault()
  var pw = document.getElementById('pw').value.trim()
  var msg = document.getElementById('msg')
  if (!pw) { msg.textContent = '请输入口令'; return false }
  msg.textContent = '正在验证…'
  try {
    var r = await fetch('/api/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: pw }) })
    if (r.ok) { location.replace('/'); return false }
    var data = await r.json().catch(function () { return {} })
    msg.textContent = data.error === 'too-many-tries' ? '试错太多次，请 5 分钟后再试' : '口令不对'
  } catch (e) { msg.textContent = '网络不通，请重试' }
  return false
}
document.getElementById('code-entry').addEventListener('click', function (event) {
  event.preventDefault()
  var code = (prompt('输入邀请码（例如 A7K2-9QMD）') || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '')
  if (code) location.replace('/?code=' + encodeURIComponent(code))
})
</script>`, `<style>
.login{display:flex;flex-direction:column;gap:10px;max-width:320px;margin:26px auto 0}
.login input{padding:13px 14px;border-radius:12px;border:1px solid #274653;background:#0b1a24;color:#eadfcb;font:inherit}
.login button{padding:13px 14px;border-radius:12px;border:1px solid #5c8f7f;background:#1d3b36;color:#eafaf2;font:inherit;cursor:pointer}
.login button:hover{background:#245046}
.login-msg{min-height:18px;margin:2px 0 0;font-size:13px;color:#ff9d9d}
.login-alt{margin:6px 0 0;font-size:13px;color:#8fb6ad}
.login-alt a{color:#a6d4c6}
</style>`)
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(html) })
  res.end(req.method === 'HEAD' ? undefined : html)
}

/* ---------------- 邀请码（一个码 = 3 份礼盒） ---------------- */

let codes = null
let codeLock = Promise.resolve()

function withCodes(fn) {
  const run = codeLock.then(fn)
  codeLock = run.then(() => {}, () => {})
  return run
}

async function loadCodes() {
  if (codes) return codes
  try {
    const raw = await fs.readFile(CODES_FILE, 'utf8')
    codes = JSON.parse(raw)
    if (!Array.isArray(codes)) codes = []
  } catch { codes = [] }
  return codes
}

async function saveCodes() {
  await writeAtomic(CODES_FILE, JSON.stringify(codes || [], null, 0))
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
function newCode(len = 8) {
  const bytes = crypto.randomBytes(len)
  let out = ''
  for (let i = 0; i < len; i += 1) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length]
  return out
}

const normCode = (value) => String(value || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '')

async function findCode(value) {
  const code = normCode(value)
  if (!code) return null
  const list = await loadCodes()
  return list.find((row) => row.code === code) || null
}

const codeLeft = (row) => (row.status === 'revoked' ? 0 : Math.max(0, (row.quota || 0) - (row.used || 0)))

function codeView(row) {
  return {
    code: row.code,
    quota: row.quota || 0,
    used: row.used || 0,
    left: codeLeft(row),
    status: row.status || 'active',
    label: row.label || '',
    gifts: row.gifts || [],
    createdAt: row.createdAt || 0,
    lastUsedAt: row.lastUsedAt || 0,
  }
}

async function createCodes(count, quota, label) {
  const list = await loadCodes()
  const made = []
  for (let i = 0; i < count; i += 1) {
    let code = newCode()
    while (list.some((row) => row.code === code)) code = newCode()
    const row = { code, quota, used: 0, gifts: [], createdAt: Date.now(), lastUsedAt: 0, status: 'active', label: String(label || '').slice(0, 40) }
    list.push(row)
    made.push(codeView(row))
  }
  await saveCodes()
  return made
}

async function consumeCode(value, giftId) {
  const code = normCode(value)
  const list = await loadCodes()
  const row = list.find((r) => r.code === code)
  if (!row) return { error: 'invalid-code' }
  if (row.status === 'revoked') return { error: 'code-revoked' }
  if (codeLeft(row) <= 0) return { error: 'invite-exhausted', left: 0, gifts: row.gifts || [] }
  row.used = (row.used || 0) + 1
  row.gifts = [...(row.gifts || []), giftId]
  row.lastUsedAt = Date.now()
  if (codeLeft(row) <= 0) row.status = 'exhausted'
  await saveCodes()
  return { code: row.code, left: codeLeft(row), gifts: row.gifts, status: row.status }
}

async function countCreatedToday() {
  const rows = await giftList()
  const key = new Date().toISOString().slice(0, 10)
  return rows.filter((r) => new Date(r.createdAt).toISOString().slice(0, 10) === key).length
}

async function diskLow() {
  try {
    const st = await fs.statfs(DATA_DIR)
    return st.bavail * st.bsize < 2 * 1024 * 1024 * 1024
  } catch { return false }
}

/* ---------------- 分享接口 ---------------- */

// 礼盒里可以带一份「圣诞布置」快照：只收白名单字段，数值夹在合理区间，
// 颜色必须是 #rrggbb，其余一律丢弃，避免把奇怪的东西塞进页面。
const SCENE_RANGES = { particles: [1000, 10000], boxes: [0, 600], bells: [0, 600], treeBrightness: [30, 160], frameBrightness: [30, 160], danmakuAlpha: [20, 100], danmakuSpeed: [40, 200], danmakuSize: [70, 160] }
const SCENE_COLORS = ['primary', 'accent', 'box1', 'box2', 'bellColor']
const HEX_COLOR = /^#[0-9a-f]{6}$/i

function cleanScene(value) {
  if (!value || typeof value !== 'object') return null
  const out = {}
  for (const [key, [min, max]] of Object.entries(SCENE_RANGES)) {
    const n = Number(value[key])
    if (Number.isFinite(n)) out[key] = Math.min(max, Math.max(min, Math.round(n)))
  }
  for (const key of SCENE_COLORS) {
    const s = value[key]
    if (typeof s === 'string' && HEX_COLOR.test(s)) out[key] = s.toLowerCase()
  }
  if (value.treeColor === 'classic') out.treeColor = 'classic'
  else if (typeof value.treeColor === 'string' && HEX_COLOR.test(value.treeColor)) out.treeColor = value.treeColor.toLowerCase()
  if (value.mode === 'tree' || value.mode === 'float') out.mode = value.mode
  if (typeof value.autoRotate === 'boolean') out.autoRotate = value.autoRotate
  if (value.danmaku === 'off' || value.danmaku === 'low' || value.danmaku === 'mid' || value.danmaku === 'high') out.danmaku = value.danmaku
  const BG_IDS = ['aurora', 'snowpine', 'dream', 'warm', 'lake', 'glacier', 'custom']
  if (BG_IDS.includes(value.background)) out.background = value.background
  return Object.keys(out).length ? out : null
}

function validatePayload(p) {
  if (!p || typeof p !== 'object') return 'bad-payload'
  if (p.scene !== undefined && p.scene !== null && typeof p.scene !== 'object') return 'bad-scene'
  const photos = Array.isArray(p.photos) ? p.photos : []
  if (photos.length > 12) return 'too-many-photos'
  for (const ph of photos) {
    if (!ph || typeof ph.data !== 'string' || !/^data:image\//.test(ph.data)) return 'bad-photo'
    if (ph.data.length > 1024 * 1024) return 'photo-too-large'
  }
  if (p.bg !== undefined && p.bg !== null) {
    if (typeof p.bg !== 'object' || typeof p.bg.data !== 'string' || !/^data:image\//.test(p.bg.data)) return 'bad-background'
    if (p.bg.data.length > 900 * 1024) return 'background-too-large'
    if (typeof p.bg.name === 'string' && p.bg.name.length > 60) return 'background-name-too-long'
  }
  // 分享卡片封面：只收 1200×630 的 JPEG，微信对 og:image 的 webp 支持不稳定
  if (p.cover !== undefined && p.cover !== null) {
    if (typeof p.cover !== 'string' || !p.cover.startsWith('data:image/jpeg')) return 'bad-cover'
    if (p.cover.length > 420 * 1024) return 'cover-too-large'
  }
  if (typeof p.name === 'string' && p.name.length > 40) return 'name-too-long'
  if (typeof p.from === 'string' && p.from.length > 40) return 'from-too-long'
  if (typeof p.message === 'string' && p.message.length > 600) return 'message-too-long'
  return null
}

async function handleGift(req, res, url) {
  const id = url.searchParams.get('id') || ''

  if (req.method === 'OPTIONS') { res.writeHead(204, cors()); res.end(); return }

  if (req.method === 'POST') {
    if (!allowPost(clientIp(req))) return sendJSON(res, 429, { error: 'rate-limited' })
    if (await diskLow()) return sendJSON(res, 503, { error: 'storage-full' })
    if ((await countCreatedToday()) >= DAILY_CREATE_MAX) return sendJSON(res, 429, { error: 'daily-limit' })

    const invited = normCode(req.headers['x-invite-code'])
    const owner = Boolean(ADMIN_TOKEN) && sessionOk(req)
    if (NEED_CODE && !owner) {
      if (!invited) return sendJSON(res, 403, { error: 'need-code' })
      const row = await findCode(invited)
      if (!row) return sendJSON(res, 403, { error: 'invalid-code' })
      if (row.status === 'revoked') return sendJSON(res, 403, { error: 'code-revoked' })
      if (codeLeft(row) <= 0) return sendJSON(res, 403, { error: 'invite-exhausted', gifts: row.gifts || [] })
    }

    let raw
    try { raw = await readBody(req, MAX_BODY) } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }) }
    let payload
    try { payload = JSON.parse(raw.toString('utf8')) } catch { return sendJSON(res, 400, { error: 'bad-json' }) }
    const bad = validatePayload(payload)
    if (bad) return sendJSON(res, 400, { error: bad })

    // 封面单独落盘成 .cover.jpg，payload 里不再保留这份 base64
    const coverData = typeof payload.cover === 'string' ? payload.cover : ''
    if (coverData) delete payload.cover

    if (payload.scene !== undefined) {
      const scene = cleanScene(payload.scene)
      if (scene) payload.scene = scene
      else delete payload.scene
    }
    if (coverData || payload.scene !== undefined) raw = Buffer.from(JSON.stringify(payload), 'utf8')

    const newGiftId = newId()
    const now = Date.now()
    const meta = {
      createdAt: now,
      hasAudio: false,
      audioType: '',
      audioName: typeof payload.audioName === 'string' ? payload.audioName.slice(0, 120) : '',
      bytes: raw.length,
      expose: payload.expose === true,
      from: String(payload.from || '').slice(0, 24),
      invite: invited || '',
      hasCover: false,
    }
    if (coverData) {
      const decoded = decodeDataUrl(coverData)
      if (decoded) {
        await writeAtomic(giftPath(newGiftId, '.cover.jpg'), decoded.buf)
        meta.hasCover = true
      }
    }
    await writeAtomic(giftPath(newGiftId, '.json'), raw)
    await writeAtomic(giftPath(newGiftId, '.meta.json'), JSON.stringify(meta))

    let invite = null
    if (invited) {
      const used = await withCodes(() => consumeCode(invited, newGiftId))
      if (used.error) {
        await removeGift(newGiftId)
        return sendJSON(res, 403, { error: used.error, gifts: used.gifts || [] })
      }
      invite = { code: used.code, left: used.left, status: used.status }
    }

    if (payload.expose === true) {
      await appendWall({
        id: newGiftId,
        name: String(payload.name || '').slice(0, 24),
        message: String(payload.message || '').slice(0, 80),
        at: now,
      })
    }
    log({ ev: 'gift-create', id: newGiftId, bytes: raw.length, photos: (payload.photos || []).length, invite: invited || '-', left: invite ? invite.left : null })
    return sendJSON(res, 200, { id: newGiftId, invite })
  }

  if (!validId(id)) return sendJSON(res, 400, { error: 'bad-id' })

  if (req.method === 'GET' || req.method === 'HEAD') {
    const wantAudio = url.searchParams.get('audio') === '1'
    const meta = await readMeta(id)
    if (!meta) return sendJSON(res, 404, { error: wantAudio ? 'audio-not-found' : 'not-found' })
    if (meta.createdAt && Date.now() - meta.createdAt > TTL_MS) {
      await removeGift(id)
      return sendJSON(res, 410, { error: 'expired' })
    }

    if (wantAudio) {
      if (!meta.hasAudio) return sendJSON(res, 404, { error: 'audio-not-found' })
      return serveFile(req, res, giftPath(id, '.audio'), {
        type: meta.audioType || 'audio/mpeg',
        cache: 'public, max-age=86400',
      })
    }
    // 直接回原始 payload（就是客户端 POST 上来的 JSON，契约一致）
    try {
      const buf = await fs.readFile(giftPath(id, '.json'))
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'content-length': buf.length,
        ...cors(),
      })
      res.end(req.method === 'HEAD' ? undefined : buf)
    } catch {
      return sendJSON(res, 404, { error: 'not-found' })
    }
    return
  }

  if (req.method === 'PUT') {
    const type = String(req.headers['content-type'] || '')
    const meta = await readMeta(id)
    if (!meta) return sendJSON(res, 404, { error: 'not-found' })
    if (meta.createdAt && Date.now() - meta.createdAt > TTL_MS) {
      await removeGift(id); return sendJSON(res, 410, { error: 'expired' })
    }

    // 分享卡片封面：客户端拿到最终链接后画好（含二维码），用 PUT 补传
    if (/^image\/jpe?g/i.test(type) && url.searchParams.get('cover') === '1') {
      let raw
      try { raw = await readBody(req, 440 * 1024) } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }) }
      if (raw.length < 1024 || raw[0] !== 0xff || raw[1] !== 0xd8) return sendJSON(res, 400, { error: 'bad-cover' })
      await writeAtomic(giftPath(id, '.cover.jpg'), raw)
      await writeAtomic(giftPath(id, '.meta.json'), JSON.stringify({ ...meta, hasCover: true, coverBytes: raw.length }))
      log({ ev: 'gift-cover', id, bytes: raw.length })
      return sendJSON(res, 200, { ok: true })
    }

    if (!/^audio\//i.test(type)) return sendJSON(res, 415, { error: 'bad-audio' })
    let raw
    try { raw = await readBody(req, MAX_AUDIO) } catch (e) { return sendJSON(res, e.status || 400, { error: e.message }) }
    await writeAtomic(giftPath(id, '.audio'), raw)
    await writeAtomic(giftPath(id, '.meta.json'), JSON.stringify({ ...meta, hasAudio: true, audioType: type, audioBytes: raw.length }))
    log({ ev: 'gift-audio', id, bytes: raw.length, type })
    return sendJSON(res, 200, { ok: true })
  }

  if (req.method === 'DELETE') {
    await removeGift(id)
    log({ ev: 'gift-delete', id })
    return sendJSON(res, 200, { ok: true })
  }

  return sendJSON(res, 405, { error: 'method' })
}

/* ---------------- 祝福墙 / 预览页 / 运维页 ---------------- */

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

async function readGift(id) {
  try { return JSON.parse(await fs.readFile(giftPath(id, '.json'), 'utf8')) } catch { return null }
}

function decodeDataUrl(dataUrl) {
  const m = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(String(dataUrl || ''))
  if (!m) return null
  const type = m[1] || 'application/octet-stream'
  if (!/^image\//.test(type)) return null
  try { return { type, buf: Buffer.from(m[3], m[2] ? 'base64' : 'utf8') } } catch { return null }
}

async function appendWall(entry) {
  try { await fs.appendFile(WALL_FILE, JSON.stringify(entry) + '\n') }
  catch (err) { log({ ev: 'wall-error', msg: String(err?.message || err) }) }
}

const WALL_LIMIT = 40
const WALL_HIDDEN_FILE = path.join(DATA_DIR, 'wall-hidden.json')
let wallHidden = null

async function loadWallHidden() {
  if (wallHidden) return wallHidden
  try {
    const list = JSON.parse(await fs.readFile(WALL_HIDDEN_FILE, 'utf8'))
    wallHidden = new Set(Array.isArray(list) ? list.map(String) : [])
  } catch { wallHidden = new Set() }
  return wallHidden
}

async function saveWallHidden() {
  await writeAtomic(WALL_HIDDEN_FILE, JSON.stringify([...(await loadWallHidden())], null, 2))
}

/* 全部未过期条目（含已隐藏），供运维页用 */
async function readWallRows() {
  let text = ''
  try { text = await fs.readFile(WALL_FILE, 'utf8') } catch { return [] }
  const cutoff = Date.now() - TTL_MS
  const rows = []
  const seen = new Set()
  for (const line of text.split('\n')) {
    if (!line) continue
    let entry
    try { entry = JSON.parse(line) } catch { continue }
    if (!entry?.at || !entry?.id || entry.at < cutoff) continue
    if (seen.has(entry.id)) continue
    seen.add(entry.id)
    rows.push({ id: String(entry.id), name: String(entry.name || '').slice(0, 24), message: String(entry.message || '').slice(0, 80), at: Number(entry.at) })
  }
  rows.sort((a, b) => b.at - a.at)
  return rows
}

async function readWall(before = 0) {
  const hidden = await loadWallHidden()
  const rows = (await readWallRows()).filter((row) => !hidden.has(row.id))
  const filtered = before ? rows.filter((row) => row.at < before) : rows
  const items = filtered.slice(0, WALL_LIMIT)
  return { items, next: filtered.length > WALL_LIMIT ? items[items.length - 1].at : 0 }
}

async function wallAdminList() {
  const hidden = await loadWallHidden()
  return (await readWallRows()).map((row) => ({ ...row, hidden: hidden.has(row.id) }))
}

async function setWallHidden(id, hiddenValue) {
  const hidden = await loadWallHidden()
  if (hiddenValue) hidden.add(id)
  else hidden.delete(id)
  await saveWallHidden()
  return hiddenValue
}

/* 从 jsonl 里整条移除（同时清掉隐藏标记） */
async function removeWallEntry(id) {
  let text = ''
  try { text = await fs.readFile(WALL_FILE, 'utf8') } catch { return false }
  const keep = []
  let removed = false
  for (const line of text.split('\n')) {
    if (!line) continue
    if (line.includes(id)) {
      try {
        const entry = JSON.parse(line)
        if (String(entry?.id) === id) { removed = true; continue }
      } catch { /* 保留无法解析的行 */ }
    }
    keep.push(line)
  }
  if (removed) await writeAtomic(WALL_FILE, keep.length ? keep.join('\n') + '\n' : '')
  await setWallHidden(id, false)
  return removed
}

const pageShell = (title, desc, body, extraHead = '') => `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"/>
<meta name="theme-color" content="#06111c"/>
<title>${esc(title)}</title><meta name="description" content="${esc(desc)}"/>
${extraHead}
<style>
html,body{margin:0;min-height:100%;background:radial-gradient(120% 70% at 50% 0%,#0d2431 0%,#050b12 62%);color:#eaf4f2;
font-family:Georgia,"Times New Roman","Songti SC",serif;-webkit-font-smoothing:antialiased}
a{color:#ffd98a}
.wrap{max-width:620px;margin:0 auto;padding:48px 20px 64px}
.brand{font-size:12px;letter-spacing:.42em;color:#8fb6ad;margin:0 0 26px}
h1{margin:0 0 10px;font-size:clamp(26px,7vw,40px);font-weight:400;color:#f4efe4}
h1 em{font-style:italic;color:#ffd98a}
h2{margin:38px 0 8px;font-size:20px;font-weight:400;color:#f4efe4}
h2 em{font-style:italic;color:#ffd98a}
tr.is-hidden td{opacity:.45}
tr.is-gone td{opacity:.3;text-decoration:line-through}
.tag-on{color:#a6d4c6}
.tag-off{color:#a35b4a}
.sub{margin:0 0 26px;font-size:13px;line-height:1.8;color:#9db3ae;letter-spacing:.05em}
.card{display:block;padding:18px 20px;border:1px solid #1e3a46;border-radius:12px;background:#0b1b26cc;text-decoration:none;color:#eadfcb;margin:0 0 12px;transition:border-color .2s,background .2s}
.card:hover{border-color:#4d7f74;background:#102634}
.card .who{font-size:12px;color:#8fb6ad;letter-spacing:.14em;margin:0 0 6px}
.card .what{margin:0;font-size:17px;line-height:1.6;color:#f3ead9}
.cta{display:inline-block;margin-top:8px;padding:11px 20px;border-radius:9px;background:#ffd98a;color:#20160a;text-decoration:none;font-size:14px;letter-spacing:.08em}
.muted{color:#7f9a94;font-size:12px;line-height:1.7}
table{width:100%;border-collapse:collapse;font-size:12px;font-family:ui-monospace,Consolas,monospace}
th,td{text-align:left;padding:6px 8px;border-bottom:1px solid #17303a;vertical-align:top}
th{color:#8fb6ad;font-weight:500}
.pill{display:inline-block;padding:1px 7px;border-radius:20px;background:#17303a;color:#a9c8c0;font-size:11px}
button{font:inherit;font-size:12px;padding:4px 10px;border-radius:6px;border:1px solid #2a4a56;background:#10212c;color:#cfdcd8;cursor:pointer}
button:hover{border-color:#a35b4a;color:#ffc9b6}
.gen{display:flex;flex-wrap:wrap;gap:12px;align-items:flex-end;margin:0 0 18px;font-size:12px;color:#9db3ae}
.gen label{display:flex;flex-direction:column;gap:4px}
.gen input{width:96px;padding:6px 8px;border-radius:6px;border:1px solid #2a4a56;background:#0b1a24;color:#eadfcb;font:inherit}
.gen a{font-size:12px;color:#a6d4c6}
.code-note{width:128px;margin-top:4px;padding:4px 6px;border-radius:5px;border:1px solid #2a4a56;background:#0b1a24;color:#cfe6df;font:inherit;font-size:11px}
.code-note::placeholder{color:#5b7b78}
.code-note.is-saved{border-color:#6fbf9b}
.code-note.is-error{border-color:#d97a6c}
button.danger:hover{border-color:#d97a6c;color:#ffb3a3}
</style>${extraHead ? '' : ''}</head><body><div class="wrap">${body}</div></body></html>`

async function handleGiftPhoto(req, res, id, index) {
  if (!validId(id)) return sendJSON(res, 400, { error: 'bad-id' })
  const meta = await readMeta(id)
  if (!meta) return sendJSON(res, 404, { error: 'not-found' })
  const gift = await readGift(id)
  const photo = gift?.photos?.[index]
  const decoded = decodeDataUrl(photo?.data)
  if (!decoded) return sendJSON(res, 404, { error: 'photo-not-found' })
  res.writeHead(200, {
    'content-type': decoded.type,
    'content-length': decoded.buf.length,
    'cache-control': 'public, max-age=86400',
    'x-robots-tag': 'noindex',
  })
  res.end(req.method === 'HEAD' ? undefined : decoded.buf)
}

async function handleGiftCover(req, res, id) {
  if (!validId(id)) return sendJSON(res, 400, { error: 'bad-id' })
  const meta = await readMeta(id)
  if (!meta) return sendJSON(res, 404, { error: 'not-found' })
  try {
    const buf = await fs.readFile(giftPath(id, '.cover.jpg'))
    res.writeHead(200, {
      'content-type': 'image/jpeg',
      'content-length': buf.length,
      'cache-control': 'public, max-age=2592000, immutable',
      'x-robots-tag': 'noindex',
    })
    res.end(req.method === 'HEAD' ? undefined : buf)
  } catch {
    res.writeHead(302, { location: '/og-cover.jpg', 'cache-control': 'no-cache' })
    res.end()
  }
}

async function handleGiftPage(req, res, id) {
  if (!validId(id)) return pageNotFound(res, '链接不对', '这个分享链接看起来不完整，请让朋友重新发一次。')
  const meta = await readMeta(id)
  if (!meta) return pageNotFound(res, '找不到这份分享', '链接可能已经过期，或者被创建者删除了。')
  if (meta.createdAt && Date.now() - meta.createdAt > TTL_MS) {
    await removeGift(id)
    return pageNotFound(res, '这份分享已经过期', '分享链接的有效期是 30 天，让朋友重新生成一个吧。')
  }
  const gift = await readGift(id) || {}
  const name = String(gift.name || '').slice(0, 24)
  const sender = String(gift.from || '').slice(0, 24)
  const message = String(gift.message || '愿今夜的星光，落在你身旁。').slice(0, 80)
  const photos = Array.isArray(gift.photos) ? gift.photos.length : 0
  const image = meta.hasCover
    ? `${APP_ORIGIN}/api/gift/${id}/cover.jpg`
    : `${APP_ORIGIN}/og-cover.jpg`
  const title = sender
    ? `${sender} 给你留了一棵圣诞树`
    : (name ? `${name}，有一棵圣诞树想给你看` : '有一棵圣诞树想给你看')
  const desc = message
  const target = `/?gift=${id}`
  const head = `<meta property="og:type" content="website"/>
<meta property="og:site_name" content="极光圣诞树"/>
<meta property="og:title" content="${esc(title)}"/>
<meta property="og:description" content="${esc(desc)}"/>
<meta property="og:image" content="${esc(image)}"/>
<meta property="og:image:secure_url" content="${esc(image)}"/>
<meta property="og:image:type" content="image/jpeg"/>
<meta property="og:image:width" content="1200"/>
<meta property="og:image:height" content="630"/>
<meta property="og:url" content="${esc(`${APP_ORIGIN}/gift/${id}`)}"/>
<meta name="twitter:card" content="summary_large_image"/>
<meta name="twitter:title" content="${esc(title)}"/>
<meta name="twitter:description" content="${esc(desc)}"/>
<meta name="twitter:image" content="${esc(image)}"/>
<meta http-equiv="refresh" content="0;url=${esc(target)}"/>`
  const body = `<p class="brand">✦ AURORA NOËL</p>
<h1>Merry <em>Christmas</em></h1>
<p class="sub">${esc(name ? `${name}，` : '')}${esc(message)}</p>
<a class="card" href="${esc(target)}"><p class="who">${photos ? `附了 ${photos} 张照片` : '一份圣诞祝福'}</p><p class="what">点开这棵极光下的圣诞树 →</p></a>
<p class="muted">如果没有自动跳转，点上面的卡片或<a href="${esc(target)}">这里</a>。</p>`
  const html = pageShell(title, desc, body, head)
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-cache',
    'x-gift-preview': '1',
    'content-length': Buffer.byteLength(html),
  })
  res.end(req.method === 'HEAD' ? undefined : html)
}

function pageNotFound(res, title, detail) {
  const html = pageShell(title, detail, `<p class="brand">✦ AURORA NOËL</p><h1>${esc(title)}</h1><p class="sub">${esc(detail)}</p><a class="cta" href="/">去点一棵圣诞树</a>`)
  res.writeHead(404, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(html) })
  res.end(html)
}

async function handleWallPage(req, res, url) {
  const before = Number(url.searchParams.get('before') || 0) || 0
  const { items, next } = await readWall(before)
  const cards = items.map((item) => `<div class="card"><p class="who">${esc(item.name || '匿名')} · ${new Date(item.at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}</p><p class="what">${esc(item.message)}</p></div>`).join('\n')
  const body = `<p class="brand">✦ 祝福墙</p><h1>今年收到的 <em>${items.length ? '祝福' : '第一句'}</em></h1>
<p class="sub">这里只显示作者主动公开的名字和祝福语，照片不会公开。共 ${items.length} 条${next ? '（还有更早的）' : ''}。</p>
${cards || '<p class="muted">还没有人公开祝福，去树下面写一句吧。</p>'}
${next ? `<p class="muted"><a href="./wall?before=${next}">看更早的祝福 →</a></p>` : ''}
<p class="muted" style="margin-top:26px"><a href="./">← 回到极光圣诞树</a></p>`
  const html = pageShell('祝福墙 · 极光圣诞树', '今年收到的圣诞祝福', body)
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'content-length': Buffer.byteLength(html) })
  res.end(req.method === 'HEAD' ? undefined : html)
}

/* ---------------- 运维（token 保护） ---------------- */

function tokenOk(url) {
  if (!ADMIN_TOKEN) return false
  const given = String(url.searchParams.get('token') || '')
  const a = Buffer.from(given), b = Buffer.from(ADMIN_TOKEN)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

async function giftList() {
  let files = []
  try { files = await fs.readdir(GIFTS_DIR) } catch { return [] }
  const rows = []
  for (const f of files) {
    if (!f.endsWith('.meta.json')) continue
    const id = f.slice(0, -'.meta.json'.length)
    if (!validId(id)) continue
    const meta = await readMeta(id)
    if (!meta) continue
    const gift = await readGift(id)
    rows.push({
      id,
      name: String(gift?.name || '').slice(0, 24),
      message: String(gift?.message || '').slice(0, 60),
      photos: Array.isArray(gift?.photos) ? gift.photos.length : 0,
      expose: Boolean(gift?.expose),
      hasAudio: Boolean(meta.hasAudio),
      bytes: meta.bytes || 0,
      audioBytes: meta.audioBytes || 0,
      createdAt: meta.createdAt || 0,
    })
  }
  rows.sort((a, b) => b.createdAt - a.createdAt)
  return rows
}

async function handleAdmin(req, res, url) {
  if (!tokenOk(url)) return sendJSON(res, 403, { error: 'forbidden' })
  if (url.pathname === '/api/admin/stats') {
    const rows = await giftList()
    const now = new Date()
    const todayKey = now.toISOString().slice(0, 10)
    const today = rows.filter((r) => new Date(r.createdAt).toISOString().slice(0, 10) === todayKey).length
    const wall = await wallAdminList()
    return sendJSON(res, 200, {
      gifts: rows.length,
      today,
      public: rows.filter((r) => r.expose).length,
      audio: rows.filter((r) => r.hasAudio).length,
      photos: rows.reduce((n, r) => n + r.photos, 0),
      bytes: rows.reduce((n, r) => n + r.bytes + r.audioBytes, 0),
      wall: wall.length,
      wallHidden: wall.filter((r) => r.hidden).length,
      uptime: Math.round((Date.now() - started) / 1000),
    })
  }
  if (url.pathname === '/api/admin/gifts') return sendJSON(res, 200, { items: await giftList() })
  if (url.pathname === '/api/admin/gift' && req.method === 'DELETE') {
    const id = url.searchParams.get('id') || ''
    if (!validId(id)) return sendJSON(res, 400, { error: 'bad-id' })
    await removeGift(id)
    await removeWallEntry(id) // 礼盒被显式删除时，同一条公开祝福也一起从墙上撤下
    log({ ev: 'admin-delete', id })
    return sendJSON(res, 200, { ok: true })
  }
  if (url.pathname === '/api/admin/wall') {
    if (req.method === 'GET' || req.method === 'HEAD') {
      const items = await wallAdminList()
      return sendJSON(res, 200, { items, total: items.length, hidden: items.filter((r) => r.hidden).length })
    }
    const id = url.searchParams.get('id') || ''
    if (!id) return sendJSON(res, 400, { error: 'bad-id' })
    if (req.method === 'POST') {
      if (!(await readWallRows()).some((row) => row.id === id)) return sendJSON(res, 404, { error: 'not-found' })
      const hidden = url.searchParams.get('hidden') === '1'
      await setWallHidden(id, hidden)
      log({ ev: 'admin-wall-hide', id, hidden })
      return sendJSON(res, 200, { ok: true, id, hidden })
    }
    if (req.method === 'DELETE') {
      const removed = await removeWallEntry(id)
      if (!removed) return sendJSON(res, 404, { error: 'not-found' })
      log({ ev: 'admin-wall-delete', id })
      return sendJSON(res, 200, { ok: true })
    }
    return sendJSON(res, 405, { error: 'method' })
  }
  if (url.pathname === '/api/admin/codes') {
    if (req.method === 'GET' || req.method === 'HEAD') {
      const list = (await loadCodes()).map(codeView).sort((a, b) => b.createdAt - a.createdAt)
      return sendJSON(res, 200, { items: list, total: list.length, left: list.reduce((n, r) => n + r.left, 0) })
    }
    if (req.method === 'POST') {
      let body = {}
      try { const raw = await readBody(req, 8192); body = JSON.parse(raw.toString('utf8') || '{}') } catch { body = {} }
      const count = Math.max(1, Math.min(100, Number(body.count || 1)))
      const quota = Math.max(1, Math.min(50, Number(body.quota || INVITE_QUOTA)))
      const made = await createCodes(count, quota, body.label)
      log({ ev: 'codes-create', count, quota })
      return sendJSON(res, 200, { items: made })
    }
    return sendJSON(res, 405, { error: 'method' })
  }
  if (url.pathname === '/api/admin/codes.csv') {
    const list = (await loadCodes()).map(codeView).sort((a, b) => b.createdAt - a.createdAt)
    const rows = [['码', '剩余', '额度', '已用', '状态', '标签', '链接', '产出礼盒', '生成时间']]
    for (const r of list) {
      rows.push([r.code, r.left, r.quota, r.used, r.status, r.label, `${APP_ORIGIN}/?code=${r.code}`, r.gifts.join(' '), new Date(r.createdAt).toISOString()])
    }
    const csv = '\ufeff' + rows.map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(',')).join('\r\n')
    res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="aurora-codes.csv"', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(csv) })
    return res.end(csv)
  }
  if (url.pathname === '/api/admin/code/quota' && req.method === 'POST') {
    const code = normCode(url.searchParams.get('code'))
    const delta = Number(url.searchParams.get('delta') || 0)
    const row = await withCodes(async () => {
      const list = await loadCodes()
      const found = list.find((r) => r.code === code)
      if (!found) return null
      found.quota = Math.max(0, Math.min(50, (found.quota || 0) + delta))
      if (found.status !== 'revoked' && found.quota > (found.used || 0)) found.status = 'active'
      if (found.status !== 'revoked' && found.quota <= (found.used || 0)) found.status = 'exhausted'
      await saveCodes()
      return found
    })
    if (!row) return sendJSON(res, 404, { error: 'not-found' })
    log({ ev: 'code-quota', code, delta })
    return sendJSON(res, 200, { ok: true, item: codeView(row) })
  }
  if (url.pathname === '/api/admin/code/label' && req.method === 'POST') {
    const code = normCode(url.searchParams.get('code'))
    const label = String(url.searchParams.get('label') || '').replace(/\s+/g, ' ').trim().slice(0, 40)
    const row = await withCodes(async () => {
      const list = await loadCodes()
      const found = list.find((r) => r.code === code)
      if (!found) return null
      found.label = label
      await saveCodes()
      return found
    })
    if (!row) return sendJSON(res, 404, { error: 'not-found' })
    log({ ev: 'code-label', code })
    return sendJSON(res, 200, { ok: true, item: codeView(row) })
  }
  if (url.pathname === '/api/admin/code/revoke' && req.method === 'POST') {
    const code = normCode(url.searchParams.get('code'))
    const row = await withCodes(async () => {
      const list = await loadCodes()
      const found = list.find((r) => r.code === code)
      if (!found) return null
      found.status = 'revoked'
      await saveCodes()
      return found
    })
    if (!row) return sendJSON(res, 404, { error: 'not-found' })
    log({ ev: 'code-revoke', code })
    return sendJSON(res, 200, { ok: true, item: codeView(row) })
  }
  // 只允许删「已经用完」的码（剩余 0）；还能用的码请先作废或减到 0，避免误删还在发的链接。
  if (url.pathname === '/api/admin/code/delete' && req.method === 'POST') {
    const code = normCode(url.searchParams.get('code'))
    let outcome = null
    let target = null
    const removed = await withCodes(async () => {
      const list = await loadCodes()
      const index = list.findIndex((r) => r.code === code)
      if (index < 0) { outcome = 'not-found'; return null }
      const found = list[index]
      target = found
      if (codeLeft(found) > 0) { outcome = 'still-usable'; return null }
      list.splice(index, 1)
      await saveCodes()
      return found
    })
    if (outcome === 'still-usable') return sendJSON(res, 409, { error: 'still-usable', left: codeLeft(target) })
    if (!removed) return sendJSON(res, 404, { error: 'not-found' })
    log({ ev: 'code-delete', code, gifts: (removed.gifts || []).length })
    return sendJSON(res, 200, { ok: true, code })
  }
  return sendJSON(res, 404, { error: 'no-route' })
}

async function handleAdminPage(req, res, url) {
  if (!tokenOk(url)) {
    const html = pageShell('需要口令', '请在地址后面带上 ?token=…', '<p class="brand">✦ 运维</p><h1>需要口令</h1><p class="sub">这个页面只给站点主人看，地址后面要带 <code>?token=…</code>。</p>')
    res.writeHead(403, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(html) })
    return res.end(html)
  }
  const rows = await giftList()
  const wall = await wallAdminList()
  const codeList = (await loadCodes()).map(codeView).sort((a, b) => b.createdAt - a.createdAt)
  const token = url.searchParams.get('token')
  const tr = rows.map((r) => `<tr><td>${new Date(r.createdAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}</td>
<td>${esc(r.name || '—')}<br/><span class="muted">${esc(r.message)}</span></td>
<td>${r.photos} 张${r.hasAudio ? ' + 🎵' : ''}${r.expose ? ' <span class="pill">公开</span>' : ''}<br/><span class="muted">${(r.bytes / 1024).toFixed(0)}KB</span></td>
<td><a href="/gift/${r.id}" target="_blank" rel="noreferrer">预览</a><br/><button data-id="${r.id}">删除</button></td></tr>`).join('\n')
  const wallTr = wall.map((r) => `<tr data-wall="${r.id}" class="${r.hidden ? 'is-hidden' : ''}"><td>${new Date(r.at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}</td>
<td>${esc(r.name || '匿名')}</td>
<td>${esc(r.message)}</td>
<td class="wall-state">${r.hidden ? '<span class="tag-off">已隐藏</span>' : '<span class="tag-on">公开中</span>'}<br/><span class="muted">${r.id}</span></td>
<td><button data-wall-toggle="${r.id}" data-hidden="${r.hidden ? '1' : '0'}">${r.hidden ? '恢复显示' : '隐藏'}</button><br/><button data-wall-del="${r.id}">删除</button></td></tr>`).join('\n')
  const codeTr = codeList.map((r) => `<tr data-code="${r.code}" class="${r.left === 0 || r.status === 'revoked' ? 'is-gone' : ''}">
<td><b>${esc(r.code)}</b><br/><input class="code-note" data-code-note="${esc(r.code)}" value="${esc(r.label || '')}" maxlength="40" placeholder="备注" title="写个备注，回车保存" /></td>
<td>${r.left} / ${r.quota}<br/><span class="muted">已用 ${r.used}</span></td>
<td>${r.gifts.length} 份<br/><span class="muted">${r.gifts.map((id) => `<a href="/gift/${id}" target="_blank" rel="noreferrer">${id.slice(0, 6)}…</a>`).join(' ') || '—'}</span></td>
<td>${r.status === 'revoked' ? '<span class="tag-off">已作废</span>' : r.left > 0 ? '<span class="tag-on">可用</span>' : '<span class="tag-off">已用完</span>'}</td>
<td><button data-copy="https://ggtips.xyz/?code=${r.code}">复制链接</button><br/><button data-code-add="${r.code}" data-delta="-1">−1 份</button> <button data-code-add="${r.code}" data-delta="1">+1 份</button><br/><button data-code-revoke="${r.code}">作废</button>${r.left === 0 ? `<br/><button class="danger" data-code-del="${r.code}">删除</button>` : ''}</td></tr>`).join('\n')
  const body = `<p class="brand">✦ 运维</p><h1>邀请码 <em>${codeList.length}</em> 个</h1>
<p class="sub">一个码默认能生成 <b>3 份</b>礼盒，用一份少一次。发给朋友的是 <code>https://ggtips.xyz/?code=码</code>，他们打开就能直接做，不需要口令。</p>
<form class="gen" onsubmit="return genCodes(event)">
  <label>数量 <input name="count" type="number" min="1" max="100" value="3" /></label>
  <label>每个码几份 <input name="quota" type="number" min="1" max="50" value="3" /></label>
  <label>标签 <input name="label" type="text" maxlength="40" placeholder="例如：同事" /></label>
  <button type="submit">生成</button>
  <a href="/api/admin/codes.csv?token=${encodeURIComponent(token)}">导出 CSV</a>
</form>
<table><thead><tr><th>码</th><th>剩余</th><th>产出</th><th>状态</th><th>操作</th></tr></thead><tbody>${codeTr || '<tr><td colspan="5" class="muted">还没有邀请码，先在上面生成一批</td></tr>'}</tbody></table>
<h1 style="margin-top:34px">礼盒 <em>${rows.length}</em> 份</h1>
<p class="sub">按时间倒序。点「预览」看朋友打开时看到的样子；删除是不可恢复的。</p>
<table><thead><tr><th>时间</th><th>名字 / 祝福</th><th>内容</th><th>操作</th></tr></thead><tbody>${tr || '<tr><td colspan="4" class="muted">还没有礼盒</td></tr>'}</tbody></table>
<h2>祝福墙 <em>${wall.length}</em> 条</h2>
<p class="sub">勾选了「挂到祝福墙」的礼盒会出现在 <a href="/wall" target="_blank" rel="noreferrer">/wall</a> 和首页弹幕里。<b>隐藏</b>只是不让它再出现，数据还留着，随时可以恢复；<b>删除</b>会把这条祝福从墙上去掉（礼盒本身还在，30 天后照常过期）。</p>
<table><thead><tr><th>时间</th><th>名字</th><th>祝福语</th><th>状态</th><th>操作</th></tr></thead><tbody>${wallTr || '<tr><td colspan="5" class="muted">还没有人公开祝福</td></tr>'}</tbody></table>
<p class="muted" style="margin-top:22px"><a href="/wall">祝福墙</a> · <a href="/">站点首页</a> · <a href="/api/admin/stats?token=${encodeURIComponent(token)}">统计 JSON</a></p>
<script>
var TOKEN = ${JSON.stringify(token)}
document.querySelectorAll('button[data-id]').forEach(function (b) {
  b.addEventListener('click', async function () {
    if (!confirm('确定删除这份礼盒？')) return
    b.disabled = true
    var r = await fetch('/api/admin/gift?id=' + b.dataset.id + '&token=' + encodeURIComponent(TOKEN), { method: 'DELETE' })
    b.closest('tr').style.opacity = r.ok ? '.35' : '1'
    if (!r.ok) b.disabled = false
  })
})
document.querySelectorAll('button[data-wall-toggle]').forEach(function (b) {
  b.addEventListener('click', async function () {
    var hidden = b.dataset.hidden === '1' ? '0' : '1'
    b.disabled = true
    var r = await fetch('/api/admin/wall?id=' + b.dataset.wallToggle + '&hidden=' + hidden + '&token=' + encodeURIComponent(TOKEN), { method: 'POST' })
    if (r.ok) {
      b.dataset.hidden = hidden
      b.textContent = hidden === '1' ? '恢复显示' : '隐藏'
      b.closest('tr').classList.toggle('is-hidden', hidden === '1')
      b.closest('tr').querySelector('.wall-state').innerHTML = hidden === '1' ? '<span class="tag-off">已隐藏</span><br/><span class="muted">' + b.dataset.wallToggle + '</span>' : '<span class="tag-on">公开中</span><br/><span class="muted">' + b.dataset.wallToggle + '</span>'
    }
    b.disabled = false
  })
})
document.querySelectorAll('button[data-wall-del]').forEach(function (b) {
  b.addEventListener('click', async function () {
    if (!confirm('从祝福墙删除这条祝福？礼盒本身不会被删除。')) return
    b.disabled = true
    var r = await fetch('/api/admin/wall?id=' + b.dataset.wallDel + '&token=' + encodeURIComponent(TOKEN), { method: 'DELETE' })
    if (r.ok) b.closest('tr').classList.add('is-gone')
    else b.disabled = false
  })
})
async function genCodes (event) {
  event.preventDefault()
  var form = event.target
  var count = Number(form.count.value || 1)
  var quota = Number(form.quota.value || 3)
  var label = form.label.value || ''
  var r = await fetch('/api/admin/codes?token=' + encodeURIComponent(TOKEN), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ count: count, quota: quota, label: label })
  })
  if (r.ok) location.reload()
  else alert('生成失败：' + r.status)
  return false
}
document.querySelectorAll('button[data-copy]').forEach(function (b) {
  b.addEventListener('click', async function () {
    var text = b.dataset.copy
    try { await navigator.clipboard.writeText(text); b.textContent = '已复制'; setTimeout(function () { b.textContent = '复制链接' }, 1600) }
    catch (e) { prompt('复制这个链接：', text) }
  })
})
document.querySelectorAll('button[data-code-add]').forEach(function (b) {
  b.addEventListener('click', async function () {
    var delta = Number(b.dataset.delta || 1)
    if (delta < 0 && !confirm('把这个码的可生成份数减 1？')) return
    b.disabled = true
    var r = await fetch('/api/admin/code/quota?code=' + encodeURIComponent(b.dataset.codeAdd) + '&delta=' + delta + '&token=' + encodeURIComponent(TOKEN), { method: 'POST' })
    if (r.ok) location.reload(); else b.disabled = false
  })
})
document.querySelectorAll('input[data-code-note]').forEach(function (box) {
  var last = box.value
  async function save() {
    var label = box.value.replace(/\s+/g, ' ').trim()
    if (label === last) return
    box.disabled = true
    var r = await fetch('/api/admin/code/label?code=' + encodeURIComponent(box.dataset.codeNote) + '&label=' + encodeURIComponent(label) + '&token=' + encodeURIComponent(TOKEN), { method: 'POST' })
    box.disabled = false
    if (r.ok) { last = label; box.value = label; box.classList.add('is-saved'); setTimeout(function () { box.classList.remove('is-saved') }, 1200) }
    else { box.value = last; box.classList.add('is-error'); setTimeout(function () { box.classList.remove('is-error') }, 1200) }
  }
  box.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); box.blur() } })
  box.addEventListener('blur', save)
})
document.querySelectorAll('button[data-code-del]').forEach(function (b) {
  b.addEventListener('click', async function () {
    if (!confirm('删除这个邀请码？已经做出来的礼盒不受影响，但这个码以后不能再用。')) return
    b.disabled = true
    var r = await fetch('/api/admin/code/delete?code=' + encodeURIComponent(b.dataset.codeDel) + '&token=' + encodeURIComponent(TOKEN), { method: 'POST' })
    if (r.ok) { location.reload(); return }
    var j = await r.json().catch(function () { return {} })
    b.disabled = false
    alert(j.error === 'still-usable' ? '这个码还有剩余份数，请先把份数减到 0 或者作废。' : '删除失败，刷新后再试')
  })
})
document.querySelectorAll('button[data-code-revoke]').forEach(function (b) {
  b.addEventListener('click', async function () {
    if (!confirm('作废这个码？之后不能再用来做礼盒。')) return
    b.disabled = true
    var r = await fetch('/api/admin/code/revoke?code=' + encodeURIComponent(b.dataset.codeRevoke) + '&token=' + encodeURIComponent(TOKEN), { method: 'POST' })
    if (r.ok) location.reload(); else b.disabled = false
  })
})
</script>`
  const html = pageShell('运维 · 极光圣诞树', '礼盒列表', body)
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(html) })
  res.end(req.method === 'HEAD' ? undefined : html)
}



/* ---------------- 静态托管 ---------------- */

const compressed = new Map()   // file -> { mtimeMs, br, gz }
const TEXT_EXT = new Set(['.html', '.js', '.mjs', '.css', '.json', '.webmanifest', '.svg', '.txt'])

function encodeCache(file, buf, mtimeMs, accept) {
  const ext = path.extname(file).toLowerCase()
  if (!TEXT_EXT.has(ext) || buf.length > 4 * 1024 * 1024) return null
  let entry = compressed.get(file)
  if (!entry || entry.mtimeMs !== mtimeMs) {
    if (compressed.size > 400) compressed.clear()
    entry = { mtimeMs }
    compressed.set(file, entry)
  }
  // 按需补算：同一个文件先被 gzip 客户端请求过，后面来 br 客户端也能拿到 br
  const wantsBr = /\bbr\b/.test(accept)
  const wantsGz = /\bgzip\b/.test(accept)
  if (wantsBr && !entry.br) {
    entry.br = zlib.brotliCompressSync(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 10 } })
  }
  if (wantsGz && !entry.gz) entry.gz = zlib.gzipSync(buf, { level: 9 })
  if (wantsBr && entry.br) return { buf: entry.br, enc: 'br' }
  if (wantsGz && entry.gz) return { buf: entry.gz, enc: 'gzip' }
  return null
}

function cacheFor(file) {
  const p = file.replace(/\\/g, '/')
  if (/\/(assets|mediapipe|fonts)\//.test(p)) return 'public, max-age=31536000, immutable'
  if (/\.(mp3|m4a|ogg|wav)$/.test(p)) return 'public, max-age=604800'
  if (p.endsWith('index.html')) return 'no-cache'
  return 'public, max-age=3600'
}

async function serveFile(req, res, file, opts = {}) {
  let st
  try { st = await fs.stat(file) } catch { return sendJSON(res, 404, { error: 'not-found' }) }
  if (!st.isFile()) return sendJSON(res, 404, { error: 'not-found' })

  const type = opts.type || MIME[path.extname(file).toLowerCase()] || 'application/octet-stream'
  const headers = {
    'content-type': type,
    'cache-control': opts.cache || cacheFor(file),
    'accept-ranges': 'bytes',
    'last-modified': st.mtime.toUTCString(),
    'x-content-type-options': 'nosniff',
  }

  // Range（iOS Safari 播音频必须要）
  const range = req.headers.range
  if (range && /^bytes=\d*-\d*$/.test(range)) {
    const [s, e] = range.replace('bytes=', '').split('-')
    const start = s === '' ? Math.max(0, st.size - Number(e)) : Number(s)
    const end = s === '' || e === '' ? st.size - 1 : Math.min(Number(e), st.size - 1)
    if (start > end || start >= st.size) {
      res.writeHead(416, { 'content-range': `bytes */${st.size}` }); res.end(); return
    }
    res.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${st.size}`, 'content-length': end - start + 1 })
    if (req.method === 'HEAD') return res.end()
    createReadStream(file, { start, end }).pipe(res)
    return
  }

  // 文本资源内存压缩（brotli 10 级，首次请求算，之后直出）
  if (TEXT_EXT.has(path.extname(file).toLowerCase()) && req.method !== 'HEAD') {
    const buf = await fs.readFile(file)
    const enc = encodeCache(file, buf, st.mtimeMs, String(req.headers['accept-encoding'] || ''))
    if (enc) {
      res.writeHead(200, { ...headers, 'content-encoding': enc.enc, 'content-length': enc.buf.length, vary: 'accept-encoding' })
      return res.end(enc.buf)
    }
    res.writeHead(200, { ...headers, 'content-length': buf.length })
    return res.end(buf)
  }

  res.writeHead(200, { ...headers, 'content-length': st.size })
  if (req.method === 'HEAD') return res.end()
  createReadStream(file).pipe(res)
}

async function handleStatic(req, res, url) {
  // 站点口令：文档请求（无扩展名 / .html）要求会话，或 code/gift 直达；静态资源放行，否则页面拿不到 js/css
  const ext = path.extname(url.pathname).toLowerCase()
  const isDoc = !ext || ext === '.html'
  if (isDoc && !sessionOk(req) && !url.searchParams.get('code') && !url.searchParams.get('gift')) {
    return handleLoginPage(req, res)
  }
  let pathname
  try { pathname = decodeURIComponent(url.pathname) } catch { pathname = '/' }
  if (pathname.endsWith('/')) pathname += 'index.html'

  const resolved = path.resolve(PUBLIC_DIR, '.' + pathname)
  if (!resolved.startsWith(PUBLIC_DIR + path.sep) && resolved !== PUBLIC_DIR) {
    return sendJSON(res, 403, { error: 'forbidden' })
  }

  try {
    const st = await fs.stat(resolved)
    if (st.isDirectory()) return serveFile(req, res, path.join(resolved, 'index.html'))
    return serveFile(req, res, resolved)
  } catch {
    // 无扩展名 -> SPA 回退；带扩展名 -> 真 404（避免把 .js 缺失当 HTML 返回）
    if (!path.extname(resolved)) return serveFile(req, res, path.join(PUBLIC_DIR, 'index.html'))
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
    return res.end('404')
  }
}

/* ---------------- 主入口 ---------------- */

const server = http.createServer(async (req, res) => {
  const t0 = Date.now()
  const url = new URL(req.url || '/', 'http://localhost')
  res.on('finish', () => {
    if (url.pathname.startsWith('/api/')) {
      log({ ev: 'http', m: req.method, p: url.pathname, s: res.statusCode, ms: Date.now() - t0, ip: clientIp(req) })
    }
  })

  try {
    if (url.pathname === '/api/session') return await handleSession(req, res)
    if (url.pathname === '/api/auth') return await handleAuth(req, res, url)
    if (url.pathname === '/_login') return handleLoginPage(req, res)
    const codeMatch = /^\/api\/code\/([A-Za-z0-9-]{4,16})\/?$/.exec(url.pathname)
    if (codeMatch) {
      const row = await findCode(codeMatch[1])
      if (!row) return sendJSON(res, 404, { error: 'not-found' })
      return sendJSON(res, 200, codeView(row))
    }
    if (url.pathname === '/api/gift' || url.pathname === '/api/gift/') return await handleGift(req, res, url)
    const photoMatch = /^\/api\/gift\/([a-f0-9]{16})\/photo\/(\d{1,2})\/?$/.exec(url.pathname)
    if (photoMatch) return await handleGiftPhoto(req, res, photoMatch[1], Number(photoMatch[2]))
    const coverMatch = /^\/api\/gift\/([a-f0-9]{16})\/cover\.jpg\/?$/.exec(url.pathname)
    if (coverMatch) return await handleGiftCover(req, res, coverMatch[1])
    if (url.pathname === '/api/wall') {
      const { items, next } = await readWall(Number(url.searchParams.get('before') || 0) || 0)
      return sendJSON(res, 200, { items, next })
    }
    if (url.pathname.startsWith('/api/admin/')) return await handleAdmin(req, res, url)
    const giftMatch = /^\/gift\/([^/]+)\/?$/.exec(url.pathname)
    if (giftMatch) return await handleGiftPage(req, res, giftMatch[1])
    if (url.pathname === '/wall' || url.pathname === '/wall/') return await handleWallPage(req, res, url)
    if (url.pathname === '/admin' || url.pathname === '/admin/') return await handleAdminPage(req, res, url)
    if (url.pathname === '/api/health') {
      return sendJSON(res, 200, { ok: true, uptime: Math.round((Date.now() - started) / 1000), version: '1.2.0' })
    }
    if (url.pathname.startsWith('/api/')) return sendJSON(res, 404, { error: 'no-route' })
    if (!SERVE_STATIC) return sendJSON(res, 404, { error: 'static-disabled' })
    return await handleStatic(req, res, url)
  } catch (err) {
    log({ ev: 'error', p: url.pathname, msg: String(err && err.message || err) })
    if (!res.headersSent) sendJSON(res, 500, { error: 'server-error' })
    else res.end()
  }
})

server.keepAliveTimeout = 65_000
server.headersTimeout = 70_000

async function sweep() {
  try {
    const files = await fs.readdir(GIFTS_DIR)
    let removed = 0
    for (const f of files) {
      if (!f.endsWith('.meta.json')) continue
      const id = f.slice(0, -'.meta.json'.length)
      if (!validId(id)) continue
      const meta = await readMeta(id)
      if (meta?.createdAt && Date.now() - meta.createdAt > TTL_MS) { await removeGift(id); removed++ }
    }
    if (removed) log({ ev: 'sweep', removed })
  } catch (err) {
    log({ ev: 'sweep-error', msg: String(err?.message || err) })
  }
}

await ensureDirs()
server.listen(PORT, HOST, () => {
  log({ ev: 'listening', host: HOST, port: PORT, static: SERVE_STATIC, publicDir: PUBLIC_DIR, dataDir: DATA_DIR, ttlDays: TTL_MS / 86400_000 })
  sweep()
  setInterval(sweep, 3600_000).unref()
})

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    log({ ev: 'shutdown', sig })
    server.close(() => process.exit(0))
    setTimeout(() => process.exit(0), 3000).unref()
  })
}
