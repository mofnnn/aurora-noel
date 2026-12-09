import { useEffect, useRef, useState } from 'react'

// 默认曲放在自己的服务器上：之前指向 GitHub Pages，国内首次要下 1.7MB、实测几十秒
// （本机实测：GitHub 版 6713KB 用了 581s，本地版 398KB 只用 1.0s）。
export const defaultTrack=import.meta.env.BASE_URL+'audio/silent-night-music-box.mp3'

export function useSound(level, options = {}) {
  const deferDefault = Boolean(options.deferDefault)
  const element=useRef(null), graph=useRef(null), requested=useRef(true), revision=useRef(0), localUrl=useRef(null)
  // 打开别人的分享时，先别放默认曲：等好友的音乐下载完（或确认没有音乐）再开始
  const ready=useRef(!deferDefault)
  const pendingUnlock=useRef(false)
  const [playing,setPlaying]=useState(false)
  const [blocked,setBlocked]=useState(false)
  const [title,setTitle]=useState('Silent Night · Music Box')
  const [failed,setFailed]=useState(false)
  const [file,setFile]=useState(null)

  function connect() {
    const AudioContext=window.AudioContext||window.webkitAudioContext
    if(!AudioContext)return
    if(!graph.current) {
      const context=new AudioContext()
      const source=context.createMediaElementSource(element.current)
      const analyser=context.createAnalyser()
      analyser.fftSize=256
      analyser.smoothingTimeConstant=.79
      source.connect(analyser)
      analyser.connect(context.destination)
      graph.current={context,analyser,values:new Uint8Array(analyser.frequencyBinCount)}
    }
    const context=graph.current.context
    if(context.state==='suspended')context.resume().catch(()=>{})
  }
  async function play(interaction=false) {
    const audio=element.current
    if(!audio)return
    if(!ready.current){ if(interaction)pendingUnlock.current=true; return }
    const id=++revision.current
    requested.current=true
    if(interaction){try{connect()}catch{}}
    try {
      await audio.play()
      if(id!==revision.current)return
      setBlocked(false)
      setFailed(false)
    } catch(error) {
      if(id!==revision.current)return
      setBlocked(error.name==='NotAllowedError')
      setFailed(error.name==='NotSupportedError')
    }
  }
  function pause() {
    revision.current++
    requested.current=false
    element.current?.pause()
    setBlocked(false)
  }
  function unlock() {
    if(!ready.current){ pendingUnlock.current=true; return }
    if(!requested.current || !element.current)return
    if(element.current.paused)play(true)
    else {try{connect()}catch{}}
  }
  function upload(file) {
    if(!file)return
    ready.current=true
    if(localUrl.current)URL.revokeObjectURL(localUrl.current)
    localUrl.current=URL.createObjectURL(file)
    element.current.src=localUrl.current
    setTitle(file.name)
    setFile(file)
    setFailed(false)
    play(true)
  }
  function setSource(url,name='好友分享的音乐') {
    ready.current=true
    requested.current=true
    if(localUrl.current)URL.revokeObjectURL(localUrl.current)
    localUrl.current=url
    if(element.current)element.current.src=url
    setTitle(name)
    setFailed(false)
    play(true)
  }

  useEffect(()=>{
    const audio=element.current
    const start=()=>setPlaying(true)
    const stop=()=>setPlaying(false)
    const error=()=>{
      setPlaying(false)
      setFailed(true)
    }
    audio.addEventListener('playing',start)
    audio.addEventListener('pause',stop)
    audio.addEventListener('error',error)
    audio.volume=.58
    if(ready.current)play()
    else requested.current=false
    let frame
    function analyse(){
      const chain=graph.current
      if(chain && !audio.paused){
        chain.analyser.getByteFrequencyData(chain.values)
        let sum=0
        for(let i=1;i<chain.values.length;i++)sum+=chain.values[i]
        level.current=Math.min(1,sum/((chain.values.length-1)*72))
      }else level.current=0
      frame=requestAnimationFrame(analyse)
    }
    frame=requestAnimationFrame(analyse)
    return ()=>{
      revision.current++
      audio.pause()
      audio.removeEventListener('playing',start)
      audio.removeEventListener('pause',stop)
      audio.removeEventListener('error',error)
      cancelAnimationFrame(frame)
      graph.current?.context.close().catch(()=>{})
      if(localUrl.current)URL.revokeObjectURL(localUrl.current)
    }
  },[level])

  // 好友的分享确认没有音乐（或加载失败）时叫一声：这时才允许放默认曲目
  function release() {
    if(ready.current)return
    ready.current=true
    requested.current=true
    play(pendingUnlock.current)
  }

  return {element,playing,blocked,title,failed,file,upload,unlock,setSource,release,toggle:()=>playing?pause():play(true)}
}
