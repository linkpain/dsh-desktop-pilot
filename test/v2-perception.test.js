import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PerceptionHub } from '../lib/v2/perception.js'

function createFrameHelper(directory) {
  const calls = []
  const state = { generation: 0, first: true, pendingChange: false, bytes: Uint8Array.from([1, 2, 3, 4]) }
  return {
    calls,
    state,
    async request(cmd, args = {}) {
      calls.push({ cmd, args })
      if (cmd === 'watch.start') return { ok: true, running: true, generation: state.generation, width: 800, height: 600 }
      if (cmd === 'watch.stop') return { ok: true, running: false }
      if (cmd === 'frame') {
        if (state.first || args.force || state.pendingChange) {
          if (state.first || state.pendingChange) {
            state.generation += 1
            state.first = false
            state.pendingChange = false
          }
          const path = join(directory, `frame-${state.generation}-${Math.random().toString(16).slice(2)}.jpg`)
          writeFileSync(path, Buffer.from(state.bytes))
          return {
            ok: true, changed: true, generation: state.generation, path,
            width: 800, height: 600, cursor: { x: 1, y: 2 }, mime: 'image/jpeg',
          }
        }
        return { ok: true, changed: false, generation: state.generation, width: 800, height: 600, cursor: { x: 1, y: 2 } }
      }
      return { ok: true }
    },
    async dispose() {},
  }
}

test('PerceptionHub starts the watcher, keeps the newest frame and deletes temp files', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'desktop-pilot-perception-'))
  const helper = createFrameHelper(directory)
  const hub = new PerceptionHub({ helper, fps: 4, pollIntervalMs: 15 })
  try {
    await hub.start()
    assert.equal(helper.calls[0].cmd, 'watch.start')
    assert.equal(helper.calls[0].args.fps, 4)
    assert.equal(hub.latestFrame.generation, 1)
    assert.deepEqual([...hub.latestFrame.bytes], [1, 2, 3, 4])
    assert.equal(readdirSync(directory).length, 0, 'the helper temp JPEG is consumed then deleted')
    const forced = await hub.latest({ force: true })
    assert.equal(forced.generation, 1)
    assert.equal(readdirSync(directory).length, 0)
  } finally {
    await hub.dispose()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('post-action observation never falls back to a cached image or restarts a stopped watcher', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'desktop-pilot-perception-'))
  const helper = createFrameHelper(directory)
  const hub = new PerceptionHub({ helper, pollIntervalMs: 60_000 })
  try {
    await hub.start()
    const request = helper.request
    helper.request = async (cmd, args) => {
      if (cmd !== 'frame') return request(cmd, args)
      assert.equal(args.afterAction, true)
      assert.equal(args.force, true)
      return { ok: true, generation: 1, width: 800, height: 600, changed: false }
    }
    assert.ok(hub.latestFrame)
    assert.equal(await hub.latest({ afterAction: true }), null)
    await hub.stop()
    helper.request = () => assert.fail('stopped watcher must not be queried')
    assert.equal(await hub.latest({ afterAction: true }), null)
    assert.equal(await hub.latest({ force: true }), null)
  } finally {
    await hub.dispose()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('a late frame after stop is deleted and cannot refill the capture buffer', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'desktop-pilot-perception-'))
  const helper = createFrameHelper(directory)
  const hub = new PerceptionHub({ helper, pollIntervalMs: 60_000 })
  try {
    await hub.start()
    let release
    const request = helper.request
    helper.request = (cmd, args) => cmd === 'frame'
      ? new Promise(resolve => { release = () => resolve(request(cmd, args)) })
      : request(cmd, args)
    const pending = hub.latest({ force: true })
    await new Promise(resolve => setImmediate(resolve))
    await hub.stop()
    release()
    assert.equal(await pending, null)
    assert.equal(hub.latestFrame, null)
    assert.deepEqual(readdirSync(directory), [])
  } finally {
    await hub.dispose()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('PerceptionHub waitForChange resolves when the helper generation advances', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'desktop-pilot-perception-'))
  const helper = createFrameHelper(directory)
  const hub = new PerceptionHub({ helper, fps: 4, pollIntervalMs: 10 })
  try {
    await hub.start()
    helper.state.pendingChange = true
    helper.state.bytes = Uint8Array.from([9, 9, 9, 9])
    const frame = await hub.waitForChange(1, 1500)
    assert.ok(frame.generation > 1)
    assert.deepEqual([...frame.bytes], [9, 9, 9, 9])
  } finally {
    await hub.dispose()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('PerceptionHub stop is idempotent and only sends watch.stop once', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'desktop-pilot-perception-'))
  const helper = createFrameHelper(directory)
  const hub = new PerceptionHub({ helper, fps: 4, pollIntervalMs: 10 })
  try {
    await hub.start()
    await hub.stop()
    await hub.stop()
    assert.equal(helper.calls.filter(call => call.cmd === 'watch.stop').length, 1)
    assert.equal(hub.latestFrame, null)
  } finally {
    await hub.dispose()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('PerceptionHub keeps capture alive while another consumer still holds it', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'desktop-pilot-perception-'))
  const helper = createFrameHelper(directory)
  const hub = new PerceptionHub({ helper, fps: 4, pollIntervalMs: 10 })
  try {
    await hub.start()
    await hub.start()
    assert.equal(hub.latestFrame.generation, 1)
    await hub.stop()
    assert.equal(helper.calls.filter(call => call.cmd === 'watch.stop').length, 0)
    assert.equal(hub.latestFrame.generation, 1)
    await hub.stop()
    assert.equal(helper.calls.filter(call => call.cmd === 'watch.stop').length, 1)
    assert.equal(hub.latestFrame, null)
  } finally {
    await hub.dispose()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('a paused task cannot reopen a replaced monitor or silently fall back to primary', async () => {
  for (const reply of [{ monitor: 2, displayKey: 'different' }, { monitor: 0, displayKey: 'expected' }]) {
    const calls = []
    const hub = new PerceptionHub({ monitor: 2, helper: { async request(cmd, args) {
      calls.push(cmd)
      if (cmd === 'watch.start') {
        assert.equal(args.displayKey, 'expected')
        return { ok: true, ...reply }
      }
    } } })
    await assert.rejects(hub.start({ displayKey: 'expected' }), /屏幕|显示器/)
    assert.deepEqual(calls, ['watch.start', 'watch.stop'])
    assert.equal(hub.holds, 0)
    assert.equal(hub.running, false)
  }
})

test('DPI and monitor changes discard old frames and remove rejected JPEGs', async () => {
  for (const mismatch of [{ displayKey: 'screen-144dpi' }, { monitor: 0 }, { width: 1000 }, { height: 900 }]) {
    const directory = mkdtempSync(join(tmpdir(), 'desktop-pilot-monitor-'))
    const helper = createFrameHelper(directory)
    const request = helper.request.bind(helper)
    helper.request = async (cmd, args) => ({
      ...await request(cmd, args), monitor: 1, displayKey: 'screen-96dpi', ...(args?.force ? mismatch : {}),
    })
    const hub = new PerceptionHub({ helper, monitor: 1, pollIntervalMs: 10000 })
    try {
      await hub.start()
      assert.ok(hub.latestFrame)
      assert.throws(() => hub.setMonitor(0), /先停止/)
      assert.equal(hub.monitor, 1)
      await assert.rejects(hub.latest({ force: true }), /显示器布局/)
      assert.equal(hub.latestFrame, null)
      assert.deepEqual(readdirSync(directory), [])
    } finally {
      await hub.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  }
})

test('adaptive capture survives a fixed-rate override and drops late frame bytes on stop', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pilot-adaptive-'))
  const helper = createFrameHelper(dir)
  const hub = new PerceptionHub({ helper, fps: 0, pollIntervalMs: 5000 })
  try {
    await hub.start()
    await hub.setFps(5)
    await hub.setFps(0)
    assert.deepEqual(helper.calls.filter(x => x.cmd === 'watch.start').map(x => x.args.fps), [0, 5, 0])
    const request = helper.request
    helper.request = async (cmd, args) => {
      const reply = await request(cmd, args)
      if (cmd === 'frame') await hub.stop()
      return reply
    }
    assert.equal(await hub.refresh(true), null)
    assert.equal(hub.latestFrame, null)
    assert.deepEqual(readdirSync(dir), [])
  } finally { await hub.dispose(); rmSync(dir, { recursive: true, force: true }) }
})

test('a competing desktop owner does not get stopped or consume a watch hold', async () => {
  const calls = []
  const hub = new PerceptionHub({ helper: { async request(cmd) {
    calls.push(cmd)
    return { ok: false, error: 'Start(): PILOT_DESKTOP_BUSY' }
  } } })
  await assert.rejects(hub.start(), /另一端正在使用桌面/)
  assert.equal(hub.holds, 0)
  assert.equal(hub.running, false)
  await hub.dispose()
  assert.deepEqual(calls, ['watch.start'])
})

test('display faults latch across idle frames and FPS restarts until a new capture session', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pilot-layout-'))
  try {
    for (const monitor of [0, 1, 3]) for (const dpi of [96, 120, 144, 192]) for (const restart of [false, true]) {
      const helper = createFrameHelper(dir)
      const base = helper.request
      const displayKey = monitor + '-' + dpi
      let changed = false
      helper.request = async (cmd, args) => ({
        ...await base(cmd, args), monitor, displayKey: changed ? 'swapped' : displayKey,
      })
      const hub = new PerceptionHub({ helper, monitor, pollIntervalMs: 30000 })
      try {
        await hub.start({ displayKey })
        assert.ok(hub.latestFrame)
        changed = true
        if (restart) await hub.setFps(4)
        else await assert.rejects(hub.refresh(), /布局/)
        assert.equal(hub.latestFrame, null)
        changed = false
        const count = helper.calls.length
        await assert.rejects(hub.latest({ force: true }), /布局/)
        await assert.rejects(hub.start({ displayKey }), /布局/)
        await assert.rejects(hub.waitForChange(0), /布局/)
        assert.equal(helper.calls.length, count)
        await hub.stop()
        helper.state.first = true
        await hub.start({ displayKey })
        assert.ok(hub.latestFrame)
      } finally { await hub.dispose() }
    }
    assert.deepEqual(readdirSync(dir), [])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('planner can defer the startup JPEG until its first forced observation', async () => {
  const dir=mkdtempSync(join(tmpdir(),'pilot-first-'))
  const helper=createFrameHelper(dir)
  const hub=new PerceptionHub({helper,pollIntervalMs:5000})
  try {
    await hub.start({deferFrame:true})
    assert.equal(helper.calls.length,1)
    assert.ok((await hub.latest({force:true})).bytes.length)
    assert.equal(helper.calls.filter(c=>c.cmd==='frame').length,1)
  } finally { await hub.dispose();rmSync(dir,{recursive:true,force:true}) }
})

test('slow planner reads no idle JPEG, still observes feedback and can share a live stream',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'pilot-demand-'))
  const helper=createFrameHelper(dir)
  const hub=new PerceptionHub({helper,pollIntervalMs:12})
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
  try{
    await hub.start({deferFrame:true})
    const first=await hub.latest({force:true})
    helper.state.pendingChange=true
    await wait(60)
    assert.equal(helper.calls.filter(c=>c.cmd==='frame').length,1)
    assert.equal((await hub.waitForChange(first.generation,400)).generation,2)
    await hub.start()
    helper.state.pendingChange=true
    assert.equal((await hub.waitForChange(2,800)).generation,3)
    await hub.stop()
    assert.ok(hub.running)
    const waiting=hub.waitForChange(3,5000)
    await hub.stop()
    assert.equal(await waiting,null)
  }finally{await hub.dispose();rmSync(dir,{recursive:true,force:true})}
})

test('corner reads validate offsets, reject old helpers and never replace the full-frame cache',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'pilot-corner-'))
  const helper=createFrameHelper(directory), request=helper.request
  let offset=400
  helper.request=async(cmd,args)=>{
    const r=await request(cmd,args)
    if(args?.readCorner && offset!==null)r.region={corner:'br',x:offset,y:300,width:400,height:300}
    return r
  }
  const hub=new PerceptionHub({helper})
  try{
    await hub.start()
    const initial=hub.latestFrame
    const part=await hub.latest({readCorner:'br'})
    assert.equal(part.width,400)
    assert.equal(hub.latestFrame,initial)
    for(offset of [null,401])await assert.rejects(hub.latest({readCorner:'br'}),/局部截图/)
  }finally{await hub.dispose();rmSync(directory,{recursive:true,force:true})}
})

test('half and center regions use checked monitor offsets and never contaminate full frames',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'pilot-half-'))
  const helper=createFrameHelper(dir), source=helper.request
  const hub=new PerceptionHub({helper})
  try{
    await hub.start()
    const initial=hub.latestFrame
    for(const [corner,x,y,width,height] of [['cc',200,150,400,300],['mr',400,0,400,600],['ml',0,0,400,600],['bc',0,300,800,300],['tc',0,0,800,300],['tq',0,0,800,150],['bq',0,450,800,150]]){
      helper.request=async(cmd,args)=>({...await source(cmd,args),region:{corner,x,y,width,height}})
      const part=await hub.latest({readCorner:corner})
      assert.deepEqual(part.regionOrigin,{x,y})
      assert.equal(part.width*part.height,width*height)
      assert.equal(hub.latestFrame,initial)
    }
  }finally{await hub.dispose();rmSync(dir,{recursive:true,force:true})}
})
