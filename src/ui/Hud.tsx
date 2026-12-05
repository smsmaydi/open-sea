import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { SHOW_DRAFT_NOTE, logbookIslands, type Hour, type IslandContent, type Locale, type UiCopy } from '../data/content'
import type { Input } from '../experience/Input'

/** One island dot on the minimap. */
export type RadarMark = {
  id: string
  x: number
  z: number
  accent: string
}

/**
 * How the mouse crosshair is drawn.
 * `blocked` is the bow quarter, where no gun bears. `loading` is a battery that has not reloaded yet.
 */
export type AimState = 'off' | 'ready' | 'loading' | 'blocked'

/** Loading the models, the intro card, or sailing. */
export type Stage = 'loading' | 'intro' | 'playing'

/**
 * Methods the 3D world can call without making React redraw the whole page.
 */
export type HudHandle = {
  /** @param island - The island beside the ship, or null when none is in range. Shows the touch Land button. */
  setNear: (island: IslandContent | null) => void
  /** @param text - Short message shown for about two seconds. */
  flash: (text: string) => void
  /** Redraws the minimap. */
  updateRadar: (shipX: number, shipZ: number, yaw: number, marks: RadarMark[], activeId: string | null) => void
  /**
   * Places the mouse crosshair. The camera never moves this mark.
   * @param x - Left offset in canvas pixels.
   * @param y - Top offset in canvas pixels.
   * @param state - How to draw it.
   */
  setAim: (x: number, y: number, state: AimState) => void
  /** @param port - 0..1. @param starboard - 0..1. Drawn as the two halves of the reload rings. */
  setReload: (port: number, starboard: number) => void
  /**
   * A crew shout in a speech bubble above the ship.
   * @param text - The line, or null to hide the bubble.
   * @param x - Left offset of the masthead in canvas pixels.
   * @param y - Top offset of the masthead in canvas pixels.
   */
  callout: (text: string | null, x: number, y: number) => void
}

/**
 * One sound button with a percent slider that appears while the pointer is over it.
 */
function VolumeControl({
  pressed,
  label,
  onToggle,
  volume,
  volumeLabel,
  onVolume,
  icon,
}: {
  pressed: boolean
  label: string
  onToggle: () => void
  volume: number
  volumeLabel: string
  onVolume: (value: number) => void
  icon: 'music' | 'sfx'
}) {
  return (
    <div className="volume">
      <button type="button" className="audio-toggle" aria-pressed={pressed} aria-label={label} title={label} onClick={onToggle}>
        {icon === 'music' ? (
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path
              fill="currentColor"
              d="M9 17.6a2.6 2.6 0 1 1-1.9-2.5V5.4l10-2v9.4a2.6 2.6 0 1 1-1.9-2.5V6.1l-6.2 1.24V17.6z"
            />
          </svg>
        ) : (
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path fill="currentColor" d="M4 9.2h3.1L11 5.4v13.2l-3.9-3.8H4V9.2z" />
            <path
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              d="M14.2 9.1a3.8 3.8 0 0 1 0 5.8M16.7 6.8a7 7 0 0 1 0 10.4"
            />
          </svg>
        )}
      </button>
      <label className="volume-panel">
        <input
          type="range"
          min={0}
          max={100}
          value={volume}
          aria-label={volumeLabel}
          onChange={(event) => onVolume(Number(event.target.value))}
        />
        <span>{volume}%</span>
      </label>
    </div>
  )
}

type HudProps = {
  copy: UiCopy
  /** Which island panel is open. Null hides the panel. */
  focused: IslandContent | null
  hour: Hour
  musicOn: boolean
  sfxOn: boolean
  musicVolume: number
  sfxVolume: number
  /** Shared key and touch state. The pads write into this. */
  input: Input
  /** True on phones and tablets. Shows the stick and the fire pad instead of the keyboard hints. */
  touch: boolean
  stage: Stage
  /** Model loading progress, 0..1. */
  progress: number
  onStart: () => void
  /** @param id - Island chosen in the logbook. */
  onTravel: (id: string) => void
  onLocale: (locale: Locale) => void
  onHour: () => void
  onToggleMusic: () => void
  onToggleSfx: () => void
  onMusicVolume: (value: number) => void
  onSfxVolume: (value: number) => void
  onEnter: () => void
  onExit: () => void
  onQuickFire: () => void
  /** @param x - Pad X, -1..1. @param y - Pad Y, -1..1, up is positive. */
  onStickFire: (x: number, y: number) => void
}

/**
 * The HTML overlay: intro, language, time of day, sound, logbook, hints, radar, island panel, and touch controls.
 * The canvas stays underneath. Buttons opt back into pointer events through the stylesheet.
 */
export const Hud = forwardRef<HudHandle, HudProps>(function Hud(props, ref) {
  const { copy, focused, hour, input, touch, stage } = props
  const rootRef = useRef<HTMLDivElement>(null)
  const toastRef = useRef<HTMLDivElement>(null)
  const radarRef = useRef<HTMLCanvasElement>(null)
  const aimRef = useRef<HTMLDivElement>(null)
  const calloutRef = useRef<HTMLDivElement>(null)
  const calloutAnchor = useRef<HTMLDivElement>(null)
  const calloutText = useRef<string | null>(null)
  const toastTimer = useRef(0)
  const [logbook, setLogbook] = useState(false)

  useImperativeHandle(ref, () => ({
    setNear(island) {
      rootRef.current?.classList.toggle('is-near', Boolean(island))
    },
    flash(text) {
      const toast = toastRef.current
      if (!toast) return
      toast.textContent = text
      toast.classList.add('is-on')
      window.clearTimeout(toastTimer.current)
      toastTimer.current = window.setTimeout(() => toast.classList.remove('is-on'), 1900)
    },
    updateRadar(shipX, shipZ, yaw, marks, activeId) {
      const radar = radarRef.current
      const ctx = radar?.getContext('2d')
      if (!radar || !ctx) return
      drawRadar(ctx, radar, shipX, shipZ, yaw, marks, activeId)
    },
    setAim(x, y, state) {
      const aim = aimRef.current
      if (!aim) return
      aim.dataset.state = state
      aim.style.transform = `translate3d(${x}px, ${y}px, 0)`
    },
    setReload(port, starboard) {
      const root = rootRef.current
      if (!root) return
      root.style.setProperty('--port', String(port))
      root.style.setProperty('--star', String(starboard))
    },
    callout(text, x, y) {
      const bubble = calloutRef.current
      if (!bubble) return
      if (text !== calloutText.current) {
        calloutText.current = text
        if (text) {
          bubble.textContent = text
          // Restart the pop-in each time a new line is spoken.
          bubble.classList.remove('is-on')
          void bubble.offsetWidth
          bubble.classList.add('is-on')
        } else bubble.classList.remove('is-on')
      }
      const anchor = calloutAnchor.current
      if (text && anchor) anchor.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`
    },
  }))

  useEffect(() => () => window.clearTimeout(toastTimer.current), [])

  useEffect(() => {
    if (!logbook) return
    const onKey = (event: KeyboardEvent) => {
      if (event.code === 'Escape') setLogbook(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [logbook])

  const travel = (id: string) => {
    setLogbook(false)
    props.onTravel(id)
  }

  const classes = ['hud']
  if (focused) classes.push('is-focused')
  if (touch) classes.push('is-touch')
  if (stage !== 'playing') classes.push('is-intro')

  return (
    <div ref={rootRef} className={classes.join(' ')}>
      <div className="vignette" />
      <div ref={aimRef} className="crosshair" data-state="off" aria-hidden="true" />
      <div className="sound-dock">
        <VolumeControl
          pressed={props.musicOn}
          label={props.musicOn ? copy.musicOn : copy.musicOff}
          onToggle={props.onToggleMusic}
          volume={props.musicVolume}
          volumeLabel={copy.volume}
          onVolume={props.onMusicVolume}
          icon="music"
        />
        <VolumeControl
          pressed={props.sfxOn}
          label={props.sfxOn ? copy.sfxOn : copy.sfxOff}
          onToggle={props.onToggleSfx}
          volume={props.sfxVolume}
          volumeLabel={copy.volume}
          onVolume={props.onSfxVolume}
          icon="sfx"
        />
      </div>
      <div className="corner">
        <button
          type="button"
          className="chip logbook-toggle"
          aria-label={copy.logbook}
          title={copy.logbook}
          aria-haspopup="dialog"
          aria-expanded={logbook}
          onClick={() => setLogbook((open) => !open)}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" strokeWidth="1.8" />
            <path fill="currentColor" d="M15.6 8.4l-2.1 5.1-5.1 2.1 2.1-5.1z" />
          </svg>
          <span>{copy.logbook}</span>
        </button>
        <button type="button" className="chip hour" data-hour={hour} aria-label={`${copy.timeLabel}: ${copy[hour]}`} onClick={props.onHour}>
          {copy[hour]}
        </button>
        <div className="langs" role="group" aria-label={copy.languageLabel}>
          {(['en', 'de'] as const).map((locale) => (
            <button
              key={locale}
              type="button"
              aria-pressed={copy.locale === locale}
              className={copy.locale === locale ? 'is-active' : undefined}
              onClick={() => props.onLocale(locale)}
            >
              {locale.toUpperCase()}
            </button>
          ))}
        </div>
      </div>
      {!touch ? (
        <div className="hints">
          {copy.desktopControls.map(([keys, label]) => (
            <span className="hint" key={label}>
              {keys.map((key) => (
                <kbd key={key}>{key}</kbd>
              ))}
              {label}
            </span>
          ))}
        </div>
      ) : null}
      <div ref={toastRef} className="toast" role="status" />
      <div ref={calloutAnchor} className="callout-anchor" aria-hidden="true">
        <div ref={calloutRef} className="callout" />
      </div>
      <canvas ref={radarRef} className="radar" width={148} height={148} aria-hidden="true" />
      <aside className={focused ? 'panel is-open' : 'panel'} aria-hidden={focused ? 'false' : 'true'} aria-label={focused?.title}>
        {focused ? <IslandPanel island={focused} copy={copy} onExit={props.onExit} /> : null}
      </aside>
      {touch ? (
        <TouchControls
          copy={copy}
          input={input}
          onEnter={props.onEnter}
          onQuickFire={props.onQuickFire}
          onStickFire={props.onStickFire}
        />
      ) : null}
      {logbook ? <Logbook copy={copy} activeId={focused?.id ?? null} onPick={travel} onClose={() => setLogbook(false)} /> : null}
      {stage !== 'playing' ? (
        <Intro
          copy={copy}
          touch={touch}
          ready={stage === 'intro'}
          progress={props.progress}
          onStart={props.onStart}
          onLogbook={() => {
            props.onStart()
            setLogbook(true)
          }}
        />
      ) : null}
    </div>
  )
})

/**
 * The first card: who this is, how to sail, and the loading bar.
 * The start button is also the first gesture, which browsers need before any sound can play.
 */
function Intro({
  copy,
  touch,
  ready,
  progress,
  onStart,
  onLogbook,
}: {
  copy: UiCopy
  touch: boolean
  ready: boolean
  progress: number
  onStart: () => void
  onLogbook: () => void
}) {
  const startRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (ready) startRef.current?.focus({ preventScroll: true })
  }, [ready])
  const controls = touch ? copy.touchControls : copy.desktopControls
  return (
    <div className="intro" role="dialog" aria-modal="true" aria-labelledby="intro-title">
      <div className="intro-card">
        <p className="eyebrow">Portfolio</p>
        <h1 id="intro-title">Safa Aydin</h1>
        <p className="intro-role">{copy.introRole}</p>
        <p className="intro-text">{copy.introText}</p>
        <ul className="intro-controls">
          {controls.map(([keys, label]) => (
            <li key={label}>
              <span className="intro-keys">
                {keys.map((key) => (
                  <kbd key={key}>{key}</kbd>
                ))}
              </span>
              <span>{label}</span>
            </li>
          ))}
        </ul>
        <div className="intro-actions">
          <button ref={startRef} type="button" className="start" disabled={!ready} onClick={onStart}>
            {ready ? copy.start : `${copy.loading} ${Math.round(progress * 100)}%`}
          </button>
          <button type="button" className="ghost" disabled={!ready} onClick={onLogbook}>
            {copy.logbook}
          </button>
        </div>
        <div className="intro-progress" aria-hidden="true">
          <span style={{ transform: `scaleX(${ready ? 1 : Math.max(progress, 0.04)})` }} />
        </div>
      </div>
    </div>
  )
}

/** Every island in one list, for visitors who would rather read than sail. */
function Logbook({
  copy,
  activeId,
  onPick,
  onClose,
}: {
  copy: UiCopy
  activeId: string | null
  onPick: (id: string) => void
  onClose: () => void
}) {
  const firstRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    firstRef.current?.focus({ preventScroll: true })
  }, [])
  return (
    <div className="logbook" role="dialog" aria-modal="true" aria-labelledby="logbook-title">
      <div className="logbook-scrim" onClick={onClose} />
      <div className="logbook-card">
        <header>
          <div>
            <h2 id="logbook-title">{copy.logbook}</h2>
            <p>{copy.logbookHint}</p>
          </div>
          <button type="button" className="close" aria-label={copy.close} onClick={onClose}>
            ×
          </button>
        </header>
        <ul>
          {logbookIslands.map((island, index) => (
            <li key={island.id}>
              <button
                ref={index === 0 ? firstRef : undefined}
                type="button"
                className={island.id === activeId ? 'is-active' : undefined}
                onClick={() => onPick(island.id)}
              >
                <span className="dot" style={{ background: island.accent }} />
                <span className="logbook-text">
                  <strong>{island.title}</strong>
                  <small>{island.summary}</small>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

type PanelProps = {
  island: IslandContent
  copy: UiCopy
  onExit: () => void
}

/**
 * The reading panel for one island.
 */
function IslandPanel({ island, copy, onExit }: PanelProps) {
  const bodyRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    bodyRef.current?.parentElement?.scrollTo({ top: 0 })
  }, [island.id])
  return (
    <>
      <div className="accent" style={{ background: island.accent }} />
      <button type="button" className="close" aria-label={copy.back} onClick={onExit}>
        ×
      </button>
      <p className="eyebrow">{island.eyebrow}</p>
      <h2>{island.title}</h2>
      <p className="summary">{island.summary}</p>
      <div className="body" ref={bodyRef}>
        {island.paragraphs.map((paragraph) => (
          <p key={paragraph}>{paragraph}</p>
        ))}
        {island.entries?.length ? (
          <div className="entries">
            {island.entries.map((entry) => (
              <article className="entry" key={entry.title}>
                {entry.href ? (
                  <a className="entry-title" href={entry.href} target="_blank" rel="noreferrer">
                    {entry.title}
                    <span aria-hidden="true"> ↗</span>
                  </a>
                ) : (
                  <h3>{entry.title}</h3>
                )}
                {entry.meta ? <p className="meta">{entry.meta}</p> : null}
                <p>{entry.text}</p>
              </article>
            ))}
          </div>
        ) : null}
        {island.tagGroups?.length
          ? island.tagGroups.map((group) => (
              <section className="tag-group" key={group.title}>
                <h3>{group.title}</h3>
                <ul className="tags">
                  {group.tags.map((tag) => (
                    <li key={tag}>{tag}</li>
                  ))}
                </ul>
              </section>
            ))
          : null}
        {island.tags?.length ? (
          <ul className="tags">
            {island.tags.map((tag) => (
              <li key={tag}>{tag}</li>
            ))}
          </ul>
        ) : island.kind === 'skills' && !island.tagGroups?.length ? (
          <p className="empty">{copy.emptyTags}</p>
        ) : null}
        {island.links?.length ? (
          <div className="links">
            {island.links.map((link) => (
              <a key={link.href} className="link" href={link.href} target="_blank" rel="noreferrer">
                {link.label}
              </a>
            ))}
          </div>
        ) : island.kind === 'github' || island.kind === 'linkedin' || island.kind === 'contact' ? (
          <p className="soon">{copy.comingSoon}</p>
        ) : null}
      </div>
      <footer className="panel-foot">
        {SHOW_DRAFT_NOTE ? <p className="draft">{copy.draft}</p> : null}
        <button type="button" className="back" onClick={onExit}>
          {copy.back}
        </button>
        <span className="esc-hint">ESC</span>
      </footer>
    </>
  )
}

/**
 * A held stick, like a controller's left analog.
 * Drag distance sets speed and turn. Releasing it springs back to the center.
 */
function SteerStick({ input, label }: { input: Input; label: string }) {
  const base = useRef<HTMLDivElement>(null)
  const knob = useRef<HTMLDivElement>(null)
  const active = useRef<number | null>(null)

  const place = (clientX: number, clientY: number) => {
    const el = base.current
    const knobEl = knob.current
    if (!el || !knobEl) return
    const rect = el.getBoundingClientRect()
    const max = rect.width * 0.32
    let dx = clientX - (rect.left + rect.width / 2)
    let dy = clientY - (rect.top + rect.height / 2)
    const len = Math.hypot(dx, dy)
    if (len > max && len > 0) {
      dx = (dx / len) * max
      dy = (dy / len) * max
    }
    knobEl.style.transform = `translate3d(${dx}px, ${dy}px, 0)`
    const nx = max > 0 ? dx / max : 0
    const ny = max > 0 ? -dy / max : 0
    const mag = Math.hypot(nx, ny)
    const dead = 0.18
    if (mag < dead) input.setStick(0, 0)
    else {
      const shaped = (mag - dead) / (1 - dead)
      input.setStick((nx / mag) * shaped, (ny / mag) * shaped)
    }
  }

  const release = () => {
    active.current = null
    if (knob.current) knob.current.style.transform = 'translate3d(0, 0, 0)'
    input.setStick(0, 0)
  }

  return (
    <div
      ref={base}
      className="stick"
      role="group"
      aria-label={label}
      onPointerDown={(event) => {
        event.preventDefault()
        active.current = event.pointerId
        try {
          event.currentTarget.setPointerCapture(event.pointerId)
        } catch {
          // The stick still follows this gesture if capture is refused.
        }
        place(event.clientX, event.clientY)
      }}
      onPointerMove={(event) => {
        if (active.current !== event.pointerId) return
        place(event.clientX, event.clientY)
      }}
      onPointerUp={(event) => {
        if (active.current !== event.pointerId) return
        release()
      }}
      onPointerCancel={(event) => {
        if (active.current !== event.pointerId) return
        release()
      }}
      onLostPointerCapture={() => {
        if (active.current === null) return
        release()
      }}
    >
      <div ref={knob} className="stick-knob" />
    </div>
  )
}

/** How far, in CSS pixels, a thumb drags the fire pad for the longest shot. */
const PAD_REACH = 78
/** Movement under this many pixels still counts as a tap. */
const TAP_SLOP = 12

/**
 * The fire pad, the way mobile shooters handle it:
 * a tap fires a quick broadside that locks onto the nearest palm or rock,
 * a drag aims with a ring on the water, and letting go fires. Dragging back to the middle cancels.
 */
function FirePad({
  input,
  label,
  aimLabel,
  onQuick,
  onAimFire,
}: {
  input: Input
  label: string
  aimLabel: string
  onQuick: () => void
  onAimFire: (x: number, y: number) => void
}) {
  const knob = useRef<HTMLSpanElement>(null)
  const gesture = useRef<{ id: number; x: number; y: number; t: number; dragging: boolean; nx: number; ny: number } | null>(null)

  const reset = () => {
    gesture.current = null
    input.setAim(0, 0, false)
    if (knob.current) knob.current.style.transform = 'translate3d(0, 0, 0)'
  }

  return (
    <button
      type="button"
      className="fire-touch"
      aria-label={`${label}. ${aimLabel}`}
      onPointerDown={(event) => {
        event.preventDefault()
        try {
          event.currentTarget.setPointerCapture(event.pointerId)
        } catch {
          // A tap still fires without capture.
        }
        gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, t: performance.now(), dragging: false, nx: 0, ny: 0 }
      }}
      onPointerMove={(event) => {
        const g = gesture.current
        if (!g || g.id !== event.pointerId) return
        let dx = event.clientX - g.x
        let dy = event.clientY - g.y
        const len = Math.hypot(dx, dy)
        if (!g.dragging && len < TAP_SLOP) return
        g.dragging = true
        if (len > PAD_REACH) {
          dx = (dx / len) * PAD_REACH
          dy = (dy / len) * PAD_REACH
        }
        g.nx = dx / PAD_REACH
        g.ny = -dy / PAD_REACH
        input.setAim(g.nx, g.ny, true)
        if (knob.current) knob.current.style.transform = `translate3d(${dx * 0.4}px, ${dy * 0.4}px, 0)`
        event.currentTarget.classList.toggle('is-cancel', Math.hypot(g.nx, g.ny) < 0.2)
      }}
      onPointerUp={(event) => {
        const g = gesture.current
        if (!g || g.id !== event.pointerId) return
        event.currentTarget.classList.remove('is-cancel')
        if (g.dragging) {
          if (Math.hypot(g.nx, g.ny) >= 0.2) onAimFire(g.nx, g.ny)
        } else if (performance.now() - g.t < 450) onQuick()
        reset()
      }}
      onPointerCancel={(event) => {
        event.currentTarget.classList.remove('is-cancel')
        reset()
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          onQuick()
        }
      }}
    >
      <span className="fire-ring" aria-hidden="true" />
      <span ref={knob} className="fire-knob">
        {label}
      </span>
    </button>
  )
}

type TouchProps = {
  copy: UiCopy
  input: Input
  onEnter: () => void
  onQuickFire: () => void
  onStickFire: (x: number, y: number) => void
}

/** On-screen sail, land, and fire controls. */
function TouchControls({ copy, input, onEnter, onQuickFire, onStickFire }: TouchProps) {
  return (
    <div className="touch">
      <SteerStick input={input} label={copy.steer} />
      <FirePad input={input} label={copy.fireLabel} aimLabel={copy.aimPad} onQuick={onQuickFire} onAimFire={onStickFire} />
      <button
        type="button"
        className="enter-touch"
        onPointerDown={(event) => {
          event.preventDefault()
          onEnter()
        }}
      >
        {copy.land}
      </button>
    </div>
  )
}

/**
 * Paints the round minimap. Canvas +Y is world +Z, so the arrow uses PI minus the ship yaw.
 */
function drawRadar(
  ctx: CanvasRenderingContext2D,
  radar: HTMLCanvasElement,
  shipX: number,
  shipZ: number,
  yaw: number,
  marks: RadarMark[],
  activeId: string | null,
) {
  const size = 148
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  if (radar.width !== Math.floor(size * dpr)) {
    radar.width = Math.floor(size * dpr)
    radar.height = Math.floor(size * dpr)
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, size, size)
  const cx = size / 2
  const cy = size / 2
  const radius = size / 2 - 8
  const scale = radius / 112

  ctx.save()
  ctx.beginPath()
  ctx.arc(cx, cy, radius, 0, Math.PI * 2)
  ctx.clip()
  ctx.fillStyle = 'rgba(7, 28, 42, 0.62)'
  ctx.fillRect(0, 0, size, size)
  ctx.strokeStyle = 'rgba(244, 234, 215, 0.16)'
  ctx.lineWidth = 1
  for (const ring of [0.48, 1]) {
    ctx.beginPath()
    ctx.arc(cx, cy, radius * ring, 0, Math.PI * 2)
    ctx.stroke()
  }
  for (const mark of marks) {
    ctx.beginPath()
    ctx.fillStyle = mark.accent
    ctx.arc(cx + mark.x * scale, cy + mark.z * scale, mark.id === activeId ? 5.5 : 3.4, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.save()
  ctx.translate(cx + shipX * scale, cy + shipZ * scale)
  ctx.rotate(Math.PI - yaw)
  ctx.fillStyle = '#f6edd8'
  ctx.beginPath()
  ctx.moveTo(0, -7)
  ctx.lineTo(4.5, 5.5)
  ctx.lineTo(0, 3)
  ctx.lineTo(-4.5, 5.5)
  ctx.closePath()
  ctx.fill()
  ctx.restore()
  ctx.restore()
  ctx.beginPath()
  ctx.arc(cx, cy, radius, 0, Math.PI * 2)
  ctx.strokeStyle = 'rgba(224, 177, 90, 0.85)'
  ctx.lineWidth = 2
  ctx.stroke()
}
