import { useEffect, useId, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { createPortal } from 'react-dom'
import {
  Aperture, ArrowUpRight, Check, CircleHelp, Copy, Download, Gift, Hand, ImagePlus, Images,
  Loader2, Mouse, Music2, Pause, PenLine, Play, Settings2, Share2, Snowflake, Sparkles, Trash2,
  RotateCcw, TreePine, Upload, X,
} from 'lucide-react'
import { dateCountdown, defaultPhotos, localRead, localWrite, photoStorage } from './data'
import { defaultTrack, useSound } from './sound'
import { HandController, prefetchHands } from './hand'
import { Intro } from './intro'
import { createShareLink, fetchInvite, loadGift, loadGiftAudio } from './share'
import { Danmaku } from './danmaku'
import './styles.css'

const lite=new URLSearchParams(location.search).has('lite')
const initialSettings={
  particles:lite?1500:6000,boxes:lite?80:220,bells:lite?80:220,
  primary:'#ffd98a',accent:'#ff5964',box1:'#a02a41',box2:'#2d7561',bellColor:'#f2c14e',
  treeBrightness:100,frameBrightness:100,danmaku:'low',danmakuAlpha:50,danmakuSpeed:100,danmakuSize:100,
  treeColor:'classic',autoRotate:true,background:localRead('aurora-bg','aurora'),
}
const TREE_TINTS=[
  {value:'classic',label:'经典绿',hex:'#2f7a5c'},
  {value:'#cfe3d6',label:'霜白',hex:'#cfe3d6'},
  {value:'#7fb6d6',label:'冰蓝',hex:'#7fb6d6'},
  {value:'#d596ac',label:'玫瑰',hex:'#d596ac'},
  {value:'#a294db',label:'紫罗兰',hex:'#a294db'},
  {value:'#d9c07a',label:'香槟金',hex:'#d9c07a'},
]
// 分享时把「圣诞布置」打包进链接；接收端照单应用，所以两端看到的是同一棵树。
const BACKGROUNDS=[
  {id:'aurora',label:'极光夜空',css:'linear-gradient(180deg,#0b1730 0%,#0f2f45 52%,#164e52 100%)'},
  {id:'snowpine',label:'雪夜松林',css:'linear-gradient(180deg,#0a1420 0%,#1a2c3a 55%,#33475a 100%)'},
  {id:'dream',label:'星空绮梦',css:'linear-gradient(180deg,#1c1030 0%,#341a4e 52%,#5a2b63 100%)'},
  {id:'warm',label:'冬日暖阳',css:'linear-gradient(180deg,#2a1a22 0%,#7a3a26 58%,#c8743c 100%)'},
  {id:'lake',label:'星夜湖面',css:'linear-gradient(180deg,#071621 0%,#0d2a3a 55%,#123c4c 100%)'},
  {id:'glacier',label:'北境冰河',css:'linear-gradient(180deg,#0a1a20 0%,#12414a 55%,#2a6b70 100%)'},
]
const SCENE_RANGES={particles:[1000,10000],boxes:[0,600],bells:[0,600],treeBrightness:[30,160],frameBrightness:[30,160],danmakuAlpha:[20,100],danmakuSpeed:[40,200],danmakuSize:[70,160]}
const SCENE_COLORS=['primary','accent','box1','box2','bellColor']
const HEX_COLOR=/^#[0-9a-f]{6}$/i
function cleanScene(value){
  if(!value||typeof value!=='object')return null
  const out={}
  for(const [key,[min,max]] of Object.entries(SCENE_RANGES)){
    const n=Number(value[key])
    if(Number.isFinite(n))out[key]=Math.min(max,Math.max(min,Math.round(n)))
  }
  for(const key of SCENE_COLORS){
    const s=value[key]
    if(typeof s==='string'&&HEX_COLOR.test(s))out[key]=s.toLowerCase()
  }
  if(value.treeColor==='classic')out.treeColor='classic'
  else if(typeof value.treeColor==='string'&&HEX_COLOR.test(value.treeColor))out.treeColor=value.treeColor.toLowerCase()
  if(value.mode==='tree'||value.mode==='float')out.mode=value.mode
  if(typeof value.autoRotate==='boolean')out.autoRotate=value.autoRotate
  if(value.danmaku==='off'||value.danmaku==='low'||value.danmaku==='mid'||value.danmaku==='high')out.danmaku=value.danmaku
  const BG_IDS=['aurora','snowpine','dream','warm','lake','glacier','custom']
  if(BG_IDS.includes(value.background))out.background=value.background
  return Object.keys(out).length?out:null
}
const emptyHand={x:.5,y:.5,present:false,gesture:'idle'}
const storageKeys={name:'aurora-noel:name',message:'aurora-noel:message',removed:'ct_removed_defaults',from:'aurora-noel:from'}
const MAX_ALBUM_PHOTOS=12
// 生成过的礼盒只在本地记「链接 + 给谁」，不存其他信息；最多留最近 12 条
const GIFT_STORE_KEY='aurora-noel:my-gifts'
const GIFT_STORE_MAX=12
function readMyGifts(){
  try {
    const list=JSON.parse(localStorage.getItem(GIFT_STORE_KEY)||'[]')
    return Array.isArray(list)?list.filter(item=>item&&typeof item.link==='string'&&item.link)
      .map(item=>({link:item.link,name:typeof item.name==='string'?item.name:''})):[]
  } catch { return [] }
}
function rememberGift(entry){
  const rows=[{link:entry.link,name:entry.name||''},...readMyGifts().filter(item=>item.link!==entry.link)]
  const list=rows.slice(0,GIFT_STORE_MAX)
  try { localStorage.setItem(GIFT_STORE_KEY,JSON.stringify(list)) } catch {}
  return list
}
let sceneModule
const loadScene=()=>sceneModule??=import('./scene')

function Countdown() {
  const [now,setNow]=useState(()=>new Date())
  useEffect(()=>{
    const timer=setInterval(()=>setNow(new Date()),1000)
    return ()=>clearInterval(timer)
  },[])
  const {festive,values}=dateCountdown(now)
  return <div className="countdown" aria-label="圣诞倒计时">
    <div className="countdown-label"><span/>{festive?'今天是圣诞节':'距离圣诞节'}<span/></div>
    <div className="countdown-digits">
      {values.map((value,index)=><div className="countdown-unit" key={index}>
        <strong>{String(value).padStart(2,'0')}</strong><span>{['天','时','分','秒'][index]}</span>
      </div>)}
    </div>
  </div>
}

function FileButton({ accept, multiple, onFiles, children, className='', disabled=false }) {
  const input=useRef(null)
  return <>
    <button type="button" className={'secondary '+className} disabled={disabled} onClick={()=>{if(!disabled)input.current?.click()}}>{children}</button>
    <input tabIndex={-1} hidden type="file" ref={input} accept={accept} multiple={multiple} onChange={event=>{
      onFiles(Array.from(event.target.files??[]))
      event.target.value=''
    }}/>
  </>
}

function hexToHsv(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '')
  if (!m) return { h: 40, s: 60, v: 90 }
  const n = parseInt(m[1], 16)
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min
  let h = 0
  if (d) {
    if (max === r) h = ((g - b) / d) % 6
    else if (max === g) h = (b - r) / d + 2
    else h = (r - g) / d + 4
  }
  h = Math.round(((h * 60) + 360) % 360)
  return { h, s: Math.round(max ? (d / max) * 100 : 0), v: Math.round(max * 100) }
}
function hsvToHex({ h, s, v }) {
  const sat = Math.min(100, Math.max(0, s)) / 100
  const val = Math.min(100, Math.max(0, v)) / 100
  const c = val * sat
  const hp = (((h % 360) + 360) % 360) / 60
  const x = c * (1 - Math.abs((hp % 2) - 1))
  const m = val - c
  let r = 0, g = 0, b = 0
  if (hp < 1) { r = c; g = x }
  else if (hp < 2) { r = x; g = c }
  else if (hp < 3) { g = c; b = x }
  else if (hp < 4) { g = x; b = c }
  else if (hp < 5) { r = x; b = c }
  else { r = c; b = x }
  const one = n => Math.round((n + m) * 255).toString(16).padStart(2, '0')
  return '#' + one(r) + one(g) + one(b)
}
const HUE_STOPS = ['#ff0000','#ffff00','#00ff00','#00ffff','#0000ff','#ff00ff','#ff0000'].join(',')
function ColorPicker({label,value,onChange,onClose}) {
  const [hsv,setHsv]=useState(()=>hexToHsv(value))
  const [text,setText]=useState(value)
  const plane=useRef(null)
  const apply=next=>{
    setHsv(next)
    const hex=hsvToHex(next)
    setText(hex)
    onChange(hex)
  }
  const popRef=useRef(null)
  const hsvRef=useRef(hsv)
  hsvRef.current=hsv
  const pickRef=useRef(null)
  const pick=event=>{
    const box=plane.current?.getBoundingClientRect()
    if(!box)return
    const s=Math.min(1,Math.max(0,(event.clientX-box.left)/box.width))
    const v=Math.min(1,Math.max(0,1-(event.clientY-box.top)/box.height))
    apply({...hsvRef.current,s:Math.round(s*100),v:Math.round(v*100)})
  }
  pickRef.current=pick
  useEffect(()=>{
    const move=event=>{if(event.buttons)pickRef.current?.(event)}
    window.addEventListener('pointermove',move)
    return ()=>window.removeEventListener('pointermove',move)
  },[])
  // 面板本身是原生 <dialog>（在 top layer），取色器也用一个 dialog，
  // 否则普通 fixed 浮层会被面板压在底下。
  useEffect(()=>{
    const node=popRef.current
    if(node&&!node.open)node.showModal()
  },[])
  const hue=hsvToHex({h:hsv.h,s:100,v:100})
  return <dialog className="color-pop" ref={popRef} aria-label={label+'取色'} onCancel={event=>{event.preventDefault();onClose()}}>
    <div className="color-shell">
    <div className="color-card">
      <div className="color-head"><strong>{label}</strong><code>{text}</code><button type="button" className="icon-button" aria-label="关闭" onClick={onClose}><X size={16}/></button></div>
      <div className="color-plane" ref={plane} style={{background:hue}} onPointerDown={event=>{event.currentTarget.setPointerCapture?.(event.pointerId);pick(event)}}>
        <span className="color-plane-white"/>
        <span className="color-plane-black"/>
        <span className="color-knob" style={{left:hsv.s+'%',top:(100-hsv.v)+'%',background:text}}/>
      </div>
      <input className="color-hue" type="range" min="0" max="359" step="1" value={hsv.h} aria-label="色相"
        style={{background:'linear-gradient(to right,'+HUE_STOPS+')'}}
        onChange={event=>apply({...hsv,h:Number(event.target.value)})}/>
      <div className="color-foot">
        <label className="color-hex"><span>#</span><input value={text.replace('#','')} maxLength={6} aria-label="十六进制颜色" onChange={event=>{
          const v=('#'+event.target.value.replace(/[^0-9a-fA-F]/g,'')).slice(0,7)
          setText(v)
          if(/^#[0-9a-fA-F]{6}$/.test(v)){setHsv(hexToHsv(v));onChange(v.toLowerCase())}
        }}/></label>
        <button type="button" className="secondary" onClick={()=>{onChange(value);onClose()}}>取消</button>
        <button type="button" className="primary" onClick={onClose}>完成</button>
      </div>
    </div>
    </div>
  </dialog>
}
function Color({label,value,onChange}) {
  const [open,setOpen]=useState(false)
  return <div className="color-control">
    <span>{label}</span>
    <button type="button" className="color-trigger" aria-label={label} onClick={()=>setOpen(true)}>
      <span className="color-dot" style={{background:value}}/>
      <code>{value}</code>
    </button>
    {open&&<ColorPicker label={label} value={value} onChange={onChange} onClose={()=>setOpen(false)}/>}
  </div>
}
function Range({label,value,min,max,step,unit='',onChange}) {
  const id=useId()
  return <div className="range-control">
    <span><label htmlFor={id}>{label}</label><output htmlFor={id}>{value.toLocaleString('zh-CN')}{unit}</output></span>
    <input id={id} type="range" min={min} max={max} step={step} value={value} onChange={e=>onChange(Number(e.target.value))}/>
  </div>
}

function Settings({settings,setSettings,mode,setMode,sound,customBackground,onBackground,onResetBackground}) {
  const set=(key,value)=>{
    if(key==='background')localWrite('aurora-bg',value)
    setSettings(previous=>({...previous,[key]:value}))
  }
  return <>
    <section className="panel-section">
      <h3>圣诞音乐</h3>
      <div className="track">
        <button type="button" className="track-play" data-sound-toggle aria-label={sound.playing?'暂停音乐':'播放音乐'} onClick={sound.toggle}>
          {sound.playing?<Pause size={17}/>:<Play size={17}/>}
        </button>
        <div className="track-meta"><span>当前曲目</span><strong title={sound.title}>{sound.title}</strong></div>
      </div>
      {sound.failed&&<p className="notice" role="status">曲目无法播放，请试试其他音频文件。</p>}
      <FileButton accept="audio/*" onFiles={files=>sound.upload(files[0])}><Upload size={15}/> 上传本地音乐</FileButton>
    </section>
    <section className="panel-section">
      <h3>展示模式</h3>
      <div className="segmented" aria-label="展示模式">
        <button onClick={()=>setMode('tree')} aria-pressed={mode==='tree'}><TreePine size={15}/> 圣诞树</button>
        <button onClick={()=>setMode('float')} aria-pressed={mode==='float'}><Sparkles size={15}/> 星光漂浮</button>
      </div>
          <div className="segmented mode-row" aria-label="旋转方式">
        <button type="button" aria-pressed={settings.autoRotate} onClick={()=>set('autoRotate',true)}><RotateCcw size={15}/> 自动旋转</button>
        <button type="button" aria-pressed={!settings.autoRotate} onClick={()=>set('autoRotate',false)}><Pause size={15}/> 保持静止</button>
      </div>
      </section>
    <section className="panel-section">
      <h3>亮度调节</h3>
      <Range label="圣诞树亮度" unit="%" min={30} max={160} step={1} value={settings.treeBrightness} onChange={value=>set('treeBrightness',value)}/>
      <Range label="相框亮度" unit="%" min={30} max={160} step={1} value={settings.frameBrightness} onChange={value=>set('frameBrightness',value)}/>
      <p className="range-hint">手机上觉得光晕太亮就往下调，30% 最暗、160% 最亮；100% 是原始亮度。</p>
      {(settings.treeBrightness!==100||settings.frameBrightness!==100)&&
        <button type="button" className="secondary" onClick={()=>setSettings(previous=>({...previous,treeBrightness:100,frameBrightness:100}))}>
          恢复默认亮度
        </button>}
    </section>
    <section className="panel-section">
      <h3>星光粒子</h3>
      <Range label="粒子数量" min={1000} max={10000} step={500} value={settings.particles} onChange={value=>set('particles',value)}/>
      <div className="colors">
        <Color label="主色" value={settings.primary} onChange={value=>set('primary',value)}/>
        <Color label="点缀色" value={settings.accent} onChange={value=>set('accent',value)}/>
      </div>
    </section>
    <section className="panel-section">
      <h3>圣诞树的颜色</h3>
      <div className="swatches" role="group" aria-label="圣诞树颜色">
        {TREE_TINTS.map(tint=>
          <button key={tint.value} type="button" className={'swatch'+(settings.treeColor===tint.value?' is-active':'')}
            aria-pressed={settings.treeColor===tint.value} onClick={()=>set('treeColor',tint.value)}>
            <i style={{background:tint.hex}}/><span>{tint.label}</span>
          </button>)}
      </div>
      <div className="colors">
        <Color label="自定义树色" value={settings.treeColor.startsWith('#')?settings.treeColor:'#2f7a5c'} onChange={value=>set('treeColor',value)}/>
      </div>
      <p className="range-hint">「经典绿」是原来的针叶配色；换其他颜色时明暗层次保留，整棵树的色相跟着变。</p>
    </section>
    <section className="panel-section">
      <h3>礼物盒与彩球</h3>
      <Range label="礼物盒数量" min={0} max={600} step={1} value={settings.boxes} onChange={value=>set('boxes',value)}/>
      <Range label="彩球数量" min={0} max={600} step={1} value={settings.bells} onChange={value=>set('bells',value)}/>
      <div className="colors">
        <Color label="礼盒主色" value={settings.box1} onChange={value=>set('box1',value)}/>
        <Color label="礼盒点缀" value={settings.box2} onChange={value=>set('box2',value)}/>
        <Color label="彩球主色" value={settings.bellColor} onChange={value=>set('bellColor',value)}/>
      </div>
    </section>
    <section className="panel-section">
      <h3>主页弹幕</h3>
      <div className="segmented" aria-label="主页弹幕密度">
        {[['off','关闭'],['low','少'],['mid','中'],['high','多']].map(([value,label])=>
          <button key={value} type="button" aria-pressed={settings.danmaku===value} onClick={()=>set('danmaku',value)}>{label}</button>)}
      </div>
      <p className="range-hint">祝福墙上的公开祝福会从页面上方飘过；只显示名字和祝福语，不涉及照片。</p>
      {settings.danmaku!=='off'&&<>
        <Range label="透明度" unit="%" min={20} max={100} step={5} value={settings.danmakuAlpha} onChange={value=>set('danmakuAlpha',value)}/>
        <Range label="飘过速度" unit="%" min={40} max={200} step={10} value={settings.danmakuSpeed} onChange={value=>set('danmakuSpeed',value)}/>
        <Range label="字号" unit="%" min={70} max={160} step={5} value={settings.danmakuSize} onChange={value=>set('danmakuSize',value)}/>
      </>}
    </section>
        <section className="panel-section">
      <h3>背景</h3>
      <div className="bg-grid">
        {BACKGROUNDS.map(background=>
          <button key={background.id} type="button" className={'bg-swatch'+(settings.background===background.id?' is-active':'')}
            aria-pressed={settings.background===background.id} onClick={()=>set('background',background.id)}>
            <span className="bg-preview" style={{background:background.css}}/>
            <span className="bg-name">{background.label}</span>
          </button>)}
        {customBackground&&
          <button type="button" className={'bg-swatch'+(settings.background==='custom'?' is-active':'')}
            aria-pressed={settings.background==='custom'} onClick={()=>set('background','custom')}>
            <span className="bg-preview" style={{backgroundImage:'url('+customBackground.url+')'}}/>
            <span className="bg-name">{customBackground.kind==='video'?'我的视频':'我的图片'}</span>
          </button>}
      </div>
      <p className="range-hint">内置背景是实时生成的，带极光、星闪、云流这类动态效果，不占空间也不影响加载。也可以上传自己的图或视频（JPG / PNG / WebP / GIF / MP4 / WebM，单个不超过 8MB），上传的内容只存在这台设备上。</p>
      <div className="bg-actions">
        <FileButton accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm" onFiles={files=>onBackground(files[0])}><ImagePlus size={15}/> 上传背景</FileButton>
        <button type="button" className="secondary" onClick={onResetBackground}><RotateCcw size={15}/> 恢复默认</button>
      </div>
    </section>
    <section className="panel-section">
      <h3>全局默认</h3>
      <p className="range-hint">把亮度、粒子、树色、礼盒与彩球、弹幕这些布置项，一键恢复成刚打开时的样子。音乐不受影响。</p>
      <button type="button" className="secondary" onClick={()=>{setSettings({...initialSettings});setMode('tree')}}>
        恢复全部默认
      </button>
    </section>
  </>
}

const titles={settings:'圣诞布置',gallery:'回忆相册',name:'祝福与分享',help:'操作指南'}
function Panel({kind,close,children}) {
  const ref=useRef(null)
  useEffect(()=>{
    const dialog=ref.current
    if(!dialog.open)dialog.showModal()
    return ()=>{if(dialog.open)dialog.close()}
  },[])
  return <dialog className="panel" ref={ref} aria-labelledby="panel-title"
    onCancel={event=>{event.preventDefault();close()}}
    onClick={event=>{if(event.target===event.currentTarget)close()}}>
    <div className="panel-inner">
      <header className="panel-heading">
        <h2 id="panel-title">{titles[kind]}</h2>
        <button type="button" className="icon-button" aria-label="关闭面板" onClick={close}><X size={19}/></button>
      </header>
      <div className="panel-content">{children}</div>
    </div>
  </dialog>
}

function BlessingForm({name,message,from,scene,photos,removed,audioFile,audioTitle,background,onSave,onClose,inviteCode,invite,inviteBad,owner,onInvite}) {
  const [draftName,setDraftName]=useState(name)
  const [draftMessage,setDraftMessage]=useState(message)
  const [draftFrom,setDraftFrom]=useState(from||'')
  const [link,setLink]=useState('')
  const [sharedAudio,setSharedAudio]=useState(false)
  const [busy,setBusy]=useState(false)
  const [progress,setProgress]=useState('')
  const [notice,setNotice]=useState('')
  const [copied,setCopied]=useState(false)
  const [sharedCount,setSharedCount]=useState(0)
  const [madeCount,setMadeCount]=useState(0)
  const [leftNow,setLeftNow]=useState(invite?invite.left:null)
  const [mine,setMine]=useState(()=>readMyGifts())
  const [copiedLink,setCopiedLink]=useState('')
  const [coverUrl,setCoverUrl]=useState('')
  const [coverSaved,setCoverSaved]=useState('')
  useEffect(()=>{if(invite)setLeftNow(invite.left)},[invite])
  const gated=Boolean(inviteCode)&&leftNow===null
  const exhausted=Boolean(inviteCode)&&leftNow!==null&&leftNow<=0
  // 邀请码失效/还没查到时，作者本机仍然可以生成（否则带上一个写错的 ?code= 会把自己锁死）
  const canMake=inviteCode?(owner||(!exhausted&&!gated)):owner
  const [exposeWall,setExposeWall]=useState(false)
  const field=useRef(null)
  useEffect(()=>{field.current?.focus()},[])
  const nextName=()=>draftName.trim().replace(/\s+/g,' ')
  const nextMessage=()=>draftMessage.trim().replace(/\s+/g,' ')||'愿今夜的星光，落在你身旁。'
  const nextFrom=()=>draftFrom.trim().replace(/\s+/g,' ')
  const preview=(nextName()?nextName()+'，':'')+nextMessage()
  const shareable=photos.filter(item=>item.blob).length
  async function generate() {
    setBusy(true); setNotice(''); setLink(''); setCopied(false); setSharedAudio(false); setCoverUrl(''); setCoverSaved('')
    const payload={name:nextName(),message:nextMessage(),from:nextFrom()}
    onSave(payload)
    try {
      const result=await createShareLink({
        ...payload,removed,photos,audioFile,expose:exposeWall,scene,background,code:inviteCode,
        onProgress:(index,total)=>setProgress(`正在压缩照片 ${index}/${total}`),
        onAudioProgress:message=>setProgress(message),
      })
      setLink(result.url)
      setSharedAudio(result.hasAudio)
      setSharedCount(result.photoCount)
      setCoverUrl(result.hasCover ? `/api/gift/${result.id}/cover.jpg` : '')
      setMine(rememberGift({link:result.url,name:nextName()}))
      // 主动帮用户先复制一次：手机上很多人点完就退，链接会找不回来
      try { await navigator.clipboard.writeText(result.url); setCopied(true); setCopiedLink(result.url) } catch {}
      setMadeCount(count=>count+1)
      setProgress('')
      if (result.invite) {
        setLeftNow(result.invite.left)
        onInvite?.(result.invite)
      }
      if (result.skipped > 0) {
        const total = photos.filter(item => item.blob).length
        setNotice(`相册里有 ${total} 张照片，其中 ${result.skipped} 张因为体积或格式没能带上，链接带了 ${result.photoCount} 张。`)
      }
    } catch(error) {
      const messages={
        unavailable:'分享服务未启用，请确认服务器后端在运行。',
        network:'网络连接失败，请稍后重试。',
        'photo-too-large':'有照片体积过大，已跳过，可换一张再试。',
        'too-large':'照片总大小超出限制，请减少照片数量。',
        'too-many-photos':'照片太多了，链接最多带 12 张。',
        'bad-photo':'有照片格式不支持，请换一张再试。',
        'bad-json':'请求格式有误，请重试。',
        'name-too-long':'名字太长了，最多 40 个字。',
        'message-too-long':'祝福语太长了，最多 600 个字。',
        'rate-limited':'生成太频繁，请过一会儿再试。',
        'body-too-large':'照片总大小超出限制，请减少照片数量。',
        'audio-too-large':'音乐文件超过 5MB，无法同步。请换一首更小的文件。',
        'audio-failed':'音乐上传失败，链接未生成，请重试。',
        'need-code':'需要邀请码才能生成礼盒，请用带 ?code= 的链接打开。',
        'invalid-code':'邀请码无效，请检查链接是否完整。',
        'code-revoked':'这个邀请码已作废，请联系站主。',
        'invite-exhausted':'这个邀请码的礼盒额度已经用完了。',
        'daily-limit':'今天全站生成的礼盒太多了，请明天再来。',
        'storage-full':'服务器存储空间不足，暂时无法生成，请联系站主。',
        failed:'生成失败，请稍后重试。',
      }
      setNotice(messages[error.message]||'生成失败，请稍后重试。')
      setProgress('')
    } finally {
      setBusy(false)
    }
  }
  async function copyLink() {
    try { await navigator.clipboard.writeText(link); setCopied(true); setCopiedLink(link); setTimeout(()=>setCopied(false),1800) }
    catch { setNotice('复制失败，请手动选中链接复制。') }
  }
  async function copyOne(value) {
    try { await navigator.clipboard.writeText(value); setCopiedLink(value); setTimeout(()=>setCopiedLink(''),1800) }
    catch { setNotice('复制失败，请手动选中链接复制。') }
  }
  async function shareLink() {
    if(!navigator.share)return copyLink()
    try { await navigator.share({title:'我的圣诞树',text:preview,url:link}) } catch {}
  }
  return <div className="blessing-form">
    <section className="panel-section">
      <h3>来自</h3>
      <input className="text-field" value={draftFrom} maxLength={24}
        placeholder="你的名字（会显示成「来自 X 的圣诞分享」）" autoComplete="off" onChange={event=>setDraftFrom(event.target.value)}/>
      <h3 className="field-title">祝福对象</h3>
      <input ref={field} className="text-field" value={draftName} maxLength={24}
        placeholder="收礼人的名字（可留空）" autoComplete="off" onChange={event=>setDraftName(event.target.value)}/>
      <h3 className="field-title">祝福语</h3>
      <textarea className="text-field" value={draftMessage} maxLength={60} rows={3}
        placeholder="写下想对朋友说的话" onChange={event=>setDraftMessage(event.target.value)}/>
      <p className="name-preview">{preview}</p>
      <div className="name-actions">
        <button type="button" className="secondary" onClick={()=>{onSave({name:nextName(),message:nextMessage(),from:nextFrom()});onClose()}}>
          保存祝福
        </button>
      </div>
    </section>
    <section className="panel-section">
      <h3>{inviteCode?'保存这份礼盒':'分享给朋友'}</h3>
      {inviteCode&&<p className="invite-left">邀请码 <b>{inviteCode}</b>{leftNow!==null&&<> · 还能做 <b>{leftNow}</b> 份</>}{madeCount>0&&<> · 这次已做 {madeCount} 份</>}</p>}
      {exhausted&&<p className="notice">这个邀请码的 3 份礼盒都用完了。已经生成的礼盒仍然可以打开、分享。</p>}
      {inviteBad&&<p className="notice">这个邀请码无效或已作废，请联系发给你链接的朋友。</p>}
      {!inviteCode&&!owner&&<p className="notice">生成礼盒需要邀请码，请用朋友发给你的带 <code>?code=</code> 的链接打开。</p>}
      <p className="share-hint">把祝福语和你上传的 {shareable} 张照片打包成一个链接，朋友点开就能看到你的圣诞树。相册最多 {MAX_ALBUM_PHOTOS} 张，全部都会带上（内置示例图不带）。链接 30 天内有效。</p>
      {background?.kind==='image'&&<p className="share-hint">现在的背景图也会一起带上。</p>}
      {background?.kind==='video'&&<p className="share-hint">背景视频太大，链接里会用极光夜空代替；换成图片背景就能一起带过去。</p>}
      <p className="share-hint">{audioFile?`会同步当前音乐：${audioTitle}${audioFile.size>5*1024*1024?'（超过 5MB，无法同步）':''}`:'没有上传自定义音乐，朋友会听到默认曲目。'}</p>
      <label className="share-check">
        <input type="checkbox" checked={exposeWall} onChange={event=>setExposeWall(event.target.checked)}/>
        <span>也把这句祝福挂到公开的祝福墙（只公开名字和祝福语，照片不公开）</span>
      </label>
      {canMake&&<button type="button" className="primary share-generate" onClick={generate} disabled={busy}>
        {busy?<Loader2 className="share-spin" size={16}/>:<Share2 size={16}/>}{busy?'正在生成…':(inviteCode?'保存这份礼盒':'生成分享链接')}
      </button>}
      {progress&&<p className="notice">{progress}</p>}
      {link&&<div className="share-result">
        <input readOnly value={link} onFocus={event=>event.target.select()} aria-label="分享链接"/>
        <button type="button" className="secondary" onClick={copyLink}>
          {copied?<Check size={15}/>:<Copy size={15}/>}{copied?'已复制':'复制'}
        </button>
        {navigator.share&&<button type="button" className="secondary" onClick={shareLink}><Share2 size={15}/>分享</button>}
      </div>}
      {link&&coverUrl&&<div className="share-card">
        <img src={coverUrl} alt="分享卡片图：二维码里就是这条链接" loading="lazy"/>
        <div className="share-card-row">
          <a className="secondary share-card-save" href={coverUrl} download="aurora-noel-card.jpg" onClick={()=>setCoverSaved(coverUrl)}>
            <Download size={15}/>{coverSaved===coverUrl?'已保存':'下载卡片图'}
          </a>
          <span className="share-hint">二维码里就是这条链接。手机上也可以长按图片保存，发朋友圈或直接发图都行。</span>
        </div>
      </div>}
      {link&&<p className="notice">已包含 {sharedCount} 张照片{sharedAudio?'和 1 首音乐':''}。</p>}
      {link&&<p className="share-hint">{copiedLink===link?'链接已经复制好了，直接去粘贴给朋友就行。':'这条链接已经存在这台设备上，关掉面板或刷新页面，都能在下面的「我生成的礼盒」里再找到。'}</p>}
      {link&&canMake&&inviteCode&&<button type="button" className="secondary share-again" onClick={()=>{setLink('');setNotice('');setSharedCount(0);setSharedAudio(false);setCoverUrl('');setCoverSaved('')}}>
        <Gift size={15}/>再做一份
      </button>}
      {mine.length>0&&<div className="my-gifts">
        <h3>我生成的礼盒</h3>
        <p className="share-hint">只在这台设备的浏览器里记「链接 + 给谁」，最多 {GIFT_STORE_MAX} 条；换手机或清缓存就没了，最好顺手转存一份。</p>
        <ul>
          {mine.map(item=><li key={item.link}>
            <button type="button" className="my-gift-open" onClick={()=>window.open(item.link,'_blank','noopener')}>
              <span>{item.name?`给 ${item.name}`:'未署名'}</span>
              <small className="my-gift-link">{item.link}</small>
            </button>
            <button type="button" className="secondary my-gift-copy" onClick={()=>copyOne(item.link)} aria-label="复制这条链接">
              {copiedLink===item.link?<Check size={14}/>:<Copy size={14}/>}{copiedLink===item.link?'已复制':'复制'}
            </button>
          </li>)}
        </ul>
      </div>}
      {notice&&<p className="notice">{notice}</p>}
        {!shareable&&<p className="notice">还没有上传自己的照片，链接只会带上祝福语。</p>}
    </section>
  </div>
}

function Gallery({items,upload,remove,notice,readOnly}) {
  const full=items.length>=MAX_ALBUM_PHOTOS
  return <div className="gallery-panel">
    <p>{readOnly?'这是好友分享的相册，照片不会保存到你的浏览器。':'添加照片后，相框会出现在树旁。照片仅保存在当前浏览器。'}</p>
    {!readOnly&&<FileButton accept="image/jpeg,image/png,image/webp" multiple disabled={full} onFiles={upload}><ImagePlus size={16}/> {full?'相册已满':'上传照片'}</FileButton>}
    {!readOnly&&<p className="share-hint">相册 {items.length}/{MAX_ALBUM_PHOTOS} 张{full?'，已到达照片上限，删掉几张才能再上传。':''}</p>}
    {notice&&<p className="notice" role="status">{notice}</p>}
    <div className="gallery-grid">
      {items.map(item=><figure className="gallery-tile" key={item.id}>
        <img src={item.url} alt={item.name} loading="lazy"/>
        {!readOnly&&<button type="button" className="remove-photo" aria-label={'删除 '+item.name} onClick={()=>remove(item)}><Trash2 size={15}/></button>}
      </figure>)}
    </div>
    {!items.length&&<p className="gallery-empty">相册里还没有照片。</p>}
  </div>
}

function Help() {
  return <div className="help-list">
    <p><Mouse size={19}/><span><strong>旋转和缩放</strong>拖动画面旋转，滚轮或双指缩放。</span></p>
    <p><Sparkles size={19}/><span><strong>星光绽放</strong>按住画面让星光散开，松手后回到树上。</span></p>
    <p><Images size={19}/><span><strong>查看照片</strong>悬停或轻点相框可翻转拉近。用拇指和食指捏合可抓住照片，分开手指可放回。</span></p>
    <p><Hand size={19}/><span><strong>手势控制</strong>开启摄像头后，用食指移动光标，张开手掌或捏合绽放星光。</span></p>
  </div>
}

function App() {
  const [intro,setIntro]=useState(true)
  const [revealing,setRevealing]=useState(false)
  const [name,setName]=useState(()=>localRead(storageKeys.name,''))
  const [message,setMessage]=useState(()=>localRead(storageKeys.message,'愿今夜的星光，落在你身旁。'))
  const [sender,setSender]=useState(()=>localRead(storageKeys.from,''))
  const [panel,setPanel]=useState(null)
  const [mode,setMode]=useState('tree')
  const [settings,setSettings]=useState(initialSettings)
  const [customBackground,setCustomBackground]=useState(null)
  const backgroundUrls=useRef(new Set())
  const backgroundRef=useRef(null)
  useEffect(()=>{ backgroundRef.current=customBackground },[customBackground])
  useEffect(()=>{
    let alive=true
    photoStorage('get','custom-background').then(record=>{
      if(!alive)return
      if(!record?.blob){
        if(settings.background==='custom'){localWrite('aurora-bg','aurora');setSettings(previous=>({...previous,background:'aurora'}))}
        return
      }
      const url=URL.createObjectURL(record.blob)
      backgroundUrls.current.add(url)
      setCustomBackground({...record,url})
    }).catch(()=>{})
    return ()=>{alive=false}
  },[])
  async function uploadBackground(file){
    if(!file)return
    if(file.size>8*1024*1024){setNotice('背景文件不能超过 8MB。');return}
    const kind=file.type.startsWith('video/')?'video':'image'
    let persisted=true
    try{await photoStorage('put',{id:'custom-background',blob:file,kind,name:file.name})}catch{persisted=false}
    const url=URL.createObjectURL(file)
    backgroundUrls.current.add(url)
    setCustomBackground({id:'custom-background',kind,name:file.name,url,persisted,blob:file})
    localWrite('aurora-bg','custom')
    setSettings(previous=>({...previous,background:'custom'}))
    if(!persisted)setNotice('浏览器没能保存这个背景，刷新后可能丢失。')
  }
  async function resetBackground(){
    try{await photoStorage('delete','custom-background')}catch{}
    for(const url of backgroundUrls.current)URL.revokeObjectURL(url)
    backgroundUrls.current.clear()
    setCustomBackground(null)
    localWrite('aurora-bg','aurora')
    setSettings(previous=>({...previous,background:'aurora'}))
  }
  // 生成链接时把自己当前的布置一起打包，接收端打开就是同一棵树
  const sceneSnapshot={
    particles:settings.particles,boxes:settings.boxes,bells:settings.bells,
    primary:settings.primary,accent:settings.accent,
    box1:settings.box1,box2:settings.box2,bellColor:settings.bellColor,
    treeBrightness:settings.treeBrightness,frameBrightness:settings.frameBrightness,
    treeColor:settings.treeColor,mode,background:settings.background,autoRotate:settings.autoRotate,
    danmaku:settings.danmaku,danmakuAlpha:settings.danmakuAlpha,danmakuSpeed:settings.danmakuSpeed,danmakuSize:settings.danmakuSize,
  }
  const [tracking,setTracking]=useState(false)
  const [cameraStatus,setCameraStatus]=useState('off')
  const [status,setStatus]=useState('idle')
  const [error,setError]=useState(false)
  const [defaults]=useState(defaultPhotos)
  const [removed,setRemoved]=useState(()=>localRead(storageKeys.removed,[]))
  const [uploads,setUploads]=useState([])
  const [notice,setNotice]=useState('')
  const [gift,setGift]=useState(null)
  const [giftState,setGiftState]=useState('idle')
  const view=useRef(null), world=useRef(null), hand=useRef(emptyHand), audio=useRef(0), photoUrls=useRef(new Set())
  const giftId=useRef(new URLSearchParams(location.search).get('gift')).current
  const inviteCode=useRef((new URLSearchParams(location.search).get('code')||'').trim().toUpperCase()).current
  const [invite,setInvite]=useState(null)
  const [inviteBad,setInviteBad]=useState(false)
  const [owner,setOwner]=useState(false)
  const sound=useSound(audio,{deferDefault:Boolean(giftId)})
  const giftActive=Boolean(gift)
  const displayName=giftActive?gift.name:name
  const displayMessage=giftActive?gift.message:message
  const activeRemoved=giftActive?gift.removed:removed
  const photos=[...defaults.filter(item=>!activeRemoved.includes(item.id)),...(giftActive?gift.photos:uploads)]
  const sceneSettings=useRef(null)
  sceneSettings.current={settings,photos,mode}

  useEffect(()=>{loadScene().catch(()=>{})},[])

  useEffect(()=>{
    if(!inviteCode)return
    let alive=true
    fetchInvite(inviteCode).then(result=>{
      if(!alive)return
      if(result)setInvite(result)
      else setInviteBad(true)
    })
    return ()=>{alive=false}
  },[inviteCode])

  useEffect(()=>{
    let alive=true
    fetch('/api/session').then(response=>response.json()).then(result=>{
      if(alive)setOwner(Boolean(result&&result.owner))
    }).catch(()=>{})
    return ()=>{alive=false}
  },[])

  useEffect(()=>{
    let cancelled=false
    photoStorage('getAll').then(items=>{
      if(cancelled)return
      // 上传的背景图也存在同一个 IndexedDB 里（id=custom-background），
      // 不过它是「背景」不是相册照片，别让它混进回忆相册、也别被分享带出去。
      setUploads(items.filter(item=>item&&!String(item.id).startsWith('custom-')).map(item=>{
        const url=URL.createObjectURL(item.blob)
        photoUrls.current.add(url)
        return {...item,url}
      }))
    }).catch(()=>{})
    return ()=>{
      cancelled=true
      for(const url of photoUrls.current)URL.revokeObjectURL(url)
      photoUrls.current.clear()
    }
  },[])

  useEffect(()=>{
    if(!revealing)return
    let cancelled=false
    loadScene().then(({createWorld})=>{
      if(cancelled)return
      const latest=sceneSettings.current
      world.current=createWorld(view.current,{lite,config:latest.settings,hand,audio,onStatus:setStatus})
      world.current.photos(latest.photos)
      world.current.setMode(latest.mode)
      world.current.background(latest.settings.background, backgroundRef.current)
    }).catch(error=>{
      if(cancelled)return
      console.error(error)
      setError(true)
    })
    return ()=>{cancelled=true;world.current?.dispose();world.current=null}
  },[revealing])
  useEffect(()=>{
    const id=giftId
    if(!id)return
    let cancelled=false
    setGiftState('loading')
    loadGift(id).then(data=>{
      if(cancelled)return
      setGift({
        name:data.name||'',
        from:data.from||'',
        message:data.message||'愿今夜的星光，落在你身旁。',
        removed:Array.isArray(data.removed)?data.removed:[],
        photos:(data.photos||[]).map((photo,index)=>({
          id:'gift-'+index,name:photo.name||'照片',url:photo.data,gift:true,
        })),
      })
      const sentScene=cleanScene(data.scene)
      const sentBg=data.bg&&typeof data.bg.data==='string'?data.bg:null
      if(sentScene){
        const { mode: sentMode, ...values }=sentScene
        // 分享里带了背景图就装回来；说的是 custom 却没图（比如视频背景）就退回极光
        if(values.background==='custom'&&!sentBg)values.background='aurora'
        if(values.background==='custom')localWrite('aurora-bg','custom')
        setSettings(previous=>({...previous,...values}))
        if(sentMode)setMode(sentMode)
      }
      if(sentBg){
        fetch(sentBg.data).then(response=>response.blob()).then(blob=>{
          if(cancelled)return
          const url=URL.createObjectURL(blob)
          backgroundUrls.current.add(url)
          setCustomBackground({id:'custom-background',kind:'image',name:sentBg.name||'朋友的背景',url,persisted:true,blob})
          photoStorage('put',{id:'custom-background',blob,kind:'image',name:sentBg.name||'朋友的背景'}).catch(()=>{})
        }).catch(()=>{})
      }
      setGiftState('ready')
      if(data.hasAudio) {
        loadGiftAudio(id).then(blob=>{
          if(cancelled)return
          const url=URL.createObjectURL(blob)
          sound.setSource(url,data.audioName||'好友分享的音乐')
        }).catch(()=>{ sound.release() })
      } else {
        sound.release()
      }
    }).catch(error=>{
      if(cancelled)return
      setGiftState(error.message==='expired'?'expired':'error')
      sound.release()
    })
    return ()=>{cancelled=true}
  },[])
  useEffect(()=>{world.current?.config(settings)},[settings])
  useEffect(()=>{world.current?.setMode(mode)},[mode])
  useEffect(()=>{world.current?.background(settings.background,customBackground)},[settings.background,customBackground])

  // 页面打开 2.5s 后就开始偷偷把 8MB 手势资源拉进 HTTP 缓存：
  // 用户在开场页停留的那几秒正好用上，免得进场景才现下。
  useEffect(()=>{
    // 打开别人的分享（?gift=）时先别抢带宽：照片本身要下好几 MB，手势资源等用户真的要再用
    let hasGift=false
    try{hasGift=new URLSearchParams(location.search).has('gift')}catch{}
    if(hasGift)return
    const timer=setTimeout(()=>{prefetchHands()},2500)
    return ()=>clearTimeout(timer)
  },[])
  useEffect(()=>{world.current?.photos(photos)},[defaults,removed,uploads,gift])

  async function uploadPhotos(files) {
    const valid=files.filter(file=>['image/jpeg','image/png','image/webp'].includes(file.type)
      ||(!file.type&&/\.(jpe?g|png|webp)$/i.test(file.name)))
    if(!valid.length){if(files.length)setNotice('请选择 JPG、PNG 或 WEBP 格式的照片。');return}
    const remaining=MAX_ALBUM_PHOTOS-photos.length
    if(remaining<=0){setNotice(`相册最多 ${MAX_ALBUM_PHOTOS} 张，已经到达照片上限。删掉几张再上传吧。`);return}
    const overflow=valid.length-remaining
    const accepted=overflow>0?valid.slice(0,remaining):valid
    const results=await Promise.all(accepted.map(async file=>{
      const preview=URL.createObjectURL(file)
      try{
        const image=new Image()
        image.src=preview
        await image.decode()
      }catch{
        URL.revokeObjectURL(preview)
        return null
      }
      const record={id:crypto.randomUUID?.()??Date.now()+'-'+Math.random().toString(36).slice(2),name:file.name,blob:file}
      let persisted=true
      try{await photoStorage('put',record)}catch{persisted=false}
      photoUrls.current.add(preview)
      return {...record,url:preview,persisted}
    }))
    const pictures=results.filter(Boolean)
    setUploads(current=>[...current,...pictures])
    if(overflow>0){
      setNotice(`相册最多 ${MAX_ALBUM_PHOTOS} 张，已到达照片上限：这次选了 ${files.length} 张，只添加了 ${pictures.length} 张。`)
    }else if(pictures.length!==files.length){
      setNotice('部分文件无法作为照片读取。')
    }else if(pictures.some(item=>!item.persisted)){
      setNotice('浏览器未能保存部分照片，刷新后可能丢失。')
    }else{
      setNotice('')
    }
  }
  async function deletePhoto(item) {
    if(item.default) {
      setRemoved(current=>{
        const next=[...current,item.id]
        localWrite(storageKeys.removed,next)
        return next
      })
      return
    }
    if(item.persisted!==false) {
      try{await photoStorage('delete',item.id)}
      catch{setNotice('照片未能删除，请重试。');return}
    }
    setUploads(current=>current.filter(photo=>photo.id!==item.id))
    photoUrls.current.delete(item.url)
    URL.revokeObjectURL(item.url)
  }
  function saveBlessing(next) {
    const value=(next.name||'').trim().replace(/\s+/g,' ')
    const wish=(next.message||'').trim().replace(/\s+/g,' ')||'愿今夜的星光，落在你身旁。'
    const sender=(next.from||'').trim().replace(/\s+/g,' ')
    setName(value)
    setMessage(wish)
    setSender(sender)
    localWrite(storageKeys.name,value)
    localWrite(storageKeys.message,wish)
    localWrite(storageKeys.from,sender)
  }
  function toggleHand() {
    setCameraStatus(tracking?'off':'loading')
    setTracking(!tracking)
  }
  const gestureLabel={idle:'静待星光',burst:'绽放',hover:'悬停'}[status]
  return <div className="app" data-lite={lite} onPointerDownCapture={event=>{
    if(!event.target.closest('[data-sound-toggle]'))sound.unlock()
  }}>
    <audio ref={sound.element} src={defaultTrack} crossOrigin="anonymous" preload="auto" loop/>
    <div className="world" ref={view}/>
    {revealing&&<>
      <div className="scene-shade" aria-hidden="true"/>
      <header className="topbar">
        <div className="brand"><div className="brand-icon"><Snowflake size={23} strokeWidth={1.35}/></div><span>Aurora <em>Noël</em></span></div>
        <div className="header-actions">
          <div className="status" data-active={status!=='idle'} aria-live="polite">
            <span className="status-dot"/><span>{mode==='tree'?'圣诞树':'星光漂浮'}</span><i/><span>{gestureLabel}</span>{lite&&<small>LITE</small>}
          </div>
          <button type="button" className="icon-button music-toggle" data-sound-toggle aria-label={sound.playing?'暂停音乐':'播放音乐'}
            title={sound.playing?'暂停音乐':'播放音乐'} onClick={sound.toggle} aria-pressed={sound.playing}>
            {sound.playing?<Pause size={17}/>:<Music2 size={19}/>}
          </button>
        </div>
      </header>
      <main className="hero">
        <div className="hero-copy">
          {giftState==='loading'&&<p className="gift-badge">正在加载好友的祝福…</p>}
          {giftState==='error'&&<p className="gift-badge is-error">分享链接已失效或不存在</p>}
          {giftState==='expired'&&<p className="gift-badge is-error">这份分享已过期</p>}
          {giftActive&&<p className="gift-badge"><Gift size={13}/>来自 {gift.from||'朋友'} 的圣诞分享</p>}
          {invite&&!giftActive&&<p className="invite-badge"><Gift size={13}/>{invite.left>0?<>朋友送你的礼盒码 · 还能做 <b>{invite.left}</b> 份</>:'这个礼盒码已经用完了'}</p>}
          {inviteBad&&!giftActive&&<p className="invite-badge is-error"><Gift size={13}/>礼盒码无效或已作废</p>}
          <h1 lang="en">Merry <em>Christmas</em></h1>
          <p className={'hero-wish'+(displayName?' is-personal':'')}>
            {displayName?<><strong>{displayName}</strong>，{displayMessage}</>:displayMessage}
          </p>
          <div className="hero-actions">
            <Countdown/>
            {!giftActive&&<button type="button" className="name-button" onClick={()=>setPanel('name')}>
              <PenLine size={13}/>{invite?'定制我的礼盒':(name?'编辑祝福':'定制祝福')}<ArrowUpRight size={12} className="name-arrow"/>
            </button>}
          </div>
        </div>
      </main>
      {settings.danmaku!=='off'&&<Danmaku enabled paused={Boolean(panel)} density={settings.danmaku} alpha={settings.danmakuAlpha} speed={settings.danmakuSpeed} size={settings.danmakuSize}/>}
      <nav className="dock" aria-label="场景工具">
        <button onClick={()=>setPanel('settings')}><Settings2 size={20}/><span>圣诞布置</span></button>
        <button onClick={()=>setPanel('gallery')}><Images size={20}/><span>回忆相册</span></button>
        <button onClick={toggleHand} aria-pressed={tracking} data-camera={cameraStatus}>
          <Hand size={20}/><span>手势控制</span>
        </button>
      </nav>
      <footer className="footer">
        <div className="quick-hints">
          <span><Mouse size={15}/><span className="mouse-text">拖动旋转 · 滚轮缩放</span><span className="touch-text">拖动旋转 · 双指缩放</span></span>
          <i/>
          <span><Sparkles size={15}/>按住绽放</span>
        </div>
        <button className="help-button" onClick={()=>setPanel('help')}><CircleHelp size={17}/><span>操作指南</span></button>
      </footer>
      {tracking&&<HandController currentHand={hand} onStatus={setCameraStatus}/>}
      {error&&<div className="world-error" role="alert"><Aperture size={21}/> 当前设备无法打开 3D 场景。请检查浏览器的 WebGL 支持。<a href="?lite">试用轻量模式</a></div>}
      {panel&&<Panel key={panel} kind={panel} close={()=>setPanel(null)}>
        {panel==='settings'&&<Settings settings={settings} setSettings={setSettings} mode={mode} setMode={setMode} sound={sound} customBackground={customBackground} onBackground={uploadBackground} onResetBackground={resetBackground}/>}
        {panel==='gallery'&&<Gallery items={photos} upload={uploadPhotos} remove={deletePhoto} notice={notice} readOnly={giftActive}/>}
        {panel==='name'&&<BlessingForm name={name} message={message} from={sender} scene={sceneSnapshot} background={settings.background==='custom'?customBackground:null} photos={uploads} removed={removed} audioFile={sound.file} audioTitle={sound.title} onSave={saveBlessing} onClose={()=>setPanel(null)}
          inviteCode={inviteCode} invite={invite} inviteBad={inviteBad} owner={owner}
          onInvite={next=>setInvite(current=>({...(current||{}),...next}))}/>}
        {panel==='help'&&<Help/>}
      </Panel>}
    </>}
    {intro&&<Intro name={displayName} message={displayMessage} blocked={sound.blocked} onUnlock={sound.unlock} onReveal={()=>setRevealing(true)} onFinish={()=>setIntro(false)}/>} 
  </div>
}
createRoot(document.getElementById('root')).render(<App/>)
