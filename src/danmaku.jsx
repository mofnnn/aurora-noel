import { useEffect, useRef } from 'react'

// 祝福墙弹幕：从 /api/wall 取公开的名字与祝福语，在页面顶部的一条带子里从右向左飘过。
// 纯 DOM + CSS transform，不进 three.js 的渲染循环；墙为空、开了减少动态、或带宽紧张时不渲染。

const CACHE_KEY='aurora:wall:v1'
const CACHE_TTL=10*60*1000
const SPEED=68          // px/s，恒定速度，长句只是走得久一点
const GAP=72            // 同一条轨道上，前一条尾巴留出的最小间距（px）
const LANE=34           // 每条轨道高度（px）
const MIN_GAP=1500      // 两条弹幕之间的最小间隔（ms）
const MAX_GAP=3800

function readCache(){
  try{
    const raw=sessionStorage.getItem(CACHE_KEY)
    if(!raw)return null
    const data=JSON.parse(raw)
    if(!Array.isArray(data?.items)||Date.now()-data.at>CACHE_TTL)return null
    return data.items
  }catch{return null}
}
function writeCache(items){
  try{sessionStorage.setItem(CACHE_KEY,JSON.stringify({at:Date.now(),items}))}catch{}
}

async function loadWall(){
  const cached=readCache()
  if(cached&&cached.length)return cached
  const response=await fetch('./api/wall',{headers:{accept:'application/json'},credentials:'same-origin'})
  if(!response.ok)throw new Error('wall '+response.status)
  const data=await response.json()
  const items=(Array.isArray(data?.items)?data.items:[])
    .filter(item=>item&&typeof item.message==='string'&&item.message.trim())
    .map(item=>({name:(item.name||'').trim().slice(0,24),message:item.message.trim().slice(0,80)}))
  writeCache(items)
  return items
}

function shuffle(list){
  const next=list.slice()
  for(let i=next.length-1;i>0;i-=1){
    const j=Math.floor(Math.random()*(i+1))
    ;[next[i],next[j]]=[next[j],next[i]]
  }
  return next
}

export function Danmaku({enabled=true,paused=false,density='mid',alpha=50,speed=100,size=100}){
  const host=useRef(null)
  const pausedRef=useRef(paused)
  pausedRef.current=paused
  // 透明度/速度/字号可以在飘的过程中实时改，不需要重建节点
  const tune=useRef({alpha,speed,size})
  tune.current={alpha,speed,size}

  useEffect(()=>{
    const el=host.current
    if(!el)return
    const a=Math.max(20,Math.min(100,alpha))/100
    const s=Math.max(70,Math.min(160,size))/100
    el.style.setProperty('--dm-alpha',a.toFixed(2))
    el.style.setProperty('--dm-scale',s.toFixed(2))
  },[alpha,size,enabled])

  useEffect(()=>{
    const el=host.current
    if(!el)return
    const k=Math.max(.4,Math.min(2,speed/100))
    el.querySelectorAll('.dm').forEach(node=>{
      const anim=typeof node.getAnimations==='function'?node.getAnimations()[0]:null
      if(anim&&node.dataset.k)anim.playbackRate=k
      node.dataset.k=String(k)
    })
  },[speed,enabled])

  useEffect(()=>{
    if(!enabled)return
    const el=host.current
    if(!el)return
    if(typeof matchMedia==='function'&&matchMedia('(prefers-reduced-motion: reduce)').matches)return
    const coarse=typeof matchMedia==='function'&&matchMedia('(pointer: coarse)').matches
    const wanted={off:0,low:2,mid:coarse?3:4,high:5}[density]??3
    if(!wanted)return

    let disposed=false
    let timer=0
    let lanes=wanted
    let laneFree=new Array(lanes).fill(0)
    let queue=[]
    let last=null
    let itemsCache=[]
    let geometry=''

    // 弹幕带贴页面顶部（顶栏下方），允许直接压过标题；最多占到屏高 42%；只有几何真的变了才重置轨道占用
    const BAND_GAP=8
    function place(){
      const bar=document.querySelector('.topbar')
      const top=Math.round((bar?bar.getBoundingClientRect().bottom:46)+BAND_GAP)
      const limit=Math.round(window.innerHeight*0.42)
      const room=Math.max(0,Math.floor((limit-top)/LANE))
      const next=Math.max(0,Math.min(wanted,room))
      const key=`${top}:${next}:${window.innerWidth}`
      el.style.top=top+'px'
      el.style.setProperty('--lane',LANE+'px')
      if(key===geometry)return next>0
      geometry=key
      lanes=next
      el.style.height=(lanes*LANE)+'px'
      laneFree=new Array(lanes).fill(0)
      if(lanes<1)el.replaceChildren()
      return lanes>0
    }

    function next(){
      if(!queue.length){
        const fresh=shuffle(itemsCache)
        if(!fresh.length)return null
        // 避免两轮之间紧接着重复同一条
        if(last&&fresh.length>1&&fresh[0].message===last.message)[fresh[0],fresh[1]]=[fresh[1],fresh[0]]
        queue=fresh
      }
      const item=queue.shift()
      if(!item)return null
      last=item
      return item
    }

    function spawn(){
      if(disposed||pausedRef.current)return
      if(!place())return
      const now=performance.now()
      let lane=-1
      for(let i=0;i<lanes;i+=1){
        if(laneFree[i]<=now&&(lane<0||laneFree[i]<laneFree[lane]))lane=i
      }
      if(lane<0||el.childElementCount>=lanes*2)return
      const item=next()
      if(!item)return

      const node=document.createElement('div')
      node.className='dm'
      if(item.name){
        const who=document.createElement('span')
        who.className='who'
        who.textContent=item.name
        const sep=document.createElement('span')
        sep.className='sep'
        sep.textContent='·'
        node.append(who,sep)
      }
      const text=document.createElement('span')
      text.className='what'
      text.textContent=item.message
      node.append(text)

      node.style.top=(lane*LANE)+'px'
      node.style.left=el.clientWidth+'px'
      // 先关掉动画再量宽度：否则节点一进 DOM 就以默认 0s 时长“跑完”一次，
      // animationend 立刻触发、节点被删掉（这正是之前一条都看不见的原因）。
      node.style.animationName='none'
      el.appendChild(node)

      const width=node.getBoundingClientRect().width||160
      const distance=el.clientWidth+width+8
      const k=Math.max(.4,Math.min(2,tune.current.speed/100))
      const pace=SPEED*k
      node.style.setProperty('--shift',(-distance)+'px')
      node.style.animationDuration=(distance/SPEED).toFixed(2)+'s'
      node.style.animationName=''
      node.dataset.k=String(k)
      // 速度用 playbackRate 表达：拖动"飘过速度"时正在飞的这几条也能立刻变速
      const anim=typeof node.getAnimations==='function'?node.getAnimations()[0]:null
      if(anim)anim.playbackRate=k
      else node.style.animationDuration=(distance/pace).toFixed(2)+'s'
      laneFree[lane]=now+((width+GAP)/pace)*1000
      node.addEventListener('animationend',()=>node.remove(),{once:true})
      el.classList.add('is-ready')
    }

    function loop(){
      if(disposed)return
      spawn()
      timer=setTimeout(loop,MIN_GAP+Math.random()*(MAX_GAP-MIN_GAP))
    }

    function onVisibility(){
      el.classList.toggle('is-paused',pausedRef.current||document.hidden)
    }
    // 只在视口宽度真的变了才重来；否则（比如我们改了自己的 top/height）不要清掉正在跑的弹幕
    let lastWidth=window.innerWidth
    function onResize(){
      if(disposed||window.innerWidth===lastWidth)return
      lastWidth=window.innerWidth
      el.replaceChildren()
      laneFree.fill(0)
      geometry=''
      place()
    }

    let resizeTimer=0
    const observer=new ResizeObserver(()=>{
      clearTimeout(resizeTimer)
      resizeTimer=setTimeout(onResize,220)
    })
    observer.observe(el)
    document.addEventListener('visibilitychange',onVisibility)

    loadWall().then(items=>{
      if(disposed)return
      itemsCache=items
      if(!items.length)return
      place()
      timer=setTimeout(loop,900)
    }).catch(()=>{})

    return ()=>{
      disposed=true
      clearTimeout(timer)
      clearTimeout(resizeTimer)
      observer.disconnect()
      document.removeEventListener('visibilitychange',onVisibility)
      el.replaceChildren()
      el.classList.remove('is-ready')
    }
  },[enabled,density])

  useEffect(()=>{
    const el=host.current
    if(!el)return
    el.classList.toggle('is-paused',paused||document.hidden)
  },[paused])

  if(!enabled)return null
  return <div className={'danmaku'} data-density={density} ref={host} aria-hidden="true"/>
}
