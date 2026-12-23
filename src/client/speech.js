/**
 * Reads sentences one utterance at a time, so highlighting needs no word
 * events. Pause cancels and resume repeats the current sentence: the browser's
 * own pause() is unreliable.
 */
export function createPlayer({ synth, Utterance, options = () => ({}), onSentence, onState, onFinished }) {
  let sentences = [];
  let index = 0;
  let state = 'idle';
  let generation = 0; // ignores events from cancelled utterances
  let current = null; // Chrome can drop events of unreferenced utterances

  const setState = (next) => {
    state = next;
    onState?.(state);
  };
  const cancel = () => {
    generation++;
    if (current) synth.cancel();
    current = null;
  };

  function speak() {
    const mine = ++generation;
    const utterance = new Utterance(sentences[index]);
    Object.assign(utterance, options());
    utterance.onend = () => {
      if (mine !== generation) return;
      current = null;
      if (++index < sentences.length) return speak();
      index = 0;
      setState('idle');
      onSentence?.(-1);
      onFinished?.();
    };
    utterance.onerror = () => {
      if (mine !== generation) return;
      current = null;
      setState('paused');
    };
    current = utterance;
    onSentence?.(index);
    synth.speak(utterance);
  }

  const player = {
    get state() {
      return state;
    },
    get index() {
      return index;
    },
    load(next) {
      player.stop();
      sentences = next;
    },
    play(from) {
      // A voice that can pause carries on in the middle of the sentence.
      if (state === 'paused' && (from === undefined || from === index) && current && synth.canPause?.()) {
        setState('playing');
        synth.resume();
        return;
      }
      if (from !== undefined) index = from;
      else if (state === 'playing') return;
      if (index >= sentences.length) index = 0;
      if (!sentences.length) return;
      cancel();
      setState('playing');
      speak();
    },
    pause() {
      if (state !== 'playing') return;
      if (synth.canPause?.()) synth.pause();
      else cancel();
      setState('paused');
    },
    toggle(from) {
      if (state === 'playing') player.pause();
      else player.play(state === 'paused' ? undefined : from);
    },
    /** Restart the current sentence, e.g. after a speed or voice change. */
    refresh() {
      if (state === 'playing') player.play(index);
    },
    stop() {
      cancel();
      index = 0;
      if (state !== 'idle') setState('idle');
      onSentence?.(-1);
    },
  };
  return player;
}

/** Only voices that run on this machine: remote ones send text to a server. */
export function localVoices(voices) {
  return voices.filter((v) => v.localService);
}

/** The voice the reader chose; otherwise one for the plan's language. */
export function pickVoice(voices, language, preferred) {
  const base = language.toLowerCase().split('-')[0];
  const matching = voices.filter((v) => v.lang.toLowerCase().split(/[-_]/)[0] === base);
  return (
    voices.find((v) => v.name === preferred) ||
    matching.find((v) => v.default) ||
    matching[0] ||
    voices.find((v) => v.default) ||
    voices[0]
  );
}
