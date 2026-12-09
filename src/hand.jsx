import { useEffect, useRef, useState } from 'react'
import { Camera, ChevronDown, ChevronUp } from 'lucide-react'
import { createHandTracker, idleHand } from './hand-gesture'

const handLinks=[
  [0,1],[1,2],[2,3],[3,4],[0,5],[5,6],[6,7],[7,8],[5,9],[9,10],[10,11],[11,12],
  [9,13],[13,14],[14,15],[15,16],[13,17],[0,17],[17,18],[18,19],[19,20],
]
let handsScript
// 单文件版会把模型资源以 Blob URL 注入到 window.__MEDIAPIPE_ASSETS__
const embeddedAssets=()=>window.__MEDIAPIPE_ASSETS__
function mediapipeUrl(file){
  const embedded=embeddedAssets()
  if(embedded&&embedded[file])return embedded[file]
  // 允许在 index.html 里用 window.__MEDIAPIPE_BASE__ 指到 CDN（例如 OSS/CDN 域名），
  // 不配就用同源的 /mediapipe/hands/。改 CDN 不用重新构建。
  const base=window.__MEDIAPIPE_BASE__
  return base?base.replace(/\/?$/,'')+'/'+file:import.meta.env.BASE_URL+'mediapipe/hands/'+file
}
function loadHands() {
  if(!handsScript)handsScript=new Promise((resolve,reject)=>{
    const script=document.createElement('script')
    script.src=mediapipeUrl('hands.js')
    script.onload=resolve
    script.onerror=()=>{script.remove();handsScript=undefined;reject(new Error('手势引擎脚本加载失败'))}
    document.head.append(script)
  })
  return handsScript
}

// ---- 资源预取 ----
// 手部模型一共 8MB 左右（wasm 6MB 已 gzip 到 1.8MB、packed data 4.3MB、lite tflite 2.1MB）。
// 服务器出口约 3–4Mbps，首次点「手势控制」要干等 20–40 秒。进场景后空闲时先拉进 HTTP 缓存，
// 用户真去点的时候基本是"秒开"。
export const handCache={promise:null,loaded:0,total:0,done:false,cancelled:false}
export function cancelPrefetch(){
  if(handCache.done)return
  handCache.cancelled=true
  try{handCache.controller?.abort()}catch{}
}
function wantsFullModel(){
  try{return new URLSearchParams(location.search).has('full')}catch{return false}
}
function assetList(){
  const coarse=matchMedia('(pointer: coarse)').matches||innerWidth<760
  return [
    'hands.js',
    'hands_solution_packed_assets_loader.js',
    'hands_solution_simd_wasm_bin.js',
    'hands_solution_simd_wasm_bin.wasm',
    'hands_solution_packed_assets.data',
    coarse||!wantsFullModel()?'hand_landmark_lite.tflite':'hand_landmark_full.tflite',
  ]
}
export function prefetchHands(){
  if(handCache.promise)return handCache.promise
  if(!window.fetch)return Promise.resolve()
  const connection=navigator.connection
  // 省流量模式 / 2G 网络下不预取，留给用户自己决定
  if(connection&&(connection.saveData||/^(slow-)?2g$/.test(connection.effectiveType||'')))return Promise.resolve()
  const files=assetList()
  handCache.controller=new AbortController()
  const signal=handCache.controller.signal
  handCache.promise=(async()=>{
    for(const file of files){
      try{
        if(handCache.cancelled)break
        const response=await fetch(mediapipeUrl(file),{cache:'default',signal})
        if(!response.ok)continue
        const size=Number(response.headers.get('content-length'))||0
        handCache.total+=size
        if(!response.body){await response.blob();handCache.loaded+=size;continue}
        const reader=response.body.getReader()
        for(;;){
          if(handCache.cancelled){try{reader.cancel()}catch{};break}
          const {done,value}=await reader.read()
          if(done)break
          handCache.loaded+=value.length
        }
      }catch{}
    }
    handCache.done=true
  })()
  return handCache.promise
}
// 每一步都设上限：宁可明确报错并允许重试，也不要永远停在"加载中"。
function withTimeout(promise,ms,label){
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error(label+'超时（网络较慢或摄像头被占用）')),ms)
    promise.then(value=>{clearTimeout(timer);resolve(value)},error=>{clearTimeout(timer);reject(error)})
  })
}
// iOS 上 video.play() 在元素未渲染时可能永不 settle，所以只等首帧、不等 play 的 promise。
function waitForFirstFrame(video,ms){
  const play=()=>{try{const p=video.play();if(p?.catch)p.catch(()=>{})}catch{}}
  if(video.readyState>=2){play();return Promise.resolve()}
  return new Promise(resolve=>{
    let done=false
    const finish=()=>{if(done)return;done=true;video.removeEventListener('loadeddata',finish);video.removeEventListener('playing',finish);play();resolve()}
    video.addEventListener('loadeddata',finish)
    video.addEventListener('playing',finish)
    setTimeout(finish,ms)
  })
}

// 把浏览器的英文异常翻成一句人能看懂的话，卡片上直接显示。
function explain(error) {
  const name=error?.name||''
  if(name==='NotAllowedError'||name==='SecurityError')return '摄像头权限被拒绝，请在浏览器设置里允许后重试'
  if(name==='NotFoundError'||name==='OverconstrainedError')return '没找到可用的摄像头'
  if(name==='NotReadableError'||name==='TrackStartError')return '摄像头被其它应用占用，关掉再试'
  if(name==='AbortError')return '摄像头启动被中断，请重试'
  return error?.message||'手势启动失败'
}

const MESSAGES={
  loading:'手势引擎加载中',
  camera:'等待摄像头授权',
  engine:'下载手部模型',
  starting:'启动手势识别',
  ready:'手势识别中',
  error:'手势启动失败',
  insecure:'需 HTTPS 才能用摄像头',
  local:'需网址访问',
}

export function HandController({ currentHand, onStatus }) {
  const videoRef=useRef(null), canvasRef=useRef(null), ring=useRef(null)
  const [expanded,setExpanded]=useState(true)
  const [status,setStatus]=useState('loading')
  const [detail,setDetail]=useState('')
  const [progress,setProgress]=useState(0)
  useEffect(()=>{
    if(status!=='engine'&&status!=='starting')return
    const timer=setInterval(()=>setProgress(handCache.total?Math.min(1,handCache.loaded/handCache.total):0),250)
    return ()=>clearInterval(timer)
  },[status])
  useEffect(()=>{
    let stream, engine, interval, cancelled=false, sending=false, lastTime=-1, lastPlay=0
    const trackHand=createHandTracker()
    const video=videoRef.current, canvas=canvasRef.current, context=canvas.getContext('2d')
    const coarse=matchMedia('(pointer: coarse)').matches||innerWidth<760
    const updateStatus=value=>{if(!cancelled){setStatus(value);onStatus(value)}}
    function publish(value) {
      currentHand.current=value
      if(ring.current){
        ring.current.style.display=value.present && value.gesture!=='fist'?'block':'none'
        ring.current.style.left=value.x*100+'%'
        ring.current.style.top=value.y*100+'%'
        ring.current.dataset.pinch=value.gesture==='pinch'?'true':'false'
      }
    }
    function stopStream() {
      stream?.getTracks().forEach(track=>track.stop())
      video.srcObject=null
    }
    function closeEngine() {
      if(engine && !sending) {
        const active=engine
        engine=null
        Promise.resolve(active.close()).catch(()=>{})
      }
    }
    function handleError(reason) {
      if(cancelled)return
      clearInterval(interval)
      stopStream()
      publish(idleHand)
      if(reason)console.error('[hand]',reason)
      setDetail(explain(reason))
      updateStatus('error')
      closeEngine()
    }
    function onResults(results) {
      if(cancelled)return
      const marks=results.multiHandLandmarks?.[0]
      const w=video.videoWidth,h=video.videoHeight
      if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h}
      const worldMarks=results.multiHandWorldLandmarks?.[0]
      publish(trackHand(marks,w/Math.max(1,h),performance.now(),worldMarks))
      if(!context)return
      context.clearRect(0,0,w,h)
      if(!marks)return
      context.strokeStyle='#71f0ba'
      context.lineWidth=2
      context.beginPath()
      for(const [a,b] of handLinks){
        context.moveTo(marks[a].x*w,marks[a].y*h)
        context.lineTo(marks[b].x*w,marks[b].y*h)
      }
      context.stroke()
      context.fillStyle='#ffe3a8'
      for(const p of marks){
        context.beginPath()
        context.arc(p.x*w,p.y*h,2.7,0,Math.PI*2)
        context.fill()
      }
    }
    async function start() {
      if(location.protocol==='file:'&&!embeddedAssets()){
        updateStatus('local')
        return
      }
      // http://192.168.x.x 这类非安全上下文里，浏览器不给摄像头，且部分系统会让 getuserMedia 一直悬着。
      if(!window.isSecureContext&&!/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)){
        handleError(new Error('当前是 HTTP 访问，浏览器禁用了摄像头；请用 HTTPS 网址打开'))
        return
      }
      updateStatus('camera')
      try {
        if(!navigator.mediaDevices?.getUserMedia)throw new Error('当前浏览器没有提供摄像头接口')
        stream=await withTimeout(navigator.mediaDevices.getUserMedia({video:{facingMode:'user',width:{ideal:640},height:{ideal:480}},audio:false}),20000,'摄像头授权')
        if(cancelled){stopStream();return}
        updateStatus('engine')
        await withTimeout(loadHands(),25000,'手势引擎脚本')
        if(cancelled)return
        video.srcObject=stream
        await waitForFirstFrame(video,6000)
        if(cancelled)return
        updateStatus('starting')
        if(typeof window.Hands!=='function')throw new Error('手势引擎脚本没加载完整（可能被拦截或缓存损坏），请刷新重试')
        engine=new window.Hands({locateFile:file=>mediapipeUrl(file)})
        // 默认 lite 模型：比完整模型少下 3.4MB，初始化也快一截；加 ?full 才用完整模型。
        engine.setOptions({maxNumHands:1,modelComplexity:wantsFullModel()?1:0,minDetectionConfidence:.54,minTrackingConfidence:.5})
        engine.onResults(onResults)
        sending=true
        try{await withTimeout(engine.initialize(),60000,'手部模型')}finally{sending=false;if(cancelled)closeEngine()}
        if(cancelled)return
        updateStatus('ready')
        lastPlay=performance.now()
        interval=setInterval(async()=>{
          if(cancelled||sending||video.readyState<2||lastTime===video.currentTime)return
          if(video.paused&&performance.now()-lastPlay>2500){
            lastPlay=performance.now()
            try{const p=video.play();if(p?.catch)p.catch(()=>{})}catch{}
            return
          }
          lastTime=video.currentTime
          sending=true
          try{await engine.send({image:video})}
          catch(error){handleError(error)}
          finally{sending=false;if(cancelled||!video.srcObject)closeEngine()}
        },75)
      } catch (error) { handleError(error) }
    }
    start()
    return ()=>{
      cancelled=true
      clearInterval(interval)
      stopStream()
      closeEngine()
      currentHand.current=idleHand
    }
  },[currentHand,onStatus])
  const percent=Math.round(progress*100)
  const message=status==='error'&&detail
    ?detail
    :status==='engine'&&progress>0&&progress<1
      ?`下载手部模型 ${percent}%`
      :MESSAGES[status]
  return <>
    <span className="hand-cursor" ref={ring} aria-hidden="true" />
    <aside className="hand-preview" aria-label="手势摄像头">
      <div className="camera-feed" hidden={!expanded}>
        <video ref={videoRef} muted autoPlay playsInline />
        <canvas ref={canvasRef} />
        <span className={'camera-message '+status}>{message}</span>
      </div>
      <button type="button" className="camera-toggle" onClick={()=>setExpanded(v=>!v)} aria-expanded={expanded} title={detail||message}>
        <Camera size={14}/>{expanded?'收起画面':message}{expanded?<ChevronDown size={13}/>:<ChevronUp size={13}/>}
      </button>
    </aside>
  </>
}
