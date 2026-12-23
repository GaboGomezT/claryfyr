/** Rewrite technical text so that it is read sensibly aloud. */

const WORDS = {
  en: { dot: 'dot', point: 'point', version: 'version', percent: 'percent', eg: 'for example', ie: 'that is', link: 'a link to', home: 'home folder', to: 'to', and: 'and', slash: 'slash', json: 'jason' },
  es: { dot: 'punto', point: 'punto', version: 'versión', percent: 'por ciento', eg: 'por ejemplo', ie: 'es decir', link: 'un enlace a', home: 'carpeta personal', to: 'a', and: 'y', slash: 'barra', json: 'yeison' },
};

const EXTENSIONS = 'json|md|js|mjs|ts|tsx|jsx|py|rs|go|sh|yml|yaml|toml|txt|html|css|sql|lock|env|pdf|csv|xml|svg|png|jpg|onnx|wav';

export function speakable(text, language = 'en') {
  const base = language.toLowerCase().split('-')[0];
  const w = WORDS[base];
  let out = text.replace(/`/g, '');
  if (!w) return out.replace(/\s+/g, ' ').trim(); // leave other languages to the model
  const dots = (s) => s.replace(/\./g, ` ${w.dot} `);
  out = out
    // A link is named by its site, not spelled out.
    .replace(/\bhttps?:\/\/(?:www\.)?([^/\s)]+)[^\s)]*?(?=[.,;:!?]?(?:\s|\)|$))/g, (m, host) => `${w.link} ${dots(host)}`)
    .replace(/(^|\s)e\.g\.,?/gi, `$1${w.eg},`)
    .replace(/(^|\s)i\.e\.,?/gi, `$1${w.ie},`)
    .replace(/(^|[\s(])p\. ?ej\.,?/gi, `$1${w.eg},`)
    // "version v1.2" says "version" once.
    .replace(/(\b(?:version|versión)\s+)?\bv(\d+(?:\.\d+)+)\b/gi, (m, said, v) => `${said ?? `${w.version} `}${v.split('.').join(` ${w.point} `)}`)
    .replace(/\b\d+(?:\.\d+){2,}\b/g, (v) => v.split('.').join(` ${w.point} `))
    .replace(/(\d)\s?%/g, `$1 ${w.percent}`)
    // Full hours; the model garbles a leading zero ("05:00").
    .replace(/(?<![\d:])0?(1?\d|2[0-3]):00(?![\d:])/g, base === 'en' ? "$1 o'clock" : '$1 en punto')
    .replace(/(?<![\d:])0(\d:[0-5]\d)(?![\d:])/g, '$1')
    .replace(/\bUTC\b/g, 'U T C')
    .replace(/(^|\s)~\//g, `$1${w.home}, `)
    .replace(new RegExp(`\\b([\\w-]+)\\.(${EXTENSIONS})\\b`, 'gi'), `$1 ${w.dot} $2`)
    .replace(/\bjson\b/gi, w.json) // otherwise "son"
    .replace(new RegExp(`(^|[\\s(,])\\.(?=[a-z][\\w-]*)`, 'g'), `$1${w.dot} `)
    .replace(/\s*(->|=>|→)\s*/g, ` ${w.to} `)
    .replace(/\s&\s/g, ` ${w.and} `)
    .replace(/(\w)\/(?=\w)/g, `$1 ${w.slash} `)
    .replace(/(\p{Ll})(\p{Lu}\p{Ll})/gu, '$1 $2') // camelCase
    .replace(/_+/g, ' ')
    .replace(/[*#|<>{}[\]\\]+/g, ' ');
  return out.replace(/\s+([,.;:!?])/g, '$1').replace(/\s+/g, ' ').trim();
}
