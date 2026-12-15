const STORAGE_KEY = 'kg-sound';
let ctx;

export function isSoundEnabled() {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'on';
  } catch {
    return false;
  }
}

export function setSoundEnabled(enabled) {
  try {
    localStorage.setItem(STORAGE_KEY, enabled ? 'on' : 'off');
  } catch {
    // ignore storage errors
  }
  if (enabled) {
    unlockAudio();
    playCue('confirm');
  }
}

function unlockAudio() {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return null;
  if (!ctx) ctx = new AudioCtx();
  if (ctx.state === 'suspended') void ctx.resume();
  return ctx;
}

function tone(context, freq, startOffset, duration, gainPeak, type = 'sine') {
  const now = context.currentTime + startOffset;
  const osc = context.createOscillator();
  const gain = context.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
  osc.connect(gain);
  gain.connect(context.destination);
  osc.start(now);
  osc.stop(now + duration + 0.03);
}

// Phase-transition cues ONLY — never called during hidden role picks so nobody is exposed.
export function playCue(phase) {
  if (!isSoundEnabled()) return;
  try {
    if (phase !== 'confirm' && navigator.vibrate) {
      navigator.vibrate(phase === 'vote' ? [35, 50, 35] : [40]);
    }
    const audio = unlockAudio();
    if (!audio) return;
    if (phase === 'night') {
      tone(audio, 293.66, 0, 0.55, 0.09, 'triangle');
      tone(audio, 220.0, 0.14, 0.75, 0.08, 'sine');
    } else if (phase === 'day') {
      tone(audio, 440.0, 0, 0.35, 0.07, 'sine');
      tone(audio, 554.37, 0.12, 0.45, 0.08, 'sine');
      tone(audio, 659.25, 0.24, 0.6, 0.07, 'triangle');
    } else if (phase === 'vote') {
      tone(audio, 523.25, 0, 0.16, 0.08, 'triangle');
      tone(audio, 523.25, 0.2, 0.26, 0.09, 'triangle');
    } else if (phase === 'finished') {
      tone(audio, 392.0, 0, 0.4, 0.07, 'sine');
      tone(audio, 493.88, 0.12, 0.45, 0.07, 'sine');
      tone(audio, 587.33, 0.24, 0.7, 0.08, 'triangle');
    } else if (phase === 'confirm') {
      tone(audio, 523.25, 0, 0.18, 0.05, 'sine');
    }
  } catch {
    // audio playback is optional
  }
}
