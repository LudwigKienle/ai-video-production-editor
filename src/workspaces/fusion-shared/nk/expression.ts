/**
 * Tiny, safe expression language for the Expression and MergeExpression
 * nodes (no eval). Numbers, variables, + - * / % ^, comparisons, && || !,
 * a ? b : c and math functions. Unknown names are compile errors.
 */
import { hash3, valueNoise } from './image.ts';

export type Expr = (vars: Record<string, number>) => number;

const FUNCS: Record<string, (...args: number[]) => number> = {
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  asin: Math.asin,
  acos: Math.acos,
  atan: Math.atan,
  atan2: Math.atan2,
  pow: Math.pow,
  sqrt: Math.sqrt,
  abs: Math.abs,
  exp: Math.exp,
  log: Math.log,
  log10: Math.log10,
  log2: Math.log2,
  floor: Math.floor,
  ceil: Math.ceil,
  round: Math.round,
  min: Math.min,
  max: Math.max,
  sign: Math.sign,
  hypot: Math.hypot,
  fmod: (a, b) => a % b,
  clamp: (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v)),
  lerp: (a, b, t) => a + (b - a) * t,
  mix: (a, b, t) => a + (b - a) * t,
  step: (edge, x) => (x < edge ? 0 : 1),
  smoothstep: (a, b, x) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a || 1e-9)));
    return t * t * (3 - 2 * t);
  },
  random: (x = 0, y = 0, z = 0) => hash3(Math.floor(x * 9973), Math.floor(y * 7919), Math.floor(z * 6007)),
  noise: (x = 0, y = 0, z = 0) => valueNoise(x, y, z),
};
const CONSTS: Record<string, number> = { pi: Math.PI, PI: Math.PI, e: Math.E };

type Tok = { k: 'num'; v: number } | { k: 'id'; v: string } | { k: 'op'; v: string };

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    const num = /^(\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)/.exec(src.slice(i));
    if (num) {
      out.push({ k: 'num', v: Number(num[1]) });
      i += num[1].length;
      continue;
    }
    const id = /^[A-Za-z_][A-Za-z0-9_.]*/.exec(src.slice(i));
    if (id) {
      out.push({ k: 'id', v: id[0] });
      i += id[0].length;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (['<=', '>=', '==', '!=', '&&', '||', '**'].includes(two)) {
      out.push({ k: 'op', v: two === '**' ? '^' : two });
      i += 2;
      continue;
    }
    if ('+-*/%^()?:,<>!'.includes(ch)) {
      out.push({ k: 'op', v: ch });
      i += 1;
      continue;
    }
    throw new Error(`Unerwartetes Zeichen „${ch}“`);
  }
  return out;
}

/** Compiles an expression. `allowed` lists the variable names the node provides. */
export function compileExpr(src: string, allowed: string[]): Expr {
  const toks = tokenize(src);
  let pos = 0;
  const known = new Set(allowed);
  const peek = () => toks[pos];
  const isOp = (v: string) => peek()?.k === 'op' && peek()!.v === v;
  const expect = (v: string) => {
    if (!isOp(v)) throw new Error(`„${v}“ erwartet`);
    pos += 1;
  };

  const primary = (): Expr => {
    const t = peek();
    if (!t) throw new Error('Ausdruck unvollständig');
    pos += 1;
    if (t.k === 'num') return () => t.v;
    if (t.k === 'op' && t.v === '(') {
      const inner = ternary();
      expect(')');
      return inner;
    }
    if (t.k === 'id') {
      if (isOp('(')) {
        const fn = FUNCS[t.v];
        if (!fn) throw new Error(`Unbekannte Funktion ${t.v}`);
        pos += 1;
        const args: Expr[] = [];
        if (!isOp(')')) {
          args.push(ternary());
          while (isOp(',')) {
            pos += 1;
            args.push(ternary());
          }
        }
        expect(')');
        return (vars) => fn(...args.map((arg) => arg(vars)));
      }
      if (t.v in CONSTS) return () => CONSTS[t.v];
      if (!known.has(t.v)) throw new Error(`Unbekannte Variable ${t.v} (erlaubt: ${allowed.join(', ')})`);
      return (vars) => vars[t.v] ?? 0;
    }
    throw new Error(`Unerwartet: ${t.v}`);
  };
  const unary = (): Expr => {
    if (isOp('-')) {
      pos += 1;
      const inner = unary();
      return (vars) => -inner(vars);
    }
    if (isOp('+')) {
      pos += 1;
      return unary();
    }
    if (isOp('!')) {
      pos += 1;
      const inner = unary();
      return (vars) => (inner(vars) ? 0 : 1);
    }
    return power();
  };
  const power = (): Expr => {
    const base = primary();
    if (isOp('^')) {
      pos += 1;
      const exp = unary();
      return (vars) => Math.pow(base(vars), exp(vars));
    }
    return base;
  };
  const binary = (next: () => Expr, ops: Record<string, (a: number, b: number) => number>) => (): Expr => {
    let left = next();
    while (peek()?.k === 'op' && peek()!.v in ops) {
      const fn = ops[peek()!.v];
      pos += 1;
      const l = left;
      const r = next();
      left = (vars) => fn(l(vars), r(vars));
    }
    return left;
  };
  const mul = binary(unary, { '*': (a, b) => a * b, '/': (a, b) => a / b, '%': (a, b) => a % b });
  const add = binary(mul, { '+': (a, b) => a + b, '-': (a, b) => a - b });
  const cmp = binary(add, { '<': (a, b) => +(a < b), '>': (a, b) => +(a > b), '<=': (a, b) => +(a <= b), '>=': (a, b) => +(a >= b) });
  const eq = binary(cmp, { '==': (a, b) => +(a === b), '!=': (a, b) => +(a !== b) });
  const and = binary(eq, { '&&': (a, b) => +(a !== 0 && b !== 0) });
  const or = binary(and, { '||': (a, b) => +(a !== 0 || b !== 0) });
  function ternary(): Expr {
    const cond = or();
    if (isOp('?')) {
      pos += 1;
      const a = ternary();
      expect(':');
      const b = ternary();
      return (vars) => (cond(vars) ? a(vars) : b(vars));
    }
    return cond;
  }
  const result = ternary();
  if (pos < toks.length) throw new Error(`Überzählig: ${(toks[pos] as Tok).v}`);
  return result;
}

/** Compiles or returns a fallback that yields `fallbackVar` (errors are reported once per source). */
const cache = new Map<string, { fn: Expr; error: string | null }>();
export function compileCached(src: string, allowed: string[], fallbackVar: string): { fn: Expr; error: string | null } {
  const key = `${allowed.join(',')}|${src}`;
  const hit = cache.get(key);
  if (hit) return hit;
  let entry: { fn: Expr; error: string | null };
  try {
    entry = { fn: src.trim() ? compileExpr(src, allowed) : (vars) => vars[fallbackVar] ?? 0, error: null };
  } catch (error) {
    entry = { fn: (vars) => vars[fallbackVar] ?? 0, error: error instanceof Error ? error.message : String(error) };
  }
  if (cache.size > 500) cache.clear();
  cache.set(key, entry);
  return entry;
}
