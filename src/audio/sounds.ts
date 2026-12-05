import { Howl, Howler } from 'howler'

/**
 * Mix at the 100% slider. Effects sit under the shanty; the slider scales these.
 * Waves stay at the quiet bed the visitor already asked for.
 */
const MIX = {
  music: 0.4,
  waves: 0.056,
  cannon: 0.18,
  splash: 0.15,
  impact: 0.15,
  treeHit: 0.18,
  treeFall: 0.15,
  seagull: 0.07,
  /** Everything drawn live with Web Audio: rain, thunder, the foghorn, the crew's voices. */
  synth: 0.9,
}

/** Vowel formants, Hz. The crew babble steps through these so it sounds like speech without words. */
const VOWELS: [number, number][] = [
  [730, 1090],
  [530, 1840],
  [400, 2000],
  [570, 840],
  [440, 1020],
  [660, 1700],
]

/**
 * Loads one file from `public/sfx`.
 * @param file - Path under `/sfx/`, such as `cannon/cannon-shot-1.mp3`.
 * @param volume - 0 silent, 1 full.
 * @param loop - When true, the clip repeats.
 * @returns The Howler instance.
 */
function fileHowl(file: string, volume: number, loop = false) {
  return new Howl({
    src: [`/sfx/${file}`],
    volume,
    loop,
    preload: true,
  })
}

/** @param level - Any number. Values outside 0..1 are pulled back in. @returns The clamped level. */
function clampLevel(level: number) {
  if (Number.isNaN(level)) return 1
  return Math.min(1, Math.max(0, level))
}

function playAny(howls: Howl[]) {
  howls[Math.floor(Math.random() * howls.length)]?.play()
}

const TRACKS = [
  '/music/ebunny-shanty-spanish-ladies-acoustic-loop.mp3',
  '/music/ebunny-pirate-bay-guitar-loop.mp3',
  '/music/ebunny-pirate-adventure-acoustic.mp3',
  '/music/ebunny-pirate-jolly-roger-acoustic.mp3',
]

/**
 * Shuffles a copy of the playlist. The track that just finished is not placed first.
 * @param avoid - File path to keep off the top when the list is rebuilt.
 * @returns A new play order.
 */
function shuffleTracks(avoid: string) {
  const next = [...TRACKS]
  for (let i = next.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1))
    const swap = next[i]
    next[i] = next[j]
    next[j] = swap
  }
  if (avoid && next[0] === avoid && next.length > 1) {
    const swap = next[0]
    next[0] = next[1]
    next[1] = swap
  }
  return next
}

/**
 * All sea audio: the wave loop, the downloaded one-shots, distant gulls, and the music playlist.
 * `started` is true after the first gesture, which browsers require before sound.
 */
export class SeaAudio {
  private readonly waves: Howl
  private readonly cannon: Howl
  private readonly splashes: Howl[]
  private readonly impacts: Howl[]
  private readonly treeHit: Howl
  private readonly treeFall: Howl
  private readonly seagull: Howl
  private readonly sfx: Howl[]
  private started = false
  /** True while the effects button is off. */
  sfxMuted = false
  /** True while the music button is on. */
  musicOn = true
  private seagullTimer = 0
  /** True after play() until the wave loop actually starts, so extra clicks do not stack it. */
  private waveQueued = false
  private queue: string[] = []
  private queueIndex = 0
  private lastTrack = ''
  /** 0..1 from the music slider. 1 is 100%. */
  private musicLevel = 1
  /** 0..1 from the effects slider. 1 is 100%. */
  private sfxLevel = 1
  private music: Howl | null = null
  private skips = 0
  private synthOut: GainNode | null = null
  private noise: AudioBuffer | null = null
  private rainGain: GainNode | null = null
  private voiceBusy = 0
  /** How many times each clip has started. Useful while tuning the cannons. */
  readonly plays = { cannon: 0, splash: 0, impact: 0, explosion: 0, seagull: 0 }

  constructor() {
    this.waves = fileHowl('waves/ocean-waves.mp3', MIX.waves, true)
    this.cannon = fileHowl('cannon/cannon-shot-1.mp3', MIX.cannon)
    this.splashes = [
      fileHowl('splash/universfield-water-splash-01.mp3', MIX.splash),
      fileHowl('splash/universfield-water-splash-02.mp3', MIX.splash),
    ]
    this.impacts = [
      fileHowl('impact/hit-rock-01.mp3', MIX.impact),
      fileHowl('impact/universfield-ground-impact.mp3', MIX.impact),
    ]
    this.treeHit = fileHowl('tree/hit-tree.mp3', MIX.treeHit)
    this.treeFall = fileHowl('tree/large-wood-plank-falls-down.mp3', MIX.treeFall)
    this.seagull = fileHowl('animals/seagull-2.mp3', MIX.seagull)
    this.sfx = [this.cannon, ...this.splashes, ...this.impacts, this.treeHit, this.treeFall, this.seagull]
    this.waves.on('load', () => this.ensureWaves())
    if (import.meta.env.DEV) {
      ;(window as unknown as { __audio?: SeaAudio }).__audio = this
    }
  }

  /**
   * Starts the wave loop. Safe to call on every pointer or key event.
   * @returns Nothing. Later calls do nothing once the loop is playing.
   */
  start() {
    const first = !this.started
    this.started = true
    if (!this.sfxMuted) this.ensureWaves()
    if (!first) return
    if (!this.sfxMuted) this.scheduleSeagull()
    if (this.musicOn && !this.music) this.playNext()
  }

  /**
   * Mutes or unmutes the waves and the one-shots. Music stays on its own button.
   * @param muted - True turns effects off.
   */
  setSfxMuted(muted: boolean) {
    this.sfxMuted = muted
    for (const howl of this.sfx) howl.mute(muted)
    this.waves.mute(muted)
    this.applySfxVolumes()
    window.clearTimeout(this.seagullTimer)
    if (muted) {
      this.waveQueued = false
      this.waves.stop()
      this.seagull.stop()
      return
    }
    if (this.started) this.ensureWaves()
    if (this.started) this.scheduleSeagull()
  }

  /** Starts the sea loop once. A second call while it is still loading does nothing. */
  private ensureWaves() {
    if (this.sfxMuted || this.waves.playing() || this.waveQueued) return
    this.waveQueued = true
    this.waves.play()
    this.waves.once('play', () => {
      this.waveQueued = false
    })
  }

  /**
   * Calls once, then again after a long random gap, so a gull is only heard now and then.
   * The cry is quiet and panned to one side so it reads as far off the ship.
   */
  private scheduleSeagull() {
    window.clearTimeout(this.seagullTimer)
    const wait = 12000 + Math.random() * 20000
    this.seagullTimer = window.setTimeout(() => {
      if (!this.sfxMuted) {
        this.plays.seagull += 1
        this.seagull.volume((0.035 + Math.random() * 0.03) * this.sfxLevel)
        this.seagull.stereo((Math.random() * 2 - 1) * 0.75)
        this.seagull.rate(0.94 + Math.random() * 0.1)
        this.seagull.play()
      }
      if (!this.sfxMuted) this.scheduleSeagull()
    }, wait)
  }

  /**
   * Sets the shanty loudness.
   * @param level - 0 silent, 1 full. The slider sends a percent divided by 100.
   */
  setMusicVolume(level: number) {
    this.musicLevel = clampLevel(level)
    this.music?.volume(MIX.music * this.musicLevel)
  }

  /**
   * Sets every effect, including the wave loop and the gull.
   * @param level - 0 silent, 1 full. The slider sends a percent divided by 100.
   */
  setSfxVolume(level: number) {
    this.sfxLevel = clampLevel(level)
    this.applySfxVolumes()
  }

  /** Writes the current effects percent onto each clip. A muted bus stays at zero. */
  private applySfxVolumes() {
    const gain = this.sfxMuted ? 0 : this.sfxLevel
    this.waves.volume(MIX.waves * gain)
    this.cannon.volume(MIX.cannon * gain)
    for (const howl of this.splashes) howl.volume(MIX.splash * gain)
    for (const howl of this.impacts) howl.volume(MIX.impact * gain)
    this.treeHit.volume(MIX.treeHit * gain)
    this.treeFall.volume(MIX.treeFall * gain)
    this.seagull.volume(MIX.seagull * gain)
    if (this.synthOut) this.synthOut.gain.value = MIX.synth * gain
  }

  /**
   * The Web Audio bus for sounds made in code. It sits on Howler's master gain, so the global mute still works.
   * @returns The context and the bus, or null before the first gesture.
   */
  private synth() {
    const ctx = Howler.ctx
    if (!ctx || !this.started || this.sfxMuted || ctx.state !== 'running') return null
    if (!this.synthOut) {
      this.synthOut = ctx.createGain()
      this.synthOut.gain.value = MIX.synth * this.sfxLevel
      this.synthOut.connect(Howler.masterGain ?? ctx.destination)
      const length = ctx.sampleRate * 2
      this.noise = ctx.createBuffer(1, length, ctx.sampleRate)
      const data = this.noise.getChannelData(0)
      for (let i = 0; i < length; i += 1) data[i] = Math.random() * 2 - 1
    }
    return { ctx, out: this.synthOut, noise: this.noise as AudioBuffer }
  }

  /**
   * Steady rain on the sea and the deck. Fades with the shower.
   * @param level - 0 dry to 1 downpour.
   */
  setRain(level: number) {
    const bus = this.synth()
    if (!bus) return
    if (!this.rainGain) {
      if (level < 0.01) return
      const source = bus.ctx.createBufferSource()
      source.buffer = bus.noise
      source.loop = true
      const high = bus.ctx.createBiquadFilter()
      high.type = 'highpass'
      high.frequency.value = 700
      const low = bus.ctx.createBiquadFilter()
      low.type = 'lowpass'
      low.frequency.value = 5200
      this.rainGain = bus.ctx.createGain()
      this.rainGain.gain.value = 0
      source.connect(high).connect(low).connect(this.rainGain).connect(bus.out)
      source.start()
    }
    this.rainGain.gain.setTargetAtTime(level * 0.05, bus.ctx.currentTime, 0.4)
  }

  /**
   * Thunder after a lightning strike: a crack, then a long low roll.
   * @param distance - Metres to the strike. Further is later and softer.
   */
  playThunder(distance: number) {
    const bus = this.synth()
    if (!bus) return
    const { ctx, out, noise } = bus
    const at = ctx.currentTime + 0.35 + distance / 180
    const loud = Math.min(1, 150 / distance)
    const source = ctx.createBufferSource()
    source.buffer = noise
    source.loop = true
    source.playbackRate.value = 0.5
    const low = ctx.createBiquadFilter()
    low.type = 'lowpass'
    low.frequency.setValueAtTime(900, at)
    low.frequency.exponentialRampToValueAtTime(120, at + 1.2)
    const gain = ctx.createGain()
    gain.gain.setValueAtTime(0, at)
    gain.gain.linearRampToValueAtTime(0.5 * loud, at + 0.05)
    gain.gain.exponentialRampToValueAtTime(0.18 * loud, at + 0.6)
    // A second rumble partway through, as the sound comes back off the clouds.
    gain.gain.linearRampToValueAtTime(0.26 * loud, at + 1.3)
    gain.gain.exponentialRampToValueAtTime(0.001, at + 4.2)
    source.connect(low).connect(gain).connect(out)
    source.start(at, Math.random())
    source.stop(at + 4.4)
  }

  /** A distant foghorn: two low notes together, swelling and fading. */
  playFoghorn() {
    const bus = this.synth()
    if (!bus) return
    const { ctx, out } = bus
    const at = ctx.currentTime + 0.05
    const gain = ctx.createGain()
    gain.gain.setValueAtTime(0, at)
    gain.gain.linearRampToValueAtTime(0.07, at + 0.5)
    gain.gain.setValueAtTime(0.07, at + 1.9)
    gain.gain.exponentialRampToValueAtTime(0.0008, at + 3)
    const low = ctx.createBiquadFilter()
    low.type = 'lowpass'
    low.frequency.value = 420
    low.connect(gain).connect(out)
    for (const freq of [98, 147]) {
      const osc = ctx.createOscillator()
      osc.type = 'sawtooth'
      osc.frequency.value = freq
      osc.connect(low)
      osc.start(at)
      osc.stop(at + 3.1)
    }
  }

  /** A whale clearing its blowhole: a breathy whoosh. @param volume - 0..1 by distance. */
  playSpout(volume: number) {
    const bus = this.synth()
    if (!bus) return
    const { ctx, out, noise } = bus
    const at = ctx.currentTime
    const source = ctx.createBufferSource()
    source.buffer = noise
    const band = ctx.createBiquadFilter()
    band.type = 'bandpass'
    band.frequency.setValueAtTime(1400, at)
    band.frequency.exponentialRampToValueAtTime(500, at + 1.1)
    band.Q.value = 0.7
    const gain = ctx.createGain()
    gain.gain.setValueAtTime(0, at)
    gain.gain.linearRampToValueAtTime(0.09 * volume, at + 0.12)
    gain.gain.exponentialRampToValueAtTime(0.001, at + 1.3)
    source.connect(band).connect(gain).connect(out)
    source.start(at, Math.random())
    source.stop(at + 1.4)
  }

  /** The kraken: a deep groan that slides down, far off. @param volume - 0..1. */
  playGroan(volume: number) {
    const bus = this.synth()
    if (!bus) return
    const { ctx, out } = bus
    const at = ctx.currentTime
    const osc = ctx.createOscillator()
    osc.type = 'sawtooth'
    osc.frequency.setValueAtTime(64, at)
    osc.frequency.exponentialRampToValueAtTime(38, at + 2.4)
    const wobble = ctx.createOscillator()
    wobble.frequency.value = 7
    const depth = ctx.createGain()
    depth.gain.value = 4
    wobble.connect(depth).connect(osc.frequency)
    const low = ctx.createBiquadFilter()
    low.type = 'lowpass'
    low.frequency.value = 260
    const gain = ctx.createGain()
    gain.gain.setValueAtTime(0, at)
    gain.gain.linearRampToValueAtTime(0.13 * volume, at + 0.4)
    gain.gain.exponentialRampToValueAtTime(0.001, at + 2.6)
    osc.connect(low).connect(gain).connect(out)
    osc.start(at)
    wobble.start(at)
    osc.stop(at + 2.7)
    wobble.stop(at + 2.7)
  }

  /**
   * A crew member shouting. There are no recordings, so a gruff voice babbles one syllable per short word.
   * @param text - The line on screen. Only its length and rhythm are used.
   */
  playVoice(text: string) {
    const bus = this.synth()
    if (!bus || performance.now() < this.voiceBusy) return
    const { ctx, out } = bus
    const words = text.split(/\s+/).filter(Boolean)
    const syllables = Math.min(9, Math.max(2, Math.round(text.replace(/[^a-zA-ZäöüÄÖÜß]/g, '').length / 2.6)))
    const base = 118 + Math.random() * 40
    let at = ctx.currentTime + 0.02
    const osc = ctx.createOscillator()
    osc.type = 'sawtooth'
    const f1 = ctx.createBiquadFilter()
    f1.type = 'bandpass'
    f1.Q.value = 6
    const f2 = ctx.createBiquadFilter()
    f2.type = 'bandpass'
    f2.Q.value = 8
    const g1 = ctx.createGain()
    const g2 = ctx.createGain()
    g2.gain.value = 0.5
    const gain = ctx.createGain()
    gain.gain.value = 0
    osc.connect(f1).connect(g1).connect(gain)
    osc.connect(f2).connect(g2).connect(gain)
    gain.connect(out)
    const start = at
    for (let i = 0; i < syllables; i += 1) {
      const span = 0.075 + Math.random() * 0.06
      const [a, b] = VOWELS[Math.floor(Math.random() * VOWELS.length)]
      const pitch = base * (1 + (i === 0 ? 0.25 : 0) - i * 0.018 + (Math.random() - 0.5) * 0.12)
      osc.frequency.setValueAtTime(pitch, at)
      f1.frequency.setValueAtTime(a, at)
      f2.frequency.setValueAtTime(b, at)
      gain.gain.setValueAtTime(0.0001, at)
      gain.gain.linearRampToValueAtTime(0.32, at + 0.018)
      gain.gain.linearRampToValueAtTime(0.0001, at + span)
      at += span + (words.length > 1 && i % 2 === 1 ? 0.05 : 0.012)
    }
    osc.start(start)
    osc.stop(at + 0.05)
    this.voiceBusy = performance.now() + (at - start) * 1000
  }

  /**
   * A gun far away: the same cannon clip, softer, lower, and panned.
   * @param distance - Metres to the gun.
   * @param pan - -1 left to 1 right.
   */
  playDistantCannon(distance: number, pan: number) {
    if (this.sfxMuted) return
    const id = this.cannon.play()
    const loud = Math.min(1, 24 / Math.max(distance, 1))
    this.cannon.volume(MIX.cannon * this.sfxLevel * (0.25 + loud * 0.5), id)
    this.cannon.rate(0.78 + Math.random() * 0.08, id)
    this.cannon.stereo(Math.max(-1, Math.min(1, pan)) * 0.8, id)
  }

  /**
   * A softer splash for animals and far shots.
   * @param volume - 0..1.
   */
  playSoftSplash(volume: number) {
    if (this.sfxMuted) return
    const howl = this.splashes[Math.floor(Math.random() * this.splashes.length)]
    const id = howl.play()
    howl.volume(MIX.splash * this.sfxLevel * volume, id)
    howl.rate(0.85 + Math.random() * 0.25, id)
  }

  /** One gull cry, close by, for a gull landing on the rail. */
  playGull() {
    if (this.sfxMuted) return
    const id = this.seagull.play()
    this.seagull.volume(0.06 * this.sfxLevel, id)
    this.seagull.rate(1.05 + Math.random() * 0.1, id)
  }

  /**
   * Pauses the shanty playlist, or starts it again from the same spot.
   * @param on - True plays music.
   */
  setMusicOn(on: boolean) {
    this.musicOn = on
    if (!on) {
      this.music?.pause()
      return
    }
    if (this.music) this.music.play()
    else this.playNext()
  }

  /**
   * Plays the next track in the shuffled order. At the end of the list, the order is shuffled again.
   */
  private playNext() {
    if (!this.musicOn) return
    if (this.queueIndex >= this.queue.length) {
      this.queue = shuffleTracks(this.lastTrack)
      this.queueIndex = 0
    }
    const src = this.queue[this.queueIndex]
    this.queueIndex += 1
    this.lastTrack = src
    this.music?.unload()
    this.music = new Howl({
      src: [src],
      volume: MIX.music * this.musicLevel,
      html5: true,
      onend: () => {
        this.skips = 0
        this.playNext()
      },
      onloaderror: () => {
        this.skips += 1
        if (this.skips <= TRACKS.length) this.playNext()
      },
    })
    this.music.play()
  }

  /** The broadside itself. One recording, because only one cannon file was added. */
  playCannon() {
    this.plays.cannon += 1
    this.cannon.play()
  }

  /**
   * A ripple broadside: the full shot, then a quieter, lower echo of the guns further aft.
   * One file played twice at two pitches reads as several guns.
   */
  playVolley() {
    this.playCannon()
    window.setTimeout(() => {
      if (this.sfxMuted) return
      const id = this.cannon.play()
      this.cannon.rate(0.86 + Math.random() * 0.08, id)
      this.cannon.volume(MIX.cannon * this.sfxLevel * 0.55, id)
    }, 140)
  }

  /** A cannonball landing in open water. Picks one of the two splashes. */
  playSplash() {
    this.plays.splash += 1
    playAny(this.splashes)
  }

  /** A cannonball hitting island ground or knocking a rock. Picks one of the two impacts. */
  playImpact() {
    this.plays.impact += 1
    playAny(this.impacts)
  }

  /** A tree taking a direct hit, then the fall a moment later. */
  playExplosion() {
    this.plays.explosion += 1
    this.treeHit.play()
    window.setTimeout(() => {
      if (!this.sfxMuted) this.treeFall.play()
    }, 180)
  }
}
