import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { SeaAudio } from './audio/sounds'
import { initialCopy, islands, readHour, storeHour, useLocale, type Hour, type Locale } from './data/content'
import { Input } from './experience/Input'
import { FOG, readQuality } from './experience/settings'
import { Hud, type HudHandle, type Stage } from './ui/Hud'
import { SeaWorld, type SeaHandle } from './world/SeaWorld'

/** Where both sound sliders start, in percent. */
const DEFAULT_VOLUME = 50

/** The start button unlocks after this long even if one model never answers. */
const LOAD_TIMEOUT = 12000

/**
 * The page. React owns the HUD and the locale, hour, and sound switches.
 * The 3D world reports focus, radar, and nearby islands through refs so sailing does not rerender the overlay.
 */
export function App() {
  const quality = useMemo(readQuality, [])
  const input = useMemo(() => new Input(), [])
  const audio = useMemo(() => {
    const sea = new SeaAudio()
    sea.setMusicVolume(DEFAULT_VOLUME / 100)
    sea.setSfxVolume(DEFAULT_VOLUME / 100)
    return sea
  }, [])
  const hud = useRef<HudHandle>(null)
  const sea = useRef<SeaHandle>(null)
  const [copy, setCopy] = useState(initialCopy)
  const [hour, setHour] = useState<Hour>(readHour)
  const [musicOn, setMusicOn] = useState(true)
  const [sfxOn, setSfxOn] = useState(true)
  const [musicVolume, setMusicVolume] = useState(DEFAULT_VOLUME)
  const [sfxVolume, setSfxVolume] = useState(DEFAULT_VOLUME)
  const [focusedId, setFocusedId] = useState<string | null>(null)
  const [stage, setStage] = useState<Stage>('loading')
  const [progress, setProgress] = useState(0)
  const focused = islands.find((island) => island.id === focusedId) ?? null

  useEffect(() => {
    const manager = THREE.DefaultLoadingManager
    let done = false
    const finish = () => {
      if (done) return
      done = true
      setProgress(1)
      setStage((current) => (current === 'loading' ? 'intro' : current))
    }
    manager.onProgress = (_url, loaded, total) => {
      const next = total > 0 ? loaded / total : 0
      setProgress((previous) => (Math.abs(next - previous) > 0.02 || next === 1 ? next : previous))
    }
    manager.onLoad = finish
    const timer = window.setTimeout(finish, LOAD_TIMEOUT)
    return () => {
      window.clearTimeout(timer)
      manager.onProgress = () => {}
      manager.onLoad = () => {}
    }
  }, [])

  useEffect(() => {
    const arm = (event: Event) => {
      const target = event.target
      if (target instanceof Element && target.closest('.volume')) return
      audio.start()
    }
    window.addEventListener('pointerdown', arm)
    window.addEventListener('keydown', arm)
    return () => {
      window.removeEventListener('pointerdown', arm)
      window.removeEventListener('keydown', arm)
    }
  }, [audio])

  /**
   * Switches the site between English and German and repaints the signs.
   * @param locale - 'en' or 'de'.
   */
  const chooseLocale = (locale: Locale) => {
    const next = useLocale(locale)
    document.documentElement.lang = locale
    document.title = next.documentTitle
    setCopy(next)
  }

  /** Runs the sky on to the next part of the day and remembers it for the next visit. */
  const toggleHour = () => {
    const next = sea.current?.advanceHour()
    if (!next) return
    storeHour(next)
    setHour(next)
  }

  const toggleMusic = () => {
    const next = !musicOn
    audio.setMusicOn(next)
    setMusicOn(next)
  }

  const toggleSfx = () => {
    const next = !sfxOn
    audio.setSfxMuted(!next)
    setSfxOn(next)
  }

  const start = () => {
    audio.start()
    setStage('playing')
  }

  return (
    <>
      <Canvas
        className="sea-view"
        shadows
        dpr={quality.dpr}
        camera={{ fov: 50, near: 0.1, far: 900, position: [0, 8, 18] }}
        gl={{
          antialias: quality.antialias,
          powerPreference: 'high-performance',
          toneMapping: THREE.ACESFilmicToneMapping,
          toneMappingExposure: 1.08,
        }}
        onCreated={({ gl }) => {
          gl.shadowMap.type = THREE.PCFShadowMap
          gl.setClearColor(FOG.color)
        }}
      >
        <AdaptiveResolution range={quality.dpr} />
        <SeaWorld
          ref={sea}
          copy={copy}
          hour={hour}
          focusedId={focusedId}
          playing={stage === 'playing'}
          audio={audio}
          input={input}
          onFocused={setFocusedId}
          onFlash={(text) => hud.current?.flash(text)}
          onNear={(island) => hud.current?.setNear(island)}
          onRadar={(shipX, shipZ, yaw, marks, activeId) => hud.current?.updateRadar(shipX, shipZ, yaw, marks, activeId)}
          onAim={(x, y, state) => hud.current?.setAim(x, y, state)}
          onReload={(port, starboard) => hud.current?.setReload(port, starboard)}
          onHour={setHour}
          onCallout={(text, x, y) => hud.current?.callout(text, x, y)}
        />
      </Canvas>
      <Hud
        ref={hud}
        copy={copy}
        focused={focused}
        hour={hour}
        musicOn={musicOn}
        sfxOn={sfxOn}
        musicVolume={musicVolume}
        sfxVolume={sfxVolume}
        input={input}
        touch={quality.touch}
        stage={stage}
        progress={progress}
        onStart={start}
        onTravel={(id) => {
          if (stage !== 'playing') start()
          sea.current?.travel(id)
        }}
        onLocale={chooseLocale}
        onHour={toggleHour}
        onToggleMusic={toggleMusic}
        onToggleSfx={toggleSfx}
        onMusicVolume={(value) => {
          setMusicVolume(value)
          audio.setMusicVolume(value / 100)
        }}
        onSfxVolume={(value) => {
          setSfxVolume(value)
          audio.setSfxVolume(value / 100)
        }}
        onEnter={() => sea.current?.enter()}
        onExit={() => sea.current?.leave()}
        onQuickFire={() => sea.current?.quickFire()}
        onStickFire={(x, y) => sea.current?.stickFire(x, y)}
      />
    </>
  )
}

/**
 * Lowers the pixel ratio when frames run long and raises it again when there is headroom.
 * A level that once dropped frames becomes the ceiling, so the canvas does not keep bouncing between two sizes.
 * @param range - Lowest and highest pixel ratio this device may use.
 */
function AdaptiveResolution({ range }: { range: [number, number] }) {
  const setDpr = useThree((state) => state.setDpr)
  const initial = Math.min(Math.max(range[0], window.devicePixelRatio || 1), range[1])
  const meter = useRef({ time: 0, frames: 0, dpr: initial, ceiling: initial, good: 0 })

  useFrame((_, dt) => {
    const m = meter.current
    if (dt > 0.25 || document.hidden) {
      m.time = 0
      m.frames = 0
      return
    }
    m.time += dt
    m.frames += 1
    if (m.time < 1.25) return
    const fps = m.frames / m.time
    m.time = 0
    m.frames = 0
    let next = m.dpr
    if (fps < 45) {
      m.ceiling = Math.max(range[0], m.dpr - 0.05)
      next = Math.max(range[0], m.dpr - 0.2)
      m.good = 0
    } else if (fps > 57 && m.dpr < m.ceiling) {
      m.good += 1
      if (m.good >= 3) {
        next = Math.min(m.ceiling, m.dpr + 0.1)
        m.good = 0
      }
    }
    if (Math.abs(next - m.dpr) > 0.01) {
      m.dpr = next
      setDpr(next)
    }
  })
  return null
}
