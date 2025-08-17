import React, { useMemo, useRef, useState, useEffect } from "react";

// ==== DEBUG bootstrap (adds console diagnostics even if UI fails later) ====
if (typeof window !== "undefined") {
  try {
    window.__TM_DEBUG_LOGS = window.__TM_DEBUG_LOGS || [];
    window.__TM_DEBUG_LOGS.push("[boot] module evaluated");
    console.log("[TM] module evaluated");
    window.addEventListener("error", function (e) {
      try { console.error("[TM:onerror]", e.message, e.error); } catch (_) {}
    });
    window.addEventListener("unhandledrejection", function (e) {
      try { console.error("[TM:unhandledrejection]", e.reason); } catch (_) {}
    });
  } catch (_) {}
}

class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null, info: null };
  }
  static getDerivedStateFromError(error) { return { hasError: true, error }; }
  componentDidCatch(error, info) {
    try {
      console.error('[TM:ErrorBoundary]', error, info);
      if (typeof window !== 'undefined' && window.__TM_DEBUG_LOGS) {
        window.__TM_DEBUG_LOGS.push('[boundary] ' + (error && error.message ? error.message : String(error)));
      }
    } catch (_) {}
    this.setState({ info });
  }
  render() {
    if (this.state.hasError) {
      return (
        <div style={{ padding: 16, fontFamily: 'ui-sans-serif, system-ui' }}>
          <h1 style={{ fontWeight: 700 }}>⚠️ App crash intercepted</h1>
          <p>Open de browserconsole voor details. Foutmelding:</p>
          <pre style={{ whiteSpace: 'pre-wrap', background: '#fff', border: '1px solid #eee', padding: 12 }}>{String(this.state.error)}</pre>
        </div>
      );
    }
    return this.props.children;
  }
}

// ------------------------------------------------------------
// Tovshuur Mapper — two-string CF instrument helper (with sound)
// - Adjustable tuning per string (with octave)
// - Set number of frets
// - Chord → dyads (C–F order)
// - Notes → per-string melody map
// - Click the fretboard (one cell per string) to select a dyad
// - Dots are centered between frets, labels show pitch-class
// - Export format: cFret–fFret (C-note–F-note)
// - Web Audio playback
// ------------------------------------------------------------

// ============ Music helpers ================================================
const PITCH_CLASSES = {
  C: 0,
  "C#": 1, Db: 1,
  D: 2,
  "D#": 3, Eb: 3,
  E: 4,
  F: 5,
  "F#": 6, Gb: 6,
  G: 7,
  "G#": 8, Ab: 8,
  A: 9,
  "A#": 10, Bb: 10,
  B: 11,
  // Dutch/German-friendly aliases
  Cis: 1,
  Des: 1,
  Dis: 3,
  Es: 3,
  Eis: 5,
  Fis: 6,
  Ges: 6,
  Gis: 8,
  As: 8,
  Ais: 10,
  Bes: 10,
  H: 11, // German H = B natural
};

const PC_TO_NAME_SHARP = [
  "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B",
];
const PC_TO_NAME_FLAT = [
  "C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B",
];

function midiPc(midi) { return ((midi % 12) + 12) % 12; }

function midiToName(midi, preferFlats = false) {
  const pc = midiPc(midi);
  const name = preferFlats ? PC_TO_NAME_FLAT[pc] : PC_TO_NAME_SHARP[pc];
  const octave = Math.floor(midi / 12) - 1;
  return `${name}${octave}`;
}

function midiToFreq(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

// Regex-vrije, robuuste notenparser
function parseNoteToken(token) {
  // Herkent: A, A3, Bb4, Bes3, Gis4, H3, etc.
  let pc = null, midi = null;
  const raw = token;
  const t = (token == null ? "" : String(token)).trim();
  if (!t) return { pc, midi, raw };

  // Split naam + optionele octaaf (laatste run van [0-9-])
  let i = t.length - 1;
  while (i >= 0) {
    const ch = t[i];
    if ((ch >= '0' && ch <= '9') || ch === '-') i--; else break;
  }
  const namePart = t.slice(0, i + 1);
  const octPart = t.slice(i + 1);

  let name = namePart;
  if (name) name = name[0].toUpperCase() + name.slice(1); // A, Bb, Cis, H

  // Normaliseer enkelleters met accidental
  if (name.length === 2) {
    const a = name[1];
    if (a === 'b') name = name[0] + 'b';
    if (a === '#') name = name[0] + '#';
  }

  // Known aliases blijven zoals gedefinieerd in PITCH_CLASSES
  if (!(name in PITCH_CLASSES)) {
    const up1 = namePart && namePart[0] ? namePart[0].toUpperCase() + namePart.slice(1) : namePart;
    if (up1 in PITCH_CLASSES) name = up1;
  }

  if (PITCH_CLASSES[name] == null) return { pc: null, midi: null, raw };
  pc = PITCH_CLASSES[name];

  if (octPart) {
    const octave = parseInt(octPart, 10);
    if (!isNaN(octave)) midi = (octave + 1) * 12 + pc; // MIDI: C4=60
  }
  return { pc, midi, raw };
}

// Basic chord parser supporting Dutch/English inputs → set of pitch classes
function parseChord(chordRaw) {
  const s = (chordRaw || "").trim()
    .replace(/\s+/g, "")
    .replace(/mineur/i, "m")
    .replace(/minor/i, "m")
    .replace(/majoure?/i, "maj")
    .replace(/majeur/i, "maj");
  if (!s) return { ok: false, pcs: [], rootPc: null, label: chordRaw };

  const m = s.match(/^([A-Ga-g][#b]?|Cis|Des|Dis|Es|Eis|Fis|Ges|Gis|As|Ais|Bes|H)(maj7|m7|7|maj|m|dim|aug|sus2|sus4)?$/);
  if (!m) return { ok: false, pcs: [], rootPc: null, label: chordRaw };

  const rootName = m[1].replace(/^([a-z])/,(x)=>x.toUpperCase());
  const qual = (m[2] || "").toLowerCase();
  const rootPc = PITCH_CLASSES[rootName];
  if (rootPc == null) return { ok: false, pcs: [], rootPc: null, label: chordRaw };

  let intervals = [0,4,7]; // default major triad
  switch (qual) {
    case "": case "maj": intervals = [0,4,7]; break;
    case "m": intervals = [0,3,7]; break;
    case "dim": intervals = [0,3,6]; break;
    case "aug": intervals = [0,4,8]; break;
    case "7": intervals = [0,4,7,10]; break;      // dominant 7
    case "m7": intervals = [0,3,7,10]; break;
    case "maj7": intervals = [0,4,7,11]; break;
    case "sus2": intervals = [0,2,7]; break;
    case "sus4": intervals = [0,5,7]; break;
  }
  const pcs = intervals.map(iv => (rootPc + iv) % 12);
  return { ok: true, pcs, rootPc, label: chordRaw };
}

function enumeratePositions(tuningsMidi, fretCount) {
  const out = [];
  tuningsMidi.forEach((openMidi, sIdx) => {
    for (let f = 0; f <= fretCount; f++) {
      const midi = openMidi + f;
      out.push({ string: sIdx, fret: f, midi, pc: midiPc(midi) });
    }
  });
  return out;
}

function findChordDyads(tuningsMidi, fretCount, chordPcs, opts) {
  const positions = enumeratePositions(tuningsMidi, fretCount);
  const perString = [
    positions.filter(p => p.string === 0 && chordPcs.includes(p.pc)),
    positions.filter(p => p.string === 1 && chordPcs.includes(p.pc)),
  ];
  const dyads = [];
  for (const c of perString[0]) {
    for (const f of perString[1]) {
      const span = Math.abs(c.fret - f.fret);
      if (span > (opts && opts.maxSpan != null ? opts.maxSpan : 99)) continue;
      const containsRoot = chordPcs.length > 0 && (c.pc === chordPcs[0] || f.pc === chordPcs[0]);
      if (((opts && opts.requireRoot != null) ? opts.requireRoot : false) && !containsRoot) continue;
      dyads.push({
        cFret: c.fret,
        fFret: f.fret,
        cMidi: c.midi,
        fMidi: f.midi,
        containsRoot,
      });
    }
  }
  return dyads.sort((a,b)=> (a.cFret + a.fFret) - (b.cFret + b.fFret));
}

function intervalName(aMidi, bMidi) {
  const semis = Math.abs(midiPc(aMidi) - midiPc(bMidi));
  const table = {
    0: "unison", 1: "m2", 2: "M2", 3: "m3", 4: "M3", 5: "P4",
    6: "TT", 7: "P5", 8: "m6", 9: "M6", 10: "m7", 11: "M7"
  };
  return (table[semis] != null ? table[semis] : `${semis}`);
}

function mapMelodyToString(notes, openMidi, fretCount) {
  // Greedy mapping minimizing left hand motion
  const result = [];
  let lastFret = 0;
  notes.forEach(n => {
    const candidates = [];
    for (let f = 0; f <= fretCount; f++) {
      const midi = openMidi + f;
      if (n.midi != null) { if (midi === n.midi) candidates.push({ midi, fret: f }); }
      else { if (midiPc(midi) === n.pc) candidates.push({ midi, fret: f }); }
    }
    if (!candidates.length) return;
    const pick = candidates.sort((a,b)=> Math.abs(a.fret-lastFret) - Math.abs(b.fret-lastFret))[0];
    lastFret = pick.fret;
    result.push({ note: "", midi: pick.midi, fret: pick.fret });
  });
  return result;
}

// ============ UI: Fretboard =================================================
function Fretboard({
  tuningsMidi,
  fretCount,
  preferFlats,
  lowStringAtBottom,
  selectedDots,
  onClickFret,
}) {
  const width = 900;
  const height = 220;
  const nutW = 16;
  const margin = 20;
  const usableW = width - margin * 2 - nutW;

  const frets = Array.from({ length: fretCount + 1 }, (_, i) => i);
  const strings = [0, 1];
  const drawOrder = lowStringAtBottom ? [1, 0] : [0, 1];

  const stringY = (idx) => margin + (idx * (height - margin * 2)) / 1;
  const fretX = (f) => margin + nutW + (usableW * f) / fretCount;

  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-auto rounded-2xl shadow border bg-white">
      <rect x={0} y={0} width={width} height={height} fill="white" />
      <rect x={margin} y={margin - 6} width={nutW} height={height - margin * 2 + 12} fill="#222" rx={2} />
      {frets.map((f) => (
        <line key={f} x1={fretX(f)} y1={margin - 6} x2={fretX(f)} y2={height - margin + 6} stroke="#bbb" strokeWidth={f === 0 ? 0 : 2} />
      ))}
      {drawOrder.map((sDraw, idx) => (
        <line key={sDraw} x1={margin} y1={stringY(idx)} x2={width - margin} y2={stringY(idx)} stroke="#333" strokeWidth={sDraw === 0 ? 3 : 2.5} />
      ))}
      {frets.map((f) => (
        <text key={`num-${f}`} x={fretX(f) + (f === 0 ? -10 : 0)} y={height - 4} fontSize={12} textAnchor="middle" fill="#666">{f}</text>
      ))}
      {selectedDots.map((d, i) => {
        const drawIdx = lowStringAtBottom ? (d.string === 0 ? 1 : 0) : d.string;
        const y = stringY(drawIdx);
        const x = (fretX(d.fret) + fretX(d.fret + 1)) / 2;
        const r = 14;
        return (
          <g key={`dot-${i}`}>
            <circle cx={x} cy={y} r={r} fill="#111" opacity={0.85} />
            <text x={x} y={y + 4} fontSize={12} textAnchor="middle" fill="white" fontWeight={600}>{(d.label != null ? d.label : "●")}</text>
          </g>
        );
      })}
      {strings.map((s) => (
        frets.slice(0, -1).map((f) => {
          const drawIdx = lowStringAtBottom ? (s === 0 ? 1 : 0) : s;
          const y = stringY(drawIdx);
          const x1 = fretX(f);
          const x2 = fretX(f + 1);
          const y1 = y - 18;
          const y2 = y + 18;
          return (
            <rect key={`hit-${s}-${f}`} x={x1} y={y1} width={x2 - x1} height={y2 - y1} fill="transparent" onClick={() => onClickFret && onClickFret(s, f)} />
          );
        })
      ))}
    </svg>
  );
}

// ============ App ===========================================================
function AppInner() {
  const [cOpen, setCOpen] = useState("C3");
  const [fOpen, setFOpen] = useState("F3");
  const [fretCount, setFretCount] = useState(12);
  const [preferFlats, setPreferFlats] = useState(false);
  const [lowStringAtBottom, setLowStringAtBottom] = useState(true);
  const [maxSpan, setMaxSpan] = useState(5);

  const [chordInput, setChordInput] = useState("");
  const [notesInput, setNotesInput] = useState("");

  const [selected, setSelected] = useState(null); // { cFret, fFret }
  const [clickSel, setClickSel] = useState({ cFret: null, fFret: null });

  // ---------- AUDIO state ----------
  const audioCtxRef = useRef(null);
  const [audioReady, setAudioReady] = useState(false);
  const [volume, setVolume] = useState(0.2); // 0..1
  const [waveform, setWaveform] = useState('triangle'); // 'sine'|'triangle'|'sawtooth'|'square'
  const [attackMs, setAttackMs] = useState(8);
  const [releaseMs, setReleaseMs] = useState(180);
  const [playOnClick, setPlayOnClick] = useState(true);

  const [dyadMs, setDyadMs] = useState(800);
  const [strumMs, setStrumMs] = useState(60);

  const [bpm, setBpm] = useState(84);
  const [beatsPerNote, setBeatsPerNote] = useState(1); // 1 = quarter
  const [gate, setGate] = useState(0.85); // proportion of step length

  // ---- In-app debug state ----
  const [debugText, setDebugText] = useState("");
  useEffect(() => {
    const id = setInterval(() => {
      try {
        const logs = (typeof window !== 'undefined' && window.__TM_DEBUG_LOGS) ? window.__TM_DEBUG_LOGS : [];
        setDebugText(logs.join('\n'));
      } catch (_) {}
    }, 500);
    return () => clearInterval(id);
  }, []);

  function ensureAudio() {
    if (!audioCtxRef.current) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      audioCtxRef.current = new Ctx();
    }
    if (audioCtxRef.current && audioCtxRef.current.state === 'suspended') {
      audioCtxRef.current.resume();
    }
    setAudioReady(!!audioCtxRef.current);
  }

  function playMidi(midi, durationMs, whenSec = 0, detuneCents = 0) {
    const ctx = audioCtxRef.current;
    if (!ctx) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = waveform;
    osc.frequency.value = midiToFreq(midi);
    osc.detune.value = detuneCents;

    const now = ctx.currentTime + whenSec;
    const a = attackMs / 1000;
    const r = releaseMs / 1000;
    const end = now + durationMs / 1000;

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(volume, now + a);
    gain.gain.setTargetAtTime(0.0001, end - r, r / 3);

    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(end + r);
  }

  function playDyad(simul = true) {
    ensureAudio();
    const cF = ((selected && selected.cFret != null) ? selected.cFret : clickSel.cFret);
    const fF = ((selected && selected.fFret != null) ? selected.fFret : clickSel.fFret);
    if (cF == null || fF == null) return;
    const cMidi = tuningMidis[0] + cF;
    const fMidi = tuningMidis[1] + fF;
    if (simul) {
      playMidi(cMidi, dyadMs, 0, -2);
      playMidi(fMidi, dyadMs, 0, +2);
    } else {
      playMidi(cMidi, dyadMs, 0);
      playMidi(fMidi, dyadMs, strumMs / 1000);
    }
  }

  function playMelody(list) {
    ensureAudio();
    if (!list || !list.length) return;
    const stepSec = (60 / Math.max(20, bpm)) * beatsPerNote;
    const dur = Math.max(0.05, stepSec * gate) * 1000;
    list.forEach((m, i) => {
      playMidi(m.midi, dur, i * stepSec);
    });
  }

  const tuningMidis = useMemo(() => {
    const c = parseNoteToken(cOpen);
    const f = parseNoteToken(fOpen);
    const cMidi = (c.midi != null ? c.midi : 48); // C3
    const fMidi = (f.midi != null ? f.midi : 53); // F3
    return [cMidi, fMidi];
  }, [cOpen, fOpen]);

  const chord = useMemo(() => parseChord(chordInput), [chordInput]);

  const chordDyads = useMemo(() => {
    if (!chord.ok) return [];
    const dy = findChordDyads(tuningMidis, fretCount, chord.pcs, { maxSpan, requireRoot: false });
    return dy.map((d) => ({
      ...d,
      cName: midiToName(d.cMidi, preferFlats),
      fName: midiToName(d.fMidi, preferFlats),
    }));
  }, [chord, tuningMidis, fretCount, maxSpan, preferFlats]);

  const recommendedDyads = useMemo(() => {
    if (!chord.ok) return [];
    const rootPc = chord.rootPc;
    const out = chordDyads.filter(d => midiPc(d.cMidi) === rootPc || midiPc(d.fMidi) === rootPc);
    return out.length ? out : chordDyads;
  }, [chordDyads, chord]);

  const notesSeries = useMemo(() => {
    const toks = (notesInput || "").split(/[\s,|]+/).filter(Boolean);
    const parsed = toks.map(parseNoteToken).filter(n => n.pc != null);
    return parsed;
  }, [notesInput]);

  const melodyOnC = useMemo(() => {
    if (!notesSeries.length) return [];
    return mapMelodyToString(notesSeries, tuningMidis[0], fretCount);
  }, [notesSeries, tuningMidis, fretCount]);

  const melodyOnF = useMemo(() => {
    if (!notesSeries.length) return [];
    return mapMelodyToString(notesSeries, tuningMidis[1], fretCount);
  }, [notesSeries, tuningMidis, fretCount]);

  const selectedDots = useMemo(() => {
    const dots = [];
    const sel = (selected && selected.cFret != null && selected.fFret != null) ? selected : (clickSel.cFret != null && clickSel.fFret != null ? clickSel : null);
    if (sel) {
      const cMidi = tuningMidis[0] + sel.cFret;
      const fMidi = tuningMidis[1] + sel.fFret;
      dots.push({ string: 0, fret: sel.cFret, label: (preferFlats ? PC_TO_NAME_FLAT : PC_TO_NAME_SHARP)[midiPc(cMidi)] });
      dots.push({ string: 1, fret: sel.fFret, label: (preferFlats ? PC_TO_NAME_FLAT : PC_TO_NAME_SHARP)[midiPc(fMidi)] });
    }
    return dots;
  }, [selected, clickSel, tuningMidis, preferFlats]);

  const onClickFret = (stringIndex, fret) => {
    if (stringIndex === 0) {
      setClickSel((s) => ({ ...s, cFret: fret }));
      if (playOnClick) { ensureAudio(); playMidi(tuningMidis[0] + fret, 500); }
    } else {
      setClickSel((s) => ({ ...s, fFret: fret }));
      if (playOnClick) { ensureAudio(); playMidi(tuningMidis[1] + fret, 500); }
    }
  };

  const currentInterval = useMemo(() => {
    const cF = ((selected && selected.cFret) != null ? selected.cFret : clickSel.cFret);
    const fF = ((selected && selected.fFret) != null ? selected.fFret : clickSel.fFret);
    if (cF == null || fF == null) return "";
    const a = tuningMidis[0] + cF;
    const b = tuningMidis[1] + fF;
    return intervalName(a, b);
  }, [selected, clickSel, tuningMidis]);

  const selectedExport = useMemo(() => {
    const cF = ((selected && selected.cFret) != null ? selected.cFret : clickSel.cFret);
    const fF = ((selected && selected.fFret) != null ? selected.fFret : clickSel.fFret);
    if (cF == null || fF == null) return "";
    const a = tuningMidis[0] + cF;
    const b = tuningMidis[1] + fF;
    const aName = (preferFlats ? PC_TO_NAME_FLAT : PC_TO_NAME_SHARP)[midiPc(a)];
    const bName = (preferFlats ? PC_TO_NAME_FLAT : PC_TO_NAME_SHARP)[midiPc(b)];
    return `${cF}\u2013${fF} (${aName}\u2013${bName})`;
  }, [selected, clickSel, tuningMidis, preferFlats]);

  const dyadList = useMemo(() => {
    return recommendedDyads.slice(0, 60).map((d) => ({
      label: `${d.cFret}\u2013${d.fFret} (${(preferFlats?PC_TO_NAME_FLAT:PC_TO_NAME_SHARP)[midiPc(d.cMidi)]}\u2013${(preferFlats?PC_TO_NAME_FLAT:PC_TO_NAME_SHARP)[midiPc(d.fMidi)]})${d.containsRoot?" · root":""}`,
      value: { cFret: d.cFret, fFret: d.fFret },
    }));
  }, [recommendedDyads, preferFlats]);

  // ---- DEBUG signals to console ----
  useEffect(() => { try { console.log('[TM] mount AppInner'); (window.__TM_DEBUG_LOGS = window.__TM_DEBUG_LOGS || []).push('[TM] mount AppInner'); } catch(_){} return () => { try { console.log('[TM] unmount AppInner'); (window.__TM_DEBUG_LOGS = window.__TM_DEBUG_LOGS || []).push('[TM] unmount AppInner'); } catch(_){} }; }, []);
  useEffect(() => { try { console.log('[TM] tuningMidis', tuningMidis); (window.__TM_DEBUG_LOGS = window.__TM_DEBUG_LOGS || []).push('[TM] tuningMidis ' + JSON.stringify(tuningMidis)); } catch(_){} }, [tuningMidis]);
  useEffect(() => { try { console.log('[TM] chord', chordInput, chord); (window.__TM_DEBUG_LOGS = window.__TM_DEBUG_LOGS || []).push('[TM] chord ' + chordInput + ' ok=' + (!!(chord && chord.ok))); } catch(_){} }, [chordInput, chord]);
  useEffect(() => { try { console.log('[TM] selected', selected, 'clickSel', clickSel); (window.__TM_DEBUG_LOGS = window.__TM_DEBUG_LOGS || []).push('[TM] selected ' + JSON.stringify(selected) + ' clickSel ' + JSON.stringify(clickSel)); } catch(_){} }, [selected, clickSel]);

  // ---------------- Self-tests (lightweight) ------------------
  const selfTests = useMemo(() => {
    const tests = [];
    const T = (name, pass, expected, actual) => tests.push({ name, pass, expected, actual });

    // parseNoteToken
    const t1 = parseNoteToken('A'); T('parseNoteToken("A").pc=9', t1.pc===9, 9, t1.pc);
    const t2 = parseNoteToken('Bes3'); T('parseNoteToken("Bes3").midi=58', t2.midi===58, 58, t2.midi);
    const t3 = parseNoteToken('H3'); T('parseNoteToken("H3").midi=59', t3.midi===59, 59, t3.midi);
    const t4 = parseNoteToken('Bb3'); T('alias Bb3 midi=58', t4.midi===58, 58, t4.midi);

    // Extra tests (added)
    const t5 = parseNoteToken('Gis4'); T('alias Gis4 pc=8', t5.pc===8, 8, t5.pc);
    const t6 = parseNoteToken(''); T('empty token → pc null', t6.pc===null, null, t6.pc);

    // parseChord
    const c1 = parseChord('Am'); T('parseChord("Am").ok', c1.ok===true, true, c1.ok);
    T('parseChord("Am").pcs has 9(A)', c1.pcs.includes(9), true, c1.pcs);
    const c2 = parseChord('A mineur'); T('parseChord("A mineur").ok', c2.ok===true, true, c2.ok);
    const c3 = parseChord('Gsus2'); T('parseChord("Gsus2").ok', c3.ok===true, true, c3.ok);

    // enumeratePositions
    const ep = enumeratePositions([48,53], 12); T('enumeratePositions len=26', ep.length===26, 26, ep.length);
    const epC0 = ep.find(x=>x.string===0 && x.fret===0); T('C-string open midi 48', (epC0 ? epC0.midi : undefined)===48, 48, (epC0 ? epC0.midi : undefined));
    const epF0 = ep.find(x=>x.string===1 && x.fret===0); T('F-string open midi 53', (epF0 ? epF0.midi : undefined)===53, 53, (epF0 ? epF0.midi : undefined));

    // intervalName
    T('intervalName(C4,G4)=P5', intervalName(60,67)==='P5', 'P5', intervalName(60,67));

    // findChordDyads
    const dAm = findChordDyads([48,53], 12, c1.pcs, { maxSpan:12 });
    T('findChordDyads for Am non-empty', dAm.length>0, '>0', dAm.length);

    // mapMelodyToString on F-string for A3–C4–E4 within 12 frets
    const a3 = { pc: 9, midi: 57 }, c4 = { pc:0, midi:60 }, e4 = { pc:4, midi:64 };
    const mm = mapMelodyToString([a3,c4,e4], 53, 12);
    const mmFrets = mm.map(x=>x.fret).join(',');
    T('mapMelodyToString(F open 53) → frets 4,7,11', mmFrets==='4,7,11', '4,7,11', mmFrets);

    // midiToFreq sanity
    T('A4=440', Math.abs(midiToFreq(69)-440)<1e-6, 440, midiToFreq(69));

    return tests;
  }, []);

  return (
    <div className="p-4 md:p-6 max-w-6xl mx-auto font-sans">
      <h1 className="text-2xl md:text-3xl font-bold mb-1">Tovshuur Mapper (C–F)</h1>
      <p className="text-sm text-zinc-600 mb-4">Two-string helper for chords/notes → fingerings. Default tuning C3–F3 (low string shown at bottom). Now with audio.</p>

      {/* Controls */}
      <div className="grid md:grid-cols-3 gap-4 mb-6">
        <div className="p-4 rounded-2xl border shadow-sm bg-white">
          <h2 className="font-semibold mb-3">Tuning & Layout</h2>
          <div className="flex items-center gap-2 mb-2">
            <label className="w-24 text-sm text-zinc-700">C-string</label>
            <input value={cOpen} onChange={(e) => setCOpen(e.target.value)} className="px-2 py-1 rounded border w-28" />
            <span className="text-xs text-zinc-500">e.g., C3</span>
          </div>
          <div className="flex items-center gap-2 mb-2">
            <label className="w-24 text-sm text-zinc-700">F-string</label>
            <input value={fOpen} onChange={(e) => setFOpen(e.target.value)} className="px-2 py-1 rounded border w-28" />
            <span className="text-xs text-zinc-500">e.g., F3</span>
          </div>
          <div className="flex items-center gap-2 mb-3">
            <label className="w-24 text-sm text-zinc-700">Frets</label>
            <input type="range" min={6} max={20} value={fretCount} onChange={(e) => setFretCount(parseInt(e.target.value))} />
            <span className="text-sm tabular-nums w-8 text-center">{fretCount}</span>
          </div>
          <div className="flex items-center gap-3 mb-1">
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={preferFlats} onChange={(e) => setPreferFlats(e.target.checked)} /> Prefer flats (Bb/Gb)</label>
          </div>
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={lowStringAtBottom} onChange={(e) => setLowStringAtBottom(e.target.checked)} /> Low string at bottom</label>
          </div>
        </div>

        <div className="p-4 rounded-2xl border shadow-sm bg-white">
          <h2 className="font-semibold mb-3">Chord → Dyads</h2>
          <input
            placeholder="Am, A mineur, D7, Fmaj7, Gsus2..."
            value={chordInput}
            onChange={(e) => setChordInput(e.target.value)}
            className="w-full px-3 py-2 rounded border mb-3"
          />
          <div className="flex items-center gap-2 mb-3">
            <label className="text-sm w-28">Max span</label>
            <input type="range" min={0} max={12} value={maxSpan} onChange={(e) => setMaxSpan(parseInt(e.target.value))} />
            <span className="text-sm tabular-nums w-8 text-center">{maxSpan}</span>
          </div>
          {chord.ok ? (
            <div className="max-h-40 overflow-auto border rounded-lg">
              {dyadList.length ? dyadList.map((d, i) => (
                <button key={i} onClick={() => setSelected(d.value)} className="w-full text-left px-3 py-2 hover:bg-zinc-50 border-b last:border-b-0">
                  <span className="font-mono text-sm">{d.label}</span>
                </button>
              )) : <div className="px-3 py-2 text-sm text-zinc-500">No dyads found within span.</div>}
            </div>
          ) : (
            <div className="text-sm text-zinc-500">Type a chord name to list dyads.</div>
          )}
        </div>

        <div className="p-4 rounded-2xl border shadow-sm bg-white">
          <h2 className="font-semibold mb-2">Notes → Melody map</h2>
          <textarea
            placeholder="Enter notes: A3 C4 E4 or A C E (octave optional)"
            value={notesInput}
            onChange={(e) => setNotesInput(e.target.value)}
            className="w-full h-24 px-3 py-2 rounded border mb-3"
          />
          {notesSeries.length > 0 ? (
            <div className="grid grid-cols-2 gap-3 text-sm">
              <div>
                <div className="font-semibold mb-1">On C-string</div>
                <ul className="space-y-1">
                  {melodyOnC.map((m, i) => (
                    <li key={i} className="font-mono">{midiToName(m.midi, preferFlats)} → fret {m.fret}</li>
                  ))}
                </ul>
              </div>
              <div>
                <div className="font-semibold mb-1">On F-string</div>
                <ul className="space-y-1">
                  {melodyOnF.map((m, i) => (
                    <li key={i} className="font-mono">{midiToName(m.midi, preferFlats)} → fret {m.fret}</li>
                  ))}
                </ul>
              </div>
            </div>
          ) : (
            <div className="text-sm text-zinc-500">Type notes to map a melody per string.</div>
          )}
        </div>
      </div>

      {/* Fretboard */}
      <Fretboard
        tuningsMidi={tuningMidis}
        fretCount={fretCount}
        preferFlats={preferFlats}
        lowStringAtBottom={lowStringAtBottom}
        selectedDots={selectedDots}
        onClickFret={onClickFret}
      />

      {/* Selection summary + AUDIO controls */}
      <div className="mt-4 grid md:grid-cols-3 gap-4">
        <div className="p-4 rounded-2xl border bg-white shadow-sm">
          <div className="text-sm text-zinc-700">Selected dyad (click fretboard or list):</div>
          <div className="mt-1 font-mono">{selectedExport || "—"}</div>
          <div className="text-xs text-zinc-500 mt-1">Interval: {currentInterval || "—"}</div>
          <div className="mt-2 flex gap-2 flex-wrap">
            <button onClick={function(){ ensureAudio(); playDyad(true); }} className={"px-3 py-1.5 rounded-lg border text-sm " + (audioReady ? "bg-green-50" : "bg-zinc-50 hover:bg-zinc-100")}>Play dyad</button>
            <button onClick={function(){ ensureAudio(); playDyad(false); }} className="px-3 py-1.5 rounded-lg border bg-zinc-50 hover:bg-zinc-100 text-sm">Strum ↓</button>
            <button onClick={function(){ setSelected(null); }} className="px-3 py-1.5 rounded-lg border bg-zinc-50 hover:bg-zinc-100 text-sm">Clear list selection</button>
            <button onClick={function(){ setClickSel({ cFret: null, fFret: null }); }} className="px-3 py-1.5 rounded-lg border bg-zinc-50 hover:bg-zinc-100 text-sm">Clear clicks</button>
          </div>
        </div>

        <div className="p-4 rounded-2xl border bg-white shadow-sm">
          <div className="font-semibold mb-2">Audio</div>
          <div className="flex items-center gap-2 mb-2">
            <button onClick={ensureAudio} className={"px-3 py-1.5 rounded-lg border text-sm " + (audioReady ? "bg-green-50" : "bg-zinc-50 hover:bg-zinc-100")}>{audioReady ? 'Audio ready' : 'Enable audio'}</button>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={playOnClick} onChange={function(e){ setPlayOnClick(e.target.checked); }} /> Click plays note</label>
          </div>
          <div className="flex items-center gap-2 mb-2">
            <label className="w-16 text-sm">Volume</label>
            <input type="range" min={0} max={1} step={0.01} value={volume} onChange={function(e){ setVolume(parseFloat(e.target.value)); }} />
            <span className="w-10 text-sm tabular-nums text-center">{volume.toFixed(2)}</span>
          </div>
          <div className="flex items-center gap-2 mb-2">
            <label className="w-16 text-sm">Wave</label>
            <select value={waveform} onChange={function(e){ setWaveform(e.target.value); }} className="px-2 py-1 rounded border">
              <option value="sine">sine</option>
              <option value="triangle">triangle</option>
              <option value="sawtooth">sawtooth</option>
              <option value="square">square</option>
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="flex items-center gap-2">
              <label className="w-16 text-sm">Attack</label>
              <input type="range" min={0} max={120} value={attackMs} onChange={function(e){ setAttackMs(parseInt(e.target.value)); }} />
              <span className="w-10 text-sm tabular-nums text-center">{attackMs}ms</span>
            </div>
            <div className="flex items-center gap-2">
              <label className="w-16 text-sm">Release</label>
              <input type="range" min={30} max={1200} value={releaseMs} onChange={function(e){ setReleaseMs(parseInt(e.target.value)); }} />
              <span className="w-12 text-sm tabular-nums text-center">{releaseMs}ms</span>
            </div>
          </div>
        </div>

        <div className="p-4 rounded-2xl border bg-white shadow-sm">
          <div className="font-semibold mb-2">Playback settings</div>
          <div className="flex items-center gap-2 mb-2">
            <label className="w-16 text-sm">Dyad</label>
            <input type="range" min={120} max={2000} value={dyadMs} onChange={function(e){ setDyadMs(parseInt(e.target.value)); }} />
            <span className="w-12 text-sm tabular-nums text-center">{dyadMs}ms</span>
          </div>
          <div className="flex items-center gap-2 mb-2">
            <label className="w-16 text-sm">Strum</label>
            <input type="range" min={0} max={200} value={strumMs} onChange={function(e){ setStrumMs(parseInt(e.target.value)); }} />
            <span className="w-10 text-sm tabular-nums text-center">{strumMs}ms</span>
          </div>
          <div className="flex items-center gap-2 mb-2">
            <label className="w-16 text-sm">BPM</label>
            <input type="number" className="w-20 px-2 py-1 rounded border" value={bpm} onChange={function(e){ setBpm(parseInt(e.target.value || '0')); }} />
            <label className="w-20 text-sm">Note len</label>
            <select value={beatsPerNote} onChange={function(e){ setBeatsPerNote(parseFloat(e.target.value)); }} className="px-2 py-1 rounded border">
              <option value={0.5}>eighth</option>
              <option value={1}>quarter</option>
              <option value={2}>half</option>
            </select>
            <label className="w-14 text-sm">Gate</label>
            <input type="range" min={0.2} max={1} step={0.05} value={gate} onChange={function(e){ setGate(parseFloat(e.target.value)); }} />
            <span className="w-10 text-sm tabular-nums text-center">{gate.toFixed(2)}</span>
          </div>
          <div className="flex gap-2 flex-wrap">
            <button onClick={function(){ playMelody(melodyOnC); }} className="px-3 py-1.5 rounded-lg border bg-zinc-50 hover:bg-zinc-100 text-sm">Play melody (C)</button>
            <button onClick={function(){ playMelody(melodyOnF); }} className="px-3 py-1.5 rounded-lg border bg-zinc-50 hover:bg-zinc-100 text-sm">Play melody (F)</button>
          </div>
        </div>
      </div>

      {/* Self-tests output */}
      <details className="mt-6">
        <summary className="cursor-pointer select-none text-sm text-zinc-700">Self-tests</summary>
        <div className="mt-2 rounded-xl border bg-white p-3">
          <table className="text-sm w-full">
            <thead>
              <tr className="text-left text-zinc-600">
                <th className="py-1 pr-2">Test</th>
                <th className="py-1 pr-2">Expected</th>
                <th className="py-1 pr-2">Actual</th>
                <th className="py-1 pr-2">Pass</th>
              </tr>
            </thead>
            <tbody>
              {selfTests.map((t, i) => (
                <tr key={i} className="border-t">
                  <td className="py-1 pr-2">{t.name}</td>
                  <td className="py-1 pr-2 font-mono">{String(t.expected)}</td>
                  <td className="py-1 pr-2 font-mono">{String(t.actual)}</td>
                  <td className="py-1 pr-2">{t.pass ? '✅' : '❌'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>

      {/* Debug logs (in-app) */}
      <details className="mt-4">
        <summary className="cursor-pointer select-none text-sm text-zinc-700">Debug logs (in-app)</summary>
        <pre className="mt-2 p-3 rounded-xl border bg-white overflow-auto max-h-64 text-xs whitespace-pre-wrap">{debugText || "(nog geen logs)"}</pre>
      </details>

      {/* Notes */}
      <div className="mt-6 text-xs text-zinc-500">
        <strong>Tip:</strong> browsers vragen om een gebruikersactie voor audio. Klik na het laden even op <em>Enable audio</em> of speel een klank.
      </div>
    </div>
  );
}

// ---- DEBUG hooks: send key signals to console ----
export default function App() {
  // Tiny wrapper so ErrorBoundary catches everything
  return (
    <ErrorBoundary>
      <AppInner />
    </ErrorBoundary>
  );
}
