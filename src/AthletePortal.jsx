import { useState, useEffect, useRef } from 'react'
import { sb } from './supabaseClient'
import {
  getTemplate, TEMPLATE_ID, loadAthletePRs, loadTests,
  weightText, syncTargetFor, dayLabel, getPR, loadAllTimeBest, beatsBest,
} from './programEngine'
import { loadVideos, videoKey, videoPlayer } from './videos'
import { withLoad } from './loadParse'

// ---- theme (matches Wilmington Strength) ----
const NAVY = '#0a1628'
const CARD = '#0f2035'
const CARD2 = '#132a45'
const ACCENT = '#00d4ff'
const OK = '#00ff88'
const MUTED = '#5b7a9c'
const TEXT = '#e8f1fb'
const BORDER = '#1d3350'

const lsGet = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v } catch { return d } }
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)) } catch {} }
// unit conversion (results/maxes are stored in lbs; display/entry can be kg)
const LB_PER_KG = 2.2046
const toKg = (lbs) => Math.round(lbs / LB_PER_KG * 2) / 2   // nearest 0.5 kg
const toLbs = (kg) => Math.round(kg * LB_PER_KG)
// ---- per-set units ----
// Each logged weight remembers the unit it was typed in (workout_logs.unit = 'kg' | 'lb').
// The number itself is stored exactly as typed; it is only converted for display.
// Sets logged before units were saved have no unit: they show as typed, never converted.
const isNum = (v) => hasVal(v) && !isNaN(Number(v))
const unitOf = (useKg) => (useKg ? 'kg' : 'lb')
const showVal = (e, useKg) => {
  if (!e) return ''
  const v = e.value ?? ''
  const cur = unitOf(useKg)
  if ((e.unit !== 'kg' && e.unit !== 'lb') || e.unit === cur || !isNum(v)) return v
  return String(cur === 'kg' ? toKg(Number(v)) : toLbs(Number(v)))
}
// Is the number logged for this exercise a weight (so lb/kg applies)? Times, heights,
// distances and plain rep counts are not, and must never be converted.
const NOT_A_WEIGHT = /\b(fly|flies|sprints?|jumps?|bounds?|hops?|vertical|rsi|100 ?m|bike|shuttles?|run|runs|tempo|hurdles?|float|starts?|push ?ups?|chin ?ups?|pull ?ups?|dips?|toes to bar|dragon flag|leg raises?|planks?|nordic|rollouts?)\b/
const isWeightEx = (name, sync, lx, tests) => {
  if (sync && sync.unit !== 'lbs') return false                 // timed / measured tests
  if ([].concat(lx?.prKey || []).some(k => tests[k]?.unit === 'lbs')) return true   // a tested barbell lift
  const n = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
  if (/\bweighted\b/.test(n)) return true
  return !NOT_A_WEIGHT.test(n)
}
const today = () => new Date().toISOString().slice(0, 10)
const logKey = (b, w, d, ei, si) => `${b}-${w}-${d}-${ei}-${si}`
const noteKey = (b, w, d, ei) => `${b}-${w}-${d}-${ei}`
const editKey = (b, d, ei, field) => `${b}-${d}-${ei}-${field}`
const hasVal = (v) => v != null && String(v).trim() !== ''
// Mirror the tracking app: feet-inches tests are stored as TOTAL INCHES.
const formatFeetInches = (totalInches) => {
  if (totalInches == null || isNaN(totalInches)) return '-'
  const ft = Math.floor(totalInches / 12)
  let inches = Math.round((totalInches % 12) * 10) / 10
  if (inches >= 12) return `${ft + 1}'0"`
  const inchStr = Number.isInteger(inches) ? String(inches) : inches.toFixed(1)
  return `${ft}'${inchStr}"`
}

// ---- date helpers (athlete calendar) ----
const MON3 = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const DOW1 = ['S', 'M', 'T', 'W', 'T', 'F', 'S']
const WD = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 }
const fmtYmd = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x }
const mondayOf = (d) => { const x = new Date(d); return addDays(x, -((x.getDay() + 6) % 7)) }
const parseYmd = (s) => (s ? new Date(s + 'T00:00:00') : new Date())
const DOW3 = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const shortDate = (d) => `${DOW3[d.getDay()]} ${MON3[d.getMonth()]} ${d.getDate()}`
const weekdayOffset = (header, fi) => { const m = String(header || '').toLowerCase().match(/sunday|monday|tuesday|wednesday|thursday|friday|saturday/); return m ? (WD[m[0]] + 6) % 7 : Math.min(Math.max(fi, 0), 6) }

function templateSetCount(ex) {
  const n = parseInt(ex.sets)
  if (!n || isNaN(n)) return 0
  return Math.min(n, 12)
}
const isLoggable = (ex) => ex.series !== 'WU' && templateSetCount(ex) > 0
const MAX_SETS = 15

export default function AthletePortal({ athlete, onLogout, preview = false, exitLabel }) {
  // No default program: an athlete only ever sees their OWN assignment. (This used
  // to fall back to the coach's program when the assignment failed to load.)
  const [templateId, setTemplateId] = useState(null)
  const [loadState, setLoadState] = useState('loading') // loading | ok | none | error
  const [reload, setReload] = useState(0)
  const [programObj, setProgramObj] = useState(null)   // coach-edited per-athlete program
  const [startDate, setStartDate] = useState('')
  const tmpl = programObj || (templateId ? getTemplate(templateId) : null)
  const blocks = tmpl ? Object.keys(tmpl.blocks).map(Number).sort((a, b) => a - b) : []
  const weeks = tmpl?.weeks || 3
  const days = tmpl?.days || []

  const [prs, setPrs] = useState({})
  const [tests, setTests] = useState({})
  const [videos, setVideos] = useState({}) // videoKey(exercise name) -> demo video url
  const [logs, setLogs] = useState({})     // logKey -> { value }  (key present => set exists)
  const [notes, setNotes] = useState({})   // noteKey -> text  (per-exercise free-text note)
  const [noteNames, setNoteNames] = useState({}) // noteKey -> exercise name the note was written on
  const [aEdits, setAEdits] = useState({}) // editKey -> value  (athlete overrides, e.g. swapped exercise)
  const [block, setBlock] = useState(() => preview ? 1 : lsGet('ws_ap_block', blocks[0] || 1))
  const [week, setWeek] = useState(() => preview ? 1 : lsGet('ws_ap_week', 1))
  const [dayKey, setDayKey] = useState(() => preview ? 'dayA' : lsGet('ws_ap_day', days[0] || 'dayA'))
  const [useKg, setUseKg] = useState(() => lsGet('ws_ap_kg', false))
  const [ready, setReady] = useState(false)
  const [needsSetup, setNeedsSetup] = useState(false)
  const [toast, setToast] = useState(null)
  const timers = useRef({})
  const stripRef = useRef(null)

  useEffect(() => { if (!preview) lsSet('ws_ap_block', block) }, [block])
  useEffect(() => { if (!preview) lsSet('ws_ap_week', week) }, [week])
  useEffect(() => { if (!preview) lsSet('ws_ap_day', dayKey) }, [dayKey])
  useEffect(() => { lsSet('ws_ap_kg', useKg) }, [useKg])
  useEffect(() => {
    const el = stripRef.current?.querySelector('[data-sel="1"]')
    if (el) el.scrollIntoView({ inline: 'center', block: 'nearest' })
  }, [block, dayKey, ready])

  useEffect(() => {
    let alive = true
    ;(async () => {
      // resolve the athlete's active assignment -> which program to show
      setLoadState('loading')
      let asn = null, asnErr = null
      for (let attempt = 0; attempt < 3 && alive; attempt++) {
        try {
          const r = await sb.from('assignments').select('template,program_json,start_date')
            .eq('athlete_id', athlete.id).eq('active', true)
            .order('created_at', { ascending: false }).limit(1)
          asn = r.data; asnErr = r.error
        } catch (e) { asn = null; asnErr = e }
        if (!asnErr) break
        await new Promise(res => setTimeout(res, 800 * (attempt + 1)))
      }
      if (!alive) return
      if (asnErr) { setLoadState('error'); return }
      if (!asn || !asn[0]) { setLoadState('none'); return }
      let tid = asn[0].template || `athlete_${athlete.id}`
      let pj = null, sd = ''
      {
        if (asn[0].program_json && asn[0].program_json.blocks) { pj = asn[0].program_json; setProgramObj(pj) }
        sd = asn[0].start_date || ''
        setStartDate(sd)
      }
      if (!pj && !getTemplate(tid)) { setLoadState('none'); return }
      setTemplateId(tid)
      setLoadState('ok')
      // default the view to today's session (or the current week) — TrainHeroic style
      const prog = pj || getTemplate(tid)
      if (prog?.blocks) {
        const w1 = mondayOf(parseYmd(sd || fmtYmd(mondayOf(new Date()))))
        const dys = prog.days || []
        const tstr = fmtYmd(new Date())
        let sel = null
        Object.keys(prog.blocks).forEach(w => dys.forEach(d => {
          const s = prog.blocks[w][d]; if (!s) return
          const dt = addDays(w1, (parseInt(w) - 1) * 7 + weekdayOffset(s.header, dys.indexOf(d)))
          if (fmtYmd(dt) === tstr) sel = { w: parseInt(w), d }
        }))
        if (sel) { setBlock(sel.w); setDayKey(sel.d) }
        else {
          const wi = Math.floor((mondayOf(new Date()).getTime() - w1.getTime()) / (7 * 86400000)) + 1
          if (prog.blocks[String(wi)]) { setBlock(wi); setDayKey(dys[0] || 'dayA') }
        }
      }
      const [p, t, v] = await Promise.all([loadAthletePRs(athlete.id), loadTests(), loadVideos(sb)])
      if (!alive) return
      setPrs(p); setTests(t); setVideos(v)
      await Promise.all([refreshLogs(tid), refreshEdits(tid), refreshNotes(tid)])
      if (alive) setReady(true)
    })()
    return () => { alive = false }
  }, [athlete.id, reload])

  async function refreshLogs(tid = templateId) {
    const { data, error } = await sb.from('workout_logs').select('*')
      .eq('athlete_id', athlete.id).eq('template', tid)
    if (error) { setNeedsSetup(true); return }
    const m = {}
    data.forEach(r => { m[logKey(r.block, r.week, r.day, r.ex_index, r.set_index)] = { value: r.value, ex_name: r.ex_name, unit: r.unit || null } })
    setLogs(m)
  }

  async function refreshEdits(tid = templateId) {
    const { data, error } = await sb.from('athlete_program_edits').select('*')
      .eq('athlete_id', athlete.id).eq('template', tid)
    if (error) return
    const m = {}
    data.forEach(r => { m[editKey(r.block, r.day, r.ex_index, r.field)] = r.value })
    setAEdits(m)
  }

  async function refreshNotes(tid = templateId) {
    const { data, error } = await sb.from('workout_notes').select('*')
      .eq('athlete_id', athlete.id).eq('template', tid)
    if (error) return
    const m = {}, nm = {}
    data.forEach(r => {
      const k = noteKey(r.block, r.week, r.day, r.ex_index)
      m[k] = r.note ?? ''
      nm[k] = r.ex_name || ''
    })
    setNotes(m)
    setNoteNames(nm)
  }

  // coach preview is read-only: nothing typed or tapped is written to the athlete's record
  const blocked = () => { if (preview) flash('Preview only, nothing is saved', 'err'); return preview }

  function saveNote(exIdx, ex, text) {
    if (blocked()) return
    const k = noteKey(block, week, dayKey, exIdx)
    setNotes(prev => ({ ...prev, [k]: text }))
    setNoteNames(prev => ({ ...prev, [k]: effName(exIdx, ex) }))
    clearTimeout(timers.current['n' + k])
    timers.current['n' + k] = setTimeout(async () => {
      if (hasVal(text)) {
        const { error } = await sb.from('workout_notes').upsert({
          athlete_id: athlete.id, template: templateId,
          block, week, day: dayKey, ex_index: exIdx, ex_name: effName(exIdx, ex),
          note: text, updated_at: new Date().toISOString(),
        }, { onConflict: 'athlete_id,template,block,week,day,ex_index' })
        if (error) setNeedsSetup(true)
      } else {
        await sb.from('workout_notes').delete()
          .eq('athlete_id', athlete.id).eq('template', templateId)
          .eq('block', block).eq('week', week).eq('day', dayKey).eq('ex_index', exIdx)
      }
    }, 700)
  }

  const flash = (msg, kind = 'ok') => { setToast({ msg, kind }); setTimeout(() => setToast(null), 2600) }

  // effective exercise name (athlete swap wins over template)
  const effName = (exIdx, ex) => aEdits[editKey(block, dayKey, exIdx, 'exercise')] ?? ex.exercise

  function upsertRow(exIdx, ex, setIdx, value, unit) {
    const row = {
      athlete_id: athlete.id, template: templateId,
      block, week, day: dayKey, ex_index: exIdx, ex_name: effName(exIdx, ex),
      set_index: setIdx, value: hasVal(value) ? String(value) : null,
      unit: unit || null,
      logged_at: new Date().toISOString(),
    }
    return sb.from('workout_logs').upsert(row, { onConflict: 'athlete_id,template,block,week,day,ex_index,set_index' })
  }

  // isWeight: the number is a weight, so remember which unit (lb/kg) it was typed in
  function saveSet(exIdx, ex, setIdx, raw, isWeight) {
    if (blocked()) return
    const k = logKey(block, week, dayKey, exIdx, setIdx)
    const unit = isWeight && isNum(raw) ? unitOf(useKg) : null
    setLogs(prev => ({ ...prev, [k]: { value: raw, ex_name: effName(exIdx, ex), unit } }))
    clearTimeout(timers.current[k])
    timers.current[k] = setTimeout(async () => {
      const { error } = await upsertRow(exIdx, ex, setIdx, raw, unit)
      if (error) setNeedsSetup(true)
    }, 700)
  }

  // Persist how many set boxes this exercise shows (defaults to the prescription).
  async function saveSetCount(exIdx, n) {
    const k = editKey(block, dayKey, exIdx, 'sets')
    setAEdits(prev => ({ ...prev, [k]: String(n) }))
    const { error } = await sb.from('athlete_program_edits').upsert({
      athlete_id: athlete.id, template: templateId, block, day: dayKey,
      ex_index: exIdx, field: 'sets', value: String(n), updated_at: new Date().toISOString(),
    }, { onConflict: 'athlete_id,template,block,day,ex_index,field' })
    if (error) flash('Set count didn’t save: ' + error.message, 'err')
  }

  async function addSet(exIdx, ex) {
    if (blocked()) return
    const cur = displayCount(exIdx, ex, effName(exIdx, ex))
    if (cur >= MAX_SETS) return
    await saveSetCount(exIdx, cur + 1)
  }

  async function removeSet(exIdx, ex) {
    if (blocked()) return
    const cur = displayCount(exIdx, ex, effName(exIdx, ex))
    if (cur <= 1) return
    const s = cur - 1
    // drop any value logged in the set being removed so it doesn't linger
    const k = logKey(block, week, dayKey, exIdx, s)
    setLogs(prev => { const n = { ...prev }; delete n[k]; return n })
    clearTimeout(timers.current[k])
    await sb.from('workout_logs').delete()
      .eq('athlete_id', athlete.id).eq('template', templateId)
      .eq('block', block).eq('week', week).eq('day', dayKey)
      .eq('ex_index', exIdx).eq('set_index', s)
    await saveSetCount(exIdx, cur - 1)
  }

  async function swapExercise(exIdx, ex, newName) {
    if (blocked()) return
    const k = editKey(block, dayKey, exIdx, 'exercise')
    const trimmed = (newName || '').trim()
    if (!trimmed || trimmed === ex.exercise) {   // revert to template
      setAEdits(prev => { const n = { ...prev }; delete n[k]; return n })
      await sb.from('athlete_program_edits').delete()
        .eq('athlete_id', athlete.id).eq('template', templateId)
        .eq('block', block).eq('day', dayKey).eq('ex_index', exIdx).eq('field', 'exercise')
      return
    }
    setAEdits(prev => ({ ...prev, [k]: trimmed }))
    const { error } = await sb.from('athlete_program_edits').upsert({
      athlete_id: athlete.id, template: templateId, block, day: dayKey,
      ex_index: exIdx, field: 'exercise', value: trimmed, updated_at: new Date().toISOString(),
    }, { onConflict: 'athlete_id,template,block,day,ex_index,field' })
    if (error) flash('Swap didn’t save: ' + error.message, 'err')
  }

  // ---- derived helpers ----
  const chron = (b, w) => (b - 1) * weeks + w

  const displayCount = (exIdx, ex, name) => {
    let maxIdx = -1   // highest set index that actually holds a logged value (never hide data)
    const nm = (name || '').toLowerCase()
    const pref = `${block}-${week}-${dayKey}-${exIdx}-`
    for (const key of Object.keys(logs)) {
      if (key.startsWith(pref)) {
        const e = logs[key]
        if (nm && e.ex_name && e.ex_name.toLowerCase() !== nm) continue   // ignore logs that belong to a different exercise at this slot
        if (!hasVal(e.value)) continue
        const s = parseInt(key.slice(pref.length))
        if (!isNaN(s) && s > maxIdx) maxIdx = s
      }
    }
    // athlete's explicit set-count override (lets them add above / drop below the prescription)
    const ov = parseInt(aEdits[editKey(block, dayKey, exIdx, 'sets')])
    const base = !isNaN(ov) ? ov : templateSetCount(ex)
    return Math.max(base, maxIdx + 1)
  }

  const valsAt = (b, w, d, exIdx, count, name) => {
    const nm = (name || '').toLowerCase()
    return Array.from({ length: count }, (_, s) => {
      const e = logs[logKey(b, w, d, exIdx, s)]
      if (!e) return ''
      if (nm && e.ex_name && e.ex_name.toLowerCase() !== nm) return ''   // this log belongs to a different exercise
      return showVal(e, useKg)   // shown in the unit the athlete is viewing
    })
  }

  const dayLogged = (b, w, d) => {
    const pref = `${b}-${w}-${d}-`
    return Object.entries(logs).some(([k, v]) => k.startsWith(pref) && hasVal(v?.value))
  }
  // day-complete indicator that only counts logs belonging to the day's current exercises (by name)
  const daySessionDone = (w, d) => {
    const exs = tmpl.blocks[w]?.[d]?.exercises || []
    return exs.some((e, ei) => {
      if (e.series === 'WU') return false
      const nm = (aEdits[editKey(w, d, ei, 'exercise')] ?? e.exercise ?? '').toLowerCase()
      const pref = `${w}-${week}-${d}-${ei}-`
      return Object.entries(logs).some(([k, v]) => k.startsWith(pref) && hasVal(v?.value) && (v.ex_name || '').toLowerCase() === nm)
    })
  }

  // "Last time" matched by EXERCISE NAME (not position) — the most recent prior
  // session where an exercise with this name has logged values.
  const chronKey = (b, d) => b * 100 + Math.max(0, days.indexOf(d))
  const lastTimeByName = (name) => {
    if (!name) return null
    const cur = chronKey(block, dayKey)
    const groups = {}   // "b-day-ei" -> { chron, name, vals:{setIdx:value} }
    Object.entries(logs).forEach(([k, v]) => {
      const p = k.split('-')            // [b, w, day, ei, si]
      const b = parseInt(p[0]), d = p[2], ei = p[3], si = parseInt(p[4])
      const gk = `${b}-${d}-${ei}`
      if (!groups[gk]) groups[gk] = { chron: chronKey(b, d), b, d, ei: parseInt(ei), name: v.ex_name || '', vals: {} }
      if (hasVal(v.value)) groups[gk].vals[si] = v
    })
    let best = null, bestChron = -1
    const target = name.toLowerCase()
    Object.values(groups).forEach(g => {
      if (g.chron < cur && (g.name || '').toLowerCase() === target && Object.keys(g.vals).length && g.chron > bestChron) {
        best = g; bestChron = g.chron
      }
    })
    if (!best) return null
    // converted to the unit currently being viewed; flipping lb/kg re-renders this
    const sets = Object.keys(best.vals).map(Number).sort((a, b) => a - b).map(k => best.vals[k])
    const nums = sets.filter(e => isNum(e.value))
    const out = sets.map(e => showVal(e, useKg)).filter(hasVal)
    // label the unit only when every number in that session has a known unit
    out.unit = nums.length && nums.every(e => e.unit === 'kg' || e.unit === 'lb') ? unitOf(useKg) : ''
    // what was prescribed that day (sets x reps), so "185 · 195 · 195" has its reps next to it
    const pex = tmpl.blocks[best.b]?.[best.d]?.exercises?.[best.ei] || {}
    out.reps = hasVal(pex.reps) ? String(pex.reps).trim() : ''
    out.sets = hasVal(pex.sets) ? String(pex.sets).trim() : ''
    out.date = shortDate(dateOf(best.b, best.d))
    return out
  }

  // The most recent note written on this exercise (by name) in an EARLIER session,
  // so last week's "missed 94" shows up when the athlete opens this week's session.
  // Only notes from this week or last week count: an old note ("only 6 reps last set"
  // from two months ago) is no longer useful context. Returned with its date.
  const lastNoteByName = (name) => {
    if (!name) return null
    const cur = chronKey(block, dayKey)
    const target = name.toLowerCase()
    let best = null, bestChron = -1
    Object.entries(notes).forEach(([k, text]) => {
      if (!hasVal(text) || (noteNames[k] || '').toLowerCase() !== target) return
      const p = k.split('-')            // [b, w, day, ei]
      const nb = parseInt(p[0])
      if (nb < block - 1) return        // older than last week
      const c = chronKey(nb, p[2])
      if (c < cur && c > bestChron) { best = { text: text.trim(), date: shortDate(dateOf(nb, p[2])) }; bestChron = c }
    })
    return best
  }

  async function logToTesting(exIdx, ex) {
    if (blocked()) return
    const target = syncTargetFor({ ...ex, exercise: effName(exIdx, ex) }, tests)
    if (!target) return
    const nm = effName(exIdx, ex)
    const count = displayCount(exIdx, ex, nm)
    const vals = valsAt(block, week, dayKey, exIdx, count, nm).map(v => parseFloat(v)).filter(n => !isNaN(n))
    const bestOfSets = vals.length ? (target.better === 'lower' ? Math.min(...vals) : Math.max(...vals)) : null

    const td = tests[target.test_id] || {}
    const isWeight = target.unit === 'lbs'
    const uHint = (useKg && isWeight) ? ' (kg)' : ''
    let best
    if (td.feet_inches) {
      // Same entry as the tracking app: collect feet + inches, store TOTAL INCHES.
      const fStr = window.prompt(`${target.label} — feet:`, '')
      if (fStr == null) return
      const iStr = window.prompt(`${target.label} — inches:`, '')
      if (iStr == null) return
      const f = parseFloat(fStr) || 0
      const inch = parseFloat(iStr) || 0
      best = f * 12 + inch
      if (!(best > 0)) { flash('Enter feet/inches first', 'err'); return }
    } else if (target.isMax) {
      // Working sets are usually submaximal — prompt (prefilled with best set) so
      // Matt confirms the actual max before it hits the testing record.
      const typed = window.prompt(target.prompt + uHint + ':', bestOfSets != null ? String(bestOfSets) : '')
      if (typed == null) return
      best = parseFloat(typed)
    } else if (bestOfSets != null) {
      best = bestOfSets
    } else {
      const typed = window.prompt(target.prompt + uHint + ':')
      if (typed == null) return
      best = parseFloat(typed)
    }
    if (isNaN(best)) { flash('Enter a number first', 'err'); return }

    // weight tests store lbs; if the athlete entered kg, convert for the record
    const bestLbs = (useKg && isWeight) ? toLbs(best) : best
    let converted = bestLbs
    if (target.test_id === 'max_velocity') converted = Math.round((20.45 / best) * 100) / 100

    const { best: allTime, error: bestErr } = await loadAllTimeBest(athlete.id, target.test_id, target.better)
    if (bestErr) { flash('Log failed: ' + bestErr.message, 'err'); return }
    const isPr = beatsBest(converted, allTime, target.better)

    const label = target.test_id === 'max_velocity' ? `${best}s → ${converted} MPH`
      : td.feet_inches ? formatFeetInches(best)
      : (useKg && isWeight) ? `${best} kg (${bestLbs} lb)`
      : `${best} ${target.unit}`
    const verb = target.isMax ? 'max' : 'result'
    if (!window.confirm(`Log ${target.label} ${verb}:\n${label}${isPr ? '  (NEW PR!)' : ''}\n\nWrite to your performance record?`)) return

    const { error } = await sb.from('results').insert({
      athlete_id: athlete.id, test_id: target.test_id, test_date: today(),
      raw_value: bestLbs, converted_value: converted, unit: target.unit, is_pr: isPr,
    })
    if (error) { flash('Log failed: ' + error.message, 'err'); return }
    setPrs(prev => ({ ...prev, [target.test_id]: converted }))
    flash(`${target.label} logged${isPr ? ' — new PR! 🎉' : ''}`)
  }

  // Add / update a lift max from the "Your maxes" card (writes to the testing record,
  // same as the tracking app) so every %-based weight range fills in.
  async function logMax(testId) {
    if (blocked()) return
    const td = tests[testId] || {}
    const cur = prs[testId]
    const typed = window.prompt(`${td.name || testId} max (${useKg ? 'kg' : 'lb'}):`, cur != null ? String(useKg ? toKg(cur) : cur) : '')
    if (typed == null) return
    const n = parseFloat(typed)
    if (isNaN(n) || n <= 0) { flash('Enter a number first', 'err'); return }
    const lbs = useKg ? toLbs(n) : n
    if (cur != null && lbs === cur) return
    const { best: allTime, error: bestErr } = await loadAllTimeBest(athlete.id, testId)
    if (bestErr) { flash('Max didn’t save: ' + bestErr.message, 'err'); return }
    const { error } = await sb.from('results').insert({
      athlete_id: athlete.id, test_id: testId, test_date: today(),
      raw_value: lbs, converted_value: lbs, unit: 'lbs', is_pr: beatsBest(lbs, allTime),
    })
    if (error) { flash('Max didn’t save: ' + error.message, 'err'); return }
    setPrs(prev => ({ ...prev, [testId]: lbs }))
    flash(`${td.name || testId} max saved`)
  }

  if (loadState !== 'ok' || !tmpl) return (
    <Shell onLogout={onLogout} athlete={athlete} title="Wilmington Strength" preview={preview} exitLabel={exitLabel}>
      <div style={{ color: MUTED, padding: '30px 6px', fontSize: 15, lineHeight: 1.5 }}>
        {loadState === 'loading' && 'Loading your program…'}
        {loadState === 'error' && (<>
          <div style={{ color: TEXT, fontWeight: 800, marginBottom: 6 }}>Couldn’t load your program.</div>
          Check your connection and try again.
          <div><button onClick={() => setReload(n => n + 1)} style={{ marginTop: 14, padding: '10px 16px', borderRadius: 10, border: 'none', background: ACCENT, color: NAVY, fontFamily: 'inherit', fontWeight: 900, fontSize: 15, cursor: 'pointer' }}>Try again</button></div>
        </>)}
        {(loadState === 'none' || (loadState === 'ok' && !tmpl)) && (<>
          <div style={{ color: TEXT, fontWeight: 800, marginBottom: 6 }}>No program assigned yet.</div>
          You’re logged in as {athlete.first_name} {athlete.last_name}. If that’s not you, log out and use your own email. Otherwise check with Coach Matt.
        </>)}
      </div>
    </Shell>
  )

  // lifts whose max drives a %-based weight somewhere in this program (shown up top, like the printed sheet)
  const maxLifts = []
  blocks.forEach(b => days.forEach(d => (tmpl.blocks[b]?.[d]?.exercises || []).forEach(ex => {
    const lx = withLoad(ex, tests)
    if (!lx.pct || !lx.prKey) return
    ;[].concat(lx.prKey).forEach(k => { if (tests[k]?.unit === 'lbs' && !maxLifts.includes(k)) maxLifts.push(k) })
  })))

  const bd = tmpl.blocks[block] || {}
  const exercises = bd[dayKey]?.exercises || []
  const { dow, focus } = dayLabel(tmpl, block, dayKey)

  const loggables = exercises.filter(isLoggable)
  const doneCount = loggables.filter(ex => {
    const exIdx = exercises.indexOf(ex)
    const nm = effName(exIdx, ex)
    return valsAt(block, week, dayKey, exIdx, displayCount(exIdx, ex, nm), nm).some(hasVal)
  }).length
  const pct = loggables.length ? Math.round((doneCount / loggables.length) * 100) : 0

  // ---- dated calendar strip ----
  const week1Monday = mondayOf(parseYmd(startDate || fmtYmd(mondayOf(new Date()))))
  const dateOf = (w, d) => addDays(week1Monday, (w - 1) * 7 + weekdayOffset(tmpl.blocks[w]?.[d]?.header, days.indexOf(d)))
  const dateMap = {}
  blocks.forEach(w => days.forEach(d => { if (tmpl.blocks[w]?.[d]) dateMap[fmtYmd(dateOf(w, d))] = { w, d } }))
  const selYmd = fmtYmd(dateOf(block, dayKey))
  const selDateObj = parseYmd(selYmd)
  const monthLabel = `${MON3[selDateObj.getMonth()]} '${String(selDateObj.getFullYear()).slice(2)}`
  const stripDays = []
  const stripEnd = addDays(week1Monday, blocks.length * 7 - 1)
  for (let dt = new Date(week1Monday); dt <= stripEnd; dt = addDays(dt, 1)) stripDays.push(new Date(dt))
  const goToday = () => { const info = dateMap[today()]; if (info) { setBlock(info.w); setDayKey(info.d) } }

  return (
    <Shell onLogout={onLogout} athlete={athlete} title={tmpl?.label} preview={preview} exitLabel={exitLabel}>
      {toast && (
        <div style={{ position: 'fixed', top: 12, left: 12, right: 12, zIndex: 50, background: toast.kind === 'err' ? '#3a1220' : '#0c3', color: '#fff', padding: '12px 14px', borderRadius: 10, fontWeight: 700, textAlign: 'center', boxShadow: '0 6px 24px rgba(0,0,0,.4)' }}>{toast.msg}</div>
      )}

      {needsSetup && (
        <div style={{ background: '#3a2a12', border: '1px solid #a76', color: '#ffd9a0', padding: 12, borderRadius: 10, margin: '0 0 14px', fontSize: 13 }}>
          Logging isn’t saving — check your connection.
        </div>
      )}

      {tmpl?.note && (
        <div style={{ background: CARD2, border: `1px solid ${BORDER}`, borderLeft: `3px solid ${ACCENT}`, color: TEXT, padding: '10px 12px', borderRadius: 10, margin: '0 0 12px', fontSize: 12.5, lineHeight: 1.45 }}>
          {tmpl.note}
        </div>
      )}

      {ready && maxLifts.length > 0 && (
        <div style={{ background: CARD, border: `1px solid ${BORDER}`, borderRadius: 12, padding: '10px 12px', margin: '0 0 12px' }}>
          <div style={{ color: MUTED, fontSize: 10, fontWeight: 800, letterSpacing: 1, marginBottom: 8 }}>YOUR MAXES</div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {maxLifts.map(k => {
              const v = getPR(prs, k)
              return (
                <button key={k} onClick={() => logMax(k)} title="Tap to update" style={{
                  flex: '1 1 96px', background: CARD2, border: `1px solid ${v != null ? BORDER : ACCENT}`, borderRadius: 10,
                  padding: '7px 8px', cursor: 'pointer', fontFamily: 'inherit', textAlign: 'center',
                }}>
                  <div style={{ color: MUTED, fontSize: 10, fontWeight: 800 }}>{tests[k].name}</div>
                  <div style={{ color: v != null ? TEXT : ACCENT, fontWeight: 900, fontSize: v != null ? 16 : 13, marginTop: 2 }}>
                    {v != null ? (useKg ? `${toKg(v)} kg` : `${v} lb`) : '＋ Add max'}
                  </div>
                </button>
              )
            })}
          </div>
          <div style={{ color: MUTED, fontSize: 10.5, marginTop: 7 }}>Your weight ranges come from these. Tap one to add or update it.</div>
        </div>
      )}

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
        <div style={{ color: TEXT, fontWeight: 900, fontSize: 18 }}>{monthLabel}</div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button onClick={() => setUseKg(k => !k)} style={{ background: useKg ? ACCENT : CARD2, border: `1px solid ${BORDER}`, color: useKg ? NAVY : ACCENT, borderRadius: 20, padding: '5px 12px', fontFamily: 'inherit', fontWeight: 800, fontSize: 12, cursor: 'pointer' }}>{useKg ? 'kg' : 'lb'} ⇄</button>
          <button onClick={goToday} style={{ background: CARD2, border: `1px solid ${BORDER}`, color: ACCENT, borderRadius: 20, padding: '5px 14px', fontFamily: 'inherit', fontWeight: 800, fontSize: 12, cursor: 'pointer' }}>Today</button>
        </div>
      </div>

      <div ref={stripRef} style={{ display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 8, marginBottom: 10 }}>
        {stripDays.map((dt, i) => {
          const y = fmtYmd(dt)
          const info = dateMap[y]
          const isSel = y === selYmd
          const isToday = y === today()
          const logged = info && daySessionDone(info.w, info.d)
          return (
            <button key={i} data-sel={isSel ? '1' : undefined}
              onClick={() => { if (info) { setBlock(info.w); setDayKey(info.d) } }}
              style={{
                flex: '0 0 auto', width: 46, padding: '6px 0', borderRadius: 12, border: isToday && !isSel ? `1px solid ${ACCENT}` : '1px solid transparent', cursor: info ? 'pointer' : 'default',
                background: isSel ? ACCENT : CARD2, color: isSel ? NAVY : (info ? TEXT : MUTED), opacity: info ? 1 : .55,
                fontFamily: 'inherit', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3,
              }}>
              <span style={{ fontSize: 9, fontWeight: 800 }}>{DOW1[dt.getDay()]}</span>
              <span style={{ fontSize: 15, fontWeight: 900 }}>{dt.getDate()}</span>
              <span style={{ width: 5, height: 5, borderRadius: 5, background: info ? (logged ? OK : (isSel ? NAVY : ACCENT)) : 'transparent' }} />
            </button>
          )
        })}
      </div>

      {/* day chips — switch which day's session you're doing (e.g. do Tuesday's workout today) */}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
        {days.filter(d => bd[d]).map(d => {
          const hdr = bd[d]?.header || d
          const short = (hdr.split('—')[0].trim() || d).slice(0, 3)
          const sel = d === dayKey
          return (
            <button key={d} onClick={() => setDayKey(d)} style={{
              flex: '0 0 auto', padding: '6px 12px', borderRadius: 18, cursor: 'pointer', fontFamily: 'inherit', fontWeight: 800, fontSize: 12,
              border: `1px solid ${sel ? ACCENT : BORDER}`, background: sel ? ACCENT : CARD2, color: sel ? NAVY : TEXT,
            }}>{short}</button>
          )
        })}
      </div>

      <div style={{ color: TEXT, fontWeight: 900, fontSize: 20, marginTop: 4 }}>{dow}</div>
      {focus && <div style={{ color: ACCENT, fontSize: 12, fontWeight: 700, marginBottom: 10, textTransform: 'uppercase', letterSpacing: 1 }}>{focus}</div>}

      {loggables.length > 0 && (
        <div style={{ marginBottom: 16 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', color: MUTED, fontSize: 11, fontWeight: 800, marginBottom: 4 }}>
            <span>{doneCount} / {loggables.length} LOGGED</span>
            {pct === 100 && <span style={{ color: OK }}>DAY COMPLETE ✓</span>}
          </div>
          <div style={{ height: 6, background: CARD2, borderRadius: 6, overflow: 'hidden' }}>
            <div style={{ width: `${pct}%`, height: '100%', background: pct === 100 ? OK : ACCENT, transition: 'width .3s' }} />
          </div>
        </div>
      )}

      {!ready && <p style={{ color: MUTED }}>Loading your numbers…</p>}

      {ready && exercises.map((ex, i) => {
        const name = effName(i, ex)
        const count = displayCount(i, ex, name)
        const swapped = name !== ex.exercise
        const lx = withLoad(ex, tests)   // % read from the note, lift from the name
        const sync = syncTargetFor({ ...ex, exercise: name }, tests)
        const isWeight = isWeightEx(name, sync, lx, tests)
        return (
          <ExerciseCard
            key={i} ex={ex} name={name} swapped={swapped} count={count} useKg={useKg}
            target={weightText(lx, week, prs, useKg)}
            sync={sync} isWeight={isWeight}
            vals={valsAt(block, week, dayKey, i, count, name)}
            note={notes[noteKey(block, week, dayKey, i)] ?? ''}
            lastNote={lastNoteByName(name)}
            lastTime={isLoggable(ex) ? lastTimeByName(name) : null}
            workingMax={getPR(prs, lx.prKey)}
            needsMax={!!lx.pct && !!lx.prKey && getPR(prs, lx.prKey) == null}
            videoUrl={videos[videoKey(name)]}
            canRemove={count > 1}
            onSet={(si, v) => saveSet(i, ex, si, v, isWeight)}
            onAddSet={() => addSet(i, ex)}
            onRemoveSet={() => removeSet(i, ex)}
            onSwap={(newName) => swapExercise(i, ex, newName)}
            onNote={(text) => saveNote(i, ex, text)}
            onLogTesting={() => logToTesting(i, ex)}
          />
        )
      })}
      <div style={{ height: 40 }} />
    </Shell>
  )
}

// "185×6 · 195×6 · 195×6 lb" when a weight was lifted for a plain rep count,
// otherwise "3×8-10: 185 · 195" so the reps are never missing.
function lastTimeText(lt, isWeight) {
  const u = lt.unit ? ` ${lt.unit}` : ''
  if (isWeight && /^\d+$/.test(lt.reps || '')) return lt.map(v => isNaN(Number(v)) ? v : `${v}×${lt.reps}`).join(' · ') + u
  const sr = lt.reps ? (lt.sets ? `${lt.sets}×${lt.reps}: ` : `×${lt.reps}: `) : ''
  return sr + lt.join(' · ') + u
}

function ExerciseCard({ ex, name, swapped, count, useKg, isWeight, target, sync, vals, note, lastNote, lastTime, workingMax, needsMax, videoUrl, canRemove, onSet, onAddSet, onRemoveSet, onSwap, onNote, onLogTesting }) {
  const isWU = ex.series === 'WU'
  const loggable = !isWU && count > 0
  const setsReps = ex.sets && ex.reps ? `${ex.sets} × ${ex.reps}` : (ex.reps || ex.sets || '')
  const allDone = loggable && vals.length === count && vals.every(hasVal)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(name)
  const [noteOpen, setNoteOpen] = useState(hasVal(note))
  const [videoOpen, setVideoOpen] = useState(false)
  const player = videoPlayer(videoUrl)
  useEffect(() => { if (hasVal(note)) setNoteOpen(true) }, [note])

  const startEdit = () => { setDraft(name); setEditing(true) }
  const commit = () => { setEditing(false); if (draft !== name) onSwap(draft) }

  return (
    <div style={{ background: CARD, borderRadius: 14, padding: 14, marginBottom: 10, border: `1px solid ${allDone ? OK : BORDER}` }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        {ex.series && <span style={{ color: NAVY, background: MUTED, borderRadius: 6, padding: '2px 6px', fontSize: 10, fontWeight: 900 }}>{ex.series}</span>}
        {editing ? (
          <input
            autoFocus value={draft} onChange={e => setDraft(e.target.value)}
            onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') commit() }}
            style={{ flex: 1, padding: '4px 8px', borderRadius: 6, border: `1px solid ${ACCENT}`, background: CARD2, color: TEXT, fontFamily: 'inherit', fontWeight: 800, fontSize: 15 }}
          />
        ) : (
          <span onClick={startEdit} style={{ color: TEXT, fontWeight: 800, fontSize: 16, flex: 1, cursor: 'pointer' }}>
            {name}
            {swapped && <span style={{ color: ACCENT, fontSize: 10, fontWeight: 800, marginLeft: 6, verticalAlign: 'middle' }}>SWAPPED</span>}
          </span>
        )}
        {!editing && player && (player.kind === 'link'
          ? <a href={player.src} target="_blank" rel="noreferrer" style={videoBtn}>▶ Video</a>
          : <button onClick={() => setVideoOpen(o => !o)} style={videoBtn}>{videoOpen ? '✕ Close' : '▶ Video'}</button>)}
        {!editing && <button onClick={startEdit} title="Swap exercise" style={{ background: 'transparent', border: 'none', color: MUTED, fontSize: 15, cursor: 'pointer', padding: 2 }}>✎</button>}
        {allDone && <span style={{ color: OK, fontWeight: 900, fontSize: 16 }}>✓</span>}
      </div>
      {videoOpen && player && player.kind !== 'link' && (
        <div style={{ marginTop: 10, borderRadius: 10, overflow: 'hidden', background: '#000', aspectRatio: '16 / 9' }}>
          {player.kind === 'iframe'
            ? <iframe src={player.src} title={name + ' demo'} allow="accelerometer; autoplay; encrypted-media; gyroscope; picture-in-picture; fullscreen" allowFullScreen style={{ width: '100%', height: '100%', border: 0, display: 'block' }} />
            : <video src={player.src} controls playsInline style={{ width: '100%', height: '100%', display: 'block' }} />}
        </div>
      )}
      {swapped && !editing && (
        <div style={{ marginTop: 3 }}>
          <button onClick={() => onSwap(ex.exercise)} style={{ background: 'transparent', border: 'none', color: MUTED, fontSize: 10, cursor: 'pointer', padding: 0, textDecoration: 'underline' }}>revert to {ex.exercise}</button>
        </div>
      )}
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 6 }}>
        {setsReps && <span style={{ color: ACCENT, fontWeight: 800, fontSize: 14 }}>{setsReps}</span>}
        {target && <span style={{ color: OK, fontWeight: 800, fontSize: 14 }}>{target}</span>}
        {needsMax && <span style={{ color: MUTED, fontWeight: 700, fontSize: 12, alignSelf: 'center' }}>add your max up top to see weights</span>}
      </div>
      {ex.note && <div style={{ color: MUTED, fontSize: 12, marginTop: 6, fontStyle: 'italic' }}>{ex.note}</div>}
      {lastNote && (
        <div style={{ background: 'rgba(0,212,255,.08)', border: `1px solid rgba(0,212,255,.35)`, borderRadius: 8, padding: '7px 10px', marginTop: 8 }}>
          <div style={{ color: ACCENT, fontSize: 9, fontWeight: 800, letterSpacing: 1, marginBottom: 2 }}>📝 YOUR NOTE LAST TIME · {lastNote.date.toUpperCase()}</div>
          <div style={{ color: TEXT, fontSize: 12, lineHeight: 1.4, whiteSpace: 'pre-wrap' }}>{lastNote.text}</div>
        </div>
      )}
      {loggable && (workingMax != null || (lastTime && lastTime.length > 0)) && (
        <div style={{ background: CARD2, borderRadius: 8, padding: '7px 10px', marginTop: 8 }}>
          {workingMax != null && <div style={{ fontSize: 11 }}><span style={{ color: MUTED, opacity: .8 }}>Working max </span><span style={{ color: ACCENT, fontWeight: 900, fontSize: 13 }}>{useKg ? `${toKg(workingMax)} kg` : `${workingMax} lb`}</span></div>}
          {lastTime && lastTime.length > 0 && <div style={{ fontSize: 11, marginTop: workingMax != null ? 3 : 0 }}><span style={{ color: MUTED, opacity: .8 }}>Last time{lastTime.date ? ` (${lastTime.date})` : ''} </span><span style={{ color: TEXT, fontWeight: 700 }}>{lastTimeText(lastTime, isWeight)}</span></div>}
        </div>
      )}

      {loggable && isWeight && (
        <div style={{ color: MUTED, fontSize: 10, fontWeight: 800, letterSpacing: 1, marginTop: 10 }}>ENTERING IN {useKg ? 'KG' : 'LB'}</div>
      )}
      {loggable && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'flex-end', marginTop: isWeight ? 4 : 12 }}>
          {Array.from({ length: count }, (_, s) => {
            const v = vals[s] ?? ''
            const filled = hasVal(v)
            return (
              <div key={s} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                <span style={{ color: MUTED, fontSize: 9, marginBottom: 3 }}>SET {s + 1}</span>
                <input
                  value={v} onChange={e => onSet(s, e.target.value)} placeholder="—"
                  style={{
                    width: 60, textAlign: 'center', padding: '8px 4px', borderRadius: 8,
                    border: `1px solid ${filled ? OK : BORDER}`,
                    background: filled ? 'rgba(0,255,136,.10)' : CARD2,
                    color: filled ? OK : TEXT, fontFamily: 'inherit', fontWeight: 800, fontSize: 14,
                  }}
                />
              </div>
            )
          })}
          <div style={{ display: 'flex', gap: 4, marginBottom: 1 }}>
            {canRemove && <button onClick={onRemoveSet} title="Remove last set" style={setBtn}>−</button>}
            <button onClick={onAddSet} title="Add a set" style={setBtn}>＋</button>
          </div>
        </div>
      )}

      {sync && (
        <button onClick={onLogTesting} style={{
          marginTop: 12, width: '100%', padding: '10px', borderRadius: 10, border: `1px solid ${ACCENT}`,
          background: 'transparent', color: ACCENT, fontFamily: 'inherit', fontWeight: 800, fontSize: 13, cursor: 'pointer',
        }}>📊 {sync.isMax ? 'Log max' : 'Log to Testing'} → {sync.label}</button>
      )}

      {noteOpen ? (
        <div style={{ marginTop: 12 }}>
          <div style={{ color: MUTED, fontSize: 9, fontWeight: 800, letterSpacing: 1, marginBottom: 4 }}>NOTES</div>
          <textarea
            value={note}
            onChange={e => onNote(e.target.value)}
            placeholder="e.g. last set @ 255 = 0.5 m/s · used 12in box"
            rows={2}
            style={{
              width: '100%', boxSizing: 'border-box', padding: '8px 10px', borderRadius: 8,
              border: `1px solid ${hasVal(note) ? ACCENT : BORDER}`, background: CARD2, color: TEXT,
              fontFamily: 'inherit', fontSize: 13, lineHeight: 1.4, resize: 'vertical',
            }}
          />
        </div>
      ) : (
        <button onClick={() => setNoteOpen(true)} style={{
          marginTop: 10, background: 'transparent', border: 'none', color: MUTED,
          fontFamily: 'inherit', fontSize: 12, fontWeight: 700, cursor: 'pointer', padding: 0,
        }}>＋ Add note</button>
      )}
    </div>
  )
}

const videoBtn = {
  background: 'transparent', border: `1px solid ${ACCENT}`, color: ACCENT, borderRadius: 14, padding: '3px 9px',
  fontFamily: 'inherit', fontWeight: 800, fontSize: 11, cursor: 'pointer', textDecoration: 'none', whiteSpace: 'nowrap',
}

const setBtn = {
  width: 38, height: 38, borderRadius: 8, border: `1px solid ${BORDER}`, background: CARD2,
  color: ACCENT, fontFamily: 'inherit', fontWeight: 900, fontSize: 18, cursor: 'pointer', lineHeight: 1,
}

function Segment({ label, value, setValue, options }) {
  return (
    <div style={{ flex: 1 }}>
      <div style={{ color: MUTED, fontSize: 10, fontWeight: 800, letterSpacing: 1, marginBottom: 4 }}>{label.toUpperCase()}</div>
      <div style={{ display: 'flex', gap: 4 }}>
        {options.map(o => {
          const active = o === value
          return (
            <button key={o} onClick={() => setValue(o)} style={{
              flex: 1, padding: '8px 0', borderRadius: 8, border: 'none', cursor: 'pointer',
              fontFamily: 'inherit', fontWeight: 800, fontSize: 14,
              background: active ? ACCENT : CARD2, color: active ? NAVY : MUTED,
            }}>{o}</button>
          )
        })}
      </div>
    </div>
  )
}

function Shell({ children, onLogout, athlete, title, preview, exitLabel }) {
  return (
    <div style={{ minHeight: '100vh', background: NAVY, fontFamily: "'Archivo', system-ui, sans-serif" }}>
      {preview && (
        <div style={{ position: 'sticky', top: 0, zIndex: 40, background: '#FFA500', color: NAVY, fontWeight: 900, fontSize: 12, letterSpacing: .5, textAlign: 'center', padding: '7px 10px' }}>
          COACH PREVIEW · viewing as {athlete.first_name} {athlete.last_name} · nothing you enter is saved
        </div>
      )}
      <div style={{ maxWidth: 520, margin: '0 auto', padding: '16px 14px 0' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
          <div>
            <div style={{ color: ACCENT, fontWeight: 900, fontSize: 18, letterSpacing: .5 }}>{title || 'Online Program'}</div>
            <div style={{ color: MUTED, fontSize: 12 }}>{athlete.first_name} {athlete.last_name}</div>
          </div>
          <button onClick={onLogout} style={{ background: 'transparent', border: `1px solid ${MUTED}`, color: MUTED, borderRadius: 8, padding: '6px 10px', fontFamily: 'inherit', fontSize: 12, cursor: 'pointer' }}>{preview ? (exitLabel || 'Close') : 'Log out'}</button>
        </div>
        {children}
      </div>
    </div>
  )
}
