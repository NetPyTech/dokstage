// Parser for the restricted YAML subset used by step files: `key: scalar`, booleans,
// `key: [a, b]`, `key: |` block scalars, `#` comments. Anything else is an error.
export class StepFileError extends Error {
  constructor(file, line, problem) {
    super(`${file}:${line}: ${problem}`);
    this.name = 'StepFileError';
  }
}

const unquote = (s) => (/^(["']).*\1$/.test(s) ? s.slice(1, -1) : s);

// A quoted scalar keeps any "#" inside the quotes; an unquoted one ends at " #".
function parseScalar(v) {
  const quote = /^(["'])/.exec(v)?.[1];
  if (quote) {
    const end = v.indexOf(quote, 1);
    const rest = end > 0 ? v.slice(end + 1).trim() : null;
    if (rest === '' || rest?.startsWith('#')) return v.slice(1, end);
  }
  return v.replace(/\s+#.*$/, '');
}

export function parseStepYaml(text, file) {
  const lines = text.split(/\r?\n/);
  const out = {};
  const at = {};
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const n = i + 1;
    if (!raw.trim() || raw.trimStart().startsWith('#')) continue;
    if (/^\s/.test(raw)) throw new StepFileError(file, n, 'unexpected indentation (nested values and tabs are not supported)');
    const m = /^([A-Za-z_][\w-]*):(?:\s+(.*))?$/.exec(raw);
    if (!m) throw new StepFileError(file, n, `cannot parse "${raw}" (expected "key: value")`);
    const [, key, rest = ''] = m;
    if (key === '__proto__') throw new StepFileError(file, n, 'unknown key "__proto__"');
    if (Object.hasOwn(out, key)) throw new StepFileError(file, n, `duplicate key "${key}"`);
    at[key] = n;
    const raw0 = rest.trim();
    // a trailing " # comment" ends an unquoted value (quoted ones are handled by parseScalar)
    const v = /^["']/.test(raw0) ? raw0 : raw0.replace(/\s+#.*$/, '');
    if (/^[|>][+-]?\d*$/.test(v) && v !== '|') throw new StepFileError(file, n, `only the plain "|" block style is supported (got "${v}")`);
    if (v === '|') {
      const block = [];
      while (i + 1 < lines.length && (lines[i + 1].trim() === '' || /^\s/.test(lines[i + 1]))) {
        i++;
        if (lines[i].trim() && /^ *\t/.test(lines[i])) throw new StepFileError(file, i + 1, 'tabs are not allowed in indentation (use spaces)');
        block.push(lines[i]);
      }
      while (block.length && block[block.length - 1].trim() === '') block.pop();
      const indent = Math.min(...block.filter((l) => l.trim()).map((l) => l.match(/^ */)[0].length), Infinity);
      out[key] = block.length ? `${block.map((l) => l.slice(Number.isFinite(indent) ? indent : 0)).join('\n')}\n` : '';
    } else if (v.startsWith('[') && v.endsWith(']')) {
      out[key] = v.slice(1, -1).split(',').map((s) => unquote(s.trim())).filter(Boolean);
    } else if (v === 'true' || v === 'false') {
      out[key] = v === 'true';
    } else {
      out[key] = parseScalar(raw0);
    }
  }
  Object.defineProperty(out, '$lines', { value: at, enumerable: false });
  return out;
}
