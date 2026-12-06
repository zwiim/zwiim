/**
 * `calc`, the Agent UI catalog's arithmetic (design §6.1): a closed grammar
 * over numbers, strings and the call's own named values. It is parsed and
 * walked here, never handed to `eval` or `Function`, and has no property
 * access, so an agent's expression can only compute a value.
 *
 * The Host checks the same grammar before a surface is kept
 * (`runtime/host/src/agent_ui/calc.rs`); both pass the shared vectors in
 * `runtime/host/src/agent_ui/fixtures/calc_vectors.json`.
 */

export const MAX_EXPRESSION = 1000;
export const MAX_NESTING = 32;

export type CalcValue = number | string | boolean;

export class CalcError extends Error {
  constructor(
    readonly code: "PARSE" | "DEPTH" | "NAME" | "TYPE",
    message: string,
  ) {
    super(message);
    this.name = "CalcError";
  }
}

export type CalcNode =
  | { kind: "num"; value: number }
  | { kind: "str"; value: string }
  | { kind: "name"; name: string }
  | { kind: "unary"; op: "-" | "!"; arg: CalcNode }
  | { kind: "binary"; op: string; left: CalcNode; right: CalcNode }
  | { kind: "cond"; test: CalcNode; then: CalcNode; else: CalcNode }
  | { kind: "call"; fn: string; args: CalcNode[] };

const FUNCTIONS: Record<string, (...xs: number[]) => number> = {
  min: Math.min,
  max: Math.max,
  round: Math.round,
  floor: Math.floor,
  ceil: Math.ceil,
  abs: Math.abs,
  pow: Math.pow,
  sqrt: Math.sqrt,
  exp: Math.exp,
  ln: Math.log,
  log10: Math.log10,
};
const CONSTANTS: Record<string, number> = { pi: Math.PI, e: Math.E };
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

type Token = { t: "num"; v: number } | { t: "str"; v: string } | { t: "name"; v: string } | { t: "op"; v: string };

const OPS = ["==", "!=", "<=", ">=", "&&", "||", "+", "-", "*", "/", "%", "^", "(", ")", ",", "?", ":", "<", ">", "!"];

function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const num = /^\d+(\.\d+)?([eE][+-]?\d+)?/.exec(src.slice(i));
    if (num) {
      out.push({ t: "num", v: Number(num[0]) });
      i += num[0].length;
      continue;
    }
    const name = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i));
    if (name) {
      out.push({ t: "name", v: name[0] });
      i += name[0].length;
      continue;
    }
    if (c === "'" || c === '"') {
      let s = "";
      i++;
      while (i < src.length && src[i] !== c) {
        if (src[i] === "\\" && i + 1 < src.length) i++;
        s += src[i];
        i++;
      }
      if (i >= src.length) throw new CalcError("PARSE", "A string is not closed.");
      i++;
      out.push({ t: "str", v: s });
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (!op) throw new CalcError("PARSE", `"${c}" is not part of a calc expression.`);
    out.push({ t: "op", v: op });
    i += op.length;
  }
  return out;
}

class Parser {
  private i = 0;
  private depth = 0;
  constructor(private readonly tokens: Token[]) {}

  parse(): CalcNode {
    const node = this.cond();
    if (this.i < this.tokens.length) throw new CalcError("PARSE", "Unexpected text after the expression.");
    return node;
  }

  private peekOp(...ops: string[]): string | undefined {
    const tok = this.tokens[this.i];
    return tok?.t === "op" && ops.includes(tok.v) ? tok.v : undefined;
  }

  private expect(op: string) {
    if (!this.peekOp(op)) throw new CalcError("PARSE", `Expected "${op}".`);
    this.i++;
  }

  private nested<T>(f: () => T): T {
    if (++this.depth > MAX_NESTING) throw new CalcError("DEPTH", `Nested more than ${MAX_NESTING} deep.`);
    const out = f();
    this.depth--;
    return out;
  }

  private cond(): CalcNode {
    const test = this.binary(0);
    if (!this.peekOp("?")) return test;
    this.i++;
    return this.nested(() => {
      const then = this.cond();
      this.expect(":");
      return { kind: "cond", test, then, else: this.cond() };
    });
  }

  private static readonly LEVELS = [["||"], ["&&"], ["==", "!=", "<", "<=", ">", ">="], ["+", "-"], ["*", "/", "%"]];

  private binary(level: number): CalcNode {
    if (level === Parser.LEVELS.length) return this.unary();
    let left = this.binary(level + 1);
    for (let op = this.peekOp(...Parser.LEVELS[level]!); op; op = this.peekOp(...Parser.LEVELS[level]!)) {
      this.i++;
      left = { kind: "binary", op, left, right: this.binary(level + 1) };
    }
    return left;
  }

  private unary(): CalcNode {
    const op = this.peekOp("-", "!") as "-" | "!" | undefined;
    if (!op) return this.power();
    this.i++;
    return this.nested(() => ({ kind: "unary", op, arg: this.unary() }));
  }

  private power(): CalcNode {
    const base = this.primary();
    if (!this.peekOp("^")) return base;
    this.i++;
    return { kind: "binary", op: "^", left: base, right: this.unary() };
  }

  private primary(): CalcNode {
    const tok = this.tokens[this.i++];
    if (!tok) throw new CalcError("PARSE", "The expression ends too soon.");
    if (tok.t === "num") return { kind: "num", value: tok.v };
    if (tok.t === "str") return { kind: "str", value: tok.v };
    if (tok.t === "op" && tok.v === "(") {
      return this.nested(() => {
        const inner = this.cond();
        this.expect(")");
        return inner;
      });
    }
    if (tok.t === "name") {
      if (!this.peekOp("(")) {
        if (has(FUNCTIONS, tok.v)) throw new CalcError("PARSE", `${tok.v} is a function; call it with ( ).`);
        return { kind: "name", name: tok.v };
      }
      if (!has(FUNCTIONS, tok.v)) throw new CalcError("NAME", `${tok.v} is not a calc function.`);
      this.i++;
      return this.nested(() => {
        const args: CalcNode[] = [];
        if (!this.peekOp(")")) {
          args.push(this.cond());
          while (this.peekOp(",")) {
            this.i++;
            args.push(this.cond());
          }
        }
        this.expect(")");
        return { kind: "call", fn: tok.v, args };
      });
    }
    throw new CalcError("PARSE", `Unexpected "${tok.v}".`);
  }
}

/** Parses `src` under the calc grammar; throws [`CalcError`] when it isn't one. */
export function parseCalc(src: string): CalcNode {
  if (src.length > MAX_EXPRESSION) throw new CalcError("PARSE", `Longer than ${MAX_EXPRESSION} characters.`);
  return new Parser(tokenize(src)).parse();
}

/** A named value as calc reads it: numbers in strings (a text field's) count as numbers. */
function argValue(name: string, args: Record<string, unknown>): CalcValue {
  if (has(args, name)) {
    const v = args[name];
    if (typeof v === "number" || typeof v === "boolean") return v;
    if (typeof v === "string") {
      // A cleared field has no value; it isn't text to join.
      if (v.trim() === "") throw new CalcError("TYPE", `${name} has no value.`);
      const n = Number(v);
      return Number.isFinite(n) ? n : v;
    }
    throw new CalcError("TYPE", `${name} has no value.`);
  }
  if (has(CONSTANTS, name)) return CONSTANTS[name]!;
  throw new CalcError("NAME", `${name} is not one of this calc's values.`);
}

function num(v: CalcValue): number {
  if (typeof v !== "number") throw new CalcError("TYPE", `Expected a number, got ${JSON.stringify(v)}.`);
  return v;
}

const truthy = (v: CalcValue) => (typeof v === "string" ? v !== "" : Boolean(v));

function walk(node: CalcNode, args: Record<string, unknown>): CalcValue {
  switch (node.kind) {
    case "num":
    case "str":
      return node.value;
    case "name":
      return argValue(node.name, args);
    case "unary":
      return node.op === "-" ? -num(walk(node.arg, args)) : !truthy(walk(node.arg, args));
    case "cond":
      return truthy(walk(node.test, args)) ? walk(node.then, args) : walk(node.else, args);
    case "call":
      return FUNCTIONS[node.fn]!(...node.args.map((a) => num(walk(a, args))));
    case "binary": {
      if (node.op === "&&") return truthy(walk(node.left, args)) && truthy(walk(node.right, args));
      if (node.op === "||") return truthy(walk(node.left, args)) || truthy(walk(node.right, args));
      const l = walk(node.left, args);
      const r = walk(node.right, args);
      switch (node.op) {
        case "+":
          if (typeof l === "string" || typeof r === "string") {
            // A number that isn't finite has no value to write.
            for (const side of [l, r]) {
              if (typeof side === "number" && !Number.isFinite(side)) throw new CalcError("TYPE", "No finite number to write.");
            }
            return `${l}${r}`;
          }
          return num(l) + num(r);
        case "==":
          return l === r;
        case "!=":
          return l !== r;
        case "-":
          return num(l) - num(r);
        case "*":
          return num(l) * num(r);
        case "/":
          return num(l) / num(r);
        case "%":
          return num(l) % num(r);
        case "^":
          return Math.pow(num(l), num(r));
        case "<":
          return num(l) < num(r);
        case "<=":
          return num(l) <= num(r);
        case ">":
          return num(l) > num(r);
        case ">=":
          return num(l) >= num(r);
      }
      throw new CalcError("PARSE", `Unknown operator ${node.op}.`);
    }
  }
}

/**
 * Evaluates a parsed expression over the call's named values. A number that
 * isn't finite (a division by zero) comes back as `NaN` for the caller to
 * show as missing.
 */
export function evalCalc(node: CalcNode, args: Record<string, unknown>): CalcValue {
  const out = walk(node, args);
  return typeof out === "number" && !Number.isFinite(out) ? NaN : out;
}
