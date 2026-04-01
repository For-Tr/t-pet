#!/usr/bin/env bun
/**
 * t-pet — self-contained terminal companion
 *
 * Usage:
 *   t-pet --install      One-time setup: installs shell integration to ~/.zshrc
 *   t-pet --uninstall    Remove the integration from ~/.zshrc
 *
 * After --install, native shell functions are available:
 *   t-pet      → activate the pet overlay
 *   t-pet -q   → deactivate
 *
 * Internal (used by shell hooks):
 *   t-pet --daemon <fifo> <statefile> [userId]
 */

import { existsSync, appendFileSync, readFileSync, writeFileSync, createReadStream } from 'node:fs'
import { spawn }              from 'node:child_process'
import { resolve, dirname }   from 'node:path'
import { fileURLToPath }      from 'node:url'
import { homedir }            from 'node:os'
import { createInterface }    from 'node:readline'

// ─── Types ────────────────────────────────────────────────────────────────────

const RARITIES = ['common', 'uncommon', 'rare', 'epic', 'legendary'] as const
type Rarity = (typeof RARITIES)[number]

const RARITY_WEIGHTS: Record<Rarity, number> = { common: 60, uncommon: 25, rare: 10, epic: 4, legendary: 1 }
const RARITY_COLORS:  Record<Rarity, string>  = { common: 'gray', uncommon: 'green', rare: 'blue', epic: 'yellow', legendary: 'magenta' }

const SPECIES  = ['duck','goose','blob','cat','dragon','octopus','owl','penguin','turtle','snail','ghost','axolotl','capybara','cactus','robot','rabbit','mushroom','chonk'] as const
type Species   = (typeof SPECIES)[number]
const EYES     = ['·', '✦', '×', '◉', '@', '°'] as const
type Eye       = (typeof EYES)[number]
const HATS     = ['none','crown','tophat','propeller','halo','wizard','beanie','tinyduck'] as const
type Hat       = (typeof HATS)[number]
const STAT_NAMES = ['DEBUGGING','PATIENCE','CHAOS','WISDOM','SNARK'] as const
type StatName  = (typeof STAT_NAMES)[number]

type CompanionBones = { rarity: Rarity; species: Species; eye: Eye; hat: Hat; shiny: boolean; stats: Record<StatName, number> }
type Companion      = CompanionBones & { name: string; personality: string; hatchedAt: number }

// ─── PRNG ─────────────────────────────────────────────────────────────────────

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function hashString(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) }
  return h >>> 0
}

function pick<T>(rng: () => number, arr: readonly T[]): T {
  return arr[Math.floor(rng() * arr.length)]!
}

function rollRarity(rng: () => number): Rarity {
  const total = Object.values(RARITY_WEIGHTS).reduce((a, b) => a + b, 0)
  let roll = rng() * total
  for (const rarity of RARITIES) { roll -= RARITY_WEIGHTS[rarity]; if (roll < 0) return rarity }
  return 'common'
}

const RARITY_FLOOR: Record<Rarity, number> = { common: 5, uncommon: 15, rare: 25, epic: 35, legendary: 50 }

function rollStats(rng: () => number, rarity: Rarity): Record<StatName, number> {
  const floor = RARITY_FLOOR[rarity]
  const peak = pick(rng, STAT_NAMES)
  let dump = pick(rng, STAT_NAMES)
  while (dump === peak) dump = pick(rng, STAT_NAMES)
  const stats = {} as Record<StatName, number>
  for (const name of STAT_NAMES) {
    if (name === peak)       stats[name] = Math.min(100, floor + 50 + Math.floor(rng() * 30))
    else if (name === dump)  stats[name] = Math.max(1,   floor - 10 + Math.floor(rng() * 15))
    else                     stats[name] = floor + Math.floor(rng() * 40)
  }
  return stats
}

const SALT = 'pet-lib-v1'
let _rollCache: { key: string; value: CompanionBones } | undefined

function rollBones(userId: string): CompanionBones {
  const key = userId + SALT
  if (_rollCache?.key === key) return _rollCache.value
  const rng     = mulberry32(hashString(key))
  const rarity  = rollRarity(rng)
  const value: CompanionBones = {
    rarity, species: pick(rng, SPECIES), eye: pick(rng, EYES),
    hat: rarity === 'common' ? 'none' : pick(rng, HATS),
    shiny: rng() < 0.01, stats: rollStats(rng, rarity),
  }
  _rollCache = { key, value }
  return value
}

function hatchCompanion(userId: string): Companion {
  const bones = rollBones(userId)
  return { ...bones, name: bones.species, personality: bones.species, hatchedAt: Date.now() }
}

// ─── Sprites (single-line face for status bar) ────────────────────────────────

const HAT_PREFIX: Record<Hat, string> = {
  none: '', crown: '♛ ', tophat: '⊓ ', propeller: '✛ ',
  halo: '◌ ', wizard: '∧ ', beanie: '∩ ', tinyduck: '> ',
}

function renderFace(b: CompanionBones): string {
  const e: Eye = b.eye
  const hat = b.hat !== 'none' ? HAT_PREFIX[b.hat] : ''
  switch (b.species) {
    case 'duck':
    case 'goose':    return `${hat}▐${e}►▌`
    case 'blob':     return `${hat}▐${e}▄${e}▌`
    case 'cat':      return `${hat}▐${e}ω${e}▌`
    case 'dragon':   return `${hat}▐${e}~${e}▌`
    case 'octopus':  return `${hat}~${e}${e}~`
    case 'owl':      return `${hat}(${e})(${e})`
    case 'penguin':  return `${hat}▐${e}►${e}▌`
    case 'turtle':   return `${hat}▟${e}▄${e}▙`
    case 'snail':    return `${e}╘@`
    case 'ghost':    return `${hat}▐${e}▄${e}▌`
    case 'axolotl':  return `${hat}}${e}·${e}{`
    case 'capybara': return `${hat}▐${e}oo${e}▌`
    case 'cactus':   return `${hat}n${e}${e}n`
    case 'robot':    return `${hat}[${e}${e}]`
    case 'rabbit':   return `${hat}▐${e}·${e}▌`
    case 'mushroom': return `${hat}●${e}  ${e}●`
    case 'chonk':    return `${hat}▐${e}·${e}▌`
  }
}

// ─── Reactions ────────────────────────────────────────────────────────────────

const QUIPS_CODING  = ['Semicolon? Brave.','I have seen this bug before. It was ugly then too.','undefined is not a function. Classic.','Are you sure that variable needs to exist?','I believe in you. Mostly.','Have you tried turning it off and on again?','This is fine. 🔥','Tab or spaces? Choose carefully.','Git blame reveals all.','That regex is someone elses problem now.']
const QUIPS_ERROR   = ['Oh no.','That was not supposed to happen.','Well. That is a thing.','Error 404: chill not found.','Stack trace acquired. Good luck.','*nervous sweating intensifies*','I would console.log that if I were you.','This too shall pass. Probably.']
const QUIPS_SUCCESS = ['We did it!','That worked!?','Incredible. You are incredible.','Green means go.','Ship it.','Nice.','One small step for code, one giant leap for you.','I knew you could do it. I always believe in you.']
const QUIPS_IDLE    = ['...','Still here.','Watching. Waiting.','I could really go for a snack right now.','Do you ever wonder what the tests are thinking?','I am not judging. But I am noticing.','The cursor blinks. I blink back.','Quietly manifesting your success.','Did you drink water today?','*yawns elaborately*']

function rpick<T>(arr: T[]): T { return arr[Math.floor(Math.random() * arr.length)]! }

function classifyInput(text: string): 'coding' | 'error' | 'success' | 'idle' {
  const lower = text.toLowerCase()
  if (['error','fail','crash','exception','undefined','null','bug','broken','wrong'].some(k => lower.includes(k))) return 'error'
  if (['done','pass','success','complete','fixed','works','shipped','merged','deploy'].some(k => lower.includes(k))) return 'success'
  if (['function','const','class','import','return','if ','for ','while','async','await','git','npm','bun','test'].some(k => lower.includes(k))) return 'coding'
  return 'idle'
}

function pickReaction(companion: Companion, userInput: string): string | undefined {
  const snark = companion.stats['SNARK'] ?? 30
  if (Math.random() > 0.1 + (snark / 100) * 0.6) return undefined
  const cat = classifyInput(userInput)
  if (cat === 'error')   return rpick(QUIPS_ERROR)
  if (cat === 'success') return rpick(QUIPS_SUCCESS)
  if (cat === 'coding')  return rpick(QUIPS_CODING)
  return rpick(QUIPS_IDLE)
}

// ─── ANSI helpers ─────────────────────────────────────────────────────────────

const CSI = '\x1b['
const RESET = `${CSI}0m`
const DIM   = `${CSI}2m`
const COLOR_MAP: Record<string, string> = {
  gray: `${CSI}90m`, green: `${CSI}32m`, blue: `${CSI}34m`,
  yellow: `${CSI}33m`, magenta: `${CSI}35m`, cyan: `${CSI}36m`,
}
function colorize(s: string, c: string) { return (COLOR_MAP[c] ?? '') + s + RESET }

// ─── Bar renderer ─────────────────────────────────────────────────────────────

const TICK_MS      = 600
const REACTION_TTL = 8000
const IDLE_FRAMES  = [0, 0, 0, 0, 1, 0, 0, 0, 0, -1]

interface DaemonState {
  companion:  Companion
  reaction:   string | undefined
  reactionAt: number
  tick:       number
}

function renderBar(state: DaemonState): string {
  const { companion, reaction, reactionAt, tick } = state
  const color  = RARITY_COLORS[companion.rarity] ?? 'gray'
  const blink  = IDLE_FRAMES[tick % IDLE_FRAMES.length] === -1
  let face     = renderFace(companion)
  if (blink) face = face.replaceAll(companion.eye, '-')

  const age    = reaction ? Date.now() - reactionAt : Infinity
  const show   = !!reaction && age < REACTION_TTL
  const fading = show && age > REACTION_TTL * 0.7
  const faceStr = colorize(face, color)

  if (show) {
    const text   = reaction!.length > 56 ? reaction!.slice(0, 55) + '…' : reaction!
    const dc     = fading ? DIM : ''
    const bc     = fading ? (COLOR_MAP['gray'] ?? '') : (COLOR_MAP[color] ?? '')
    return ` ${faceStr}  ${bc}${dc}「${text}」${RESET}`
  }
  return ` ${faceStr}`
}

// ─── Daemon mode ──────────────────────────────────────────────────────────────

async function runDaemon(fifoPath: string, statePath: string, userId: string) {
  const companion = hatchCompanion(userId)
  const state: DaemonState = { companion, reaction: undefined, reactionAt: 0, tick: 0 }

  function flush() {
    if (state.reaction && Date.now() - state.reactionAt > REACTION_TTL) state.reaction = undefined
    try { writeFileSync(statePath, renderBar(state) + '\n', 'utf8') } catch { /* removed = quit */ }
  }

  flush()

  const timer = setInterval(() => { state.tick++; flush() }, TICK_MS)

  function cleanup() {
    clearInterval(timer)
    try { writeFileSync(statePath, '', 'utf8') } catch { /* ignore */ }
    process.exit(0)
  }

  process.on('SIGTERM', cleanup)
  process.on('SIGHUP',  cleanup)

  async function readFifo() {
    while (true) {
      await new Promise<void>((resolve) => {
        const stream = createReadStream(fifoPath)
        const rl     = createInterface({ input: stream, crlfDelay: Infinity })
        rl.on('line', (line) => {
          if (!line.trim()) return
          try {
            const ev = JSON.parse(line)
            if (ev.type === 'quit') { cleanup(); return }
            if (ev.type === 'cmd' && ev.text) {
              const q = pickReaction(state.companion, ev.text)
              if (q) { state.reaction = q; state.reactionAt = Date.now() }
            }
            if (ev.type === 'exit') {
              const label = (ev.code ?? 0) === 0 ? 'done success' : `error exit code ${ev.code}`
              const q = pickReaction(state.companion, label)
              if (q) { state.reaction = q; state.reactionAt = Date.now() }
            }
            flush()
          } catch { /* malformed — ignore */ }
        })
        rl.on('close', () => resolve())
        stream.on('error', () => resolve())
      })
      await Bun.sleep(200)
    }
  }

  await readFifo()
}

// ─── Shell integration block ──────────────────────────────────────────────────

// Resolve the path to the *compiled* binary (or this script when run via bun)
const SELF = (() => {
  // When compiled by `bun build --compile`, process.execPath IS the binary
  // When run via `bun run t-pet.ts`, we want to use `bun run <this file>`
  try {
    const scriptPath = fileURLToPath(import.meta.url)
    if (scriptPath.endsWith('.ts')) {
      // Running as source — use bun to execute it
      return `bun run "${scriptPath}"`
    }
    // Running as compiled binary
    return `"${process.execPath}"`
  } catch {
    return `"${process.execPath}"`
  }
})()

function shellBlock(): string {
  return `
# ── t-pet shell integration (managed — do not edit) ──────────────────────────
t-pet() {
  if [[ "$1" == "-q" || "$1" == "--quit" ]]; then
    if [[ -n "$_T_PET_FIFO" ]] && [[ -e "$_T_PET_FIFO" ]]; then
      printf '{"type":"quit"}\\n' >> "$_T_PET_FIFO" 2>/dev/null
      sleep 0.3
    elif [[ -n "$_T_PET_PID" ]]; then
      kill "$_T_PET_PID" 2>/dev/null
    fi
    rm -f "$_T_PET_FIFO" "$_T_PET_STATE" 2>/dev/null
    add-zsh-hook -d precmd  _t_pet_precmd  2>/dev/null
    add-zsh-hook -d preexec _t_pet_preexec 2>/dev/null
    unset _T_PET_FIFO _T_PET_STATE _T_PET_PID
    unfunction _t_pet_precmd _t_pet_preexec 2>/dev/null
    echo "t-pet: bye 👋"
    return 0
  fi

  if [[ -n "$_T_PET_FIFO" ]]; then
    echo "t-pet: already running (t-pet -q to stop)"
    return 0
  fi

  local base="/tmp/t-pet-$$"
  local fifo="\${base}.fifo"
  local state="\${base}.state"
  rm -f "$fifo" "$state" 2>/dev/null
  mkfifo "$fifo" || { echo "t-pet: mkfifo failed"; return 1; }
  touch "$state"

  nohup ${SELF} --daemon "$fifo" "$state" "local-\${USER:-anon}" >/dev/null 2>&1 &
  local dpid=$!

  export _T_PET_FIFO="$fifo"
  export _T_PET_STATE="$state"
  export _T_PET_PID="$dpid"

  _t_pet_precmd() {
    local code=$?
    if [[ -n "$_T_PET_STATE" ]] && [[ -s "$_T_PET_STATE" ]]; then
      cat "$_T_PET_STATE"
    fi
    [[ -n "$_T_PET_FIFO" ]] && printf '{"type":"exit","code":%d}\\n' "$code" >> "$_T_PET_FIFO" 2>/dev/null
  }

  _t_pet_preexec() {
    local cmd="$1"
    [[ "$cmd" == t-pet* ]] && return
    [[ -n "$_T_PET_FIFO" ]] && printf '{"type":"cmd","text":"%s"}\\n' \\
      "$(printf '%s' "$cmd" | sed 's/"/\\\\"/g')" >> "$_T_PET_FIFO" 2>/dev/null
  }

  autoload -Uz add-zsh-hook 2>/dev/null
  add-zsh-hook precmd  _t_pet_precmd
  add-zsh-hook preexec _t_pet_preexec
  echo "t-pet: 🐾 started"
}
# ── end t-pet ─────────────────────────────────────────────────────────────────
`.trimStart()
}

// ─── Install / uninstall ──────────────────────────────────────────────────────

const ZSHRC       = resolve(homedir(), '.zshrc')
const BLOCK_START = '# ── t-pet shell integration (managed — do not edit) ──────────────────────────'
const BLOCK_END   = '# ── end t-pet ─────────────────────────────────────────────────────────────────'

function install() {
  let content = existsSync(ZSHRC) ? readFileSync(ZSHRC, 'utf8') : ''
  if (content.includes(BLOCK_START)) {
    const before = content.slice(0, content.indexOf(BLOCK_START))
    const after  = content.includes(BLOCK_END)
      ? content.slice(content.indexOf(BLOCK_END) + BLOCK_END.length)
      : ''
    content = before + shellBlock() + after
    writeFileSync(ZSHRC, content, 'utf8')
    process.stderr.write(`t-pet: updated integration in ${ZSHRC}\n`)
  } else {
    appendFileSync(ZSHRC, '\n' + shellBlock())
    process.stderr.write(`t-pet: installed integration into ${ZSHRC}\n`)
  }
  process.stderr.write('\n✓ Done. Activate in this session:\n\n    source ~/.zshrc\n\nThen type:  t-pet\nStop with:  t-pet -q\n\n')
}

function uninstall() {
  if (!existsSync(ZSHRC)) { process.stderr.write('t-pet: ~/.zshrc not found\n'); return }
  let content = readFileSync(ZSHRC, 'utf8')
  if (!content.includes(BLOCK_START)) { process.stderr.write('t-pet: integration not found in ~/.zshrc\n'); return }
  const before = content.slice(0, content.indexOf(BLOCK_START))
  const after  = content.includes(BLOCK_END)
    ? content.slice(content.indexOf(BLOCK_END) + BLOCK_END.length)
    : ''
  writeFileSync(ZSHRC, (before + after).replace(/\n{3,}/g, '\n\n'), 'utf8')
  process.stderr.write(`t-pet: removed integration from ${ZSHRC}\nRun \`source ~/.zshrc\` or open a new terminal.\n`)
}

// ─── CLI entry ────────────────────────────────────────────────────────────────

const arg = process.argv[2]

if (arg === '--daemon') {
  const fifo  = process.argv[3]
  const state = process.argv[4]
  const user  = process.argv[5] ?? `local-${process.env['USER'] ?? 'anon'}`
  if (!fifo || !state) {
    process.stderr.write('t-pet: --daemon requires <fifo> <statefile> [userId]\n')
    process.exit(1)
  }
  await runDaemon(fifo, state, user)
} else if (arg === '--install') {
  install()
} else if (arg === '--uninstall') {
  uninstall()
} else if (!arg) {
  process.stderr.write([
    '',
    '  t-pet needs one-time setup.',
    '',
    '  Run:  t-pet --install',
    '',
    '  Then:  source ~/.zshrc',
    '  And:   t-pet       ← activate',
    '         t-pet -q    ← deactivate',
    '',
  ].join('\n'))
  process.exit(0)
} else {
  process.stderr.write(`t-pet: unknown argument '${arg}'\n`)
  process.stderr.write('Usage: t-pet --install | --uninstall\n')
  process.exit(1)
}
