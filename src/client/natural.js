/**
 * Plays sentences made by the local voice. Audio is asked for ahead of time,
 * pausing keeps the place in the sentence, and speed keeps the pitch.
 */
const KEEP = 60; // sentences of audio held by the page

const keyOf = ({ text, lang, voice }) => JSON.stringify([voice, lang, text]);

/** `fetchAudio({ text, lang, voice }, signal)` resolves to a Blob. */
export function createNatural({ fetchAudio, createAudio = (url) => new Audio(url), urls = URL, onFail = () => {} }) {
  const cache = new Map(); // key -> { url: Promise, abort, ready }
  let audio = null;
  let playing = null; // the utterance being played or waited for
  let paused = false;
  let rate = 1;

  function drop(key) {
    const entry = cache.get(key);
    cache.delete(key);
    entry.abort.abort();
    entry.url.then((url) => urls.revokeObjectURL(url), () => {});
  }

  function get(request) {
    const key = keyOf(request);
    let entry = cache.get(key);
    if (!entry) {
      const abort = new AbortController();
      entry = { abort, ready: false };
      entry.url = fetchAudio(request, abort.signal).then((blob) => {
        entry.ready = true;
        return urls.createObjectURL(blob);
      });
      entry.url.catch(() => cache.get(key) === entry && cache.delete(key));
      cache.set(key, entry);
      for (const old of cache.keys()) {
        if (cache.size <= KEEP) break;
        drop(old);
      }
    }
    return entry;
  }

  const silence = () => {
    audio?.pause();
    audio = null;
  };

  return {
    async speak(utterance) {
      silence();
      playing = utterance;
      paused = false;
      rate = utterance.rate;
      try {
        const url = await get(utterance).url;
        if (playing !== utterance) return;
        audio = createAudio(url);
        audio.preservesPitch = true;
        audio.playbackRate = rate;
        audio.onended = () => utterance.onend?.();
        audio.onerror = () => utterance.onerror?.();
        if (!paused) await audio.play();
      } catch (error) {
        if (playing !== utterance) return;
        utterance.onerror?.();
        onFail(error);
      }
    },
    pause() {
      paused = true;
      audio?.pause();
    },
    resume() {
      paused = false;
      audio?.play().catch(() => playing?.onerror?.());
    },
    setRate(next) {
      rate = next;
      if (audio) audio.playbackRate = next;
    },
    cancel() {
      playing = null;
      paused = false;
      silence();
    },
    /** Get these ready; give up on unfinished work that is no longer wanted. */
    prepare(requests) {
      const wanted = new Set(requests.map(keyOf));
      if (playing) wanted.add(keyOf(playing));
      for (const [key, entry] of cache) if (!entry.ready && !wanted.has(key)) drop(key);
      for (const request of requests) get(request);
    },
  };
}
